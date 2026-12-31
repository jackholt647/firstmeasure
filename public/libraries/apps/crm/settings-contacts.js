/* public/libraries/apps/crm/settings-contacts.js
 *
 * One contact automation (docs/architecture/crm.md, "Contact automations"): when something happens to a contact, or on a
 * date of theirs, and only for the contacts it is for, do something. It is a page of the settings kit, but not one of
 * Views' four: the Automations app opens it in place (S.mount(host, { only:'contact_automation', page:<id>|'new' })).
 */
(function(root){
  'use strict';
  const S = root.FirstMateViewsSettings;
  if (!S || S.contactsReady) return;
  S.contactsReady = true;
  const K = root.FirstMateSettingsKit, C = K.conditions, { esc, clean, object, array, fa, row, group, toggle, seg, input, fold, part, button, menu } = K;
  const { L, term, small, lead, api } = S.x;
  const TRIGGERS = () => ({ created:['fa-user-plus', L('ct_created', 'A contact is created')], tagged:['fa-tag', L('ct_tagged', 'A tag is added')], updated:['fa-user-pen', L('ct_updated', 'A contact is changed')], merged:['fa-code-merge', L('ct_merged', 'Two contacts are merged')], date:['fa-cake-candles', L('ct_date', 'A date on the contact')] });
  const ACTIONS = () => ({ text:['fa-message', L('ca_text', 'Text the contact')], email:['fa-envelope', L('ca_email', 'Email the contact')], todo:['fa-square-check', L('ca_todo', 'Create a to-do')], lead:['fa-inbox', L('ca_lead', 'Start a {lead}', { lead:lead() })], field:['fa-table-columns', L('ca_field', 'Set a contact field')] });
  const BLANK = { text:{ text:'' }, email:{ subject:'', text:'' }, todo:{ title:'', message:'', role_ids:[], user_ids:[], due_minutes:0 }, lead:{ summary:'', source_kind:'', role:'' }, field:{ field:'', value:'' } };
  const pick = (what, icon, words, attrs = '') => `<button type="button" class="fmst-pick" data-act="${what}" aria-haspopup="listbox" ${attrs}>${icon ? fa(icon) : ''}<span>${esc(words)}</span>${fa('fa-chevron-down')}</button>`;

  const changed = (ctx) => [['', L('any_field', 'Any field')], ['emails', L('email', 'Email')], ['phones', L('phone', 'Phone')], ['addresses', L('address', 'Address')], ['tags', L('tags', 'Tags')], ['name', L('name', 'Name')], ['company', L('company', 'Company')], ['birthday', L('birthday', 'Birthday')], ...array(ctx.data.contact.fields).filter((one) => one.key.startsWith('contact.cf.')).map((one) => [one.key.slice('contact.'.length), one.label])];
  /** Choice fields: setting one moves the contact on a board grouped by it (docs/architecture/crm-overview.md). */
  const choiceFields = (ctx) => array(ctx.data.contact.fields).filter((one) => one.key.startsWith('contact.cf.') && one.type === 'select').map((one) => ({ ...one, key:one.key.slice('contact.'.length) }));
  const dateName = (ctx, key) => array(ctx.data.contact.date_fields).find((one) => one.key === key)?.label || '';
  /** What it does, in words: its name until somebody gives it one. */
  function words(ctx, rule){
    const on = object(rule.trigger), when = on.kind === 'tagged' && on.tag ? L('ct_tagged_as', 'Tagged {tag}', { tag:on.tag }) : on.kind === 'date' ? dateName(ctx, on.date_field) || TRIGGERS().date[1] : TRIGGERS()[on.kind]?.[1] || '', what = array(rule.actions).map((one) => small(ACTIONS()[one.kind]?.[1] || ''))[0];
    return [when, what].filter(Boolean).join(': ');
  }
  /** What is still missing, said beside "not saved yet". */
  function missing(rule){
    const on = object(rule.trigger), list = array(rule.actions);
    if (on.kind === 'date' && !on.date_field) return L('ct_choose_date', 'Choose the date');
    if (!list.length) return L('ct_choose_action', 'Choose what happens');
    for (const one of list) {
      if (['text', 'email'].includes(one.kind) && !clean(one.text)) return L('ct_write_message', 'Write the message');
      if (one.kind === 'email' && !clean(one.subject)) return L('ct_write_subject', 'Give the email a subject');
      if (one.kind === 'todo' && !clean(one.title)) return L('ct_write_todo', 'Say what needs doing');
      if (one.kind === 'field' && !clean(one.field)) return L('ct_choose_field', 'Choose the field');
    }
    return '';
  }
  const fresh = () => ({ id:'', title:'', description:'', enabled:true, trigger:{ kind:'created', tag:'', field:'', date_field:'', offset_days:0, yearly:true, time:'09:00' }, conditions:{}, actions:[] });
  function ruleDoc(ctx, page){
    return ctx.doc(`contact:${page}`, () => {
      const found = page === 'new' ? null : ctx.data.contact.contact_rules.rules.find((one) => one.id === page);
      const value = { ...fresh(), ...(found || {}) };
      value.named = value.title === words(ctx, value) ? '' : value.title;
      return {
        value, valid:missing,
        // Days are shown as a number and whether it is before or after the date.
        view:(rule) => ({ ...rule, days:Math.abs(rule.trigger.offset_days || 0), side:rule.side || (rule.trigger.offset_days < 0 ? 'before' : 'after') }),
        before(draft, path){ if (path === 'days' || path === 'side') { draft.side ||= draft.trigger.offset_days < 0 ? 'before' : 'after'; draft.days ??= Math.abs(draft.trigger.offset_days || 0); } },
        write:async (now) => {
          // Removed while a last change was still waiting to be saved.
          if (ctx.data.removed) return now;
          const { named, side, days, ...rule } = now;
          if (side) rule.trigger = { ...rule.trigger, offset_days:(side === 'before' ? -1 : 1) * Math.min(365, Math.max(0, Math.round(Number(days) || 0))) };
          const saved = (await api().saveContactRule(ctx.org, { ...rule, id:rule.id || undefined, title:(clean(named) || words(ctx, rule)).slice(0, 160) })).rule;
          ctx.options.onSaved?.(saved);
          ctx.host.querySelector('[data-remove]')?.removeAttribute('hidden');
          return { ...now, id:saved.id, trigger:saved.trigger };
        }
      };
    });
  }
  function actionHtml(ctx, one, at){
    const [icon, name] = ACTIONS()[one.kind] || ['fa-bolt', one.kind], path = `actions.${at}`;
    const fields = choiceFields(ctx), field = fields.find((had) => had.key === one.field);
    const body = one.kind === 'text' || one.kind === 'email' ? `<div class="fmst-block"><div data-write="${at}"></div></div>`
      : one.kind === 'todo' ? `<div class="fmst-block"><div data-write="${at}"></div></div><div class="fmst-block">${part('people', `${path}.user_ids`, { roles:true, rolePath:`${path}.role_ids`, add:L('set_add_person', 'Add person'), everyone:L('set_nobody', 'Nobody') })}</div>${row({ label:L('ca_due', 'Due'), control:pick('due', '', dueWords(one.due_minutes), `data-at="${at}"`) })}`
      : one.kind === 'lead' ? `<div class="fmst-block">${input(`${path}.summary`, { label:L('ca_lead_for', 'What it is for'), placeholder:L('ca_lead_example', 'Yearly service'), width:'100%', attrs:'maxlength="2000"' })}</div>`
      : fields.length ? `${row({ label:L('field', 'Field'), control:pick('field', '', field?.label || L('choose', 'Choose'), `data-at="${at}"`) })}${field ? row({ label:L('value', 'Value'), control:pick('value', '', array(field.options).find((had) => had.value === one.value)?.label || L('clear_field', 'Clear it'), `data-at="${at}"`) }) : ''}` : `<div class="fmst-block fmst-note">${esc(L('no_choice_fields', 'Contacts have no choice field yet.'))}</div>`;
    return `<div class="vws-action fmst-card">${row({ icon, label:name, control:`<button type="button" class="fmst-x" data-act="action-off" data-at="${at}" aria-label="${esc(L('remove', 'Remove'))}">${fa('fa-xmark')}</button>` })}${body}</div>`;
  }
  const DUE = [0, 60, 240, 1440, 2880, 4320, 10080];
  const dueWords = (minutes) => !minutes ? L('ca_due_none', 'No due time') : minutes % 1440 === 0 ? (minutes === 1440 ? L('ca_due_day', 'After a day') : L('ca_due_days', 'After {n} days', { n:minutes / 1440 })) : minutes % 60 === 0 ? (minutes === 60 ? L('ca_due_hour', 'After an hour') : L('ca_due_hours', 'After {n} hours', { n:minutes / 60 })) : L('ca_due_minutes', 'After {n} minutes', { n:minutes });
  function whenHtml(ctx, which){
    const on = which.get('trigger'), [icon, name] = TRIGGERS()[on.kind];
    return `${row({ icon, label:L('ct_when', 'What happens'), control:pick('trigger', '', name) })}
      ${on.kind === 'tagged' ? row({ label:L('tag', 'Tag'), control:pick('tag', '', on.tag || L('any_tag', 'Any tag')) }) : ''}
      ${on.kind === 'updated' ? row({ label:L('field', 'Field'), control:pick('changed', '', changed(ctx).find(([id]) => id === on.field)?.[1] || on.field) }) : ''}
      ${on.kind === 'date' ? `${row({ label:L('date', 'Date'), control:pick('date', '', dateName(ctx, on.date_field) || L('choose', 'Choose')) })}
        ${row({ label:L('ct_days', 'Days'), control:`${input('days', { type:'number', label:L('ct_days', 'Days'), width:'76px', attrs:'min="0" max="365" step="1"' })}${seg('side', [['before', L('ct_before', 'Before')], ['after', L('ct_after', 'After')]], L('before_after', 'Before or after'))}` })}
        ${row({ label:L('ct_time', 'At'), control:input('trigger.time', { type:'time', label:L('ct_time', 'At'), width:'118px' }) })}${toggle('trigger.yearly', L('ct_yearly', 'Every year'))}` : ''}`;
  }
  /** What a message to a contact can be filled in with (work/engine.ts, `contact`). */
  const VALUES = () => [{ key:'contact.first_name', as:'first_name' }, { key:'contact.name', as:'name' }, { key:'contact.email', label:L('email', 'Email') }, { key:'contact.phone', label:L('phone', 'Phone') }, { key:'contact.company', label:L('company', 'Company') }, { key:'contact.address', label:L('address', 'Address') }];

  S.define({
    id:'contact_automation', alone:true, icon:'fa-address-book', title:() => L('contact_rule', 'Contact automation'), allowed:(ctx) => ctx.manage(),
    load:(ctx) => Promise.all([ctx.loadPeople(), ctx.read('contact-rules', async () => { ctx.data.contact = await api().contactRules(ctx.org); return true; })]),
    draw(ctx, page){
      const which = ruleDoc(ctx, page || 'new'), rule = which.get(), known = !!rule.id;
      if (page && page !== 'new' && !known) return { title:L('contact_rule', 'Contact automation'), html:K.empty('fa-address-book', L('ct_gone', 'This automation is gone')) };
      ctx.data.page = page || 'new';
      return {
        title:clean(rule.named) || words(ctx, rule),
        html:`<div data-doc="contact:${esc(page || 'new')}">${group(L('set_when', 'When'), `<div data-when-part>${whenHtml(ctx, which)}</div>`)}
          ${group(L('only_if', 'Only if'), '<div class="fmst-block"><div data-conditions></div></div>')}
          <section class="fmst-group"><header><h3>${esc(L('set_then', 'Then'))}</h3></header><div data-actions></div>${button(L('add_action', 'Add an action'), 'data-act="action-add" aria-haspopup="listbox"', { icon:'fa-plus' })}</section>
          ${group('', `${toggle('enabled', L('set_on', 'On'))}${row({ label:L('name', 'Name'), control:input('named', { label:L('name', 'Name'), placeholder:words(ctx, rule), width:'min(320px,100%)', attrs:'maxlength="160"' }) })}${row({ label:L('set_what_for', 'What it is for'), control:input('description', { label:L('set_what_for', 'What it is for'), width:'min(320px,100%)', attrs:'maxlength="4000"' }) })}`)}
          <div class="fmst-foot" data-remove ${known ? '' : 'hidden'}>${button(L('remove', 'Remove'), 'data-act="rule-off"', { icon:'fa-trash', tone:'danger' })}</div></div>`,
        ready(view){
          C.edit(view.querySelector('[data-conditions]'), { fields:array(ctx.data.contact.fields).map((one) => ({ ...one, group:'' })), value:rule.conditions, onChange(value){ which.set('conditions', value.rules.length ? value : {}); } });
          const host = view.querySelector('[data-actions]'), when = view.querySelector('[data-when-part]');
          let messages = [];
          const titled = () => { const now = which.get(), name = view.closest('.fmst')?.querySelector('[data-title]'), field = view.querySelector('[data-path=named]'); if (name) name.textContent = clean(now.named) || words(ctx, now); if (field) field.placeholder = words(ctx, now); };
          ctx.redrawWhen = () => { when.innerHTML = whenHtml(ctx, which); ctx.wire(when); titled(); };
          ctx.redrawActions = () => { for (const one of messages.splice(0)) one.destroy?.(); host.innerHTML = array(which.get('actions')).map((one, at) => actionHtml(ctx, one, at)).join(''); ctx.wire(host); titled(); void write(); };
          which.changed = (path) => { if (path === 'named') titled(); };
          async function write(){
            const places = [...host.querySelectorAll('[data-write]')];
            if (!places.length) return;
            const library = root.FirstMateMessageEditor || await root.FirstMateEmbeddableApps.need('FirstMateMessageEditor');
            for (const place of places) {
              if (!place.isConnected) continue;
              const at = place.dataset.write, one = which.get(`actions.${at}`), mail = one.kind === 'email', todo = one.kind === 'todo';
              messages.push(library.mount(place, { channels:[mail ? 'email' : todo ? 'line' : 'sms'], ...(todo ? { compact:false, max:300 } : {}), value:mail ? { subject:one.subject, body:one.text } : todo ? { title:one.title } : { body:one.text }, variables:VALUES(), label:todo ? L('ca_todo_title', 'What needs doing') : ACTIONS()[one.kind][1], key:`contact_automation.${which.get('id') || 'new'}.${at}`, placeholder:{ body:L('ct_write_message', 'Write the message'), title:L('ca_todo_example', 'Call them') },
                onChange:(value) => { if (todo) return which.set(`actions.${at}.title`, value.title, { soon:true }); if (mail) which.set(`actions.${at}.subject`, value.subject, { soon:true }); which.set(`actions.${at}.text`, value.body, { soon:true }); } }));
            }
          }
          ctx.redrawActions();
        }
      };
    },
    act(ctx, name, hit){
      const which = ruleDoc(ctx, ctx.data.page), at = Number(hit.dataset.at), about = ctx.data.contact;
      if (name === 'trigger') return menu(hit, Object.entries(TRIGGERS()).map(([id, [icon, label]]) => ({ id, icon, label, on:which.get('trigger.kind') === id })), (item) => { which.set('trigger', { ...which.get('trigger'), kind:item.id, date_field:which.get('trigger.date_field') || (item.id === 'date' ? about.date_fields[0]?.key || '' : '') }); ctx.redrawWhen(); });
      if (name === 'tag') return menu(hit, [{ id:'', label:L('any_tag', 'Any tag'), on:!which.get('trigger.tag') }, ...array(about.tags).map((one) => ({ id:one.value, label:one.label, icon:'fa-tag', on:which.get('trigger.tag') === one.value }))], (item) => { which.set('trigger.tag', item.id); ctx.redrawWhen(); }, { label:L('tag', 'Tag'), search:true, make:(typed) => ({ id:typed, label:typed }) });
      if (name === 'changed') return menu(hit, changed(ctx).map(([id, label]) => ({ id, label, on:which.get('trigger.field') === id })), (item) => { which.set('trigger.field', item.id); ctx.redrawWhen(); }, { label:L('field', 'Field') });
      if (name === 'date') return menu(hit, array(about.date_fields).map((one) => ({ id:one.key, label:one.label, on:which.get('trigger.date_field') === one.key })), (item) => { which.set('trigger.date_field', item.id); ctx.redrawWhen(); }, { label:L('date', 'Date') });
      if (name === 'action-add') return menu(hit, Object.entries(ACTIONS()).map(([id, [icon, label]]) => ({ id, icon, label })), (item) => { which.set('actions', [...array(which.get('actions')), { kind:item.id, ...BLANK[item.id] }]); ctx.redrawActions(); setTimeout(() => ctx.host.querySelector('.vws-action:last-child')?.scrollIntoView({ block:'nearest' }), 0); });
      if (name === 'action-off') { which.set('actions', array(which.get('actions')).filter((_one, index) => index !== at)); return ctx.redrawActions(); }
      if (name === 'due') return menu(hit, DUE.map((minutes) => ({ id:String(minutes), minutes, label:dueWords(minutes), on:which.get(`actions.${at}.due_minutes`) === minutes })), (item) => { which.set(`actions.${at}.due_minutes`, item.minutes); hit.querySelector('span').textContent = item.label; }, { label:L('ca_due', 'Due') });
      if (name === 'field') return menu(hit, choiceFields(ctx).map((one) => ({ id:one.key, label:one.label, first:array(one.options)[0]?.value || '', on:which.get(`actions.${at}.field`) === one.key })), (item) => { which.set(`actions.${at}`, { kind:'field', field:item.id, value:item.first }); ctx.redrawActions(); }, { label:L('field', 'Field') });
      if (name === 'value') return menu(hit, [{ id:'', label:L('clear_field', 'Clear it') }, ...array(choiceFields(ctx).find((one) => one.key === which.get(`actions.${at}.field`))?.options).map((one) => ({ id:one.value, label:one.label }))].map((one) => ({ ...one, on:which.get(`actions.${at}.value`) === one.id })), (item) => { which.set(`actions.${at}.value`, item.id); hit.querySelector('span').textContent = item.label; }, { label:L('value', 'Value') });
      if (name === 'rule-off') return ctx.confirm(hit, L('ct_remove', 'Remove this automation'), async () => { const id = which.get('id'); ctx.data.removed = true; if (id) await ctx.once(() => api().removeContactRule(ctx.org, id)); ctx.options.onClosed?.({ removed:true }); });
      return undefined;
    }
  });
})(window);

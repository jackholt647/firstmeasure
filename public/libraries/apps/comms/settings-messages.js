/* public/libraries/apps/comms/settings-messages.js
 *
 * Communications' settings, the messages: Inbox (the company's address, who is told), Texts, Website chat, Templates,
 * Call scripts, Call lists and Layout. The frame, saving and the controls are settings.js. A message is always written in
 * the one message editor (libraries/message-editor); nothing here has words of its own: an automatic text is empty, and
 * not sent, until the company writes it (docs/architecture/sms-compliance.md).
 */
(function(root){
  'use strict';
  const S = root.FirstMateCommsSettings;
  if (!S || S.messagesReady) return;
  S.messagesReady = true;
  const { t, esc, clean, object, array, clone, fa, row, group, sw, toggle, seg, input, words, fold, part, button, chip, empty, menu, phoneText, phoneValue, locale } = S.kit;
  const Portal = root.Portal = root.Portal || {};
  const may = (permission) => { try { return Portal.util?.mayUse?.(permission) !== false; } catch (_) { return true; } };
  const manages = () => may('manage_communications|manage_company_settings'), company = () => may('manage_company_settings');
  // A company without the Communications app still registers for texts and has follow-ups: each is a page of its own in Settings.
  const hub = (ctx) => ctx.can('apps.comms'), alone = (ctx, id) => ctx.options?.only === id, email = (ctx) => ctx.can('comms.email'), sms = (ctx) => ctx.can('comms.sms');
  const org = (ctx, path) => `organizations/${encodeURIComponent(ctx.org)}/${path}`;
  const publication = (ctx, action, value = {}) => root.PlatformAPI.publication.invoke(ctx.org, action, { scope:'organization', organizationId:ctx.org }, value).then((result) => object(result?.value ?? result?.result ?? result));
  /** Turns a channel on, as the Communications setup does ('phone' or 'email'), and has every open page know. */
  async function turnOn(ctx, channel){
    const setup = await import('/libraries/guided-experiences/texting-setup.js?v=20261228-gp747');
    const status = await setup.commsAction(ctx.org, 'comms.setup.start', { channel });
    await setup.syncSessions(ctx.org);
    ctx.again('voice'); ctx.fresh('phone', 'channels', 'comms');
    return status;
  }
  const people = (ctx) => ctx.loadPeople();
  const copyButton = (value, label = t('kit_copy', 'Copy')) => `<button type="button" class="fmst-btn" data-copy="${esc(value)}">${fa('fa-copy', 'fa-regular')}<span>${esc(label)}</span></button>`;
  const copies = (view) => view.addEventListener('click', (event) => { const hit = event.target.closest('[data-copy]'); if (!hit) return; void root.navigator.clipboard?.writeText(hit.dataset.copy).then(() => { const icon = hit.querySelector('i'); icon.className = 'fa-solid fa-check'; setTimeout(() => { icon.className = 'fa-regular fa-copy'; }, 1600); }); });
  /** The message editor in a page: places holding data-message="path" of their record. */
  async function editors(ctx, view, { channels = ['sms'], options = () => ({}) } = {}){
    const library = root.FirstMateMessageEditor || await root.FirstMateEmbeddableApps.need('FirstMateMessageEditor');
    const made = [];
    for (const place of view.querySelectorAll('[data-message]')) {
      if (!place.isConnected) continue;
      const which = ctx.docOf(place), path = place.dataset.message;
      made.push(library.mount(place, { channels, value:{ body:clean(which.get(path)) ? which.get(path) : '' }, label:place.dataset.label || '', key:`comms.${place.closest('[data-doc]')?.dataset.doc || ''}.${path}`, placeholder:channels[0] === 'sms' ? { body:t('set_write_text', 'Write your text') } : {}, onChange:(value) => { which.set(path, value.body, { soon:true }); ctx.fill(view); }, ...options(place) }));
    }
    return made;
  }

  // ---- Who is told: everyone, the ones chosen, or no one -------------------------------------------------------------------
  const TELL = () => [['all', t('set_everyone', 'Everyone')], ['some', t('set_chosen', 'Chosen people')], ['none', t('set_no_one', 'No one')]];
  /** Chosen people, and nobody chosen yet: there is nothing to save. */
  const chosen = (value) => value.tell === 'some' && !array(value.tell_users).length && !array(value.tell_roles).length ? t('set_choose_who', 'Choose who') : '';
  const teller = (label, options = TELL()) => `<div class="fmst-block">${seg('tell', options, label)}</div>${fold('tell=some', `<div class="fmst-block">${part('people', 'tell_users', { roles:true, rolePath:'tell_roles', add:t('set_add_people', 'Add') })}</div>`)}`;

  // ---- Inbox --------------------------------------------------------------------------------------------------------------------
  function inboxDoc(ctx){
    return ctx.doc('comms:settings', () => ({
      value:clone(ctx.data.comms),
      view:(value) => { const to = object(value.notifications), some = array(to.target_role_ids).length + array(to.target_user_ids).length; return { ...value, tell:value.tell || (to.enabled === false ? 'none' : some ? 'some' : 'all'), tell_users:value.tell_users || array(to.target_user_ids), tell_roles:value.tell_roles || array(to.target_role_ids), forward_to:value.forward_to ?? clean(object(value.email_forwarding).fallback_email) }; },
      valid:chosen,
      write:async (value) => { const sent = settle(value); const saved = object((await root.CommsAPI.settings.save(ctx.org, sent)).settings); ctx.data.comms = saved; return null; }
    }));
  }
  /** What the page shows, as it is stored. */
  function settle(value){
    const { tell, tell_users, tell_roles, forward_to, ...body } = value, to = { ...object(body.notifications) };
    if (tell_users) to.target_user_ids = tell_users;
    if (tell_roles) to.target_role_ids = tell_roles;
    if (tell) to.enabled = tell !== 'none';
    if (tell === 'all') { to.target_user_ids = []; to.target_role_ids = []; }
    body.notifications = to;
    if (forward_to !== undefined) body.email_forwarding = { ...object(body.email_forwarding), fallback_email:clean(forward_to) };
    // It is on once there is somewhere to send it.
    if (!clean(object(body.email_forwarding).fallback_email)) body.email_forwarding = { ...object(body.email_forwarding), enabled:false };
    return body;
  }
  S.define({
    id:'inbox', icon:'fa-inbox', title:() => t('kit_inbox', 'Inbox'), find:'email address notifications forwarding', allowed:(ctx) => hub(ctx) && company(),
    async load(ctx){
      const [comms, status] = await Promise.all([ctx.read('comms', () => root.CommsAPI.settings.load(ctx.org)), ctx.read('channels', () => publication(ctx, 'comms.setup.status').catch(() => ({}))), people(ctx)]);
      ctx.data.comms ||= object(comms.settings);
      ctx.data.channels = status;
    },
    draw(ctx){
      const mail = object(object(ctx.data.channels).email), address = clean(mail.address), domain = object(mail.domain);
      inboxDoc(ctx);
      const own = !domain.name ? { note:'', act:t('set_use_domain', 'Use it') } : domain.state === 'ready' ? null : { note:t('set_domain_left', '{domain} is not finished', { domain:domain.name }), act:t('set_finish', 'Finish') };
      return { html:`<div data-doc="comms:settings">
        ${email(ctx) ? group(t('set_email_address', 'Email address'), `${row({ icon:'fa-envelope', label:address || t('set_no_address', 'No address yet'), control:address ? copyButton(address) : button(t('set_get_address', 'Get one'), 'data-act="address"', { tone:'primary' }) })}${own ? row({ icon:'fa-globe', label:own.note || t('set_own_domain', 'Your own domain'), control:button(own.act, 'data-act="domain"') }) : ''}`) : group(t('set_email_address', 'Email address'), row({ icon:'fa-envelope', label:t('set_email_off', 'Email customers from here'), control:button(t('set_turn_on', 'Turn on'), 'data-act="address"', { tone:'primary' }) }))}
        ${group(t('set_who_told', 'When a customer writes, tell'), teller(t('set_who_told', 'When a customer writes, tell')))}
        ${email(ctx) ? group(t('set_from_new', 'Email from someone new'), `${toggle('email_forwarding.enabled', t('set_forward', 'Also send it to an address'), { icon:'fa-share' })}${fold('email_forwarding.enabled', `<div class="fmst-block">${input('forward_to', { type:'email', label:t('set_forward', 'Also send it to an address'), placeholder:'office@example.com', width:'min(340px,100%)' })}</div>`)}`) : ''}</div>`, ready:(view) => { copies(view); } };
    },
    changed(ctx, which, path, view){ if (path === 'email_forwarding.enabled' && which.get(path) && !which.get('forward_to')) requestAnimationFrame(() => view.querySelector('[data-path=forward_to]')?.focus({ preventScroll:true })); },
    async act(ctx, act, hit){
      hit.disabled = true;
      if (act === 'address') { try { ctx.say('saving'); await turnOn(ctx, 'email'); ctx.say('saved'); ctx.refresh(); } catch (error) { ctx.say('failed', error.message); if (hit.isConnected) hit.disabled = false; } return; }
      try { const domain = object(object(object(ctx.data.channels).email).domain); const library = await domains(); await library.openForEmail({ orgId:ctx.org, path:'existing', domain:clean(domain.name) }); ctx.fresh('channels'); ctx.refresh(); }
      catch (error) { ctx.say('failed', error.message); }
      if (hit.isConnected) hit.disabled = false;
    }
  });
  // ---- One project: who is told about it, when that is not what the company does --------------------------------------------
  S.define({
    id:'project', alone:true, icon:'fa-inbox', title:() => t('set_this_project', 'This project'), allowed:(ctx) => !!ctx.project,
    async load(ctx){
      const [own, overview] = await Promise.all([ctx.read('project', () => root.CommsAPI.settings.loadProject(ctx.org, ctx.project)), ctx.read('overview', () => root.CommsAPI.overview(ctx.org, ctx.project).catch(() => ({}))), people(ctx)]);
      ctx.data.project ||= object(own.overrides);
      ctx.data.address = clean(overview?.org_inbox_address || object(overview?.overview).org_inbox_address);
    },
    draw(ctx){
      ctx.doc('project:settings', () => ({
        value:clone(ctx.data.project),
        view:(value) => { const to = object(value.notifications), some = array(to.target_role_ids).length + array(to.target_user_ids).length; return { ...value, tell:value.tell || (to.inherit !== false ? 'company' : to.enabled === false ? 'none' : some ? 'some' : 'all'), tell_users:value.tell_users || array(to.target_user_ids), tell_roles:value.tell_roles || array(to.target_role_ids) }; },
        valid:chosen,
        write:async (value) => {
          const { tell, tell_users, tell_roles, ...body } = value, to = { ...object(body.notifications) };
          if (tell_users) to.target_user_ids = tell_users;
          if (tell_roles) to.target_role_ids = tell_roles;
          if (tell) { to.inherit = tell === 'company'; to.enabled = tell !== 'none'; }
          if (tell === 'all') { to.target_user_ids = []; to.target_role_ids = []; }
          await root.CommsAPI.settings.saveProject(ctx.org, ctx.project, { ...body, notifications:to });
          return null;
        }
      }));
      const label = t('set_who_told', 'When a customer writes, tell'), address = email(ctx) ? ctx.data.address : '';
      return { html:`<div data-doc="project:settings">${group(label, teller(label, [['company', t('set_as_company', 'Same as company')], ...TELL()]))}
        ${address ? group(t('set_email_address', 'Email address'), row({ icon:'fa-envelope', label:address, control:copyButton(address) })) : ''}</div>`, ready:(view) => { copies(view); } };
    }
  });
  async function domains(){
    if (!root.FirstMateDomainsSettings) await root.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/domains-api/domains-api.js', '/libraries/apps/settings/domains.js']);
    if (!root.FirstMateDomainsSettings?.openForEmail) throw new Error(t('set_not_loaded', 'This could not be loaded.'));
    return root.FirstMateDomainsSettings;
  }

  // ---- Texts --------------------------------------------------------------------------------------------------------------------
  const REPLIES = () => [['auto_reply_open', t('set_reply_open', 'When someone texts and we are open'), 'fa-message'], ['auto_reply_closed', t('set_reply_closed', 'When someone texts and we are closed'), 'fa-moon'], ['missed_call_reply', t('set_reply_missed', 'After a missed call'), 'fa-phone-slash']];
  function textsDoc(ctx){
    return ctx.doc('phone:messaging', () => ({
      value:clone(object(ctx.data.phone.messaging)),
      view:(value) => ({ ...value, on:Object.fromEntries(REPLIES().map(([path]) => [path, object(value.on)[path] ?? !!clean(value[path])])) }),
      // Hours are the customer's own clock, and the company's where nobody knows it.
      before:(draft, path) => { if (path === 'enabled' && !draft.enabled) { draft.timezone_mode = 'contact'; draft.unknown_timezone = 'fallback'; } if (path === 'schedule') draft.schedule = {}; },
      read:async () => { ctx.fresh('phone'); return clone(object((await S.phone(ctx)).messaging)); },
      write:async (value) => { const { on, revision, id, kind, created_at, updated_at, organization_id, branch_id, owner_id, ...policy } = value; for (const [path] of REPLIES()) if (object(on)[path] === false) policy[path] = ''; const saved = (await ctx.phone('/messaging', { revision:Number(revision) || 0, policy }, 'PUT')).policy; ctx.data.phone.messaging = saved; return { revision:saved.revision }; }
    }));
  }
  const registration = (ctx) => clean(ctx.data.voice?.registration) || 'none';
  S.define({
    id:'texts', icon:'fa-message', title:() => t('set_texts', 'Texts'), find:'sms texting 10dlc registration carrier opt out stop auto reply quiet hours', allowed:(ctx) => (hub(ctx) || alone(ctx, 'texts')) && (sms(ctx) ? manages() : company()),
    async load(ctx){
      if (hub(ctx)) await S.phone(ctx);
      else ctx.data.voice = { registration:(await ctx.read('voice', () => ctx.v1(`messaging/${org(ctx, 'sms/setup')}`).catch(() => ({})))).registration };
      ctx.data.stopped = array((await ctx.read('stopped', () => ctx.v1(`messaging/${org(ctx, 'sms/consents?status=opted_out&limit=500')}`).catch(() => ({})))).consents);
    },
    draw(ctx){
      const state = registration(ctx), at = { approved:['fa-circle-check', t('set_reg_ok', 'Approved by the carriers'), chip(t('set_reg_ready', 'Ready'), 'ok'), t('set_reg_view', 'View')], submitted:['fa-clock', t('set_reg_wait', 'The carriers are reviewing it'), chip(t('set_reg_pending', 'In review'), 'warn'), t('set_reg_view', 'View')], attention:['fa-triangle-exclamation', t('set_reg_fix', 'The carriers need a change'), chip(t('set_reg_act', 'Needs you'), 'bad'), t('set_reg_open', 'Fix it')] }[state] || ['fa-file-signature', t('set_reg_none', 'Register to text customers'), '', state === 'draft' ? t('set_reg_go_on', 'Continue') : t('set_reg_start', 'Register')];
      const registered = group(t('set_registration', 'Registration'), `<div data-registration>${row({ icon:at[0], label:at[1], control:`${at[2]}${company() ? button(at[3], 'data-act="register"', { tone:['none', 'draft', 'attention', ''].includes(state) ? 'primary' : '' }) : ''}` })}</div>`);
      // Nothing can be texted before the company registers, so there is nothing else to set yet.
      if (!sms(ctx) || !hub(ctx)) return registered;
      textsDoc(ctx).shown = () => S.officeHours(ctx);
      const stopped = ctx.data.stopped;
      return { html:`<div data-doc="phone:messaging">
        ${registered}
        ${group(t('set_auto_replies', 'Automatic replies'), REPLIES().filter(([path]) => path !== 'missed_call_reply' || ctx.can('comms.voice')).map(([path, label, icon]) => `${toggle(`on.${path}`, label, { icon })}${fold(`on.${path}`, `<div class="fmst-block"><div class="fmst-message" data-message="${path}" data-label="${esc(label)}"></div>${fold(`!${path}`, `<p class="fmst-note">${esc(t('set_reply_empty', 'Nothing is sent until you write it.'))}</p>`).replace('fmst-fold', 'fmst-fold bare')}</div>`)}`).join(''))}
        ${group(t('set_send_hours', 'When automatic texts may go out'), `${toggle('enabled', t('set_send_only', 'Only at certain hours'), { icon:'fa-clock', note:t('set_send_note', 'Texts a person sends always go out.') })}${fold('enabled', `<div class="fmst-block">${part('hours', 'schedule', { holidays:false })}</div>${toggle('cancel_on_reply', t('set_cancel_on_reply', 'Drop a waiting text once the customer replies'))}`)}`)}</div>
        ${group(t('set_opted_out', 'Do not text'), `<div data-stopped>${stoppedHtml(stopped, resubscribes(ctx))}</div><div class="fmst-block fmst-inline">${`<span class="fmst-input" style="width:200px"><input type="tel" data-stop-number placeholder="(555) 555-0123" aria-label="${esc(t('set_opt_number', 'Phone number'))}"></span>`}${button(t('set_add', 'Add'), 'data-act="stop"', { icon:'fa-plus' })}</div>`, { tools:stopped.length ? chip(new Intl.NumberFormat(locale()).format(stopped.length)) : '' })}`,
      ready(view){
        view.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.dataset.stopNumber !== undefined) { event.preventDefault(); view.querySelector('[data-act=stop]').click(); } });
        view.querySelector('[data-more-stopped]')?.addEventListener('click', (event) => { event.currentTarget.remove(); view.querySelectorAll('[data-stopped] [hidden]').forEach((one) => { one.hidden = false; }); });
        let made = [], gone = false;
        void editors(ctx, view).then((all) => { made = all; if (gone) made.forEach((one) => one.destroy()); });
        return () => { gone = true; made.forEach((one) => one.destroy()); };
      } };
    },
    changed(ctx, which, path, view){ if (path.startsWith('on.') && which.get(path) && !which.get(path.slice(3))) { const place = view.querySelector(`[data-message="${path.slice(3)}"] [contenteditable]`); requestAnimationFrame(() => place?.focus({ preventScroll:true })); } },
    async act(ctx, act, hit, view){
      if (act === 'register') {
        hit.disabled = true;
        try { if (!sms(ctx) && hub(ctx)) await turnOn(ctx, 'phone');
          const library = root.FirstMateSmsRegistration;
          // A company without a plan for texts takes one first, in this row's place.
          await library.register({ orgId:ctx.org, planHost:view.querySelector('[data-registration]'), onReady:() => ctx.refresh() });
          if (view.querySelector('[data-registration].is-plan')) return;
          ctx.again('voice'); ctx.fresh('phone'); ctx.refresh(); } catch (error) { ctx.say('failed', error.message); }
        if (hit.isConnected) hit.disabled = false;
      }
      if (act === 'stop') {
        const field = view.querySelector('[data-stop-number]'), number = phoneValue(field.value);
        if (!number) { ctx.say('wait', t('set_number_wrong', 'Enter the whole phone number.')); field.focus(); return; }
        ctx.say('saving'); hit.disabled = true;
        try {
          await ctx.v1(`messaging/${org(ctx, 'sms/consents')}`, { phone_number:number, status:'opted_out', source:'manual_admin', consent_id:`staff_${Date.now()}_${number.slice(-4)}`, disclosure_version:'staff-opt-out', purposes:['customer_care'], evidence:{ added_in:'communications_settings' } });
          ctx.data.stopped = [{ phone_number:number, source:'manual_admin', opted_out_at:new Date().toISOString() }, ...ctx.data.stopped.filter((one) => one.phone_number !== number)];
          ctx.fresh('stopped'); field.value = ''; view.querySelector('[data-stopped]').innerHTML = stoppedHtml(ctx.data.stopped, resubscribes(ctx)); ctx.say('saved');
        } catch (error) { ctx.say('failed', error.message); }
        hit.disabled = false;
      }
      if (act === 'resubscribe' && await root.FirstMateSmsResubscribe.open({ orgId:ctx.org, numbers:[hit.dataset.number] })) { ctx.fresh('stopped'); ctx.say('saved'); ctx.refresh(); }
    }
  });
  /** Whether a person here may put back someone who opted out (resubscribe.js); the server checks the same switch. */
  const resubscribes = (ctx) => ctx.can('comms.sms_resubscribe') && may('send_communications|manage_company_settings') && !!root.FirstMateSmsResubscribe;
  function stoppedHtml(list, back){
    const day = (value) => value ? new Date(value).toLocaleDateString(locale(), { month:'short', day:'numeric', year:'numeric' }) : '';
    if (!list.length) return `<p class="fmst-note fmst-block">${esc(t('set_opt_none', 'Nobody has opted out.'))}</p>`;
    return list.map((one, index) => row({ icon:'fa-ban', label:phoneText(one.phone_number), note:`${one.source === 'inbound_stop' ? t('set_opt_replied', 'Replied {word}', { word:clean(object(one.evidence).keyword) || 'STOP' }) : one.source === 'telnyx_provider_block' ? t('resub_carrier', 'Blocked by the carrier') : t('set_opt_added', 'Added by your team')}  ·  ${day(one.opted_out_at || one.updated_at)}`, control:back ? button(t('resub_go', 'Resubscribe'), `data-act="resubscribe" data-number="${esc(one.phone_number)}"`) : '', attrs:index > 4 ? 'hidden' : '' })).join('') + (list.length > 5 ? `<div class="fmst-block">${button(t('set_show_all', 'Show all {count}', { count:list.length }), 'data-more-stopped', { tone:'quiet' })}</div>` : '');
  }

  // ---- Website chat --------------------------------------------------------------------------------------------------------------
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const chatPath = (ctx, more = '') => `chat/${org(ctx, `branch/${encodeURIComponent(ctx.branch)}/chat/settings${more}`)}`;
  function chatDoc(ctx){
    return ctx.doc('chat:settings', () => ({
      value:clone(ctx.data.chat.settings),
      view(value){
        const live = object(value.live_hours), route = object(object(value.notifications).route), ai = object(value.ai);
        return { ...value,
          hours:value.hours || { timezone:live.timezone, holidays:[], business_hours:DAYS.flatMap((key, day) => array(object(live.days)[key]).map((one) => ({ day, open:one.start, close:one.end }))) },
          tell:value.tell || (route.kind === 'roles' || route.kind === 'users' ? 'some' : 'all'), tell_users:value.tell_users || array(route.user_ids), tell_roles:value.tell_roles || array(route.role_ids),
          answers:value.answers || (ai.enabled !== true || !value.mode || value.mode === 'human' ? 'never' : value.mode === 'ai_when_offline' ? 'offline' : 'always') };
      },
      before:(draft, path) => { if (path === 'hours') delete draft.hours; },
      write:async (value) => { const { hours, tell, tell_users, tell_roles, answers, ...body } = value;
        if (hours) body.live_hours = { ...object(body.live_hours), timezone:hours.timezone, days:Object.fromEntries(DAYS.map((key, day) => [key, array(hours.business_hours).filter((one) => one.day === day).map((one) => ({ start:one.open, end:one.close }))])) };
        if (tell || tell_users || tell_roles) { const old = object(object(body.notifications).route), users = tell_users || array(old.user_ids), roles = tell_roles || array(old.role_ids), some = (tell || 'some') === 'some' && users.length + roles.length; const route = some ? { kind:roles.length ? 'roles' : 'users', role_ids:roles, user_ids:users } : { kind:'all' }; body.notifications = { ...object(body.notifications), route, escalation_route:{ kind:'all' } }; }
        if (answers) { body.ai = { ...object(body.ai), enabled:answers !== 'never' }; body.mode = answers === 'never' ? 'human' : answers === 'offline' ? 'ai_when_offline' : 'ai_first_then_human'; }
        const saved = await ctx.v1(chatPath(ctx), { data:body }, 'PUT'); ctx.data.chat = { ...ctx.data.chat, settings:object(saved.settings) }; return null; }
    }));
  }
  S.define({
    id:'chat', icon:'fa-comments', title:() => t('set_chat', 'Website chat'), find:'live chat widget embed code', allowed:(ctx) => ctx.can('apps.live_chat') && company(),
    async load(ctx){ const [chat] = await Promise.all([ctx.read('chat', () => ctx.v1(chatPath(ctx))), people(ctx)]); ctx.data.chat ||= chat; },
    draw(ctx){
      const which = chatDoc(ctx), ai = Portal.appFlags?.has?.('live_chat', 'ai_agent') === true;
      const color = (path, label) => `<label class="fmst-color"><input type="color" data-path="${path}" data-as="text"><span>${esc(label)}</span></label>`;
      return { html:`<div data-doc="chat:settings">
        ${group('', `${toggle('enabled', t('set_chat_on', 'Chat with customers'))}${fold('enabled', `${toggle('website.enabled', t('set_chat_site', 'On our website'), { icon:'fa-globe' })}${toggle('portal.enabled', t('set_chat_portal', 'In the customer portal'), { icon:'fa-house-user' })}`)}`)}
        ${fold('enabled', `
          ${fold('website.enabled', group(t('set_chat_add', 'Add it to your website'), `<div class="fmst-block"><code class="fmst-code">${esc(ctx.data.chat.embed_snippet || '')}</code><div class="fmst-inline">${copyButton(ctx.data.chat.embed_snippet || '', t('set_copy_code', 'Copy the code'))}<span class="fmst-note">${esc(t('set_code_where', 'Paste it before </body> on every page.'))}</span></div></div>`)).replace('fmst-fold', 'fmst-fold bare')}
          ${group(t('set_chat_look', 'How it looks'), `<div class="fmst-chat"><div class="fmst-chat-side"><div class="fmst-field"><span class="fmst-label">${esc(t('set_chat_colors', 'Colors'))}</span><span class="fmst-inline wrap">${color('appearance.primary_color', t('set_chat_button', 'Button'))}${color('appearance.background_color', t('set_chat_back', 'Background'))}${color('appearance.text_color', t('set_chat_ink', 'Text'))}</span></div>
              <div class="fmst-field"><span class="fmst-label">${esc(t('set_chat_corner', 'Corner'))}</span>${seg('appearance.position', [['bottom_left', t('set_left', 'Left')], ['bottom_right', t('set_right', 'Right')]], t('set_chat_corner', 'Corner'))}</div>
              <div class="fmst-field"><span class="fmst-label">${esc(t('set_chat_title', 'Title'))}</span>${input('appearance.launcher_label', { label:t('set_chat_title', 'Title'), attrs:'maxlength="60"' })}</div>
              <div class="fmst-field"><span class="fmst-label">${esc(t('set_chat_hello', 'First message'))}</span>${words('copy.greeting', { label:t('set_chat_hello', 'First message'), max:500 })}</div>
              <div class="fmst-field"><span class="fmst-label">${esc(t('set_chat_away', 'When nobody is here'))}</span>${words('copy.offline_message', { label:t('set_chat_away', 'When nobody is here'), max:500 })}</div></div>
            <div class="fmst-chat-show" data-chat-show aria-hidden="true"></div></div>`)}
          ${group(t('set_chat_ask', 'Ask before chatting'), `<div class="fmst-block fmst-ticks">${[['name', t('set_name', 'Name')], ['email', t('set_email', 'Email')], ['phone', t('set_phone', 'Phone')]].map(([key, label]) => `<label class="fmst-tick"><input type="checkbox" data-path="pre_chat.require_${key}" data-as="bool"><span>${esc(label)}</span></label>`).join('')}</div>`)}
          ${group(t('set_chat_hours', 'When we answer'), `<div class="fmst-block">${part('hours', 'hours', { holidays:false })}</div>${toggle('presence.require_agent_presence', t('set_chat_present', 'Only while someone has the inbox open'))}`)}
          ${group(t('set_chat_told', 'When someone starts a chat, tell'), teller(t('set_chat_told', 'When someone starts a chat, tell'), TELL().slice(0, 2)))}
          ${ai ? group(t('set_chat_ai', 'AI answers'), `<div class="fmst-block">${seg('answers', [['never', t('set_never', 'Never')], ['offline', t('set_when_away', 'When nobody is here')], ['always', t('set_always', 'Always')]], t('set_chat_ai', 'AI answers'))}</div>${fold('answers=offline|always', `<div class="fmst-block"><span class="fmst-label">${esc(t('set_ai_know', 'What it may tell customers'))}</span>${words('ai.knowledge', { label:t('set_ai_know', 'What it may tell customers'), placeholder:t('set_ai_know_hint', 'Services, service area, hours, common questions'), max:24000 })}</div><div class="fmst-block"><span class="fmst-label">${esc(t('set_ai_rules', 'Rules'))}</span>${words('ai.instructions', { label:t('set_ai_rules', 'Rules'), placeholder:t('set_ai_rules_hint', 'Always offer a free estimate. Never quote a price.'), max:8000 })}</div>${toggle('ai.tools.create_lead', t('set_ai_lead', 'Make a lead when they leave their details'))}${toggle('ai.disclose', t('set_ai_say', 'Say that it is an AI'))}`)}`) : ''}`).replace('fmst-fold', 'fmst-fold bare')}</div>`,
      ready(view){
        copies(view);
        const show = view.querySelector('[data-chat-show]');
        const draw = () => { const look = object(which.get('appearance')), say = object(which.get('copy')); show.innerHTML = `<div class="fmst-chat-window" style="background:${esc(look.background_color)};color:${esc(look.text_color)}"><b style="background:${esc(look.primary_color)}">${esc(look.launcher_label)}</b><p style="border-color:color-mix(in srgb,${esc(look.text_color)} 18%,transparent)">${esc(say.greeting)}</p></div><span style="background:${esc(look.primary_color)}">${fa('fa-comment')}</span>`; show.dataset.side = look.position === 'bottom_left' ? 'left' : 'right'; };
        draw(); (which.redraws ||= new Set()).add(draw);
        return () => which.redraws.delete(draw);
      } };
    }
  });

  // ---- Templates ------------------------------------------------------------------------------------------------------------------
  const templateIcon = (channel) => channel === 'email' ? 'fa-envelope' : 'fa-message';
  S.define({
    id:'templates', icon:'fa-bookmark', title:() => t('set_templates', 'Templates'), search:() => t('set_find_templates', 'Message templates'), find:'saved canned replies sms email', allowed:(ctx) => hub(ctx) && (sms(ctx) || email(ctx)) && company(),
    async load(ctx){ ctx.data.templates = array((await ctx.read('templates', () => root.CommsAPI.templates.list(ctx.org))).templates); },
    draw(ctx, page){
      if (page) return templatePage(ctx, page);
      const list = [...ctx.data.templates].sort((a, b) => clean(a.name).localeCompare(clean(b.name)));
      const add = button(t('set_new_template', 'New template'), 'data-act="new"', { icon:'fa-plus', tone:'primary' });
      if (!list.length) return empty('fa-bookmark', t('set_no_templates', 'Save a message you send often'), add);
      const flat = (body) => clean(body).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all, key) => key.replaceAll('_', ' ')).replace(/\s+/g, ' ');
      return { html:group('', list.map((one) => row({ tag:'button', icon:templateIcon(one.channel), label:one.name, note:flat(one.body).slice(0, 140), attrs:`data-go="templates|${esc(one.id)}"`, control:one.active === false ? chip(t('set_off', 'Off')) : '', chevron:true })).join('')), tools:add };
    },
    async act(ctx, act, hit){
      if (act === 'new') { const kinds = [...(sms(ctx) ? [{ id:'sms', label:t('set_text', 'Text'), icon:'fa-message' }] : []), ...(email(ctx) ? [{ id:'email', label:t('set_email', 'Email'), icon:'fa-envelope' }] : [])]; if (kinds.length === 1) ctx.go('templates', `new:${kinds[0].id}`); else menu(hit, kinds, (item) => ctx.go('templates', `new:${item.id}`), { label:t('set_new_template', 'New template') }); }
      if (act === 'delete-template') ctx.confirm(hit, t('set_delete_sure', 'Delete it?'), async () => { try { ctx.say('saving'); await root.CommsAPI.templates.remove(ctx.org, hit.dataset.id); ctx.forget(`template:${hit.dataset.id}`); ctx.fresh('templates'); ctx.say('saved'); ctx.go('templates', ''); } catch (error) { ctx.say('failed', error.message); } });
    }
  });
  function templatePage(ctx, page){
    const fresh = page.startsWith('new:'), found = ctx.data.templates.find((one) => clean(one.id) === page);
    if (!fresh && !found) return empty('fa-bookmark', t('set_template_gone', 'This template was deleted.'), button(t('kit_back', 'Back'), 'data-go="templates"'));
    const name = `template:${page}`;
    if (fresh) ctx.forget(name);
    const which = ctx.doc(name, () => ({
      value:fresh ? { name:'', channel:page.slice(4), category:'', subject:'', body:'', active:true } : clone(found),
      valid:(value) => !clean(value.name) ? t('set_name_it', 'Give it a name') : !clean(value.body) ? t('set_write_it', 'Write the message') : '',
      write:async (value) => {
        const body = { name:clean(value.name), channel:value.channel, category:value.category || '', subject:value.subject || '', body:value.body, variables:root.FirstMateMessageTemplates?.extractVariables?.(value.body) || [], active:value.active !== false };
        const saved = object((value.id ? await root.CommsAPI.templates.update(ctx.org, value.id, body) : await root.CommsAPI.templates.create(ctx.org, body)).template);
        ctx.fresh('templates');
        return { id:saved.id };
      }
    }));
    const channel = which.get('channel') === 'email' ? 'email' : 'sms';
    return { title:fresh ? t('set_new_template', 'New template') : which.get('name'), html:`<div data-doc="${esc(name)}">
        ${group('', `<div class="fmst-block"><label class="fmst-label">${esc(t('set_name', 'Name'))}</label>${input('name', { label:t('set_name', 'Name'), placeholder:t('set_template_hint', 'Appointment reminder'), attrs:'maxlength="120" data-needed' })}</div><div class="fmst-block"><div class="fmst-message" data-message="body"></div></div>`)}
        ${fresh ? '' : `${group('', toggle('active', t('set_template_on', 'Your team can use it')))}<div class="fmst-foot">${button(t('set_delete', 'Delete'), `data-act="delete-template" data-id="${esc(page)}"`, { tone:'quiet danger', icon:'fa-trash' })}</div>`}</div>`,
      ready(view){
        let made = [], gone = false;
        void editors(ctx, view, { channels:[channel], options:() => ({ key:fresh ? '' : page, label:which.get('name') || t('set_new_template', 'New template'), value:channel === 'email' ? { subject:which.get('subject') || '', body:which.get('body') || '' } : { body:which.get('body') || '' }, ...root.FirstMateMessageEditor.places.template(),
          onChange:(value) => { if (channel === 'email' && value.subject !== which.get('subject')) which.set('subject', value.subject || '', { soon:true }); if (value.body !== which.get('body')) which.set('body', value.body, { soon:true }); } }) }).then((all) => { made = all; if (gone) made.forEach((one) => one.destroy()); });
        if (fresh) requestAnimationFrame(() => view.querySelector('[data-path=name]')?.focus({ preventScroll:true }));
        return () => { gone = true; made.forEach((one) => one.destroy()); };
      } };
  }

  // ---- Call scripts -----------------------------------------------------------------------------------------------------------------
  S.define({
    id:'scripts', icon:'fa-file-lines', title:() => t('calls_scripts', 'Call scripts'), allowed:hub,
    draw(ctx){
      return { wide:true, html:'<div class="fmst-scripts" data-call-scripts></div>', ready(view){
        const place = view.firstElementChild;
        ctx.data.scripts = place;
        let handle = null, gone = false;
        const start = () => { if (!gone) handle = Portal.CommunicationsWorkspace?.mountScripts?.(place, { onEditing:(open) => { place.classList.toggle('is-editing', !!open); ctx.host.firstElementChild?.toggleAttribute('data-editing', !!open); } }) || null; };
        // The scripts are drawn by the Communications app, which waits until it is opened: in Settings it comes with this page.
        if (Portal.CommunicationsWorkspace) start(); else { place.innerHTML = `<div class="fmst-wait" role="status">${fa('fa-circle-notch fa-spin')}</div>`; void Promise.resolve(root.FirstMateEmbeddableApps?.prepare?.('portal.chat')).then(() => { place.replaceChildren(); start(); }, (error) => ctx.say('failed', error.message)); }
        return () => { gone = true; ctx.host.firstElementChild?.removeAttribute('data-editing'); handle?.destroy?.(); };
      } };
    },
    /** Escape in an open script goes back to the scripts. */
    back(ctx){ const hit = ctx.data.scripts?.classList.contains('is-editing') && ctx.data.scripts.querySelector(':is([data-fmaf-leave],[data-fmaf-back],[data-editor-back])'); if (!hit) return false; hit.click(); return true; }
  });

  // ---- Call lists -------------------------------------------------------------------------------------------------------------------
  const ICONS = ['fa-phone', 'fa-phone-volume', 'fa-clock', 'fa-handshake', 'fa-helmet-safety', 'fa-headset', 'fa-list-check', 'fa-star'];
  const waitWords = (one) => { const unit = { days:'day', weeks:'week', months:'month' }[one.unit] || 'day'; try { return new Intl.NumberFormat(locale(), { style:'unit', unit, unitDisplay:'long' }).format(one.amount); } catch (_) { return `${one.amount} ${unit}`; } };
  const WAITS = [[1, 'days'], [2, 'days'], [3, 'days'], [4, 'days'], [5, 'days'], [1, 'weeks'], [2, 'weeks'], [3, 'weeks'], [1, 'months'], [2, 'months'], [3, 'months'], [6, 'months']].map(([amount, unit]) => ({ amount, unit }));
  /* A row of waits: each opens a menu of other waits, + adds one. options: { chain } draws them one after another. */
  S.part('waits', (host, at) => {
    const same = (a, b) => a.amount === b.amount && a.unit === b.unit;
    const draw = () => { const list = array(at.get()); host.innerHTML = `<span class="fmst-waits${at.options.chain ? ' is-chain' : ''}">${list.map((one, index) => `<button type="button" class="fmst-wait-step" data-wait="${index}">${esc(waitWords(one))}</button>`).join(at.options.chain ? fa('fa-arrow-right') : '')}<button type="button" class="fmst-btn quiet" data-wait="new" aria-label="${esc(t('set_add', 'Add'))}">${fa('fa-plus')}</button></span>`; };
    draw(); at.redraw(draw);
    host.addEventListener('click', (event) => {
      const hit = event.target.closest('[data-wait]');
      if (!hit) return;
      const list = array(at.get()), index = hit.dataset.wait === 'new' ? -1 : Number(hit.dataset.wait), now = list[index];
      const items = WAITS.map((one) => ({ ...one, id:`${one.amount}_${one.unit}`, label:waitWords(one), on:!!now && same(one, now) }));
      if (now && list.length > 1) items.push({ id:'off', label:t('set_remove', 'Remove'), icon:'fa-trash' });
      menu(hit, items, (item) => {
        const taken = new Set(list.filter((_, at_) => at_ !== index).map((one) => one.id)); let id = item.id, more = 2; while (taken.has(id)) id = `${item.id}_${more++}`;
        const next = { id, label:item.label, amount:item.amount, unit:item.unit };
        at.set(item.id === 'off' ? list.filter((_, at_) => at_ !== index) : index < 0 ? [...list, next] : list.map((one, at_) => at_ === index ? { ...one, ...next } : one)); draw();
      }, { search:false });
    });
  });
  /* What a call can end with: its name, and what happens then. The server keeps at least three. */
  const NEXT = () => ({ reschedule:t('set_next_call', 'Call again later'), scheduled:t('set_next_booked', 'Appointment booked'), lost:t('set_next_lost', 'Mark as lost'), none:t('set_next_none', 'Just note it') });
  S.part('outcomes', (host, at, ctx) => {
    const list = () => array(at.get());
    const draw = () => { const next = NEXT(), all = list(); host.innerHTML = all.map((one, index) => `<div class="fmst-outcome"><span class="fmst-input"><input type="text" data-name="${index}" value="${esc(one.label)}" maxlength="120" aria-label="${esc(t('set_name', 'Name'))}"></span><button type="button" class="fmst-pick" data-next="${index}"><span>${esc(next[one.action] || one.action)}</span>${fa('fa-chevron-down')}</button><button type="button" class="fmst-x" data-gone="${index}" ${all.length > 3 ? '' : 'disabled'} aria-label="${esc(t('set_remove_name', 'Remove {name}', { name:one.label }))}">${fa('fa-xmark')}</button></div>`).join('') + (all.length < 20 ? `<button type="button" class="fmst-btn quiet" data-more>${fa('fa-plus')}${esc(t('set_add', 'Add'))}</button>` : ''); };
    draw(); at.redraw(() => { if (!host.contains(root.document.activeElement)) draw(); });
    host.addEventListener('click', (event) => {
      const hit = event.target.closest('button');
      if (!hit) return;
      if (hit.dataset.gone !== undefined) { at.set(list().filter((_, index) => index !== Number(hit.dataset.gone))); draw(); }
      if (hit.dataset.next !== undefined) { const index = Number(hit.dataset.next), now = list()[index]; menu(hit, Object.entries(NEXT()).map(([id, label]) => ({ id, label, on:id === now.action })), (item) => { at.set(list().map((one, at_) => { if (at_ !== index || one.action === item.id) return one; const { stage_id, ...rest } = one; return { ...rest, action:item.id }; })); draw(); }); }
      if (hit.dataset.more !== undefined) { const taken = new Set(list().map((one) => one.id)); let id = `result_${Date.now().toString(36)}`; while (taken.has(id)) id += '_'; at.set([...list(), { id, label:t('set_new_outcome', 'New result'), action:'none' }]); draw(); const field = [...host.querySelectorAll('[data-name]')].at(-1); field?.focus(); field?.select(); }
    });
    const name = (event) => { const index = Number(event.target.dataset.name); if (!Number.isInteger(index)) return; event.stopPropagation(); const label = clean(event.target.value); if (!label) { if (event.type === 'change') { event.target.value = list()[index]?.label || ''; ctx.say('wait', t('set_needed', 'This cannot be empty.')); } return; } if (label !== list()[index]?.label) at.set(list().map((one, at_) => at_ === index ? { ...one, label } : one), { soon:event.type === 'input' }); };
    host.addEventListener('input', name); host.addEventListener('change', name);
  });
  function followDoc(ctx){
    return ctx.doc('work:follow', () => ({
      value:clone(ctx.data.work.follow_ups),
      read:async () => { ctx.fresh('work'); ctx.data.work = await ctx.read('work', () => workConfiguration(ctx)); return clone(ctx.data.work.follow_ups); },
      write:async (value) => { const saved = await root.PlatformAPI.work.saveConfiguration(ctx.org, ctx.branch, { expected_revision:Number(ctx.data.work.revision) || 0, follow_ups:value }); ctx.data.work = object(saved.configuration || saved); root.dispatchEvent(new CustomEvent('fm:work-configuration:updated', { detail:{ configuration:ctx.data.work } })); return null; }
    }));
  }
  const workConfiguration = async (ctx) => { const read = await root.PlatformAPI.work.configuration(ctx.org, ctx.branch); return object(read.configuration || read); };
  S.define({
    id:'lists', icon:'fa-list-check', title:() => t('calls_lists', 'Call lists'), find:'call workflows follow up retry outcomes results', allowed:(ctx) => (hub(ctx) || alone(ctx, 'lists')) && company(),
    async load(ctx){
      const [lists, work] = await Promise.all([hub(ctx) ? ctx.read('lists', () => ctx.v1(`call-lists/${org(ctx, 'call-lists')}`)) : {}, ctx.read('work', () => workConfiguration(ctx)), people(ctx)]);
      if (hub(ctx)) { if (!root.FirstMateAppSettings) await root.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/settings-kit/apps.js']); await root.FirstMateAppSettings.styled(); }
      ctx.data.lists = array(lists.call_lists).filter((one) => !clean(one.owner_user_id) && (clean(one.list_kind) || 'call') === 'call'); ctx.data.work ||= work;
    },
    draw(ctx, page){
      if (page) return listPage(ctx, page.replace(/^call-list:/, ''));
      const { grip, sortable, shift } = root.FirstMateAppSettings || {}, order = orderDoc(ctx), all = inOrder(ctx), on = all.filter((one) => one.status === 'active'), off = all.filter((one) => one.status !== 'active');
      const line = (one) => { const who = [...array(one.assigned_role_ids).map(ctx.roleName), ...array(one.assigned_user_ids).map(ctx.personName)]; return row({ tag:'button', icon:one.icon || 'fa-phone', label:one.title, note:who.length ? who.slice(0, 3).join(', ') + (who.length > 3 ? ` +${who.length - 3}` : '') : t('set_everyone', 'Everyone'), attrs:`data-go="lists|${esc(one.key)}"`, control:Number(one.pending_count) ? chip(t('set_list_waiting', '{count} to call', { count:one.pending_count })) : '', chevron:true }); };
      const placed = (one) => `<div class="fmst-row fmas-ordered">${grip()}${line(one).replace('class="fmst-row"', 'class="fmas-open"')}</div>`;
      followDoc(ctx);
      return { ...(hub(ctx) ? { tools:button(t('set_new_list', 'New list'), 'data-go="lists|new:"', { icon:'fa-plus', tone:'primary' }) } : { title:t('set_follow_ups', 'Follow-ups') }), html:`
        ${!hub(ctx) ? '' : on.length ? group('', on.length > 1 ? `<div data-call-lists>${on.map(placed).join('')}</div>` : on.map(line).join('')) : group('', `<p class="fmst-note fmst-block">${esc(t('set_no_lists', 'No call lists yet'))}</p>`)}
        <div data-doc="work:follow">
        ${group(t('set_nobody_answers', 'When nobody answers'), `${toggle('retry_policy.enabled', t('set_try_again', 'Put them back on the list'), { icon:'fa-rotate-right' })}${fold('retry_policy.enabled', `<div class="fmst-block"><span class="fmst-label">${esc(t('set_wait', 'Wait before each try'))}</span>${part('waits', 'retry_policy.steps', { chain:true })}</div>${row({ label:t('set_after_last', 'After the last one'), control:seg('retry_policy.after_last', [['repeat_last', t('set_keep_trying', 'Keep trying')], ['stop', t('set_stop', 'Stop')]], t('set_after_last', 'After the last one')) })}`)}`)}
        ${group(t('set_call_back', 'Call back choices after a call'), `<div class="fmst-block">${part('waits', 'quick_options')}</div>`)}
        ${group(t('set_call_next', 'The next call'), `${row({ label:t('set_next_call_time', 'Time of day'), tip:t('set_next_call_time_tip', 'Leave it empty for any time that day.'), control:input('default_time', { type:'time', label:t('set_next_call_time', 'Time of day'), width:'128px' }) })}${row({ label:t('set_next_call_name', 'Name on the to-do list'), control:input('default_title', { label:t('set_next_call_name', 'Name on the to-do list'), width:'min(240px,52cqw)', attrs:'maxlength="500" data-needed' }) })}`)}
        ${group(t('set_outcomes', 'How a call went'), `<div class="fmst-block">${part('outcomes', 'outcomes')}</div>`)}</div>
        ${off.length ? group(t('set_lists_off', 'Turned off'), off.map(line).join('')) : ''}`,
        ready:(view) => { const place = view.querySelector('[data-call-lists]'); if (place) sortable(place, (from, to) => { order.set('keys', [...shift(on, from, to), ...off].map((one) => one.key)); ctx.refresh(); }); } };
    }
  });
  /** The order the lists are in, for everyone: the server keeps a number on each. */
  function orderDoc(ctx){
    return ctx.doc('lists:order', () => ({
      value:{ keys:ctx.data.lists.map((one) => one.key) },
      write:async () => {
        for (const [index, one] of inOrder(ctx).entries()) {
          const sort_order = (index + 1) * 10;
          if (Number(one.sort_order) === sort_order) continue;
          await ctx.v1(`call-lists/${org(ctx, 'call-lists')}`, { key:one.key, sort_order });
          one.sort_order = sort_order;
        }
        ctx.fresh('lists'); root.dispatchEvent(new CustomEvent('fm:comms:lists-changed'));
        return null;
      }
    }));
  }
  /** As they were dragged; one made since is last, where the server puts it too. */
  function inOrder(ctx){ const keys = array(orderDoc(ctx).get('keys')), at = (one) => { const index = keys.indexOf(one.key); return index < 0 ? keys.length : index; }; return ctx.data.lists.slice().sort((a, b) => at(a) - at(b)); }
  function listPage(ctx, page){
    const fresh = page === 'new:', found = ctx.data.lists.find((one) => one.key === page), name = `list:${page}`;
    if (!fresh && !found) return empty('fa-list-check', t('set_list_gone', 'This list is not here anymore.'), button(t('kit_back', 'Back'), 'data-go="lists"'));
    if (fresh) ctx.forget(name);
    const which = ctx.doc(name, () => ({
      value:fresh ? { key:`list-${Date.now().toString(36)}`, title:'', description:'', kind:'general', icon:'fa-phone', tone:'default', status:'active', sort_order:Math.max(0, ...ctx.data.lists.map((one) => Number(one.sort_order) || 0)) + 10, assigned_user_ids:[], assigned_role_ids:[] } : clone(found),
      view:(value) => ({ ...value, live:value.live ?? value.status === 'active', tell:value.tell || (array(value.assigned_user_ids).length + array(value.assigned_role_ids).length ? 'some' : 'all'), tell_users:array(value.tell_users || value.assigned_user_ids), tell_roles:array(value.tell_roles || value.assigned_role_ids) }),
      valid:(value) => clean(value.title) ? chosen(value) : t('set_name_it', 'Give it a name'),
      write:async (value) => {
        const everyone = value.tell === 'all', live = value.live ?? value.status === 'active';
        await ctx.v1(`call-lists/${org(ctx, 'call-lists')}`, { key:value.key, title:clean(value.title), description:value.description || '', kind:value.kind || 'general', icon:value.icon || 'fa-phone', tone:value.tone || 'default', status:live ? 'active' : 'archived', ...(fresh ? { sort_order:value.sort_order } : {}), metadata:object(value.metadata), settings:object(value.settings), assigned_user_ids:everyone ? [] : array(value.tell_users || value.assigned_user_ids), assigned_role_ids:everyone ? [] : array(value.tell_roles || value.assigned_role_ids) });
        ctx.fresh('lists'); root.dispatchEvent(new CustomEvent('fm:comms:lists-changed'));
        return null;
      }
    }));
    return { title:fresh ? t('set_new_list', 'New list') : which.get('title'), html:`<div data-doc="${esc(name)}">
      ${group('', `<div class="fmst-block"><label class="fmst-label">${esc(t('set_name', 'Name'))}</label>${input('title', { label:t('set_name', 'Name'), placeholder:t('set_list_hint', 'Estimate follow-ups'), attrs:'maxlength="180" data-needed' })}</div>
        <div class="fmst-block"><span class="fmst-label">${esc(t('set_icon', 'Icon'))}</span><span class="fmst-seg is-icons" role="radiogroup" aria-label="${esc(t('set_icon', 'Icon'))}" data-seg="icon">${ICONS.map((icon) => `<button type="button" role="radio" data-value="${icon}" aria-label="${icon.slice(3).replaceAll('-', ' ')}">${fa(icon)}</button>`).join('')}</span></div>`)}
      ${group(t('set_who_calls', 'Who calls these'), teller(t('set_who_calls', 'Who calls these'), TELL().slice(0, 2)))}
      ${fresh ? '' : group('', toggle('live', t('set_list_on', 'Show it in Call lists')))}</div>`,
      ready:(view) => { if (fresh) requestAnimationFrame(() => view.querySelector('[data-path=title]')?.focus({ preventScroll:true })); } };
  }

  // ---- Layout ----------------------------------------------------------------------------------------------------------------------------
  const layoutOf = () => root.AppChrome?.layout?.('communications') || null;
  function layoutDoc(ctx){
    return ctx.doc('layout:communications', () => { const now = layoutOf(); return {
      value:{ first:now.default, at:Object.fromEntries(now.members.map((one) => [one.id, { tab:['group', 'both'].includes(one.placement), menu:['standalone', 'both'].includes(one.placement) }])) },
      write:async (value) => { const inside = Object.keys(value.at).filter((id) => value.at[id].tab); await root.AppChrome.saveLayout('communications', { default:inside.includes(value.first) ? value.first : inside[0] || '', members:Object.fromEntries(Object.entries(value.at).map(([id, on]) => [id, on.tab ? on.menu ? 'both' : 'group' : on.menu ? 'standalone' : 'hidden'])) }); return null; }
    }; });
  }
  S.define({
    id:'layout', icon:'fa-table-columns', title:() => t('set_layout', 'Layout'), find:'app layout tabs main menu', allowed:(ctx) => hub(ctx) && company() && (layoutOf()?.members.length || 0) > 1,
    draw(ctx){
      const which = layoutDoc(ctx), all = layoutOf().members, name = t('calls_title', 'Communications');
      return { html:`<div data-doc="layout:communications"><div class="fmst-shape" data-shape aria-hidden="true"></div>
        ${group('', `<div class="fmst-table"><div class="fmst-table-head"><span></span><span>${esc(t('set_as_tab', 'Tab in {app}', { app:name }))}</span><span>${esc(t('set_in_menu', 'In the main menu'))}</span></div>${all.map((one) => `<div class="fmst-table-row"><span class="fmst-table-name">${fa(one.icon || 'fa-inbox')}<b>${esc(one.title)}</b></span>${sw(`at.${one.id}.tab`, `${one.title}: ${t('set_as_tab', 'Tab in {app}', { app:name })}`)}${sw(`at.${one.id}.menu`, `${one.title}: ${t('set_in_menu', 'In the main menu')}`)}</div>`).join('')}</div>`)}
        <div data-first></div></div>`,
      ready(view){
        const shape = view.querySelector('[data-shape]'), first = view.querySelector('[data-first]');
        const draw = () => {
          const inside = all.filter((one) => which.get(`at.${one.id}.tab`)), out = all.filter((one) => which.get(`at.${one.id}.menu`)), opens = inside.find((one) => one.id === which.get('first')) || inside[0];
          shape.innerHTML = `<div class="fmst-shape-menu">${inside.length ? `<span class="on">${fa('fa-inbox')}${esc(name)}</span>` : ''}${out.map((one) => `<span>${fa(one.icon || 'fa-inbox')}${esc(one.title)}</span>`).join('')}</div><div class="fmst-shape-app"><b>${esc(inside.length ? name : '')}</b>${inside.length > 1 ? `<nav>${inside.map((one) => `<span class="${one === opens ? 'on' : ''}">${esc(one.title)}</span>`).join('')}</nav>` : ''}</div>`;
          first.innerHTML = inside.length > 1 ? group('', row({ label:t('set_opens_on', 'Opens on'), control:seg('first', inside.map((one) => [one.id, one.title]), t('set_opens_on', 'Opens on')) })) : '';
          ctx.fill(first);
        };
        draw(); (which.redraws ||= new Set()).add(draw);
        return () => which.redraws.delete(draw);
      } };
    }
  });
})(window);

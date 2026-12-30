/* public/libraries/apps/comms/kit.js
 * Communications' one inbox (GP-745, docs/architecture/communications-app.md): the list, the conversation, the reply
 * box and a new message. The Communications tab, a project's Comms tab and the widgets are this same inbox; a project
 * is the inbox filtered to one project. It fits itself to the width it is given.
 *
 *   CommsKit.mount(host, { surface: 'portal'|'project'|'widget', projectId, contacts, view, channel, conversation,
 *                          list, onRoute(route, { push }), onChange() })
 *     -> { element, open(id, channel), compose(input), setView(id), setChannel(id), route(route), context(), setActive(on), refresh(), destroy() }
 *
 * - The views (Inbox, Needs reply, Mine, Calls, ...) are config library data (kind `comms_view`), never code.
 * - An open conversation's buttons are the slot `comms.conversation.header.end`; Send is in the host's header.
 * - Calls open in the same pane, drawn by Portal.CommunicationsWorkspace.mountCall.
 * - A background read patches the rows and messages that changed; nothing is redrawn under a person's hands.
 * - Sent messages show at once ("Sending…") and become the server's, or say "Not sent" with Try again.
 */
(function(){
  'use strict';
  const root = window;
  if (root.CommsKit) return;
  const Portal = root.Portal = root.Portal || {};
  const Composer = () => root.CommsComposer;
  const contactUrl = new URL('../contacts/modal.js?v=20261204-images', document.currentScript?.src || `${location.origin}/libraries/apps/comms/kit.js`).href;

  // ---- Words, people, times ----------------------------------------------------------------------------------------

  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const t = (key, english, vars) => {
    const words = globalThis.PlatformLanguage?.text?.('comms', key, english, vars) ?? english;
    return vars ? String(words).replace(/\{(\w+)\}/g, (whole, name) => vars[name] ?? whole) : String(words);
  };
  const fa = (icon) => `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.() || [];
  const orgId = () => clean(root.__APP?.userOrgId || root.__APP?.orgId);
  const userId = () => clean(root.__APP?.userId || Portal.currentUser?.id);
  const can = (key) => { try { return typeof Portal.can === 'function' ? Portal.can(key) !== false : true; } catch (_) { return true; } };
  /** Whether the server takes this from this person (its routes' own permission lists); not known yet counts as yes. */
  const may = (permission) => { for (const win of [root, root.parent, root.top]) { try { const said = win?.Portal?.util?.mayUse?.(permission); if (typeof said === 'boolean') return said; } catch (_) { /* another site's page */ } } return true; };
  const WRITE = 'send_comms|send_communications|manage_projects|manage_company_settings', MANAGE = 'manage_communications|manage_company_settings', CALLS = `make_calls|${MANAGE}|${WRITE}`;
  const maySend = (channel, live) => may(channel === 'call' ? CALLS : live ? 'send_live_chat' : WRITE);
  const manages = () => { try { return Portal.util?.hasPerm?.('manage_company_settings') === true; } catch (_) { return false; } };
  const toast = (title, message) => (Portal.ui?.showToast ? Portal.ui.showToast(title, message, false) : root.PlatformUI?.showToast?.(title, message, false));
  const comms = () => root.CommsAPI;
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion:reduce)').matches;
  const coarse = () => !!root.matchMedia?.('(pointer:coarse)').matches;
  const firstName = (name) => clean(name).split(/\s+/)[0] || '';
  const key = (value) => clean(value).toLowerCase();
  const digits = (value) => { const found = clean(value).replace(/\D/g, ''); return found.length === 10 ? `1${found}` : found; };
  const isPhone = (value) => /^[+\d\s().-]+$/.test(clean(value)) && digits(value).length >= 10;
  const e164 = (value) => `+${digits(value)}`;
  const phoneLabel = (value) => Portal.PhoneTray?.formatPhone?.(value) || clean(value);
  const addressLabel = (value) => isPhone(value) ? phoneLabel(value) : clean(value);
  const id = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

  const CHANNELS = {
    email:{ icon:'fa-envelope', label:() => t('kit_email', 'Email') },
    sms:{ icon:'fa-comment-sms', label:() => t('kit_texts', 'Texts') },
    webchat:{ icon:'fa-message', label:() => t('kit_chats', 'Chats') },
    call:{ icon:'fa-phone', label:() => t('kit_calls', 'Calls') }
  };

  const clock = (iso) => { const at = new Date(iso); return Number.isFinite(+at) ? at.toLocaleTimeString(locale(), { hour:'numeric', minute:'2-digit' }) : ''; };
  const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysFrom = (iso) => Math.round((midnight(new Date(iso)) - midnight(new Date())) / 86400000);
  /** A list's time: the time today, then the day, then the date. */
  function shortTime(iso){
    const at = new Date(iso);
    if (!iso || !Number.isFinite(+at)) return '';
    const days = daysFrom(iso);
    if (days === 0) return clock(iso);
    if (days === -1) return t('kit_yesterday', 'Yesterday');
    if (days < 0 && days > -7) return at.toLocaleDateString(locale(), { weekday:'short' });
    return at.toLocaleDateString(locale(), { month:'short', day:'numeric', ...(at.getFullYear() === new Date().getFullYear() ? {} : { year:'2-digit' }) });
  }
  /** When something will happen: "2:00 PM", "Tomorrow 8:00 AM", "Fri 8:00 AM". */
  function whenLabel(iso){
    const days = daysFrom(iso), at = new Date(iso);
    if (!Number.isFinite(+at)) return '';
    if (days === 0) return clock(iso);
    return `${days === 1 ? t('kit_tomorrow', 'Tomorrow') : at.toLocaleDateString(locale(), days > 1 && days < 7 ? { weekday:'short' } : { month:'short', day:'numeric' })} ${clock(iso)}`;
  }
  function dayLabel(iso){
    const days = daysFrom(iso), at = new Date(iso);
    if (!Number.isFinite(+at)) return '';
    if (days === 0) return t('kit_today', 'Today');
    if (days === -1) return t('kit_yesterday', 'Yesterday');
    return at.toLocaleDateString(locale(), { weekday:days > -7 ? 'long' : undefined, ...(days > -7 ? {} : { month:'long', day:'numeric', ...(at.getFullYear() === new Date().getFullYear() ? {} : { year:'numeric' }) }) });
  }
  const initials = (name) => { if (name === t('kit_visitor', 'Website visitor') || name === t('kit_unknown', 'Unknown')) return ''; const words = clean(name).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean); return /\p{L}/u.test(name) ? ((words[0]?.[0] || '') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase() : ''; };
  const avatar = (name, channel) => `<span class="ck-avatar" aria-hidden="true">${esc(initials(name)) || fa('fa-user')}${channel ? `<span class="ck-avatar-ch">${fa(CHANNELS[channel]?.icon || 'fa-envelope')}</span>` : ''}</span>`;

  /** An email's text on one line, without Markdown marks. */
  const oneLine = (text) => clean(text).replace(/(^|\n)\s*([-*+]|\d+\.|#{1,6}|>)\s+/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_~`|]+/g, '').replace(/\s+/g, ' ').trim();
  /** The readable words of an HTML email, parsed inertly: nothing in it runs or loads. */
  function htmlWords(html){
    if (!clean(html) || typeof DOMParser !== 'function') return '';
    try {
      const doc = new DOMParser().parseFromString(String(html).replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, (tag) => `${tag}\n`), 'text/html');
      doc.querySelectorAll('script,style,head,title').forEach((node) => node.remove());
      return clean(doc.body?.textContent).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
    } catch (_) { return ''; }
  }

  // ---- Which channels this person has, and which of them can send ---------------------------------------------------

  const hub = () => !!comms() && can('apps.comms');
  /** Website chat with who is on the page, typing and who took it: the Communications tab's own machinery. */
  const liveChat = (surface) => surface !== 'project' && can('apps.live_chat') && may('view_live_chat');
  function channelOn(channel, surface){
    if (channel === 'webchat') return liveChat(surface) || (hub() && can('comms.portal_chat'));
    if (!hub()) return false;
    return channel === 'call' ? true : can(`comms.${channel}`);
  }
  const phoneStatus = () => object(Portal.CustomerPhone?.status);
  let statusAsked = null;
  function askPhoneStatus(again){
    if (!hub() || !can('comms.sms')) return Promise.resolve({});
    if (!statusAsked || again) statusAsked = Promise.resolve(Portal.CustomerPhone?.refreshStatus ? Portal.CustomerPhone.refreshStatus() : {}).catch(() => ({}));
    return statusAsked;
  }
  /** ready | pending | attention | not_ready | off */
  function channelState(channel){
    if (channel === 'email') return can('comms.email') ? 'ready' : 'off';
    if (channel !== 'sms') return 'ready';
    if (!can('comms.sms')) return 'off';
    return clean(object(phoneStatus().channels).texts) || 'ready';
  }
  const setupPlayer = () => { try { return [root, root.top].map((win) => win?.FirstMateGuides).find((guides) => typeof guides?.play === 'function') || null; } catch (_) { return root.FirstMateGuides?.play ? root.FirstMateGuides : null; } };
  /** Start the guided setup of a channel that cannot send yet. */
  async function startSetup(channel){
    const guides = setupPlayer(), at = channel === 'email' ? 'email' : 'phone';
    if (!guides || !manages()) { toast(CHANNELS[channel].label(), t('kit_ask_admin', 'Ask someone who manages company settings to set this up.')); return false; }
    const windows = [root];
    try { if (root.top !== root && root.top.location.origin === root.location.origin) windows.push(root.top); } catch (_) {}
    windows.forEach((win) => { win.__fmCommsSetupStart = at; });
    try {
      const outcome = await guides.play('comms.setup', { replay:true });
      if (outcome?.status === 'unavailable') toast(CHANNELS[channel].label(), t('kit_ask_admin', 'Ask someone who manages company settings to set this up.'));
    } catch (_) { /* the setup says what went wrong */ } finally { windows.forEach((win) => { win.__fmCommsSetupStart = ''; }); }
    await askPhoneStatus(true);
    mounts.forEach((mount) => mount.refresh());
    return channelState(channel) === 'ready';
  }
  /** The channels Send offers: what this person has, and what they could set up. */
  const sendable = () => ['email', 'sms', 'call'].filter((channel) => maySend(channel)).filter((channel) => channel === 'call' ? hub() : hub() && (channelState(channel) !== 'off' || (manages() && !!setupPlayer())));

  /** Someone who opted out and may be put back here, by confirming they gave permission (resubscribe.js). */
  const mayResubscribe = (status) => status?.can_resubscribe === true && !!root.FirstMateSmsResubscribe && may('send_communications|manage_company_settings');
  const resubscribe = (status, numbers) => root.FirstMateSmsResubscribe.open({ orgId:orgId(), numbers:arr(status?.opted_out_numbers).length ? status.opted_out_numbers : numbers });

  /** The line where the reply box would be, when there is none. */
  function footLine(state, detail, channelName = 'sms'){
    const optedOut = (status) => status?.source === 'inbound_stop' ? t('kit_replied_stop', 'Replied STOP {date}. Texts are blocked.', { date:shortTime(status.changed_at) }) : status?.source === 'provider_block' ? t('kit_carrier_blocks', 'The carrier blocks texts until they text START') : t('kit_do_not_text', 'On the do-not-text list');
    const [icon, words, act, label] = state === 'closed' ? ['fa-circle-check', detail?.live ? t('kit_ended', 'Chat ended') : t('kit_resolved', 'Resolved'), detail?.live || !may(CALLS) ? '' : 'reopen', t('kit_reopen', 'Reopen')]
      : state === 'opted_out' ? ['fa-ban', optedOut(detail?.sms_status), mayResubscribe(detail?.sms_status) ? 'resubscribe' : '', t('resub_go', 'Resubscribe')]
        : state === 'no_consent' ? ['fa-comment-slash', t('kit_no_consent', 'Has not agreed to texts'), comms()?.sms?.agreed ? 'agreed' : '', t('kit_they_agreed', 'They agreed')]
          : state === 'setup_pending' ? ['fa-hourglass-half', t('kit_texts_pending', 'Texts are waiting for carrier approval'), '', '']
            : channelName === 'email' ? ['fa-envelope', t('kit_email_off', 'Email is not set up'), manages() ? 'setup' : '', t('kit_set_up', 'Set up')]
              : ['fa-comment-sms', state === 'setup_attention' ? t('kit_texts_attention', 'Texts need changes before they can go out') : t('kit_texts_off', 'Texts are not set up'), manages() ? 'setup' : '', state === 'setup_attention' ? t('kit_fix', 'Fix') : t('kit_set_up', 'Set up')];
    return `<div class="ck-closed" data-state="${esc(state)}">${fa(icon)}<span>${esc(words)}</span>${act ? `<button type="button" class="ck-btn" data-do="${act}">${esc(label)}</button>` : ''}</div>`;
  }

  // ---- Website chat (/v1/chat) ----------------------------------------------------------------------------------------

  const chatBase = () => { const platform = clean(root.__APP?.platformApiBase); return platform ? platform.replace(/\/platform\/?$/, '/chat') : `${location.origin}/v1/chat`; };
  function csrf(){
    const name = clean(root.__APP?.platformSessionCookieName || 'fm_platform_session');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(name)) return '';
    const found = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}_csrf=`));
    try { return found ? decodeURIComponent(found.slice(name.length + 6)) : ''; } catch { return ''; }
  }
  async function chat(path, body){
    const write = body !== undefined;
    let response;
    try {
      response = await (globalThis.PlatformAPI?.fetch || fetch)(`${chatBase()}/organizations/${encodeURIComponent(orgId())}/chat/${path}`, { method:write ? 'POST' : 'GET', credentials:'include', cache:'no-store', ...(write ? { body:JSON.stringify(body) } : {}), headers:{ Accept:'application/json', ...(write ? { 'Content-Type':'application/json', 'X-Platform-CSRF':csrf() } : {}) } });
    } catch (failure) {
      if (failure?.name === 'AbortError') throw failure;
      throw Object.assign(new Error(write ? t('kit_offline_send', 'No connection. Your message is still here.') : t('kit_offline', 'No connection.')), { offline:true });
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw Object.assign(new Error(data.message || t('kit_failed', 'Something went wrong.')), { code:clean(data.error), status:response.status, offline:data.error === 'offline_unavailable' });
    return data;
  }

  // ---- The views (config library, kind comms_view) ---------------------------------------------------------------------

  let viewsAsked = null;
  function loadViews(){
    viewsAsked = viewsAsked || fetch(new URL('/v1/config-library/read/comms_view', location.href)).then((response) => response.ok ? response.json() : { entries:[] })
      .then((body) => arr(body?.entries).map((entry) => ({ id:entry.id, ...object(entry.data) })).sort((a, b) => (a.order || 0) - (b.order || 0)))
      .catch(() => { viewsAsked = null; return []; });
    return viewsAsked;
  }
  // Until the views arrive (or without them, offline) the inbox is every open conversation.
  const EVERY_OPEN = { id:'inbox', status:'open', icon:'fa-inbox', label:{ key:'view_inbox', text:'Inbox' } };
  const viewLabel = (view) => t(clean(view?.label?.key) || 'view_inbox', clean(view?.label?.text) || clean(view?.id));

  // ---- Movement --------------------------------------------------------------------------------------------------------
  // Everything that opens, closes, joins or leaves moves, and goes back the way it came. Nothing moves for someone who
  // asked for less movement.

  const EASE = 'cubic-bezier(.2,.8,.2,1)';
  function joinRow(node){
    if (reduced() || !node.animate) return;
    const height = node.offsetHeight;
    node.animate([{ height:'0px', opacity:0, overflow:'clip' }, { height:`${height}px`, opacity:1, overflow:'clip' }], { duration:220, easing:EASE });
  }
  function leaveRow(node){
    if (reduced() || !node.animate) { node.remove(); return; }
    node.dataset.leaving = '1';
    const height = node.offsetHeight;
    const done = () => node.remove();
    node.animate([{ height:`${height}px`, opacity:1, overflow:'clip' }, { height:'0px', opacity:0, overflow:'clip' }], { duration:200, easing:EASE, fill:'forwards' }).finished.then(done, done);
  }
  /** Runs `done` once the leaving animation of `node` has had its time. */
  function after(node, done, ms = 200){ if (reduced()) { done(); return; } setTimeout(done, ms); }
  function replay(node, name){
    if (!node) return;
    node.classList.remove(name); void node.offsetWidth; node.classList.add(name);
    setTimeout(() => node.classList.remove(name), 500);
  }

  /** A change of height somebody can follow: `change` redraws the box, which then grows or shrinks to its new size. */
  function morph(box, change){
    const before = box.offsetHeight;
    change();
    const now = box.offsetHeight;
    if (reduced() || !box.animate || before === now) return;
    box.animate([{ height:`${before}px`, overflow:'clip' }, { height:`${now}px`, overflow:'clip' }], { duration:200, easing:EASE });
  }
  /** A chip or a file goes the way it came, then `done` redraws what it was in. */
  function leaveChip(node, done){
    if (!node?.animate || reduced()) { done(); return; }
    node.style.pointerEvents = 'none';
    const finish = () => done();
    node.animate([{ opacity:1, transform:'none' }, { opacity:0, transform:'scale(.9)' }], { duration:120, easing:'ease-in', fill:'forwards' }).finished.then(finish, finish);
  }

  let popover = null;
  function closePopover(focusBack){
    const open = popover;
    if (!open) return;
    popover = null;
    open.anchor.setAttribute('aria-expanded', 'false');
    open.off();
    open.el.classList.add('is-leaving'); open.scrim?.classList.add('is-leaving');
    after(open.el, () => { open.cleanup?.(); open.el.remove(); open.scrim?.remove(); }, 130);
    if (focusBack) open.anchor.focus?.({ preventScroll:true });
  }
  /** A small window under its button: a menu, a conversation's details, when to snooze to. A sheet on a phone. */
  function openPopover(anchor, { label, className = '', build, align = 'start' }){
    if (popover?.anchor === anchor) { closePopover(true); return null; }
    closePopover(false);
    const el = document.createElement('div');
    el.className = `ck-pop ${className}`;
    el.setAttribute('role', className.includes('ck-menu') ? 'menu' : 'dialog');
    el.setAttribute('aria-label', label || '');
    el.style.fontFamily = getComputedStyle(anchor).fontFamily;
    const cleanup = build(el);
    // On a phone what has content comes up as a sheet; a menu drops from its button there too.
    const phone = root.innerWidth <= 700 && !className.includes('ck-menu');
    el.dataset.sheet = String(phone);
    // Above whatever window it was opened from (Portal.modals lifts those).
    const under = Portal.modals?.top?.()?.el, over = under ? Number(getComputedStyle(under).zIndex) || 0 : 0;
    if (over) el.style.zIndex = String(over + 2);
    const scrim = phone ? Object.assign(document.createElement('div'), { className:'ck-scrim' }) : null;
    if (scrim) { if (over) scrim.style.zIndex = String(over + 1); document.body.appendChild(scrim); }
    document.body.appendChild(el);
    if (!phone) {
      const at = anchor.getBoundingClientRect(), width = el.offsetWidth, height = el.offsetHeight;
      const left = Math.max(8, Math.min(align === 'end' ? at.right - width : at.left, root.innerWidth - width - 8));
      const above = at.bottom + 6 + height > root.innerHeight - 8 && at.top - 6 - height > 8;
      Object.assign(el.style, { left:`${Math.round(left)}px`, top:`${Math.round(above ? at.top - 6 - height : Math.min(at.bottom + 6, Math.max(8, root.innerHeight - 8 - height)))}px`, transformOrigin:`${Math.round(at.left + at.width / 2 - left)}px ${above ? '100%' : '0'}` });
    }
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePopover(true); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !el.contains(document.activeElement) || /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
      const items = [...el.querySelectorAll('button:not([disabled])')], index = items.indexOf(document.activeElement);
      if (!items.length) return;
      event.preventDefault();
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    };
    const onDown = (event) => { if (!el.contains(event.target) && !anchor.contains(event.target) && !event.target.closest?.('fm-date-time-picker,.fm-datetime-popover')) closePopover(false); };
    root.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    const onResize = () => closePopover(false);
    root.addEventListener('resize', onResize);
    anchor.setAttribute('aria-expanded', 'true');
    popover = { el, scrim, anchor, cleanup:typeof cleanup === 'function' ? cleanup : null, off(){ root.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); root.removeEventListener('resize', onResize); } };
    (el.querySelector('[aria-checked="true"]') || el.querySelector('button,input'))?.focus({ preventScroll:true });
    return popover;
  }
  /** items: [{ id, icon, label, checked, count, separator }] */
  function openMenu(anchor, items, onPick, options = {}){
    return openPopover(anchor, { ...options, className:'ck-menu', build(el){
      el.innerHTML = items.map((item) => `${item.rule ? '<hr>' : ''}<button type="button" role="${item.checked === undefined ? 'menuitem' : 'menuitemradio'}" ${item.checked === undefined ? '' : `aria-checked="${!!item.checked}"`} data-pick="${esc(item.id)}">${fa(item.icon)}<span>${esc(item.label)}</span></button>`).join('');
      el.addEventListener('click', (event) => { const pick = event.target.closest('[data-pick]')?.dataset.pick; if (!pick) return; closePopover(true); onPick(pick); });
    } });
  }

  // ---- Rows and messages, in one shape ------------------------------------------------------------------------------------

  function commsRow(row){
    const last = object(row.last_message), people = arr(row.participants).filter((person) => clean(person.name) || clean(person.address));
    const group = people.length > 1 && row.channel === 'sms';
    const name = group ? people.map((person) => firstName(person.name) || addressLabel(person.address)).join(', ') : clean(row.contact_name) || addressLabel(row.contact_address) || clean(row.project_title) || t('kit_unknown', 'Unknown');
    const preview = row.channel === 'email' ? clean(row.subject || last.subject) || oneLine(last.text) : row.channel === 'call' ? clean(last.text) : oneLine(last.text);
    return {
      id:clean(row.id), channel:clean(row.channel), name, subject:clean(row.subject), preview, outbound:last.direction === 'outbound', at:clean(row.last_message_at), unread:Number(row.unread_count || 0) > 0,
      owner:clean(row.owner_user_id), status:clean(row.status) || 'open', snoozed_until:clean(row.snoozed_until), revision:Number(row.revision || 0),
      project_id:clean(row.project_id), project_title:clean(row.project_title), contact_id:clean(row.contact_id || people[0]?.contact_id), address:clean(row.contact_address), sms_status:row.sms_status || null, missed:row.missed === true, people, audience:clean(row.audience), failed:row.channel !== 'call' && ['failed', 'undelivered', 'bounced'].includes(last.status),
      words:[row.contact_name, row.contact_address, row.project_title, row.subject, last.text, ...people.flatMap((person) => [person.name, person.address])].join(' ').toLowerCase()
    };
  }
  function chatRow(row){
    const visitor = object(row.visitor), last = object(row.last_message);
    return {
      id:clean(row.id), channel:'webchat', live:{ online:visitor.online === true, typing:!!row.visitor_typing, waiting:clean(row.waiting_since), ai:row.handling_mode === 'ai' && row.ai_status === 'active', viewers:arr(row.viewers) },
      name:clean(visitor.name) || t('kit_visitor', 'Website visitor'), subject:'', preview:oneLine(last.text), outbound:last.direction === 'outbound', at:clean(row.last_message_at || row.created_at), unread:Number(row.unread_count || 0) > 0,
      owner:clean(row.claimed_by_user_id), status:clean(row.status) || 'open', snoozed_until:'', revision:0, project_id:clean(row.project_id), project_title:'', contact_id:clean(visitor.contact_id), address:clean(visitor.phone || visitor.email), sms_status:null, missed:false,
      words:[visitor.name, visitor.email, visitor.phone, last.text].join(' ').toLowerCase()
    };
  }
  function upcomingRow(row){
    const name = clean(row.contact_name || row.project_title || row.source_title);
    return { id:clean(row.id), channel:clean(row.channel) || 'sms', upcoming:true, name, preview:[row.subject, row.text].filter(Boolean).join(' — '), at:clean(row.due_at), project_id:clean(row.project_id), project_title:name === clean(row.project_title) ? clean(row.source_title) : clean(row.project_title), words:[row.contact_name, row.project_title, row.subject, row.text, row.source_title].join(' ').toLowerCase() };
  }
  function hitRow(hit){
    const party = hit.direction === 'inbound' ? object(hit.sender) : object(arr(hit.recipients)[0]);
    const call = hit.channel === 'call';
    return { id:clean(call ? hit.id : hit.conversation_id), channel:clean(hit.channel), hit:true, name:clean(hit.contact_name || party.name) || addressLabel(party.address || party.phone || hit.customer_number) || clean(hit.subject), preview:oneLine(String(hit.snippet || hit.text || hit.subject || '').replace(/<[^>]*>|[\[\]]/g, '')), at:clean(hit.created_at), project_id:clean(hit.project_id), project_title:'', words:'' };
  }

  /** One message, from either API. */
  function message(raw, channel){
    const sender = object(raw.sender), metadata = object(raw.metadata), inbound = raw.direction === 'inbound';
    const ai = raw.source_kind === 'ai' || sender.kind === 'ai_agent', automatic = raw.source_kind === 'automation';
    const who = inbound ? clean(sender.name) || addressLabel(sender.address || sender.email || sender.phone) || t('kit_customer', 'Customer')
      : ai ? t('kit_assistant', 'Assistant') : automatic ? t('kit_automation', 'Automation') : clean(sender.name) || t('kit_team', 'Team');
    const notice = clean(metadata.appended_notice);
    let text = clean(raw.text) || htmlWords(raw.html);
    if (notice && text.endsWith(notice)) text = clean(text.slice(0, -notice.length));
    return { id:clean(raw.id), channel, inbound, internal:raw.internal === true, ai, automatic, who, address:clean(sender.address || sender.email), text, subject:clean(raw.subject), at:clean(raw.created_at), failed:!inbound && ['failed', 'undelivered', 'bounced'].includes(clean(raw.status)), recipients:arr(raw.recipients).map(object), notice, keyword:clean(metadata.keyword).toLowerCase(), metadata };
  }

  function commsDetail(raw){
    const channel = clean(raw.channel), messages = arr(raw.messages).map((item) => message(item, channel));
    // Everyone but us: our own inbox is among an email's participants, with no name and no contact.
    const ours = new Set(messages.filter((item) => !item.inbound).map((item) => key(item.address))), remote = key(object(raw.metadata).remote_address);
    const everyone = arr(raw.participants).map(object).filter((person) => clean(person.type) !== 'internal' && clean(person.address) && !ours.has(key(person.address)));
    const known = everyone.filter((person) => clean(person.name) || clean(person.contact_id) || key(person.address) === remote), people = channel === 'email' && known.length ? known : everyone;
    return {
      id:clean(raw.id), channel, people, subject:clean(raw.subject), status:clean(raw.status) || 'open', owner:clean(raw.owner_user_id), snoozed_until:clean(raw.snoozed_until), revision:Number(raw.revision || 0), project_id:clean(raw.project_id), project_title:clean(raw.project_title), contact_id:clean(raw.contact_id),
      sms_status:raw.sms_status || null, pending_draft:raw.pending_draft || null, group:object(object(raw.metadata).sms_group).mode === 'group_mms', messages
    };
  }
  function chatDetail(raw){
    const conversation = object(raw.conversation), visitor = object(raw.visitor), now = object(raw.state);
    return {
      id:clean(conversation.id), channel:'webchat', live:{ online:!!now.visitor_online, typing:!!now.visitor_typing, ai:now.handling_mode === 'ai' && now.ai_status === 'active', viewers:arr(raw.viewers), portal:now.source === 'portal', url:clean(now.origin_url), history:arr(raw.history), same:arr(raw.ip_hints), first_seen:clean(visitor.first_seen_at) },
      people:[{ name:clean(visitor.name) || t('kit_visitor', 'Website visitor'), email:clean(visitor.email), phone:clean(visitor.phone), address:clean(visitor.email || visitor.phone), contact_id:clean(visitor.contact_id) }],
      subject:'', status:clean(conversation.status) || 'open', owner:clean(now.claimed_by_user_id), snoozed_until:'', revision:0, project_id:clean(conversation.project_id), project_title:'', contact_id:clean(visitor.contact_id), sms_status:null, pending_draft:null, group:false, cursor:clean(raw.cursor), messages:arr(raw.messages).map((item) => message(item, 'webchat'))
    };
  }

  // ---- Shared between every inbox on the page ----------------------------------------------------------------------------

  const mounts = new Map();
  const drafts = new Map();                 // what was being typed, per conversation, for as long as the page is open
  const details = new Map();                // the last conversations opened, so opening one again is instant
  const pending = [];                       // sent and not answered yet, or not sent
  const draftFor = (conversation) => { const name = `${orgId()}:${conversation}`; if (!drafts.has(name)) drafts.set(name, { ...Composer().emptyDraft(), ...kept(name) }); return drafts.get(name); };
  const newDraft = (surface) => { const name = `${orgId()}:new:${surface}`; if (!drafts.has(name)) drafts.set(name, { ...Composer().emptyDraft(), channel:sendable()[0] === 'sms' ? 'sms' : 'email', to:[], cc:[], bcc:[], more:false, subject:'', project:null, ...kept(name) }); return drafts.get(name); };
  // A reload, or a window closed by mistake, does not lose the words: they are kept for this browser tab, files are not.
  const KEPT = ['body', 'buttons', 'note', 'format', 'channel', 'to', 'cc', 'bcc', 'more', 'subject', 'project'];
  const keptKey = (name) => `fm-comms-draft:${userId()}:${name}`;
  function kept(name){ try { return object(JSON.parse(root.sessionStorage.getItem(keptKey(name)) || '{}')); } catch (_) { return {}; } }
  let keeping = 0;
  function keepDrafts(){
    clearTimeout(keeping);
    keeping = setTimeout(() => {
      for (const [name, draft] of drafts) {
        const worth = clean(draft.body) || clean(draft.subject) || arr(draft.to).length && !name.includes(':pending:');
        try { if (worth) root.sessionStorage.setItem(keptKey(name), JSON.stringify(Object.fromEntries(KEPT.filter((field) => draft[field] !== undefined).map((field) => [field, draft[field]])))); else root.sessionStorage.removeItem(keptKey(name)); } catch (_) { /* full or refused: the words are still on the page */ }
      }
    }, 300);
  }
  function remember(detail){ details.delete(detail.id); details.set(detail.id, detail); if (details.size > 40) details.delete(details.keys().next().value); }
  const patch = (target, html, options) => root.PlatformUI?.patchChildren ? root.PlatformUI.patchChildren(target, html, options) : ((target.innerHTML = html), { added:[...target.children] });
  const patchKey = (node) => node.dataset?.key || null;

  let settingsAsked = null;
  const voice = { email:'dictation', sms:'attachment', webchat:'attachment' };
  function loadSettings(){
    if (settingsAsked || !hub()) return;
    settingsAsked = comms().settings.load(orgId()).then((data) => Object.assign(voice, object(object(data?.settings).voice))).catch(() => { settingsAsked = null; });
  }

  // ---- What a conversation looks like ---------------------------------------------------------------------------------------

  function mediaHtml(item){
    const note = object(item.metadata.audio_note), image = clean(object(item.metadata.sms_image).media_id);
    const fileUrl = (media) => media && root.PlatformAPI?.media?.fileUrl ? root.PlatformAPI.media.fileUrl(orgId(), media, 'original') : '';
    const files = arr(item.metadata.email_attachments).length ? arr(item.metadata.email_attachments) : arr(object(item.metadata.email).attachments);
    const sent = arr(item.metadata.media).filter((media) => { try { return ['https:', 'http:'].includes(new URL(media.url, location.origin).protocol); } catch { return false; } });
    return [
      image ? `<a class="ck-image" href="${esc(fileUrl(image))}" target="_blank" rel="noopener"><img src="${esc(fileUrl(image))}" alt="" loading="lazy"></a>` : '',
      ...sent.map((media) => /^image\//i.test(media.content_type || '') ? `<a class="ck-image" href="${esc(media.url)}" target="_blank" rel="noopener"><img src="${esc(media.url)}" alt="" loading="lazy"></a>` : /^video\//i.test(media.content_type || '') ? `<video class="ck-image" src="${esc(media.url)}" controls preload="metadata"></video>` : ''),
      note.public_url && root.FirstMateAudioNotes ? `<div class="ck-audio" data-patch-opaque>${root.FirstMateAudioNotes.playerHtml({ url:note.public_url, duration:note.duration_seconds, peaks:note.peaks })}</div>` : '',
      files.length ? `<div class="ck-files">${files.map(object).filter((file) => clean(file.file_name || file.name)).map((file) => { const url = fileUrl(clean(file.media_id)), label = `${fa('fa-paperclip')}<span>${esc(clean(file.file_name || file.name))}</span>`; return url ? `<a class="ck-file" href="${esc(url)}" target="_blank" rel="noopener">${label}</a>` : `<span class="ck-file">${label}</span>`; }).join('')}</div>` : ''
    ].join('');
  }
  /** What the visitor was looking at when they wrote (website and portal chat). */
  function pageHtml(item){
    const page = object(item.metadata.page_context), title = clean(page.tab_label || page.title);
    if (!item.inbound || !title) return '';
    const shot = clean(object(page.snapshot).public_url);
    return `<div class="ck-page" title="${esc(t('kit_was_viewing', 'What they were looking at'))}">${shot ? `<a href="${esc(shot)}" target="_blank" rel="noopener"><img src="${esc(shot)}" alt="" loading="lazy"></a>` : fa('fa-window-maximize')}<span>${esc(title)}</span></div>`;
  }
  const linkify = (html) => html.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]}'"]/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);

  function sendState(item){
    if (item.status === 'failed') return `<span class="ck-state failed" role="alert" title="${esc(item.error)}">${fa('fa-circle-exclamation')}${esc(t('kit_not_sent', 'Not sent'))}<button type="button" data-retry="${esc(item.key)}">${esc(t('kit_try_again', 'Try again'))}</button><button type="button" data-discard="${esc(item.key)}">${esc(t('kit_remove', 'Remove'))}</button></span>`;
    return `<span class="ck-state" role="status">${esc(t('kit_sending', 'Sending…'))}</span>`;
  }

  /** A text or a chat: bubbles, grouped by who wrote them, with the name and time once under each group. */
  function bubblesHtml(detail, waiting, fresh){
    const items = [...detail.messages, ...waiting.map((item) => ({ id:item.key, inbound:false, internal:item.note, who:t('kit_you', 'You'), text:item.text, at:item.created_at, metadata:item.audio && item.audio.public_url ? { audio_note:item.audio } : {}, preview:item.preview, pending:item, recipients:[], notice:item.notice }))];
    const several = detail.people.length > 1;
    const out = [];
    let day = '';
    items.forEach((item, index) => {
      const today = dayLabel(item.at);
      if (today !== day) { day = today; out.push(`<div class="ck-day" data-key="day:${esc(today)}">${esc(today)}</div>`); }
      const next = items[index + 1];
      const last = !next || next.inbound !== item.inbound || next.internal !== item.internal || next.who !== item.who || new Date(next.at) - new Date(item.at) > 300000 || dayLabel(next.at) !== today || item.failed || item.pending;
      const kind = item.internal ? 'note' : item.inbound ? 'in' : 'out';
      const stop = item.inbound && ['stop', 'opt_out', 'opted_out', 'unsubscribe'].includes(item.keyword);
      out.push(`<div class="ck-msg ${kind}${last ? ' last' : ''}${item.pending ? ' pending' : ''}${item.failed || item.pending?.status === 'failed' ? ' failed' : ''}${fresh.has(item.id) ? ' is-new' : ''}" data-key="${esc(item.id)}">${item.text ? `<span class="ck-words">${linkify(esc(item.text))}</span>` : ''}${item.notice ? `<span class="ck-appended" title="${esc(t('kit_notice_added', 'Added to the first text you send someone'))}">${esc(item.notice)}</span>` : ''}${item.preview ? `<span class="ck-image"><img src="${esc(item.preview)}" alt=""></span>` : ''}${mediaHtml(item)}</div>`);
      const page = pageHtml(item);
      if (page) out.push(`<div class="ck-page-wrap" data-key="page:${esc(item.id)}">${page}</div>`);
      if (stop) out.push(`<div class="ck-event danger" data-key="stop:${esc(item.id)}">${fa('fa-ban')}${esc(t('kit_opted_out_event', 'Opted out of texts'))}</div>`);
      if (last) {
        const who = item.internal ? `${esc(firstName(item.who))} · ${esc(t('kit_team_only', 'team only'))}` : item.inbound ? (several ? esc(item.who) : '') : item.ai ? `${fa('fa-robot')}${esc(item.who)}` : esc(item.who);
        out.push(`<div class="ck-meta ${kind}" data-key="meta:${esc(item.id)}">${item.pending ? sendState(item.pending) : `${who ? `<span>${who}</span>` : ''}<time datetime="${esc(item.at)}">${esc(clock(item.at))}</time>${item.failed ? `<span class="ck-state failed">${fa('fa-circle-exclamation')}${esc(t('kit_not_delivered', 'Not delivered'))}</span>` : ''}`}</div>`);
      }
    });
    if (detail.live?.typing) out.push('<div class="ck-typing" data-key="typing" role="status"><i></i><i></i><i></i></div>');
    return out.join('');
  }

  /** Plain-text mail keeps the history it quotes behind ••• */
  function mailBody(item){
    const render = root.FirstMateChannels?.composerWidgets?.renderBody;
    if (clean(item.metadata.email_format) === 'markdown' && render) return `<div class="ck-rich">${render({ text:item.text })}</div>`;
    const lines = item.text.split(/\r?\n/), at = lines.findIndex((line, index) => index > 0 && (/^\s*>/.test(line) || /^On .{4,200}wrote:\s*$/.test(line.trim())));
    if (at <= 0) return linkify(esc(item.text));
    return `${linkify(esc(lines.slice(0, at).join('\n').trimEnd()))}<details class="ck-quoted"><summary aria-label="${esc(t('kit_earlier', 'Earlier messages'))}">•••</summary><div>${esc(lines.slice(at).join('\n'))}</div></details>`;
  }
  /** An email thread: a card per email, the newest open and earlier ones folded to a line. */
  function mailHtml(detail, waiting, fresh, opened){
    const items = [...detail.messages, ...waiting.map((item) => ({ id:item.key, inbound:false, who:t('kit_you', 'You'), address:'', text:item.text, subject:item.subject || '', at:item.created_at, recipients:item.recipients || [], metadata:{ email_format:'markdown', email_attachments:item.files.map((file) => ({ file_name:file.name })) }, pending:item }))];
    const subjectKey = (value) => clean(value).replace(/^((re|fwd?):\s*)+/i, '').toLowerCase();
    return items.map((item, index) => {
      const newest = index === items.length - 1, open = newest || opened.has(item.id);
      const to = item.recipients.filter((person) => clean(person.type) !== 'bcc').map((person) => clean(person.name) || clean(person.address)).filter(Boolean).join(', ');
      return `<article class="ck-mail${open ? ' open' : ''}${item.inbound ? '' : ' out'}${item.pending ? ' pending' : ''}${item.failed || item.pending?.status === 'failed' ? ' failed' : ''}${fresh.has(item.id) ? ' is-new' : ''}" data-key="${esc(item.id)}">
        <button type="button" class="ck-mail-head" data-mail="${esc(item.id)}" aria-expanded="${open}" ${newest ? 'tabindex="-1"' : ''}>${avatar(item.who)}<span class="ck-mail-who"><strong>${esc(item.who)}</strong><small class="ck-mail-to">${esc(to ? t('kit_to', 'to {names}', { names:to }) : item.address)}</small><small class="ck-mail-line">${esc(oneLine(item.text).slice(0, 180))}</small></span></button>
        <span class="ck-mail-at">${item.pending ? sendState(item.pending) : `${item.failed ? `<span class="ck-state failed">${fa('fa-circle-exclamation')}${esc(t('kit_not_delivered', 'Not delivered'))}</span>` : ''}<time datetime="${esc(item.at)}">${esc(shortTime(item.at))}</time>`}</span>
        <div class="ck-mail-fold"><div><div class="ck-mail-body">${item.subject && subjectKey(item.subject) !== subjectKey(detail.subject) ? `<b class="ck-mail-subject">${esc(item.subject)}</b>` : ''}${mailBody(item)}${mediaHtml(item)}</div></div></div>
      </article>`;
    }).join('');
  }
  const SKELETON = `<div class="ck-skeleton" data-key="loading" aria-hidden="true">${'<span></span>'.repeat(4)}</div>`;

  // ---- The inbox -------------------------------------------------------------------------------------------------------------

  function mount(host, options = {}){
    const surface = options.surface || 'portal', mountId = id(), draftName = options.solo ? `${surface}:${mountId}` : surface;
    const project = () => clean(typeof options.projectId === 'function' ? options.projectId() : options.projectId);
    const s = {
      views:[EVERY_OPEN], view:clean(options.view) || 'inbox', channel:clean(options.channel), query:'', hits:[], hitsFor:'',
      rows:[], older:[], cursor:'', chats:[], upcoming:[], loadedFor:'', error:'', more:false,
      active:null, compose:false, active_:true, chatFeatures:{}, chatStatus:'', people:new Map(), seen:new Map(), destroyed:false, tick:0
    };
    const el = document.createElement('section');
    el.className = 'ck';
    el.dataset.surface = surface;
    el.dataset.pane = 'list';
    // `solo` is one conversation, or one new message, without the list around it (a widget).
    if (options.solo) el.dataset.solo = '';
    el.setAttribute('aria-label', t('kit_inbox', 'Inbox'));
    el.innerHTML = `
      <div class="ck-list">
        <div class="ck-bar">
          <div class="ck-bar-main">
            <button type="button" class="ck-view" data-view aria-haspopup="menu" aria-expanded="false"></button>
            <div class="ck-channels" data-channels role="group" aria-label="${esc(t('kit_channels', 'Channels'))}"></div>
            <button type="button" class="ck-icon" data-types aria-haspopup="true" aria-label="${esc(t('kit_filter', 'Filter'))}" title="${esc(t('kit_filter', 'Filter'))}" hidden>${fa('fa-filter')}</button>
            <button type="button" class="ck-icon" data-search aria-label="${esc(t('kit_search', 'Search'))}" title="${esc(t('kit_search', 'Search'))}">${fa('fa-magnifying-glass')}</button>
          </div>
          <label class="ck-search" inert>${fa('fa-magnifying-glass')}<input type="search" autocomplete="off" enterkeyhint="search" spellcheck="false" placeholder="${esc(t('kit_search', 'Search'))}" aria-label="${esc(t('kit_search_all', 'Search conversations'))}" data-query><button type="button" class="ck-icon" data-search-close aria-label="${esc(t('kit_close_search', 'Close search'))}">${fa('fa-xmark')}</button></label>
        </div>
        <div class="ck-rows" data-rows></div>
      </div>
      <div class="ck-pane" data-pane></div>`;
    host.replaceChildren(el);
    const $ = (selector) => el.querySelector(selector);
    const rowsEl = $('[data-rows]'), paneEl = $('[data-pane].ck-pane');
    let layer = null;

    // ---- views and channels
    const view = () => s.views.find((entry) => entry.id === s.view) || s.views[0] || EVERY_OPEN;
    const channels = () => Object.keys(CHANNELS).filter((channel) => channelOn(channel, surface));
    const shownViews = () => s.views.filter((entry) => (!arr(entry.surfaces).length || entry.surfaces.includes(surface === 'widget' ? (project() ? 'project' : 'portal') : surface))
      && (!entry.channel || channelOn(entry.channel, surface)) && (!entry.missed || can('comms.voice')) && (entry.source !== 'upcoming' || channelOn('email', surface) || channelOn('sms', surface)) && (hub() || !(entry.snoozed || entry.source || entry.channel === 'call')));
    const channel = () => view().channel || s.channel;
    /** The channels offered as buttons beside the view; a list too narrow for them offers them in the view's menu. */
    function channelPicks(){
      const now = view(), on = channels();
      return now.channel || now.source === 'upcoming' && on.length < 3 || on.length < 2 ? [] : on.filter((entry) => now.source !== 'upcoming' || ['email', 'sms'].includes(entry));
    }
    const tight = () => el.hasAttribute('data-tight');
    function paintBar(){
      const now = view(), picks = channelPicks(), only = tight() && picks.includes(s.channel) ? s.channel : '';
      patch($('.ck-bar-main [data-view]'), `${fa(only ? CHANNELS[only].icon : clean(now.icon) || 'fa-inbox')}<span>${esc(only && now.id === 'inbox' ? CHANNELS[only].label() : viewLabel(now))}</span>${fa('fa-chevron-down')}`);
      const list = $('[data-channels]');
      patch(list, picks.map((entry) => `<button type="button" class="ck-icon" data-channel="${entry}" data-key="${entry}" aria-pressed="${s.channel === entry}" aria-label="${esc(CHANNELS[entry].label())}" title="${esc(CHANNELS[entry].label())}">${fa(CHANNELS[entry].icon)}</button>`).join(''), { key:patchKey });
      list.dataset.count = picks.length;
    }
    function setView(next, { push = true, load = true } = {}){
      if (!s.views.some((entry) => entry.id === next) && next !== s.view) return;
      const changed = next !== s.view;
      s.view = next;
      if (view().channel) s.channel = '';
      paintBar();
      if (changed) { s.older = []; s.cursor = ''; if (push) route(true); if (load) void reload(); }
    }
    function setChannel(next, { push = true } = {}){
      const value = CHANNELS[next] ? next : '';
      if (value === s.channel) return;
      s.channel = value; s.older = []; s.cursor = '';
      paintBar(); paintRows({ swap:true });
      if (push) route(false);
      void reload();
      search();
    }
    function route(push){ options.onRoute?.({ view:s.view === 'inbox' ? '' : s.view, channel:s.channel, conversation:s.active?.id || (s.compose ? 'new' : ''), conversationChannel:s.active?.channel || '' }, { push:!!push }); changed(); }

    // ---- reading the list
    // The view read with, too: until the views have loaded that is every open one, whichever was asked for, and a late
    // answer to that read is not this view's list.
    const listKey = () => `${s.view}|${view().id}|${s.channel}|${project()}`;
    function params(extra){
      const now = view();
      return { limit:50, project_id:project(), channel:channel(), status:clean(now.status), owner:clean(now.owner), snoozed:now.snoozed ? 'true' : '', needs_reply:now.needs_reply ? 'true' : '', missed:now.missed ? 'true' : '', ...extra };
    }
    const wantsChats = () => liveChat(surface) && !project() && view().source !== 'upcoming' && !view().snoozed && !view().missed && ['', 'webchat'].includes(channel());
    async function readChats(){
      const query = new URLSearchParams();
      if (view().status === 'closed') query.set('status', 'closed');
      const open = s.active?.channel === 'webchat' ? details.get(s.active.id) : null;
      if (open?.live) { query.set('active', open.id); if (open.cursor) query.set('after', open.cursor); }
      const data = await chat(`inbox?${query}`);
      s.chatFeatures = object(data.features); s.chatStatus = clean(data.live_status);
      if (s.chatFeatures.voice?.mode) voice.webchat = s.chatFeatures.voice.mode;
      arr(data.online_users).forEach((person) => s.people.set(clean(person.user_id), clean(person.user_name)));
      s.chats = arr(data.conversations).map((row) => { arr(row.viewers).forEach((viewer) => s.people.set(clean(viewer.user_id), clean(viewer.user_name))); return chatRow(row); });
      if (open && data.thread?.conversation_id === open.id) followChat(open, data.thread);
    }
    /** The open chat follows the list's read: its new messages, typing, who has it. */
    function followChat(detail, thread){
      const known = new Set(detail.messages.map((item) => item.id)), fresh = arr(thread.messages).map((item) => message(item, 'webchat')).filter((item) => !known.has(item.id));
      detail.messages.push(...fresh);
      if (thread.cursor) detail.cursor = thread.cursor;
      const row = s.chats.find((entry) => entry.id === detail.id);
      if (row) {
        const changed = row.owner !== detail.owner || row.live.ai !== detail.live.ai || row.status !== detail.status;
        Object.assign(detail, { owner:row.owner, status:row.status }); Object.assign(detail.live, { ai:row.live.ai, typing:row.live.typing, online:row.live.online, viewers:row.live.viewers });
        if (changed && layer?.detail === detail) layer.paint();
      }
      if (layer?.detail === detail) layer.paintMessages();
    }
    async function read({ quiet = false } = {}){
      const asked = listKey(), now = view();
      // A new project that is not saved yet has no conversations of its own.
      if (surface === 'project' && !project()) { s.rows = []; s.chats = []; s.upcoming = []; s.loadedFor = asked; return; }
      if (now.source === 'upcoming') {
        if (!hub() || (quiet && Date.now() - (s.upcomingAt || 0) < 30000)) return;
        s.upcomingAt = Date.now();
        const data = await comms().upcoming(orgId());
        if (asked !== listKey()) return;
        s.upcoming = arr(data?.messages).map(upcomingRow).filter((row) => !project() || row.project_id === project());
      } else {
        const chats = wantsChats();
        // Comms rows change more slowly than a live chat: every second quiet tick.
        const jobs = [chats ? readChats() : (s.chats = [], null), hub() && (!chats || channel() !== 'webchat') && (!quiet || !chats || s.tick % 2 === 0) ? comms().inbox(orgId(), params()).then((data) => {
          if (asked !== listKey()) return;
          s.rows = arr(data?.conversations).map(commsRow);
          if (!s.older.length) s.cursor = clean(data?.next_cursor);
        }) : null];
        const results = await Promise.allSettled(jobs);
        const failed = results.find((result) => result.status === 'rejected');
        if (failed && results.every((result, index) => !jobs[index] || result.status === 'rejected')) throw failed.reason;
      }
      if (asked === listKey()) { s.loadedFor = asked; s.error = ''; }
    }
    async function reload(){
      const asked = listKey(), swap = s.loadedFor !== asked;
      if (swap) paintRows({ swap:true });
      try { await read(); } catch (error) { if (asked === listKey()) s.error = error?.message || t('kit_failed', 'Something went wrong.'); }
      if (!s.destroyed && asked === listKey()) { paintRows({ swap }); fill(); }
    }
    /** A page that leaves the list short (the host's own filter) is followed by the next one, as scrolling would ask. */
    function fill(){ if (s.cursor && rowsEl.clientHeight && rowsEl.scrollHeight - rowsEl.clientHeight < 60) void readMore(); }
    async function readMore(){
      if (!s.cursor || s.more || (surface === 'project' && !project()) || s.query || view().source === 'upcoming' || !hub()) return;
      s.more = true;
      const asked = listKey();
      try {
        const data = await comms().inbox(orgId(), params({ before:s.cursor }));
        if (asked !== listKey()) return;
        s.older.push(...arr(data?.conversations).map(commsRow));
        s.cursor = clean(data?.next_cursor);
        paintRows();
        setTimeout(fill, 0);
      } catch (_) { /* scrolling again asks again */ } finally { s.more = false; }
    }
    async function poll(){
      if (s.destroyed || !s.active_ || s.busy) return;
      s.busy = true; s.tick += 1;
      try {
        await read({ quiet:true });
        paintRows();
        if (layer?.refresh && s.tick % (liveChat(surface) ? 2 : 1) === 0) await layer.refresh();
      } catch (_) { /* the next tick asks again; what is shown stays */ } finally { s.busy = false; }
    }

    // ---- the list
    function rows(){
      const now = view();
      if (now.source === 'upcoming') return s.upcoming.filter((row) => !s.channel || row.channel === s.channel).sort((a, b) => a.at.localeCompare(b.at));
      const live = wantsChats(), seen = new Set(), out = [];
      const mine = (row) => now.owner === 'me' ? row.owner === userId() || arr(row.live?.viewers).some((viewer) => viewer.user_id === userId()) : now.owner === 'none' ? !row.owner : true;
      for (const row of [...(live ? s.chats : []), ...s.rows, ...s.older]) {
        if (seen.has(row.id) || !channelOn(row.channel, surface) || (channel() && row.channel !== channel())) continue;
        if (row.channel === 'webchat' && live && !row.live) continue;
        if (row.live && (!mine(row) || (now.needs_reply && (row.outbound || row.live.ai)))) continue;
        // What was just resolved, assigned or snoozed leaves at once; the next read says the same.
        if (row.gone) continue;
        seen.add(row.id); out.push(row);
      }
      for (const item of pending) if (item.isNew && item.surface === surface && item.project === project()) out.push({ id:item.key, channel:item.channel, name:item.name, preview:item.subject || oneLine(item.text), at:item.created_at, pending:item, words:'' });
      return out.sort((a, b) => clean(b.at).localeCompare(clean(a.at)));
    }
    const terms = () => key(s.query).split(/\s+/).filter(Boolean);
    function marks(row){
      const out = [];
      if (row.pending) return row.pending.status === 'failed' ? `<span class="ck-mark danger" title="${esc(t('kit_not_sent', 'Not sent'))}">${fa('fa-circle-exclamation')}</span>` : `<span class="ck-mark">${fa('fa-circle-notch fa-spin')}</span>`;
      if (row.failed) out.push(`<span class="ck-mark danger" title="${esc(t('kit_not_delivered', 'Not delivered'))}">${fa('fa-circle-exclamation')}</span>`);
      if (row.audience === 'supplier') out.push(`<span class="ck-mark" title="${esc(t('kit_supplier', 'Supplier'))}">${fa('fa-store')}</span>`);
      if (row.sms_status?.state === 'opted_out') out.push(`<span class="ck-mark danger" title="${esc(t('kit_opted_out', 'Opted out of texts'))}">${fa('fa-ban')}</span>`);
      if (row.live?.ai) out.push(`<span class="ck-mark" title="${esc(t('kit_ai_replying', 'The assistant is replying'))}">${fa('fa-robot')}</span>`);
      if (row.snoozed_until && new Date(row.snoozed_until) > new Date()) out.push(`<span class="ck-mark" title="${esc(whenLabel(row.snoozed_until))}">${fa('fa-clock')}</span>`);
      if (row.owner && row.owner !== userId() && row.channel !== 'call') { const name = s.people.get(row.owner) || clean(root.FirstMateUsers?.name?.(row.owner)); out.push(`<span class="ck-mark" title="${esc(name || t('kit_assigned', 'Assigned'))}">${name ? esc(firstName(name)) : fa('fa-user-check')}</span>`); }
      return out.join('');
    }
    function rowHtml(row){
      const current = !!s.active && s.active.id === row.id, typing = row.live?.typing;
      const waiting = row.live?.waiting && row.status === 'open' ? (Date.now() - new Date(row.live.waiting)) / 1000 > 180 : false;
      const text = typing ? t('kit_typing', 'typing…') : row.preview || (row.channel === 'email' ? t('kit_no_subject', 'No subject') : '');
      const inner = `${avatar(row.name, row.missed ? '' : row.channel)}${row.missed ? `<span class="ck-missed">${fa('fa-phone-slash')}</span>` : ''}${row.live?.online ? '<span class="ck-online"></span>' : ''}
        <span class="ck-row-main"><span class="ck-row-top"><strong>${esc(row.name || t('kit_unknown', 'Unknown'))}</strong>${row.project_title && surface !== 'project' && row.project_title !== row.name ? `<small>${esc(row.project_title)}</small>` : ''}<time class="${waiting ? 'late' : ''}" datetime="${esc(row.at)}">${esc(row.upcoming ? whenLabel(row.at) : shortTime(row.at))}</time></span>
        <span class="ck-row-sub"><span class="ck-row-text${typing ? ' typing' : ''}">${row.outbound && !typing && row.channel !== 'call' ? `${fa('fa-reply')}` : ''}${esc(text)}</span>${marks(row)}${row.unread && !current ? `<span class="ck-unread" role="img" aria-label="${esc(t('kit_unread', 'Unread'))}"></span>` : ''}</span></span>`;
      if (row.upcoming && !row.project_id) return `<div class="ck-row" data-key="${esc(row.id)}">${inner}</div>`;
      return `<button type="button" class="ck-row${row.unread && !current ? ' unread' : ''}" data-key="${esc(row.id)}" data-row-channel="${esc(row.channel)}" aria-current="${current}">${inner}</button>`;
    }
    function emptyHtml(){
      const now = view();
      const [icon, words] = s.query ? ['fa-magnifying-glass', t('kit_no_matches', 'No matches')] : now.id === 'inbox' && !s.channel && channels().some((entry) => entry !== 'call') ? ['fa-inbox', t('kit_no_messages', 'No messages yet')] : [clean(now.icon) || 'fa-inbox', t('kit_nothing', 'Nothing here')];
      return `<div class="ck-empty" data-key="empty">${fa(icon)}<span>${esc(words)}</span></div>`;
    }
    function paintRows({ swap = false } = {}){
      if (s.destroyed) return;
      const loaded = s.loadedFor === listKey(), needle = terms();
      // Another channel of the same view filters what is here at once; the read that follows fills it in.
      let list = loaded || s.loadedFor.split('|')[0] === s.view ? rows() : [];
      // The host's own filter (a project's: customers, suppliers, other kinds of contact).
      const typed = $('[data-types]'), types = options.types;
      const useful = !!types?.useful?.(list), pressed = String(!!types?.on?.());
      if (typed.hidden === useful) typed.hidden = !useful;
      if (typed.getAttribute('aria-pressed') !== pressed) typed.setAttribute('aria-pressed', pressed);
      if (!typed.hidden) list = list.filter((row) => row.pending || types.shown(row));
      if (needle.length) list = list.filter((row) => needle.every((term) => row.words.includes(term)));
      const shown = new Set(list.map((row) => row.id));
      const hits = needle.length && s.hitsFor === s.query.trim() ? s.hits.filter((hit) => hit.id && !shown.has(hit.id) && channelOn(hit.channel, surface) && (shown.add(hit.id), true)) : [];
      const html = s.error && !list.length ? `<div class="ck-empty" data-key="error" role="alert">${fa('fa-triangle-exclamation')}<span>${esc(s.error)}</span><button type="button" class="ck-btn" data-again>${esc(t('kit_try_again', 'Try again'))}</button></div>`
        : list.length || hits.length ? [...list, ...hits].map(rowHtml).join('')
          : !loaded ? [1, 2, 3].map((n) => `<div class="ck-row-skeleton" data-key="loading${n}" aria-hidden="true"></div>`).join('') : emptyHtml();
      if (html === s.drawn && !swap) return;
      const same = !swap && s.drawnFor === `${listKey()}|${s.query}`;
      s.drawn = html; s.drawnFor = `${listKey()}|${s.query}`;
      // A few rows joining or leaving the list someone is looking at move; a different list fades in whole.
      const next = new Set([...list, ...hits].map((row) => row.id));
      const leaving = same ? [...rowsEl.children].filter((node) => node.classList.contains('ck-row') && !next.has(node.dataset.key) && !node.dataset.leaving) : [];
      const move = same && leaving.length <= 3;
      if (move) leaving.forEach(leaveRow);
      const { added } = patch(rowsEl, html, { key:patchKey, preserve:['data-leaving'], keep:(node) => move && !!node.dataset.leaving });
      const joined = added.filter((node) => node.classList?.contains('ck-row'));
      if (same && joined.length <= 3) joined.forEach(joinRow);
      else if (swap) replay(rowsEl, 'is-swapping');
    }

    // ---- searching: the list filters at once, then older messages that match join it
    let searchTimer = 0, searchTicket = 0;
    function showSearch(on){
      const bar = $('.ck-bar'), box = $('.ck-search');
      bar.classList.toggle('is-searching', on);
      box.inert = !on; $('.ck-bar-main').inert = on;
      if (on) box.querySelector('input').focus({ preventScroll:true });
      else { box.querySelector('input').value = ''; if (s.query) { s.query = ''; s.hits = []; s.hitsFor = ''; paintRows({ swap:true }); } }
    }
    function search(){
      clearTimeout(searchTimer);
      const query = s.query.trim(), ticket = ++searchTicket;
      if (query.length < 2 || !hub() || !can('comms.search')) return;
      searchTimer = setTimeout(async () => {
        try {
          const data = await comms().search(orgId(), { q:query, limit:30, project_id:project(), channel:channel() });
          if (ticket !== searchTicket || s.destroyed) return;
          s.hits = arr(data?.results).map(hitRow); s.hitsFor = query;
          paintRows();
        } catch (_) { /* what is loaded still filters */ }
      }, 300);
    }

    // ---- the pane: one layer at a time, the old one leaving as the new one arrives
    function setPane(open){ if (el.dataset.pane !== open) { el.dataset.pane = open; tell(); } }
    /** A small inbox with a conversation open is all conversation: the host folds its header away. */
    function tell(){ options.onReading?.(el.dataset.size === 'small' && el.dataset.pane === 'open'); }
    function show(next, { back = false } = {}){
      const old = layer;
      layer = next;
      if (old) {
        old.el.inert = true;
        const drop = () => { old.destroy?.(); old.el.remove(); };
        if (next) { old.el.classList.add(back ? 'to-right' : 'is-leaving'); after(old.el, drop, 160); }
        else after(old.el, drop, 260);
      }
      if (next) {
        if (old) next.el.classList.add('is-entering');
        paneEl.appendChild(next.el);
        setTimeout(() => next.el.classList.remove('is-entering'), 320);
      }
      paneEl.classList.toggle('has-layer', !!next);
      setPane(next ? 'open' : 'list');
    }
    function close({ push = true } = {}){
      if (!layer || options.solo) return;
      const from = s.active?.id;
      s.active = null; s.compose = false;
      show(null);
      paintRows();
      if (from) [...rowsEl.children].find((node) => node.dataset.key === from)?.focus?.({ preventScroll:true });
      if (push) route(true);
    }
    const blank = document.createElement('div');
    blank.className = 'ck-blank';
    blank.innerHTML = fa('fa-inbox');
    paneEl.appendChild(blank);

    function rowFor(conversation){ return [...s.chats, ...s.rows, ...s.older].find((row) => row.id === conversation) || null; }
    function open(conversation, channelName, { push = true, focus = false } = {}){
      const target = clean(conversation);
      if (!target) return;
      const waiting = pending.find((item) => item.key === target);
      const row = rowFor(target) || (waiting ? { channel:waiting.channel } : null);
      const kind = clean(channelName) || row?.channel || details.get(target)?.channel || (target.startsWith('call_') ? 'call' : hub() ? '' : 'webchat');
      if (s.active?.id === target && layer) return;
      s.active = { id:target, channel:kind }; s.compose = false;
      show(kind === 'call' ? callLayer(target, row) : conversationLayer(target, kind, row, waiting, { focus }));
      layer.arrived?.();
      paintRows();
      if (push) route(true);
    }

    // ---- a call
    function callLayer(target, row){
      const node = document.createElement('div');
      node.className = 'ck-layer ck-call';
      node.innerHTML = `<header class="ck-head"><button type="button" class="ck-icon ck-back" data-back aria-label="${esc(t('kit_back', 'Back'))}">${fa('fa-chevron-left')}</button>${avatar(row?.name || '', 'call')}<span class="ck-head-who"><strong data-call-name>${esc(row?.name || t('kit_call', 'Call'))}</strong><small data-call-sub>${esc([addressLabel(row?.address), surface === 'project' ? '' : row?.project_title].filter(Boolean).join(' · '))}</small></span><app-slot data-slot></app-slot></header><div class="ck-call-body" data-call>${SKELETON}</div>`;
      const slot = mountSlot(node, () => ({ channel:'call', status:'', owner:'', snoozed:false, phone:false, project:row?.project_id || '' }));
      let handle = null, gone = false;
      const me = { el:node, kind:'call', row, slot, refresh:() => handle?.refresh?.(), destroy(){ gone = true; slot?.destroy?.(); handle?.destroy?.(); } };
      void calls().then((workspace) => {
        if (gone || !workspace?.mountCall) return;
        handle = workspace.mountCall(node.querySelector('[data-call]'), { callId:target, projectId:project(), onBack:() => close(), onChange:() => void reload(), onLoad:(call) => { if (row || gone || !node.isConnected) return; row = me.row = { name:clean(call.customer_name) || addressLabel(call.customer_number), address:clean(call.customer_number), contact_id:clean(call.contact_id), project_id:clean(call.project_id), project_title:'' }; node.querySelector('[data-call-name]').textContent = row.name || t('kit_call', 'Call'); node.querySelector('[data-call-sub]').textContent = row.name === addressLabel(row.address) ? '' : addressLabel(row.address); node.querySelector('.ck-avatar')?.replaceWith(document.createRange().createContextualFragment(avatar(row.name, 'call'))); slot?.update?.(); } });
      });
      node.querySelector('[data-back]').addEventListener('click', () => close());
      return me;
    }

    // ---- an open conversation's buttons (the slot)
    function mountSlot(node, facts){
      const place = node.querySelector('[data-slot]');
      if (!root.AppSlots?.has?.('comms.conversation.header.end')) { root.AppSlots?.ready?.then?.(() => { if (node.isConnected && layer?.el === node && !layer.slot) layer.slot = mountSlot(node, facts); }); return null; }
      const slot = root.AppSlots.mount(place, 'comms.conversation.header.end', { context:{ comms:{ ...facts(), surface, mount:mountId } } });
      const update = () => slot.update({ comms:{ ...facts(), surface, mount:mountId } });
      return { update, destroy:slot.destroy };
    }

    // ---- a conversation
    function conversationLayer(target, kind, row, waiting, { focus = false } = {}){
      const node = document.createElement('div');
      node.className = 'ck-layer';
      node.innerHTML = `
        <header class="ck-head"><button type="button" class="ck-icon ck-back" data-back aria-label="${esc(t('kit_back', 'Back'))}">${fa('fa-chevron-left')}</button><button type="button" class="ck-head-open" data-details aria-haspopup="dialog" aria-expanded="false"></button><app-slot data-slot></app-slot></header>
        <div class="ck-notices" data-notices></div>
        <div class="ck-messages" data-messages tabindex="-1"></div>
        <div class="ck-foot" data-foot></div>`;
      const at = (selector) => node.querySelector(selector);
      const scroll = at('[data-messages]'), foot = at('[data-foot]');
      const opened = new Set(), shown = new Map();
      let composer = null, footKind = '', failed = '', gone = false;
      const me = { el:node, kind:'conversation', id:target, detail:details.get(target) || null, slot:null };
      const who = () => { const people = me.detail?.people || []; return people.length ? people.map((person) => clean(person.name) || addressLabel(person.address)).join(', ') : row?.name || waiting?.name || ''; };
      const phoneOf = () => clean(me.detail?.people.map((person) => person.phone || (isPhone(person.address) ? person.address : '')).find(Boolean) || (isPhone(row?.address) ? row.address : ''));
      const facts = () => ({ channel:kind, live:liveHere(), status:clean(me.detail?.status || row?.status) || 'open', owner:!((me.detail || row)?.owner) ? 'none' : (me.detail || row).owner === userId() ? 'me' : 'other', snoozed:!!me.detail?.snoozed_until && new Date(me.detail.snoozed_until) > new Date(), phone:hub() && !!(phoneOf() || me.detail?.contact_id || me.detail?.project_id), project:clean(me.detail?.project_id) });

      function paintHead(){
        const detail = me.detail, title = who() || t('kit_unknown', 'Unknown');
        const line = kind === 'email' ? [detail?.subject || row?.subject || waiting?.subject || ''] : kind === 'webchat' ? [detail?.live?.portal ? t('kit_portal', 'Customer portal') : detail?.live ? pageName(detail.live.url) : ''] : [detail?.people?.length > 1 ? '' : addressLabel(detail?.people?.[0]?.address || row?.address)];
        if (surface !== 'project') line.push(clean(detail?.project_title || row?.project_title));
        patch(at('[data-details]'), `${avatar(title, kind)}${detail?.live?.online ? '<span class="ck-online"></span>' : ''}<span class="ck-head-who"><strong>${esc(title)}</strong><small>${esc(line.filter(Boolean).filter((part) => part !== title).join(' · '))}</small></span>`);
        if (detail || row) { if (me.slot) me.slot.update(); else me.slot = mountSlot(node, facts); }
      }
      function paintNotices(){
        const detail = me.detail, list = [];
        if (detail) {
          const other = detail.owner && detail.owner !== userId() ? s.people.get(detail.owner) || t('kit_teammate', 'A teammate') : '';
          if (detail.live?.ai) list.push(['ai', 'fa-robot', t('kit_ai_replying', 'The assistant is replying'), maySend('webchat', true) ? 'takeover' : '', t('kit_take_over', 'Take over')]);
          else if (detail.live && other) list.push(['claimed', 'fa-lock', t('kit_has_this', '{name} has this', { name:firstName(other) }), maySend('webchat', true) ? 'claim' : '', t('kit_take_over', 'Take over')]);
          if (detail.snoozed_until && new Date(detail.snoozed_until) > new Date()) list.push(['snoozed', 'fa-clock', t('kit_snoozed_until', 'Snoozed until {time}', { time:whenLabel(detail.snoozed_until) }), may(CALLS) ? 'unsnooze' : '', t('kit_return', 'Return to inbox')]);
        }
        const place = at('[data-notices]'), first = place.childElementCount === 0 && !me.painted;
        const keep = new Set(list.map(([name]) => name));
        [...place.children].filter((item) => !keep.has(item.dataset.key) && !item.dataset.leaving).forEach(leaveRow);
        const { added } = patch(place, list.map(([name, icon, words, act, label]) => `<div class="ck-notice" data-key="${name}">${fa(icon)}<span>${esc(words)}</span>${act ? `<button type="button" class="ck-btn" data-do="${act}">${esc(label)}</button>` : ''}</div>`).join(''), { key:patchKey, preserve:['data-leaving'], keep:(item) => !!item.dataset.leaving });
        if (!first) added.forEach(joinRow);
      }
      function paintMessages({ toEnd = false, smooth = false } = {}){
        if (gone) return;
        const detail = me.detail, waitingHere = pending.filter((item) => item.conversation === target);
        if (!detail && !waitingHere.length) { patch(scroll, failed ? `<div class="ck-empty" data-key="error" role="alert">${fa('fa-triangle-exclamation')}<span>${esc(failed)}</span><button type="button" class="ck-btn" data-do="again">${esc(t('kit_try_again', 'Try again'))}</button></div>` : SKELETON, { key:patchKey }); return; }
        const shape = detail || { messages:[], people:[], subject:waiting?.subject || '' };
        const ids = [...shape.messages.map((item) => item.id), ...waitingHere.map((item) => item.key)], now = Date.now();
        const firstDraw = !shown.size;
        // What this person sent is already here as it was sending: stored, it takes that bubble's place and does not come in again.
        const sent = [...shown.keys()].some((one) => one.startsWith('pending:')), ours = new Set(shape.messages.filter((item) => !item.inbound).map((item) => item.id));
        ids.forEach((one) => { if (!shown.has(one)) shown.set(one, firstDraw || (sent && ours.has(one)) ? 0 : now); });
        const fresh = new Set(ids.filter((one) => now - shown.get(one) < 500));
        const nearEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
        patch(scroll, kind === 'email' ? mailHtml(shape, waitingHere, fresh, opened) : bubblesHtml(shape, waitingHere, fresh), { key:patchKey });
        const look = kind === 'email' ? 'mail' : 'bubbles';
        if (scroll.dataset.kind !== look) scroll.dataset.kind = look;
        root.FirstMateAudioNotes?.hydrate?.(scroll);
        if (firstDraw || toEnd || (nearEnd && fresh.size)) toNewest(smooth || (!firstDraw && !toEnd));
      }
      function toNewest(smooth){
        const last = scroll.lastElementChild;
        const top = kind === 'email' && last ? Math.max(0, last.offsetTop - 10) : scroll.scrollHeight;
        if (smooth && !reduced()) scroll.scrollTo({ top, behavior:'smooth' }); else scroll.scrollTop = top;
        scroll.querySelectorAll('.ck-image img').forEach((image) => { if (!image.complete) image.addEventListener('load', () => { if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < image.offsetHeight + 90) scroll.scrollTop = scroll.scrollHeight; }, { once:true }); });
      }

      /** Under the messages: the reply box, or the one reason there is none. */
      const liveHere = () => kind === 'webchat' && (me.detail ? !!me.detail.live : liveChat(surface) && !project());
      function paintFoot(){
        const detail = me.detail, opt = clean(detail?.sms_status?.state), live = liveHere();
        // Until the channel is known there is no box to draw; a channel that is off, or not this person's to answer, has none.
        const state = !kind ? 'wait' : detail?.status === 'closed' ? 'closed' : !channelOn(kind, surface) || !maySend(kind, live) ? 'none' : kind === 'sms' && opt === 'opted_out' ? 'opted_out' : kind === 'sms' && opt === 'no_consent' ? 'no_consent' : kind === 'sms' && channelState('sms') !== 'ready' ? `setup_${channelState('sms')}` : `reply:${kind}:${live}`;
        composer?.notice(noticeText()); composer?.sync();
        const offered = detail?.pending_draft, draft = draftFor(target);
        if (state.startsWith('reply') && offered && !clean(draft.body) && draft.offered !== offered.id) {
          Object.assign(draft, { body:offered.text, offered:offered.id, fromAssistant:offered.id });
          if (composer) { composer.setText(draft.body); composer.element.classList.add('is-drafted'); }
        }
        if (state === footKind) return;
        const first = !footKind || footKind === 'wait';
        footKind = state;
        const swap = () => {
          composer?.destroy(); composer = null;
          foot.replaceChildren();
          foot.hidden = state === 'none' || state === 'wait';
          if (state.startsWith('reply')) {
            composer = Composer().mount(foot, { channel:kind, draft, voice:voice[kind], note:live, notice:noticeText(), waiting:() => !me.detail && !waiting ? true : !!pending.find((item) => item.conversation === target && item.isNew), onSend:(ready) => reply(ready), onChange:() => { if (!clean(draft.body) && draft.fromAssistant) dismissDraft(draft); changed(); }, onTyping:live ? () => { chat(`conversations/${encodeURIComponent(target)}/typing`, {}).catch(() => {}); } : null });
            if (draft.fromAssistant) composer.element.classList.add('is-drafted');
            arrived();
          } else if (!foot.hidden) foot.innerHTML = footLine(state, detail);
        };
        if (first) swap(); else { morph(foot, swap); replay(foot, 'is-swapping'); }
      }
      /** The cursor goes into the box of a conversation somebody chose, once the box is on the page. */
      function arrived(){ if (focus && composer && node.isConnected && !coarse()) { composer.focus(); focus = false; } }
      const noticeText = () => kind === 'sms' ? clean(me.detail?.sms_status?.first_text_notice) : '';

      function paint(){ paintHead(); paintNotices(); paintFoot(); me.painted = true; }
      async function load({ quiet = false } = {}){
        if (waiting?.isNew && pending.includes(waiting)) return;
        try {
          const website = liveChat(surface) && !project(), readChat = async () => chatDetail(await chat(`conversations/${encodeURIComponent(target)}`));
          let live = kind === 'webchat' && website;
          let detail = live ? await readChat() : commsDetail(object((await comms().conversation(orgId(), target)).conversation));
          // Opened by its address, only the answer says it is a website chat.
          if (!live && website && detail.channel === 'webchat') { live = true; detail = await readChat(); }
          if (gone) return;
          kind = detail.channel || kind; if (s.active?.id === target) s.active.channel = kind;
          arr(detail.live?.viewers).forEach((viewer) => s.people.set(clean(viewer.user_id), clean(viewer.user_name)));
          failed = '';
          me.detail = detail; remember(detail);
          paint(); paintMessages();
          if (!quiet) {
            const listed = rowFor(target);
            if (listed) listed.unread = false;
            paintRows();
            if (!live && hub()) comms().customer(orgId(), 'conversation-workflow', { kind:'conversation', source_id:target, revision:detail.revision, action:'read' }).then((result) => { const next = Number(object(result?.workflow || result?.record || result).revision); if (next && me.detail) me.detail.revision = next; }).catch(() => {});
          }
          changed();
        } catch (error) {
          if (gone || quiet) return;
          failed = error?.message || t('kit_failed', 'Something went wrong.');
          paintMessages();
        }
      }

      function reply(ready){
        const detail = me.detail, draft = draftFor(target);
        const item = { key:`pending:${id()}`, conversation:target, channel:kind, name:who(), text:ready.text, note:ready.note, preview:ready.preview || '', audio:ready.audio, files:ready.files, recipients:kind === 'email' ? detail?.people : [], notice:noticeText(), draft:ready.draft, request:() => sendReply(detail, kind, ready, target), project:project(), surface, assistant:draft.fromAssistant || '' };
        draft.fromAssistant = '';
        deliver(item);
      }
      function dismissDraft(draft){ const drafted = draft.fromAssistant; draft.fromAssistant = ''; composer?.element.classList.remove('is-drafted'); if (drafted && me.detail?.project_id) comms().autoReplies.dismiss(orgId(), me.detail.project_id, drafted).catch(() => {}); }

      node.addEventListener('click', (event) => {
        const mail = event.target.closest('[data-mail]');
        if (mail) {
          const card = mail.closest('.ck-mail');
          if (card === [...scroll.querySelectorAll('.ck-mail')].pop()) return;
          const open = card.classList.toggle('open');
          mail.setAttribute('aria-expanded', String(open));
          if (open) opened.add(mail.dataset.mail); else opened.delete(mail.dataset.mail);
          return;
        }
        if (event.target.closest('[data-back]')) { close(); return; }
        const button = event.target.closest('[data-details]');
        if (button) { if (me.detail) showDetails(button, me.detail, kind); return; }
        const retry = event.target.closest('[data-retry]')?.dataset.retry, discard = event.target.closest('[data-discard]')?.dataset.discard;
        if (retry) { const item = pending.find((entry) => entry.key === retry); if (item) void deliver(item); return; }
        if (discard) { giveBack(discard); return; }
        const act = event.target.closest('[data-do]')?.dataset.do;
        if (!act) return;
        if (act === 'again') { failed = ''; paintMessages(); void load(); }
        else if (act === 'setup') void startSetup(kind || 'sms');
        else if (act === 'takeover') void chatAction(target, 'ai', { active:false });
        else if (act === 'claim') void chatAction(target, 'claim');
        else if (act === 'agreed') void agreed();
        else if (act === 'resubscribe') void putBack();
        else void workflow(act);
      });
      /** They told the business it may text them: the reply box is there at once, and goes again if that could not be saved. */
      async function agreed(){
        const detail = me.detail, before = detail?.sms_status;
        if (!detail) return;
        detail.sms_status = { ...object(before), state:'ok' }; focus = true; paintFoot();
        try { const answer = await comms().sms.agreed(orgId(), detail.people.map((person) => clean(person.address)).filter(Boolean), { conversation_id:target }); if (me.detail === detail && answer?.sms_status) detail.sms_status = answer.sms_status; }
        catch (error) { if (me.detail === detail) detail.sms_status = before; toast(t('kit_texts', 'Texts'), error.message); }
        if (!gone) paintFoot();
      }
      /** They opted out, and gave permission since: once a person here confirms that, the reply box is back. */
      async function putBack(){
        const detail = me.detail, status = detail && await resubscribe(detail.sms_status, detail.people.map((person) => clean(person.address)).filter(Boolean));
        if (!status) return;
        const row = rowFor(target);
        detail.sms_status = status; focus = true;
        if (row) row.sms_status = status;
        paintRows();
        if (!gone) { paintFoot(); void load(); }
      }
      /** A message that was not sent goes back where it was typed. */
      function giveBack(pendingKey){
        const index = pending.findIndex((entry) => entry.key === pendingKey);
        if (index < 0) return;
        const [item] = pending.splice(index, 1), draft = draftFor(target);
        if (item.isNew) { Object.assign(newDraft(draftName), item.draft); close({ push:false }); compose({ keep:true }); return; }
        if (!clean(draft.body) && !draft.files.length) { Object.assign(draft, item.draft); composer?.destroy(); footKind = ''; paintFoot(); }
        paintMessages();
      }

      Object.assign(me, {
        paint, paintMessages, facts, phoneOf, arrived, refresh:() => kind === 'webchat' && me.detail?.live ? null : load({ quiet:true }), reload:() => load({ quiet:true }),
        draft:(input) => { const draft = draftFor(target); draft.body = clean(input.text) ? String(input.text) : ''; if (composer) { composer.setText(draft.body); composer.focus(); } else { focus = true; } return true; },
        composerText:() => clean(draftFor(target).body), destroy(){ gone = true; me.slot?.destroy?.(); composer?.destroy(); }
      });
      paintHead(); paintFoot(); paintMessages();
      void load();
      if (kind === 'sms') void askPhoneStatus().then(() => { if (!gone) paintFoot(); });
      return me;
    }

    async function chatAction(target, action, body = {}){
      try {
        await chat(`conversations/${encodeURIComponent(target)}/${action}`, body);
        await layer?.reload?.();
        void reload();
      } catch (error) { toast(t('kit_chat', 'Chat'), error.message); }
    }

    // ---- assign, resolve, snooze: shown at once, put back if the server says no
    async function workflow(action, extra = {}){
      const detail = layer?.detail, target = s.active?.id;
      if (!detail || !target) return;
      if (detail.live) {
        if (action === 'assign') return chatAction(target, 'claim');
        if (action === 'unassign') return chatAction(target, 'release');
        if (action === 'resolve') return chatAction(target, 'close');
        return;
      }
      if (action === 'snooze' && !extra.snoozed_until) { pickSnooze(); return; }
      const before = { status:detail.status, owner:detail.owner, snoozed_until:detail.snoozed_until }, row = rowFor(target);
      const next = { resolve:{ status:'closed' }, reopen:{ status:'open' }, assign:{ owner:userId() }, unassign:{ owner:'' }, snooze:{ snoozed_until:extra.snoozed_until }, unsnooze:{ snoozed_until:'' } }[action];
      if (!next) return;
      Object.assign(detail, next);
      const now = view();
      const leaves = (next.status && clean(now.status) && now.status !== next.status) || (now.owner === 'none' && next.owner) || (now.owner === 'me' && next.owner === '') || (!now.snoozed && next.snoozed_until && now.status === 'open') || (now.snoozed && next.snoozed_until === '');
      if (row) { Object.assign(row, next); row.gone = leaves; }
      layer.paint(); paintRows();
      try {
        const send = (revision) => comms().customer(orgId(), 'conversation-workflow', { kind:'conversation', source_id:target, revision, action:action === 'unassign' ? 'assign' : action, ...(action === 'assign' ? { owner_user_id:userId() } : action === 'unassign' ? { owner_user_id:'' } : {}), ...extra });
        try { await send(detail.revision); } catch (error) {
          if (Number(error?.status) !== 409) throw error;
          detail.revision = Number(object((await comms().conversation(orgId(), target)).conversation).revision || 0);
          await send(detail.revision);
        }
        await layer?.reload?.();
        await read({ quiet:false }).catch(() => {});
        paintRows();
      } catch (error) {
        Object.assign(detail, before); if (row) { Object.assign(row, before); row.gone = false; }
        layer?.paint?.(); paintRows();
        toast(t('kit_conversation', 'Conversation'), error?.message);
      }
    }
    function pickSnooze(){
      const anchor = layer?.el.querySelector('[data-slot-more]') || layer?.el.querySelector('[data-details]');
      if (!anchor) return;
      const at = (days, hour) => { const date = new Date(); date.setDate(date.getDate() + days); date.setHours(hour, 0, 0, 0); return date; };
      const later = new Date(Date.now() + 3 * 3600000), monday = ((8 - new Date().getDay()) % 7) || 7;
      const choices = [[later, t('kit_later_today', 'In 3 hours'), 'fa-clock'], [at(1, 8), t('kit_tomorrow', 'Tomorrow'), 'fa-sun'], [at(monday, 8), t('kit_next_week', 'Next week'), 'fa-calendar-week']];
      openPopover(anchor, { label:t('kit_snooze', 'Snooze'), className:'ck-menu ck-snooze', align:'end', build(pop){
        pop.innerHTML = `${choices.map(([date, label, icon], index) => `<button type="button" role="menuitem" data-until="${index}">${fa(icon)}<span>${esc(label)}</span><small>${esc(date.toLocaleString(locale(), { ...(index === 2 ? { weekday:'short' } : {}), hour:'numeric', minute:'2-digit' }))}</small></button>`).join('')}<label class="ck-until">${fa('fa-calendar')}<span>${esc(t('kit_pick_time', 'Pick a time'))}</span><input type="datetime-local" aria-label="${esc(t('kit_pick_time', 'Pick a time'))}"></label>`;
        pop.addEventListener('click', (event) => { const pick = event.target.closest('[data-until]')?.dataset.until; if (pick === undefined) return; closePopover(true); void workflow('snooze', { snoozed_until:choices[pick][0].toISOString() }); });
        const input = pop.querySelector('input');
        input.addEventListener('change', () => { const date = new Date(input.value); if (!(date > new Date())) return; closePopover(true); void workflow('snooze', { snoozed_until:date.toISOString() }); });
      } });
    }

    /** Who this is: the details that used to take a column of their own. */
    const pageName = (url) => { if (!url) return t('kit_website', 'Website'); try { const parsed = new URL(url); return parsed.pathname === '/' ? parsed.hostname : parsed.pathname; } catch { return url; } };
    function showDetails(anchor, detail, kind){
      openPopover(anchor, { label:t('kit_details', 'Details'), className:'ck-details', build(pop){
        const line = (icon, words, act = '', title = '') => words ? (act ? `<button type="button" ${act}>${fa(icon)}<span title="${esc(title)}">${esc(words)}</span>${fa('fa-chevron-right')}</button>` : `<div>${fa(icon)}<span title="${esc(title)}">${esc(words)}</span></div>`) : '';
        pop.innerHTML = [
          ...detail.people.map((person, index) => { const address = clean(person.address), name = clean(person.name); return `${line('fa-user', name || addressLabel(address), person.contact_id || detail.contact_id ? `data-person="${index}"` : '')}${name ? line(isPhone(address) ? 'fa-phone' : 'fa-envelope', addressLabel(address)) : ''}${person.phone && person.phone !== address ? line('fa-phone', phoneLabel(person.phone)) : ''}`; }),
          surface === 'project' ? '' : line('fa-folder-open', detail.project_title || (detail.project_id ? t('kit_project', 'Project') : ''), 'data-project'),
          detail.sms_status?.state === 'opted_out' ? `<div class="danger">${fa('fa-ban')}<span>${esc(t('kit_opted_out', 'Opted out of texts'))}</span></div>` : detail.sms_status?.resubscribed_by ? line('fa-user-check', t('kit_resubscribed_by', 'Resubscribed by {name}', { name:detail.sms_status.resubscribed_by }), '', shortTime(detail.sms_status.changed_at)) : '',
          detail.live ? line('fa-globe', pageName(detail.live.url), '', detail.live.url) : '',
          ...arr(detail.live?.viewers).filter((viewer) => clean(viewer.user_id) !== userId()).map((viewer) => line('fa-eye', clean(viewer.user_name))),
          ...arr(detail.live?.history).slice(0, 5).map((item) => line('fa-clock-rotate-left', `${shortTime(item.created_at)} · ${oneLine(item.last_message?.text).slice(0, 60)}`, `data-conversation="${esc(item.id)}"`)),
          ...arr(detail.live?.same).slice(0, 3).map((item) => line('fa-user-group', clean(item.name || item.email), '', t('kit_same_network', 'Same network, possibly the same person')))
        ].join('');
        pop.addEventListener('click', (event) => {
          const person = event.target.closest('[data-person]'), earlier = event.target.closest('[data-conversation]');
          if (person) { closePopover(false); const who = detail.people[person.dataset.person]; void openContact({ id:who.contact_id || detail.contact_id, name:who.name, phone:who.phone || (isPhone(who.address) ? who.address : ''), project_id:detail.project_id }); }
          else if (earlier) { closePopover(false); open(earlier.dataset.conversation, 'webchat'); }
          else if (event.target.closest('[data-project]')) { closePopover(false); openProject(detail.project_id); }
        });
      } });
    }

    // ---- sending
    async function deliver(item){
      item.status = 'sending'; item.error = ''; item.created_at = item.created_at || new Date().toISOString();
      if (!pending.includes(item)) pending.push(item);
      // Its row says so at once too; an internal note is not the conversation's last word.
      const listed = !item.isNew && !item.note && rowFor(item.conversation);
      if (listed) Object.assign(listed, { preview:item.channel === 'email' ? listed.preview : oneLine(item.text) || listed.preview, outbound:true, at:item.created_at });
      if (layer?.id === item.conversation) layer.paintMessages({ toEnd:true, smooth:true });
      paintRows();
      let sent;
      try { sent = await item.request(); } catch (error) {
        item.status = 'failed'; item.error = error?.message || t('kit_not_sent', 'Not sent');
        if (layer?.id === item.conversation) { layer.paintMessages({ toEnd:true }); layer.reload?.(); }
        paintRows();
        if (error?.code === 'chat_claim_held') layer?.reload?.();
        return;
      }
      const raw = object(sent?.message), real = clean(raw.conversation_id) || (item.isNew ? '' : item.conversation);
      // The sent message takes the sending one's place, so nothing jumps.
      const parse = (value) => { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch (_) { return undefined; } };
      const stored = message({ ...raw, direction:'outbound', text:clean(raw.text ?? raw.text_body) || item.text, subject:clean(raw.subject) || item.subject, sender:object(parse(raw.sender ?? raw.sender_json)), recipients:arr(parse(raw.recipients ?? raw.recipients_json)).length ? arr(parse(raw.recipients ?? raw.recipients_json)) : item.recipients, metadata:{ ...(item.channel === 'email' ? { email_format:'markdown', email_attachments:item.files.map((file) => ({ file_name:file.name, media_id:file.media_id })) } : item.audio ? { audio_note:item.audio } : {}), ...object(parse(raw.metadata ?? raw.metadata_json)) }, created_at:clean(raw.created_at) || item.created_at, internal:!!item.note }, item.channel);
      pending.splice(pending.indexOf(item), 1);
      const detail = details.get(real);
      if (detail && stored.id && !detail.messages.some((entry) => entry.id === stored.id)) detail.messages.push(stored);
      if (detail && raw.cursor) detail.cursor = raw.cursor;
      if (item.assistant && detail?.project_id) comms().autoReplies.dismiss(orgId(), detail.project_id, item.assistant).catch(() => {});
      if (item.isNew && s.active?.id === item.key && real) {
        const seeded = detail || { id:real, channel:item.channel, people:arr(item.recipients).map((person) => ({ ...person })), subject:item.subject || '', status:'open', owner:'', snoozed_until:'', revision:0, project_id:item.project_id || '', project_title:item.project_title || '', contact_id:'', sms_status:null, messages:stored.id ? [stored] : [] };
        remember(seeded);
        const typed = drafts.get(`${orgId()}:${item.key}`);
        if (typed) { drafts.set(`${orgId()}:${real}`, typed); drafts.delete(`${orgId()}:${item.key}`); }
        s.active = { id:real, channel:item.channel };
        const next = conversationLayer(real, item.channel, null, null, {}), old = layer;
        layer = next; old.destroy(); old.el.replaceWith(next.el); next.paintMessages({ toEnd:true });
        route(false);
      } else if (layer?.id === item.conversation) { layer.paintMessages({ toEnd:true }); void layer.reload?.(); }
      await read().catch(() => {});
      paintRows();
      item.files?.forEach((file) => { if (file.url?.startsWith('blob:')) URL.revokeObjectURL(file.url); if (file.preview) URL.revokeObjectURL(file.preview); });
    }
    async function sendReply(detail, kind, ready, target){
      const once = ready.once = ready.once || `kit_${id()}`;
      if (detail?.live) return chat(`conversations/${encodeURIComponent(target)}/messages`, { message:ready.text, internal_note:!!ready.note, ...(ready.audio ? { metadata:{ audio_note:ready.audio } } : {}), idempotency_key:once });
      if (kind === 'email') return comms().reply(orgId(), target, { text:ready.text, format:'markdown', ...(ready.html ? { html:ready.html } : {}), ...(ready.attachments.length ? { attachments:ready.attachments } : {}), idempotency_key:once });
      if (detail?.group) return comms().sms.groups.send(orgId(), target, { text:ready.text, idempotency_key:once, ...(ready.image ? { image_media_id:ready.image.media_id } : {}) });
      // Answer from the number they wrote to, when it is one of this person's lines.
      const lines = arr(phoneStatus().numbers), wrote = [...arr(detail?.messages)].reverse().find((item) => item.inbound)?.recipients?.[0]?.address;
      const line = lines.find((entry) => digits(entry.phone_number) === digits(wrote) && digits(wrote));
      return comms().reply(orgId(), target, { message:ready.text, ...(ready.audio ? { audio_note:ready.audio } : {}), ...(ready.image ? { image:ready.image } : {}), ...(line ? { business_number:line.phone_number } : {}), idempotency_key:once });
    }

    // ---- a new email or text
    function compose(input = {}){
      const draft = newDraft(draftName);
      if (!input.keep && Object.keys(input).length) {
        const wanted = input.channel === 'sms' ? 'sms' : 'email';
        if (!clean(draft.body) && !draft.files.length && !clean(draft.subject) && !draft.to.length || input.text !== undefined || input.to) Object.assign(draft, { ...Composer().emptyDraft(), cc:[], bcc:[], more:false, subject:clean(input.subject), body:String(input.text || ''), buttons:arr(input.buttons), to:arr(input.to).map(personOf).filter(Boolean), project:input.project || null, auto:false });
        draft.channel = wanted;
      }
      if (!maySend(draft.channel)) return false;
      if (channelState(draft.channel) !== 'ready') {
        // A widget says what is missing and starts nothing by itself.
        if (options.solo) { show(setupLayer(draft.channel)); return false; }
        if (channelState(draft.channel) !== 'pending') { void startSetup(draft.channel).then((ready) => { if (ready && !s.destroyed) compose({ keep:true }); }); return false; }
        toast(CHANNELS.sms.label(), t('kit_texts_pending', 'Texts are waiting for carrier approval'));
        return false;
      }
      s.active = null; s.compose = true;
      show(composeLayer(draft));
      paintRows();
      if (input.push !== false) route(true);
      return true;
    }
    function personOf(value){
      if (typeof value === 'string') { const text = clean(value); return !text ? null : isPhone(text) ? { phone:e164(text) } : { email:text }; }
      const person = object(value), address = clean(person.address);
      const out = { name:clean(person.name), email:clean(person.email) || (address && !isPhone(address) ? address : ''), phone:clean(person.phone) || (isPhone(address) ? address : ''), contact_id:clean(person.contact_id || person.id), project_id:clean(person.project_id), project_title:clean(person.project_title) };
      return out.name || out.email || out.phone ? out : null;
    }
    const people = () => arr(typeof options.contacts === 'function' ? options.contacts() : options.contacts).map(personOf).filter(Boolean);

    /** A new message whose channel cannot send yet, on its own: what is missing, and its setup. */
    function setupLayer(channelName){
      const node = document.createElement('div'), state = `setup_${channelState(channelName)}`;
      node.className = 'ck-layer ck-new';
      node.innerHTML = `<div class="ck-solo-setup">${footLine(state, null, channelName)}</div>`;
      node.querySelector('[data-do]')?.addEventListener('click', () => void startSetup(channelName).then((ready) => { if (ready && !s.destroyed) compose({ keep:true, push:false }); }));
      return { el:node, kind:'setup', destroy(){} };
    }

    function composeLayer(draft){
      const node = document.createElement('div');
      node.className = 'ck-layer ck-new';
      node.innerHTML = `
        <header class="ck-head"><button type="button" class="ck-icon ck-back" data-back aria-label="${esc(t('kit_back', 'Back'))}">${fa('fa-chevron-left')}</button><div class="ck-seg" role="group" data-kind></div><span class="ck-gap"></span><button type="button" class="ck-icon ck-x" data-back aria-label="${esc(t('kit_close', 'Close'))}">${fa('fa-xmark')}</button></header>
        <div class="ck-new-fields">
          <div class="ck-field" data-field="to"><span>${esc(t('kit_to_label', 'To'))}</span><div class="ck-chips" data-chips="to"></div><button type="button" class="ck-link" data-more>${esc(t('kit_cc', 'Cc'))}</button></div>
          <div class="ck-fold" data-email><div>
            <div class="ck-fold" data-cc><div><div class="ck-field"><span>${esc(t('kit_cc', 'Cc'))}</span><div class="ck-chips" data-chips="cc"></div></div><div class="ck-field"><span>${esc(t('kit_bcc', 'Bcc'))}</span><div class="ck-chips" data-chips="bcc"></div></div></div></div>
            <label class="ck-field"><span>${esc(t('kit_subject', 'Subject'))}</span><input data-subject autocomplete="off" aria-label="${esc(t('kit_subject', 'Subject'))}"></label>
          </div></div>
          ${surface === 'project' || project() ? '' : `<div class="ck-field"><span>${esc(t('kit_project', 'Project'))}</span><button type="button" class="ck-project" data-project aria-haspopup="dialog" aria-expanded="false"></button></div>`}
        </div>
        <div class="ck-fold" data-consent inert><div>${footLine('no_consent')}</div></div>
        <div class="ck-suggest" data-suggest hidden role="listbox"></div>
        <div class="ck-new-body" data-body></div>`;
      const at = (selector) => node.querySelector(selector);
      let composer = null, gone = false, needsWord = false, asking = null, suggestFor = '', found = [], pick = 0, ticket = 0, timer = 0;
      const email = () => draft.channel === 'email';
      const addressOf = (person) => clean(email() ? person.email : person.phone);
      const everyone = (list) => draft[list].filter((person) => addressOf(person));

      function chips(list){
        const host = at(`[data-chips="${list}"]`), input = host.querySelector('input');
        const html = draft[list].map((person, index) => { const address = addressOf(person); return `<span class="ck-chip${address ? '' : ' missing'}" data-key="${list}:${esc(clean(person.contact_id) || person.email || person.phone)}" title="${esc(address ? addressLabel(address) : email() ? t('kit_no_email', 'No email address') : t('kit_no_phone', 'No phone number'))}"><span>${esc(clean(person.name) || addressLabel(address || person.email || person.phone))}</span><button type="button" data-unpick="${list}:${index}" aria-label="${esc(t('kit_remove', 'Remove'))}">${fa('fa-xmark')}</button></span>`; }).join('');
        if (!input) {
          host.innerHTML = `${html}<input autocomplete="off" autocapitalize="off" spellcheck="false" data-typed="${list}" aria-label="${esc({ to:t('kit_to_label', 'To'), cc:t('kit_cc', 'Cc'), bcc:t('kit_bcc', 'Bcc') }[list])}" ${list === 'to' ? `placeholder="${esc(email() ? t('kit_name_or_email', 'Name or email') : t('kit_name_or_number', 'Name or number'))}"` : ''}>`;
          bindTyped(host.querySelector('input'), list);
        } else patch(host, `${html}<span data-key="input"></span>`, { key:(item) => item.tagName === 'INPUT' ? 'input' : patchKey(item), keep:(item) => item.tagName === 'INPUT' });
        host.querySelector('span[data-key="input"]')?.remove();
        const field = host.querySelector('input');
        if (field && host.lastElementChild !== field) host.appendChild(field);
        if (field && list === 'to') field.placeholder = draft.to.length ? '' : email() ? t('kit_name_or_email', 'Name or email') : t('kit_name_or_number', 'Name or number');
        composer?.sync();
        // However somebody was added or removed: what a text to these people carries, or needs first.
        if (list === 'to' && composer) void firstTextNotice();
      }
      function take(list, person){
        if (!person) return;
        const same = (other) => (person.contact_id && other.contact_id === person.contact_id) || (addressOf(person) && key(addressOf(other)) === key(addressOf(person)));
        if (!draft[list].some(same)) draft[list].push(person);
        // Someone with one project writes about that project, unless another was chosen.
        if (list === 'to' && person.project_id && !draft.project && surface !== 'project' && draft.to.length === 1) { draft.project = { id:person.project_id, title:person.project_title || '' }; draft.auto = true; void nameProject(); }
        const input = at(`[data-typed="${list}"]`); if (input) input.value = '';
        chips(list); hideSuggest(); paintProject();
        input?.focus({ preventScroll:true });
      }
      function typedPerson(text){ const value = clean(text).replace(/[,;]$/, ''); if (email() ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) : isPhone(value)) return email() ? { email:value } : { phone:e164(value) }; return null; }
      function bindTyped(input, list){
        const commit = () => { const person = typedPerson(input.value); if (person) take(list, person); return !!person; };
        // Words that are neither a person nor an address are why Send stays grey: they say so.
        const doubt = (on) => input.classList.toggle('is-bad', !!on);
        input.addEventListener('focus', () => suggest(list, input));
        input.addEventListener('input', () => { doubt(false); if (/[,;]\s*$/.test(input.value)) commit(); else suggest(list, input); });
        input.addEventListener('paste', () => setTimeout(() => { const parts = input.value.split(/[,;\n\s]+/).map(typedPerson).filter(Boolean); if (parts.length > 1) { parts.forEach((person) => take(list, person)); input.value = ''; } }, 0));
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Backspace' && !input.value && draft[list].length) { draft[list].pop(); chips(list); if (list === 'to') paintProject(); }
          else if (['ArrowDown', 'ArrowUp'].includes(event.key) && found.length) { event.preventDefault(); pick = (pick + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length; paintSuggest(); }
          else if (event.key === 'Enter' || (event.key === 'Tab' && input.value)) { if (commit()) event.preventDefault(); else if (found[pick] && (input.value || event.key === 'Enter')) { event.preventDefault(); take(list, found[pick]); } else if (event.key === 'Enter') event.preventDefault(); }
          else if (event.key === 'Escape' && found.length) { event.preventDefault(); event.stopPropagation(); hideSuggest(); }
        });
        input.addEventListener('blur', () => setTimeout(() => { if (gone || node.querySelector('[data-suggest]')?.contains(document.activeElement)) return; if (!commit()) doubt(clean(input.value)); hideSuggest(); }, 140));
      }
      function hideSuggest(){ found = []; const box = at('[data-suggest]'); if (box.hidden || box.classList.contains('is-leaving')) return; box.classList.add('is-leaving'); after(box, () => { box.hidden = true; box.classList.remove('is-leaving'); }, 120); }
      function paintSuggest(){
        const box = at('[data-suggest]');
        if (!found.length) { hideSuggest(); return; }
        box.classList.remove('is-leaving'); box.hidden = false;
        const field = at(`[data-chips="${suggestFor}"]`).getBoundingClientRect(), mine = node.getBoundingClientRect();
        Object.assign(box.style, { top:`${Math.round(field.bottom - mine.top + 5)}px`, left:`${Math.round(field.left - mine.left)}px` });
        patch(box, found.map((person, index) => `<button type="button" role="option" tabindex="-1" data-found="${index}" aria-selected="${index === pick}">${avatar(person.name || addressOf(person))}<span><strong>${esc(person.name || addressLabel(addressOf(person)))}</strong><small>${esc(addressLabel(addressOf(person)))}</small></span></button>`).join(''));
      }
      function suggest(list, input){
        clearTimeout(timer);
        const text = clean(input.value), mine = ++ticket, chosen = new Set(draft[list].map((person) => key(addressOf(person))));
        const usable = (rows) => { const seen = new Set(); return rows.filter((person) => { const address = key(addressOf(person)); if (!address || chosen.has(address) || seen.has(address)) return false; seen.add(address); return true; }).slice(0, 6); };
        // Who the list shows is suggested at once; the search adds everyone else.
        const listed = text && surface !== 'project' ? s.rows.filter((row) => row.channel !== 'webchat' && row.address && row.people.length < 2).map((row) => personOf({ name:row.name === addressLabel(row.address) ? '' : row.name, address:row.address, contact_id:row.contact_id, project_id:row.project_id, project_title:row.project_title })).filter(Boolean) : [];
        const near = [...people(), ...listed].filter((person) => !text || `${person.name} ${person.email} ${person.phone}`.toLowerCase().includes(key(text)));
        suggestFor = list; pick = 0; found = usable(near); paintSuggest();
        if (text.length < 2) return;
        timer = setTimeout(async () => {
          try {
            const result = await root.PlatformAPI.search.projectsAndContacts(orgId(), { query:text, types:'contacts', limit:10 });
            if (gone || mine !== ticket || document.activeElement !== input) return;
            found = usable([...near, ...arr(result?.results).map((row) => { const contact = object(row.contact); return personOf({ ...contact, name:contact.name || row.title, contact_id:contact.contact_id || contact.id || row.id, project_id:arr(contact.project_ids).length === 1 ? contact.project_ids[0] : '' }); }).filter(Boolean)]);
            paintSuggest();
          } catch (_) { /* an address can still be typed */ }
        }, 160);
      }
      async function nameProject(){
        const chosen = draft.project;
        if (!chosen || chosen.title) return;
        try { const found = await root.PlatformAPI.projects.get(orgId(), chosen.id); if (draft.project === chosen) { chosen.title = clean(found?.document?.data?.title || found?.document?.data?.name || found?.document?.data?.customer_name); if (!gone) paintProject(); } } catch (_) {}
      }
      function paintProject(){
        const button = at('[data-project]');
        if (!button) return;
        if (draft.auto && !draft.to.length) { draft.project = null; draft.auto = false; }
        patch(button, draft.project ? `<span class="ck-chip"><span>${esc(draft.project.title || '…')}</span><i class="fa-solid fa-xmark" data-no-project title="${esc(t('kit_remove', 'Remove'))}"></i></span>` : `<span class="ck-none">${esc(t('kit_none', 'None'))}</span>`);
      }
      function paintKind(){
        const kinds = ['email', 'sms'].filter((entry) => channelState(entry) === 'ready');
        at('[data-kind]').innerHTML = kinds.map((entry) => `<button type="button" data-to-kind="${entry}" aria-pressed="${draft.channel === entry}">${fa(CHANNELS[entry].icon)}<span>${esc(entry === 'email' ? t('kit_new_email', 'New email') : t('kit_new_text', 'New text'))}</span></button>`).join('');
        node.classList.toggle('is-email', email()); node.classList.toggle('has-cc', draft.more || !!draft.cc.length || !!draft.bcc.length);
        at('[data-email]').inert = !email(); at('[data-cc]').inert = !node.classList.contains('has-cc');
      }
      function paintComposer(){
        composer?.destroy();
        composer = Composer().mount(at('[data-body]'), { channel:draft.channel, draft, voice:voice[draft.channel], waiting:() => needsWord || !everyone('to').length || draft.to.some((person) => !addressOf(person)) || (email() && !clean(draft.subject)), notice:'', onSend:(ready) => sendNew(ready), onChange:() => changed() });
        void firstTextNotice();
      }
      /** The opt-out line the first text to someone carries, before it is sent. */
      async function firstTextNotice(){
        if (email()) { unagreed(null); return; }
        const numbers = everyone('to').map((person) => person.phone), asked = numbers.join();
        if (!numbers.length || !comms().sms.status) { composer?.notice(''); unagreed(null); return; }
        try { const answer = await comms().sms.status(orgId(), numbers); if (!gone && composer && asked === everyone('to').map((person) => person.phone).join()) { composer.notice(clean(object(answer?.sms_status).first_text_notice)); unagreed(object(answer?.sms_status)); } } catch (_) {}
      }
      /** Somebody who never agreed to texts, or opted out: the line that says so, with the one thing to do about it. */
      function unagreed(status){
        const state = clean(status?.state), on = state === 'no_consent' || state === 'opted_out', place = at('[data-consent]');
        needsWord = on; asking = on ? status : null;
        if (on) place.firstElementChild.innerHTML = footLine(state, { sms_status:status });
        node.classList.toggle('is-unagreed', on); place.inert = !on; composer?.sync();
      }
      async function putBack(){ if (await resubscribe(asking, everyone('to').map((person) => person.phone)) && !gone) { unagreed(null); composer?.focus(); void firstTextNotice(); } }
      async function agreed(){
        const numbers = everyone('to').map((person) => person.phone);
        unagreed(null); composer?.focus();
        try { await comms().sms.agreed(orgId(), numbers); } catch (error) { toast(t('kit_texts', 'Texts'), error.message); }
        if (!gone) void firstTextNotice();
      }
      function sendNew(ready){
        const list = (name) => email() || name === 'to' ? everyone(name) : [];
        const recipients = ['to', 'cc', 'bcc'].flatMap((name) => list(name).map((person) => ({ address:addressOf(person), name:clean(person.name), contact_id:clean(person.contact_id), type:name })));
        const names = Object.fromEntries(recipients.filter((person) => person.name || person.contact_id).map((person) => [person.address, { name:person.name, contact_id:person.contact_id }]));
        const kept = { ...draft, ...ready.draft, to:[...draft.to], cc:[...draft.cc], bcc:[...draft.bcc] }, chosen = project() || clean(draft.project?.id), once = `kit_${id()}`, kind = draft.channel;
        const pendingKey = `pending:${id()}`;
        const body = { channel:kind, ...(chosen ? { project_id:chosen } : {}), to:list('to').map(addressOf), ...(email() ? { cc:list('cc').map(addressOf), bcc:list('bcc').map(addressOf), subject:clean(draft.subject), format:'markdown', ...(ready.html ? { html:ready.html } : {}), ...(ready.attachments.length ? { attachments:ready.attachments } : {}) } : { ...(ready.audio ? { audio_note:ready.audio } : {}), ...(ready.image ? { image:ready.image } : {}) }), names, text:ready.text, idempotency_key:once };
        const item = { key:pendingKey, conversation:pendingKey, isNew:true, channel:kind, name:recipients.filter((person) => person.type === 'to').map((person) => person.name || addressLabel(person.address)).join(', '), subject:body.subject || '', text:ready.text, preview:ready.preview || '', audio:ready.audio, files:ready.files, recipients, draft:kept, project:project(), project_id:chosen, project_title:clean(draft.project?.title), surface, created_at:new Date().toISOString(), request:() => comms().customer(orgId(), 'messages', body) };
        drafts.delete(`${orgId()}:new:${draftName}`); try { root.sessionStorage.removeItem(keptKey(`${orgId()}:new:${draftName}`)); } catch (_) {}
        pending.push(item);
        // The new message opens as its own conversation straight away.
        setTimeout(() => { s.active = null; open(pendingKey, kind, { push:false }); void deliver(item); }, 0);
      }

      node.addEventListener('mousedown', (event) => { if (event.target.closest('[data-found]')) event.preventDefault(); });
      node.addEventListener('click', (event) => {
        const chosen = event.target.closest('[data-found]'), unpick = event.target.closest('[data-unpick]')?.dataset.unpick, kind = event.target.closest('[data-to-kind]')?.dataset.toKind;
        if (chosen) { take(suggestFor, found[chosen.dataset.found]); return; }
        if (unpick) { const [list, index] = unpick.split(':'), gone = draft[list][Number(index)]; leaveChip(event.target.closest('.ck-chip'), () => { const now = draft[list].indexOf(gone); if (now >= 0) draft[list].splice(now, 1); chips(list); paintProject(); changed(); }); return; }
        if (kind && kind !== draft.channel) { draft.channel = kind; draft.files = []; paintKind(); ['to', 'cc', 'bcc'].forEach(chips); paintComposer(); return; }
        if (event.target.closest('[data-do=agreed]')) { void agreed(); return; }
        if (event.target.closest('[data-do=resubscribe]')) { void putBack(); return; }
        if (event.target.closest('[data-more]')) { draft.more = !draft.more; paintKind(); if (draft.more) at('[data-typed="cc"]').focus(); return; }
        if (event.target.closest('[data-no-project]')) { event.stopPropagation(); draft.project = null; draft.auto = false; paintProject(); return; }
        const projectButton = event.target.closest('[data-project]');
        if (projectButton) { pickProject(projectButton); return; }
        if (event.target.closest('[data-back]')) { close(); return; }
        event.target.closest('.ck-chips')?.querySelector('input')?.focus();
      });
      function pickProject(button){
        openPopover(button, { label:t('kit_project', 'Project'), className:'ck-projects', build(pop){
          const place = document.createElement('div'); pop.append(place);
          let picker = null, closed = false;
          const search = () => { picker = root.FirstMateProjectSelector?.mount(place, { orgId:orgId(), inline:true, projectId:'', onChange:(value) => { if (!value) return; draft.project = { id:value, title:clean(picker?.input?.value) }; draft.auto = false; closePopover(true); paintProject(); changed(); } }); setTimeout(() => picker?.input?.focus(), 30); };
          // The shared project search comes with its first use.
          if (root.FirstMateProjectSelector) search();
          else { place.className = 'ck-wait'; place.innerHTML = fa('fa-circle-notch fa-spin'); void Promise.resolve(root.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/project-selector/project-selector.js'])).catch(() => null).then(() => { if (closed) return; place.className = ''; place.innerHTML = ''; if (root.FirstMateProjectSelector) search(); else place.textContent = t('kit_failed', 'Something went wrong.'); }); }
          return () => { closed = true; picker?.destroy?.(); };
        } });
      }
      const subject = at('[data-subject]');
      subject.value = draft.subject;
      subject.addEventListener('input', () => { draft.subject = subject.value; composer?.sync(); changed(); });
      if (!draft.to.length && surface === 'project' && !clean(draft.body)) { const first = people().find((person) => addressOf(person)); if (first) draft.to.push(first); }
      paintKind(); ['to', 'cc', 'bcc'].forEach(chips); paintProject(); paintComposer(); void nameProject();
      setTimeout(() => { if (gone || coarse() || node.querySelector('input:focus,textarea:focus,[contenteditable]:focus')) return; if (!draft.to.length) at('[data-typed="to"]')?.focus({ preventScroll:true }); else if (email() && !draft.subject) subject.focus({ preventScroll:true }); else composer.focus(); }, 60);
      return { el:node, kind:'compose', escape(){ if (at('[data-suggest]').hidden) return false; hideSuggest(); return true; }, draftChannel:() => draft.channel, composerText:() => clean(draft.body), refill(){ paintKind(); ['to', 'cc', 'bcc'].forEach(chips); subject.value = draft.subject; paintProject(); paintComposer(); }, destroy(){ gone = true; clearTimeout(timer); composer?.destroy(); } };
    }

    /** Send, from the header, a widget or the assistant: a new email or text, or the call panel. */
    async function start(channelName, input = {}){
      if (surface === 'project' && !project()) await options.ensureProject?.();
      if (channelName !== 'call') return compose({ ...input, channel:channelName });
      const detail = layer?.detail;
      const who = input.to ? personOf(arr(input.to)[0]) : null;
      return callPerson(who || (detail && layer.phoneOf?.() ? { phone:layer.phoneOf(), name:detail.people[0]?.name, contact_id:detail.contact_id, project_id:detail.project_id } : {}));
    }
    function callPerson(person = {}){
      const about = project() || clean(person.project_id);
      if (surface === 'project' && Portal.ProjectCallTray) return Portal.ProjectCallTray.open({ project_id:about, ...(person.phone ? { contact_id:clean(person.contact_id), customer_name:clean(person.name), customer_number:clean(person.phone) } : {}) });
      return Portal.CustomerPhone?.open?.({ ...(about ? { project_id:about } : {}), ...(person.phone ? { contact_id:clean(person.contact_id), customer_name:clean(person.name), customer_number:clean(person.phone) } : {}) });
    }
    function callOpen(){
      if (layer?.kind === 'call') { const row = layer.row || {}; return callPerson({ phone:row.address, name:row.name, contact_id:row.contact_id, project_id:row.project_id }); }
      const detail = layer?.detail;
      return callPerson({ phone:layer?.phoneOf?.(), name:detail?.people[0]?.name, contact_id:detail?.contact_id, project_id:detail?.project_id });
    }

    // ---- hands
    el.addEventListener('click', (event) => {
      const row = event.target.closest('.ck-rows .ck-row');
      if (row && row.tagName === 'BUTTON') {
        const item = [...s.upcoming].find((entry) => entry.id === row.dataset.key);
        if (item && view().source === 'upcoming') { openProject(item.project_id); return; }
        open(row.dataset.key, row.dataset.rowChannel, { focus:true });
        return;
      }
      if (event.target.closest('.ck-rows [data-again]')) { s.loadedFor = ''; void reload(); return; }
      const pick = event.target.closest('.ck-bar [data-channel]');
      if (pick) { setChannel(s.channel === pick.dataset.channel ? '' : pick.dataset.channel); return; }
      const viewButton = event.target.closest('.ck-bar [data-view]');
      if (viewButton) { openMenu(viewButton, shownViews().map((entry) => ({ id:entry.id, icon:clean(entry.icon) || 'fa-inbox', label:viewLabel(entry), checked:entry.id === s.view })).concat(tight() ? channelPicks().filter((entry) => !shownViews().some((each) => each.channel === entry)).map((entry, index) => ({ id:`channel:${entry}`, icon:CHANNELS[entry].icon, label:CHANNELS[entry].label(), checked:s.channel === entry, rule:!index })) : []), (next) => { if (next.startsWith('channel:')) { const picked = next.slice(8); setChannel(s.channel === picked ? '' : picked); } else setView(next); }, { label:t('kit_views', 'Views') }); return; }
      if (event.target.closest('[data-types]')) { options.types.open($('[data-types]'), rows(), () => paintRows({ swap:true })); return; }
      if (event.target.closest('[data-search]')) showSearch(true);
      else if (event.target.closest('[data-search-close]')) { showSearch(false); $('[data-search]').focus(); }
    });
    rowsEl.addEventListener('scroll', () => { if (rowsEl.scrollHeight - rowsEl.scrollTop - rowsEl.clientHeight < 400) void readMore(); }, { passive:true });
    rowsEl.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const all = [...rowsEl.querySelectorAll('button.ck-row')], next = all[all.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) { event.preventDefault(); next.focus(); }
    });
    const query = $('[data-query]');
    query.addEventListener('input', () => { s.query = query.value; paintRows(); search(); });

    // Escape closes the smallest thing open here before the window it is in hears it: suggestions, the search, then the
    // box being typed in (its words stay). A menu and the emoji picker have their own.
    const onEscape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || popover || !el.contains(event.target) || el.querySelector('.ck-emoji:not([hidden]):not(.is-leaving)')) return;
      const box = event.target.closest('input,textarea,[contenteditable]');
      if (layer?.escape?.()) { /* closed */ }
      else if ($('.ck-bar').classList.contains('is-searching') && box?.closest('.ck-search')) { showSearch(false); $('[data-search]').focus(); }
      else if (box) box.blur();
      else return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    root.addEventListener('keydown', onEscape, true);

    // ---- its own width decides its form, not the window's
    const sizeFor = (width) => width < 620 ? 'small' : width < 900 ? 'medium' : 'large';
    const fit = (width) => { if (width > 0) { const size = sizeFor(width); if (el.dataset.size !== size) { el.dataset.size = size; tell(); } const narrow = size === 'small' ? width < 290 : size === 'medium' && width < 806; if (narrow !== tight()) { el.toggleAttribute('data-tight', narrow); paintBar(); } } };
    fit(host.getBoundingClientRect().width || root.innerWidth);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => fit(entries[entries.length - 1].contentRect.width)) : null;
    observer?.observe(el);

    const poller = root.PlatformAttention?.every ? root.PlatformAttention.every(liveChat(surface) ? 3000 : 6000, poll) : null;

    /** What the person sees, for the assistant (Portal.assistantContext): short strings. */
    function context(){
      const clip = (value, max = 160) => clean(value).slice(0, max), detail = layer?.detail;
      const out = { comms_view:s.view, ...(channel() ? { comms_channel:channel() } : {}), ...(s.query.trim() ? { comms_search:clip(s.query, 120) } : {}) };
      if (s.compose) return { ...out, comms_new_message:layer?.draftChannel?.() || '', ...(layer?.composerText?.() ? { reply_box_has_text:'true' } : {}) };
      if (!s.active) return out;
      const people = arr(detail?.people), facts = layer?.facts?.() || {};
      return Object.fromEntries(Object.entries({ ...out, conversation_id:clip(s.active.id, 120), conversation_channel:s.active.channel, conversation_with:clip(people.map((person) => clean(person.name) || addressLabel(person.address)).join(', ') || layer?.row?.name), conversation_subject:clip(detail?.subject), conversation_project_id:clip(detail?.project_id, 120), conversation_project:clip(detail?.project_title), conversation_status:facts.snoozed ? 'snoozed' : clip(facts.status, 40), conversation_owner:facts.owner, sms_status:clip(detail?.sms_status?.state, 40), reply_box_has_text:layer?.composerText?.() ? 'true' : '' }).filter(([, value]) => clean(value)));
    }

    function changed(){ announce(); keepDrafts(); options.onChange?.(); }
    /** The assistant's suggested questions follow what is open: say when that changed, never on every keystroke. */
    let said = '', saying = 0;
    function announce(){
      if (saying) return;
      saying = requestAnimationFrame(() => {
        saying = 0;
        if (s.destroyed) return;
        const now = context(), key = [now.comms_view, now.conversation_id, now.conversation_channel, now.conversation_status, now.comms_new_message, now.reply_box_has_text, now.sms_status].join('|');
        if (key === said) return;
        said = key;
        const windows = [root];
        try { if (root.top !== root && root.top.location.origin === root.location.origin) windows.push(root.top); } catch (_) { /* its own window is enough */ }
        windows.forEach((win) => win.dispatchEvent(new win.Event('fm:assistant-context:updated')));
      });
    }

    const handle = {
      id:mountId, element:el, surface, project,
      open, close, compose, start, workflow, call:callOpen, setView, setChannel, context,
      openProject:() => openProject(layer?.detail?.project_id || layer?.row?.project_id),
      /** The assistant's words, into the box they were asked for. */
      draft(input){
        if (clean(input.conversation_id)) { open(input.conversation_id, input.channel, { focus:true }); const taken = layer?.draft?.(input) === true; changed(); return taken; }
        return compose({ channel:input.channel, to:arr(input.to).length ? input.to : clean(input.to) ? [input.to] : people().slice(0, 1), subject:input.subject, text:input.text, ...(clean(input.project_id) && surface !== 'project' ? { project:{ id:clean(input.project_id), title:'' } } : {}) }) !== false;
      },
      route(next = {}){
        const wanted = clean(next.view) || 'inbox';
        if (wanted !== s.view && s.views.some((entry) => entry.id === wanted)) setView(wanted, { push:false });
        else if (wanted !== s.view && s.views.length === 1) s.view = wanted;
        if (clean(next.channel) !== s.channel) setChannel(clean(next.channel), { push:false });
        if (clean(next.conversation) === 'new') { if (!s.compose && sendable().some((entry) => entry !== 'call' && channelState(entry) === 'ready')) compose({ keep:true, push:false }); }
        else if (s.compose && !clean(next.conversation)) close({ push:false });
        else if (clean(next.conversation)) { if (clean(next.conversation) !== s.active?.id) open(next.conversation, next.conversationChannel, { push:false }); } else if (s.active && !s.active.id.startsWith('pending:')) close({ push:false });
      },
      setActive(on){ const was = s.active_; s.active_ = !!on; if (on && !was) void poll(); if (!on) closePopover(false); },
      get active(){ return s.active_ && el.isConnected; },
      repaint:() => paintRows(),
      refresh(){ paintBar(); s.loadedFor = ''; layer?.paint?.(); void reload(); },
      live:() => s.chatStatus,
      destroy(){ s.destroyed = true; clearTimeout(searchTimer); poller?.stop(); observer?.disconnect(); root.removeEventListener('keydown', onEscape, true); closePopover(false); layer?.destroy?.(); mounts.delete(mountId); el.remove(); }
    };
    mounts.set(mountId, handle);
    paintBar();
    paintRows();
    loadSettings();
    void loadViews().then((list) => {
      if (s.destroyed) return;
      if (list.length) s.views = list;
      if (!shownViews().some((entry) => entry.id === s.view)) s.view = shownViews()[0]?.id || 'inbox';
      paintBar(); s.loadedFor = '';
      return reload();
    });
    if (clean(options.conversation) === 'new') handle.route({ view:s.view, channel:s.channel, conversation:'new' });
    else if (clean(options.conversation)) open(options.conversation, options.conversationChannel, { push:false });
    return handle;
  }

  // ---- Shared doors ------------------------------------------------------------------------------------------------------------

  function openProject(projectId){
    if (!clean(projectId)) return;
    if (root.FirstMateAgentChat?.runAction) root.FirstMateAgentChat.runAction({ kind:'project', project_id:projectId });
    else Portal.CommunicationsUI?.project?.(projectId, 'comms');
  }
  async function openContact(contact){
    if (!clean(contact.id)) return;
    try { if (!Portal.modules?.contacts?.open) await import(contactUrl); await Portal.modules.contacts.open(contact); } catch (error) { toast(t('kit_contact', 'Contact'), error?.message); }
  }
  /** The calls library (comms/workspace.js), loaded with the page or when a call is first opened. */
  async function calls(){
    if (!Portal.CommunicationsWorkspace?.mountCall) await root.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/apps/comms/workspace.js']).catch(() => null);
    return Portal.CommunicationsWorkspace;
  }

  // The inbox a button or the assistant means: the one named, else the last one on screen.
  const current = () => [...mounts.values()].reverse().find((mounted) => mounted.active && mounted.element.offsetParent) || [...mounts.values()].reverse().find((mounted) => mounted.active) || null;
  const named = (context) => mounts.get(clean(object(context?.comms).mount)) || current();

  function registerHandlers(){
    const slots = root.AppSlots;
    if (!slots?.handler || registerHandlers.done) return;
    registerHandlers.done = true;
    slots.handler('comms.new_message', { state:(context, item) => ({ hidden:!sendable().includes(clean(object(item.action?.input).channel) || 'email') }), run:(context, item) => { const wanted = clean(object(item.action?.input).channel) || 'email'; const here = named(context); if (here) return here.start(wanted); return CommsKit.onNew?.(wanted); } });
    slots.handler('comms.call_back', { state:() => ({ hidden:!maySend('call') }), run:(context) => named(context)?.call() });
    slots.handler('comms.open_project', { run:(context) => named(context)?.openProject() });
    slots.handler('comms.workflow', {
      // A website chat is claimed, released and ended; it is not snoozed or opened again.
      // Someone else's conversation is changed by a manager, as the server has it.
      state:(context, item) => ({ hidden:object(context.comms).channel === 'call' || !may(object(context.comms).live ? 'send_live_chat' : CALLS) || (!object(context.comms).live && object(context.comms).owner === 'other' && !may(MANAGE)) || (object(context.comms).channel === 'webchat' && ['snooze', 'unsnooze', 'reopen'].includes(clean(object(item.action?.input).action))) }),
      run:(context, item) => named(context)?.workflow(clean(object(item.action?.input).action))
    });
  }

  // The assistant writes into the reply box (GP-748): the inbox on screen takes it and says so.
  root.addEventListener('fm:comms:draft', (event) => {
    const detail = object(event.detail), here = current();
    if (!here || event.defaultPrevented) return;
    if (here.surface === 'project' && clean(detail.project_id) && clean(detail.project_id) !== here.project()) return;
    if (here.draft(detail)) event.preventDefault();
  });
  // What this person may do is known a moment after the page: what is drawn follows.
  let allowed = '';
  root.addEventListener('fm:platform-session:updated', () => {
    const now = [WRITE, CALLS, MANAGE, 'view_live_chat', 'send_live_chat'].map(may).join();
    if (now === allowed) return;
    allowed = now; mounts.forEach((mounted) => mounted.refresh());
  });
  root.addEventListener('fm:comms:setup-changed', () => { statusAsked = null; void askPhoneStatus(true).then(() => mounts.forEach((mounted) => mounted.refresh())); });

  const CommsKit = root.CommsKit = { mount, sendable, maySend, may, channelOn, channelState, startSetup, openMenu, openPopover, closePopover, current, calls, channels:CHANNELS, askPhoneStatus, registerHandlers, onNew:null, version:1 };
  registerHandlers();
  root.AppSlots?.ready?.then?.(registerHandlers);
})();

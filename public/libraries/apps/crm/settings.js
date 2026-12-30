/* public/libraries/apps/crm/settings.js
 *
 * The settings of Views (docs/architecture/crm.md, "Views settings"), on the settings kit every app uses
 * (libraries/settings-kit/kit.js, docs/architecture/settings.md): one set of pages for the window behind the gear and
 * for the main Settings. Four pages: Who gets leads (settings-leads.js), Lead sources, Forms and Cancellations
 * (settings-sources.js). Here is what they share: reading and writing, names, lists in an order, and the fields a
 * condition can look at. Everything a page saves is also a published action (v1/crm/settings-publication.ts).
 */
(function(root){
  'use strict';
  if (root.FirstMateViewsSettingsLoad) return;
  let loading = null;
  /** Views' settings with everything they need, the first time either place opens them: FirstMateViewsSettingsLoad().then((S) => S.open(page)). */
  root.FirstMateViewsSettingsLoad = () => {
    const runtime = root.FirstMateEmbeddableApps;
    return loading ||= Promise.all([
      runtime.stylesheet('/libraries/apps/crm/settings.css?v=20261230-gp792b', { id:'views-settings-css' }),
      runtime.ensureFiles(['/libraries/settings-kit/kit.js']).then(() => Promise.all([root.FirstMateSettingsKit.styled(), runtime.ensureFiles(['/libraries/settings-kit/conditions.js'])]))
        .then(() => { build(); return runtime.ensureFiles(['/libraries/apps/crm/settings-leads.js', '/libraries/apps/crm/settings-sources.js', '/libraries/apps/crm/settings-contacts.js']); })
    ]).then(() => root.FirstMateViewsSettings).catch((error) => { loading = null; throw error; });
  };
  function build(){
  const K = root.FirstMateSettingsKit;
  if (root.FirstMateViewsSettings) return;
  const { esc, clean, object, array, clone, fa, menu, initials } = K, doc = root.document, Portal = root.Portal = root.Portal || {};
  const L = (key, english, values) => { const out = root.PlatformLanguage?.text?.('crm', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const term = (key, english) => root.PlatformTerminology?.get?.(key, english) || english;
  const small = (words) => /^[A-Z][a-z]/.test(words) ? words[0].toLowerCase() + words.slice(1) : words;
  const lead = () => small(term('crm.lead', 'Lead')), leads = () => small(term('crm.leads', 'Leads'));
  const api = () => root.PlatformAPI.crm;
  const still = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };
  const listing = (names, type = 'conjunction') => new Intl.ListFormat(K.locale(), { type }).format(names);

  // ---- Rows in an order that two people can change at once: each under its own key, and the order beside them ---------------
  const keyOf = (id) => String(id).replace(/[^\w-]/g, (ch) => `~${ch.charCodeAt(0)}~`);
  const keyed = (list) => ({ order:array(list).map((one) => keyOf(one.id)), by:Object.fromEntries(array(list).map((one) => [keyOf(one.id), one])) });
  /** Every key there is, in order; one the other person added is at the end. */
  const keysOf = (value) => { const at = object(value), by = object(at.by); return [...new Set([...array(at.order), ...Object.keys(by)])].filter((key) => by[key]?.id && !by[key].gone); };
  const listed = (value) => keysOf(value).map((key) => object(value).by[key]);
  const newId = (kind) => `${kind}_${Math.random().toString(36).slice(2, 10)}`;
  function insert(which, path, key, item, at){
    const from = path ? `${path}.` : '', now = keysOf(which.get(path)), order = [...now.slice(0, at ?? now.length), key, ...now.slice(at ?? now.length)];
    which.set(`${from}by.${key}`, item, { soon:true });
    which.set(`${from}order`, order);
  }
  function reorder(which, path, key, before){
    const from = path ? `${path}.` : '', rest = keysOf(which.get(path)).filter((one) => one !== key), at = before ? rest.indexOf(before) : rest.length;
    which.set(`${from}order`, [...rest.slice(0, at < 0 ? rest.length : at), key, ...rest.slice(at < 0 ? rest.length : at)]);
  }

  /** Draws a list again: only the lines that differ change, new ones come in and gone ones fold away. items: [{ key, html }] */
  function patch(host, items){
    const now = new Map([...host.children].filter((el) => !el.classList.contains('is-leaving')).map((el) => [el.dataset.key, el])), first = !host.dataset.drawn;
    let at = host.firstElementChild;
    const next = () => { while (at?.classList.contains('is-leaving')) at = at.nextElementSibling; };
    for (const { key, html } of items) {
      let el = now.get(key); const old = el;
      now.delete(key);
      if (!el || el.drawnAs !== html) {
        el = doc.createRange().createContextualFragment(html).firstElementChild;
        el.dataset.key = key; el.drawnAs = html;
        if (old) { if (at === old) at = el; const focus = old.contains(doc.activeElement) ? doc.activeElement.dataset.do : ''; old.replaceWith(el); if (focus) el.querySelector(`[data-do="${focus}"]`)?.focus({ preventScroll:true }); }
        else if (!first && !still()) { el.classList.add('is-new'); el.addEventListener('animationend', () => el.classList.remove('is-new'), { once:true }); }
      }
      next();
      if (at === el) at = el.nextElementSibling; else host.insertBefore(el, at);
    }
    for (const el of now.values()) {
      if (still() || !el.offsetHeight) { el.remove(); continue; }
      el.inert = true; el.style.height = `${el.offsetHeight}px`; void el.offsetHeight; el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 230);
    }
    host.dataset.drawn = '';
  }

  /**
   * Dragging a line by its grip to where it belongs, with a finger or a mouse, or with the arrow keys on the grip.
   * move(key, before, depth): before which key it now is ('' for last). `nest`: to the right is inside the one above.
   */
  function sortable(host, { move, nest = null }){
    let drag = null;
    const lines = () => [...host.children].filter((el) => el.dataset.key && !el.classList.contains('is-leaving') && el.querySelector('.vws-grip'));
    host.addEventListener('pointerdown', (event) => {
      const grip = event.target.closest('.vws-grip'), el = grip?.closest('[data-key]');
      if (!el || el.parentElement !== host || event.button) return;
      event.preventDefault(); grip.setPointerCapture(event.pointerId);
      const all = lines(), from = all.indexOf(el);
      let many = 1; if (nest) while (all[from + many] && Number(all[from + many].dataset.depth) > Number(el.dataset.depth)) many += 1;
      drag = { grip, el, all, from, many, to:from, x:event.clientX, y:event.clientY, tops:all.map((one) => one.offsetTop), high:all.slice(from, from + many).reduce((sum, one) => sum + one.offsetHeight, 0), depth:Number(el.dataset.depth || 0), start:Number(el.dataset.depth || 0) };
      host.classList.add('is-sorting');
      for (const one of all.slice(from, from + many)) one.classList.add('is-dragged');
    });
    host.addEventListener('pointermove', (event) => {
      if (!drag) return;
      // It passes another line when its own edge is past the middle of that line, however tall either is.
      const by = event.clientY - drag.y, top = drag.tops[drag.from] + by, foot = top + drag.high;
      let to = 0;
      drag.all.forEach((one, index) => { if (index >= drag.from && index < drag.from + drag.many) return; if (drag.tops[index] + one.offsetHeight / 2 < (index < drag.from ? top : foot)) to += 1; });
      drag.to = to;
      const rest = drag.all.filter((_one, index) => index < drag.from || index >= drag.from + drag.many);
      if (nest) { const above = rest[to - 1], below = rest[to], most = above ? Math.min(nest, Number(above.dataset.depth) + 1) : 0, least = below ? Number(below.dataset.depth) : 0; drag.depth = Math.max(Math.min(least, most), Math.min(most, drag.start + Math.round((event.clientX - drag.x) / 24))); }
      const side = nest ? (drag.depth - drag.start) * 24 : 0;
      drag.all.forEach((one, index) => {
        if (index >= drag.from && index < drag.from + drag.many) { one.style.transform = `translate(${side}px,${by}px)`; return; }
        const place = rest.indexOf(one), was = index < drag.from ? place : place + drag.many;
        one.style.transform = place >= to && was < drag.from ? `translateY(${drag.high}px)` : place < to && was >= drag.from + drag.many ? `translateY(${-drag.high}px)` : '';
      });
      drag.rest = rest;
    });
    const drop = (event) => {
      if (!drag) return;
      const { all, from, to, el, depth, start, rest = [] } = drag, moved = event.type === 'pointerup' && (to !== from || depth !== start);
      drag = null;
      host.classList.remove('is-sorting');
      for (const one of all) { one.classList.remove('is-dragged'); one.style.transform = ''; }
      if (moved) move(el.dataset.key, rest[to]?.dataset.key || '', depth, rest.slice(0, to).reverse().find((one) => Number(one.dataset.depth) === depth - 1)?.dataset.key || '');
    };
    host.addEventListener('pointerup', drop); host.addEventListener('pointercancel', drop);
    host.addEventListener('keydown', (event) => {
      const grip = event.target.closest('.vws-grip'), way = { ArrowUp:-1, ArrowDown:1 }[event.key];
      if (!grip || !way) return;
      event.preventDefault();
      const el = grip.closest('[data-key]'), depth = Number(el.dataset.depth || 0), all = lines().filter((one) => Number(one.dataset.depth || 0) === depth), at = all.indexOf(el), key = el.dataset.key;
      if (!all[at + way]) return;
      move(key, (way < 0 ? all[at - 1] : all[at + 2])?.dataset.key || '', depth, null);
      host.querySelector(`[data-key="${CSS.escape(key)}"] .vws-grip`)?.focus({ preventScroll:true });
    });
  }
  const grip = (label) => `<button type="button" class="vws-grip" aria-label="${esc(L('set_move', 'Move {name}', { name:label }))}">${fa('fa-grip-vertical')}</button>`;

  // ---- Names and pictures -----------------------------------------------------------------------------------------------------------
  const CHANNELS = { web:['fa-globe', () => L('ch_web', 'Website')], phone:['fa-phone', () => L('ch_phone', 'Phone')], referral:['fa-handshake', () => L('ch_referral', 'Referral')], canvass:['fa-door-closed', () => L('ch_canvass', 'Door to door')], event:['fa-calendar-day', () => L('ch_event', 'Event')], aggregator:['fa-store', () => L('ch_aggregator', 'Lead service')], paid:['fa-bullhorn', () => L('ch_paid', 'Ads')], email:['fa-envelope', () => L('ch_email', 'Email')], walk_in:['fa-shop', () => L('ch_walk_in', 'Walk-in')], other:['fa-circle-dot', () => L('ch_other', 'Other')] };
  const BRANDS = [[/google|gmb|lsa/i, 'google'], [/facebook|meta\b/i, 'facebook'], [/instagram/i, 'instagram'], [/tiktok/i, 'tiktok'], [/youtube/i, 'youtube'], [/yelp/i, 'yelp'], [/linkedin/i, 'linkedin'], [/microsoft|bing/i, 'microsoft'], [/twitter/i, 'twitter'], [/pinterest/i, 'pinterest'], [/snapchat/i, 'snapchat'], [/reddit/i, 'reddit']];
  const sourceIcon = (source) => { const brand = BRANDS.find(([say]) => say.test(`${source?.label || ''} ${source?.id || ''}`)); return brand ? `fa-brands fa-${brand[1]}` : (CHANNELS[source?.channel] || CHANNELS.other)[0]; };
  const KINDS = { web_form:['fa-globe', () => L('kind_web_form', 'Website form')], missed_call:['fa-phone-slash', () => L('kind_missed_call', 'Missed call')], phone_call:['fa-phone', () => L('kind_phone_call', 'Phone call')], live_chat:['fa-comments', () => L('kind_live_chat', 'Website chat')], email_lead:['fa-envelope', () => L('kind_email_lead', 'Lead email')], connection_lead:['fa-plug', () => L('kind_connection_lead', 'Connected service')], canvassing:['fa-door-closed', () => L('kind_canvassing', 'Door to door')], referral:['fa-handshake', () => L('kind_referral', 'Referral')], manual_lead:['fa-pen', () => L('kind_manual_lead', 'Staff form')], manual:['fa-user-pen', () => L('kind_manual', 'Added by hand')], publication:['fa-code', () => L('kind_publication', 'API')] };
  const kindName = (kind) => KINDS[kind]?.[1]() || clean(kind).replaceAll('_', ' ').replace(/^./, (ch) => ch.toUpperCase());
  const STATES = 'AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming'.split('|').map((one) => ({ value:one.slice(0, 2), label:one.slice(3) }));
  const stateName = (code) => STATES.find((one) => one.value === clean(code).toUpperCase())?.label || clean(code);

  // ---- Sources: a tree -----------------------------------------------------------------------------------------------------------------
  /** Every source in the order it is drawn, each after the one it is inside of, with its depth. */
  function tree(sources){
    const ids = new Set(sources.map((one) => one.id)), out = [];
    const walk = (parent, depth) => { for (const one of sources.filter((one) => (ids.has(one.parent_id) ? one.parent_id : '') === parent).sort((a, b) => (a.position || 0) - (b.position || 0))) { if (out.some((had) => had.id === one.id)) continue; out.push({ ...one, depth }); walk(one.id, depth + 1); } };
    walk('', 0);
    return out;
  }
  const inside = (sources, id) => sources.filter((one) => one.parent_id === id).flatMap((one) => [one.id, ...inside(sources, one.id)]);
  /** "Google" for Google and everything inside it. */
  function sourceNames(sources, ids){
    const whole = (id) => ids.includes(id) && inside(sources, id).every((one) => ids.includes(one)), by = new Map(sources.map((one) => [one.id, one]));
    return ids.filter((id) => { for (let at = by.get(id)?.parent_id; at; at = by.get(at)?.parent_id) if (whole(at)) return false; return true; }).map((id) => by.get(id)?.label || L('set_gone_source', 'Deleted source'));
  }
  const toggleSource = (sources, ids, id) => { const all = [id, ...inside(sources, id)]; return ids.includes(id) ? ids.filter((one) => !all.includes(one)) : [...new Set([...ids, ...all])]; };
  const sourceField = (sources, key = 'lead_source.source_id') => ({ key, label:term('crm.source', 'Source'), icon:'fa-sitemap', type:'select', options:tree(sources).map((one) => ({ value:one.id, label:one.label, icon:sourceIcon(one), depth:one.depth })), toggle:(values, id) => toggleSource(sources, values, id), names:(values) => listing(sourceNames(sources, values), 'disjunction') });

  /** What a condition on an arriving lead can look at. */
  function leadFields(ctx, { source = true, place = true } = {}){
    const options = object(ctx.data.options), kinds = [...new Set([...Object.keys(KINDS), ...array(options.kinds)])], hour = (value) => new Intl.DateTimeFormat(K.locale(), { hour:'numeric', timeZone:'UTC' }).format(new Date(Date.UTC(2024, 0, 1, value)));
    const day = (index) => new Intl.DateTimeFormat(K.locale(), { weekday:'long', timeZone:'UTC' }).format(new Date(Date.UTC(2024, 8, 1 + index))), more = L('set_tracking', 'Tracking');
    const plain = (key, label) => ({ key:`lead_source.${key}`, label, type:'text', group:more, icon:'fa-tag' });
    return [
      ...(source ? [sourceField(array(options.sources))] : []),
      ...(!place ? [] : [
        { key:'place.city', label:L('set_city', 'City'), icon:'fa-city', type:'select', free:true, options:array(options.cities).map((value) => ({ value, label:value })) },
        { key:'place.state', label:L('state', 'State'), icon:'fa-map', type:'select', options:STATES },
        { key:'place.zip', label:L('set_zip', 'Zip code'), icon:'fa-location-dot', type:'select', free:true, options:[] }
      ]),
      { key:'lead_source.kind', label:L('set_arrived_by', 'Arrived by'), icon:'fa-inbox', type:'select', options:kinds.map((value) => ({ value, label:kindName(value), icon:KINDS[value]?.[0] || 'fa-inbox' })) },
      { key:'lead_source.received_local.hour', label:L('set_hour', 'Hour'), icon:'fa-clock', type:'select', options:Array.from({ length:24 }, (_one, value) => ({ value:String(value), label:hour(value) })) },
      { key:'lead_source.received_local.weekday', label:L('set_weekday', 'Day'), icon:'fa-calendar-day', type:'select', options:['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((value, index) => ({ value, label:day(index) })) },
      ...(array(ctx.data.forms).length ? [{ key:'lead_source.form_id', label:L('set_form', 'Website form'), icon:'fa-clipboard-list', type:'select', options:ctx.data.forms.map((one) => ({ value:one.id, label:one.name })), group:more }] : []),
      plain('provider', L('provider', 'Provider')), plain('utm_source', L('utm_source', 'UTM source')), plain('utm_medium', L('utm_medium', 'UTM medium')), plain('utm_campaign', L('utm_campaign', 'UTM campaign')), plain('gclid', L('gclid', 'Google ad click')), plain('fbclid', L('fbclid', 'Facebook ad click')),
      plain('page_url', L('page_url', 'Page address')), ...(array(ctx.data.forms).length ? [] : [plain('form_id', L('set_form', 'Website form'))]), plain('tracking_number', L('tracking_number', 'Tracking number')), plain('connection_id', L('set_connection', 'Connection'))
    ];
  }

  // ---- The app ---------------------------------------------------------------------------------------------------------------------------------
  // What older links called these pages; the Automations tab is the Automations app now (crm/app.js, openSettings).
  const OLD = { general:'leads', routing:'leads', flows:'forms', rescission:'cancellations', automations:'leads' };
  const may = () => { try { return Portal.util?.mayUse?.('manage_company_settings') !== false; } catch (_) { return true; } };
  const S = root.FirstMateViewsSettings = K.create({
    id:'views', title:() => term('crm.portal_tab', 'Views'), icon:'fa-gauge-high', old:OLD,
    context(ctx){
      ctx.manage = may;
      ctx.data.sources = null; ctx.data.spend = [];
      ctx.sources = () => array(ctx.data.sources || ctx.data.options?.sources);
      /** What rows choose from, the rows themselves and everyone's names. */
      ctx.loadRoutes = () => Promise.all([ctx.loadPeople(), ctx.loadForms(), ctx.read('routes', async () => { const all = await api().leadRoutes(ctx.org, ctx.branch); ctx.data.options = all.options; ctx.data.routes = all.lead_routes; return true; })]);
      ctx.loadForms = () => ctx.read('forms', async () => { ctx.data.forms = await Promise.resolve(ctx.can('platform.website_embed_import') ? root.FormsAPI?.list?.(ctx.org) : []).then(array).catch(() => []); return true; });
      /** Something that is done once rather than typed: said as saving and saved, and why when it was not. */
      ctx.once = async (run) => { ctx.say('saving'); try { const out = await run(); ctx.say('saved'); return out; } catch (error) { ctx.say('failed', clean(error?.message)); return null; } };
      /** Draws the page that is open again after somebody else's changes were taken in. */
      ctx.behind = () => setTimeout(() => ctx.redraw?.(), 0);
    }
  });
  Object.assign(S, { x:{ L, term, small, lead, leads, api, still, listing, keyOf, keyed, keysOf, listed, newId, insert, reorder, patch, sortable, grip, CHANNELS, KINDS, STATES, sourceIcon, kindName, stateName, tree, inside, sourceNames, toggleSource, sourceField, leadFields, initials, menu, clone } });
  }
})(window);

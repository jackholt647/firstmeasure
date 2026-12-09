/**
 * Website demo (GP-629): the signed-in organization's own website forms on a sample company
 * website, in its logo and brand colour, so a form can be shown as it would look on a real site.
 * Served by demo.html on the platform's origin, so the person's session names the organization.
 * It reads through the ordinary forms routes as that person and embeds each form with the same
 * public renderer a customer's website uses. Pages: #estimate, #schedule, #contact, home otherwise.
 * A missing form is made from its template only when the person presses "Add" (their permission
 * to manage forms is checked on the server).
 */
(function (root) {
  'use strict';
  const doc = root.document;
  const app = doc.getElementById('demo');
  const here = doc.currentScript?.src || location.href;
  const api = () => root.FormsAPI;

  // Which forms fill which page, best first. A company may have built its own from these templates.
  const SLOTS = [
    { id: 'estimate', templates: ['roofing_instant_estimate', 'estimate'], name: 'Instant estimate', create: 'roofing_instant_estimate', fallback: 'estimate', capability: 'instant_estimate' },
    { id: 'schedule', templates: ['appointment'], name: 'Book an appointment', create: 'appointment', capability: 'appointment_form' },
    { id: 'contact', templates: ['contact', 'service_request'], name: 'Contact us', create: 'contact', capability: 'contact_form' }
  ];
  // Ready-made forms (the dev demo company Summit Peak Roofing, GP-629) shown in the signed-in company's logo and
  // colour wherever that company has no published form of its own, so the page works for a company not set up yet.
  // What a visitor sends with one of these goes to the demo company.
  const DEMO_KEYS = {
    estimate: 'b3JnXzIzZGQzZjljNjk4NDMyOTE.form_8fe7a3307fb4c3ca9a.SIGRw4kKnhJf',
    schedule: 'b3JnXzIzZGQzZjljNjk4NDMyOTE.form_4bf335692bcf98db13.nRBC5zpYKkLB',
    contact: 'b3JnXzIzZGQzZjljNjk4NDMyOTE.form_bdf40b8e964472748a.sjM2xw6_aMuY'
  };
  const PAGES = [
    { id: 'home', label: 'Home' },
    { id: 'estimate', label: 'Instant estimate' },
    { id: 'schedule', label: 'Schedule an estimate' },
    { id: 'contact', label: 'Contact' }
  ];

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const state = { org: '', name: '', brand: {}, context: null, forms: {}, rendered: new Map(), busy: false, error: '' };

  function shade(hex, amount){
    const value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#1f4e79';
    const parts = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
    const mixed = parts.map((part) => Math.round(amount < 0 ? part * (1 + amount) : part + (255 - part) * amount));
    return '#' + mixed.map((part) => Math.max(0, Math.min(255, part)).toString(16).padStart(2, '0')).join('');
  }

  async function session(){
    const res = await fetch('/v1/platform/auth/session', { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!data.authenticated) return null;
    // forms-api.js reads the session cookie's name (it differs per environment) from __APP when it
    // loads, and sends that cookie's CSRF token with every write, so it is loaded once that is known.
    root.__APP = { ...(root.__APP || {}), platformSessionCookieName: data.cookie_names?.session || '' };
    if (!root.FormsAPI) await new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = new URL('../forms-api/forms-api.js', here).href;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load the forms library.'));
      doc.head.appendChild(script);
    });
    return { org: data.membership?.organization_id || '', name: data.organization?.name || '' };
  }

  /** The newest live form for each page. */
  function pickForms(list){
    const picked = {};
    for (const slot of SLOTS) {
      const live = list.filter((form) => form.status === 'live' && form.public_key && slot.templates.includes(form.template));
      live.sort((a, b) => slot.templates.indexOf(a.template) - slot.templates.indexOf(b.template)
        || String(b.published?.published_at || '').localeCompare(String(a.published?.published_at || '')));
      picked[slot.id] = live[0] || { public_key: DEMO_KEYS[slot.id], demo: true };
    }
    return picked;
  }

  async function load(){
    const who = await session();
    if (!who || !who.org) return signedOut();
    state.org = who.org;
    state.name = who.name;
    // Context first: in a sandbox organization it also seeds the starter forms the list then shows.
    const context = await api().context(state.org);
    const list = await api().list(state.org);
    state.context = context;
    state.brand = context.brand || {};
    state.forms = pickForms(list);
    draw();
  }

  /** Makes and publishes the forms this company is missing, as the person (their permissions apply). */
  async function addMissing(){
    if (state.busy) return;
    state.busy = true; state.error = ''; draw();
    const caps = state.context?.capabilities || {};
    const templates = new Set((state.context?.templates || []).filter((t) => t.available).map((t) => t.id));
    const preset = (state.context?.appointment_types || []).find((type) => type.bookable_online);
    const skipped = [];
    try {
      for (const slot of SLOTS) {
        if (state.forms[slot.id]) continue;
        const template = templates.has(slot.create) ? slot.create : slot.fallback && templates.has(slot.fallback) ? slot.fallback : '';
        if (caps[slot.capability] !== true || !template) { skipped.push(`${slot.name}: that kind of form is turned off for this company.`); continue; }
        if (slot.id === 'schedule' && !preset) { skipped.push(`${slot.name}: this company has no appointment type a form can book (multi-day and recurring types can't be booked from a form).`); continue; }
        let form = await api().create(state.org, { template, name: slot.name });
        if (slot.id === 'schedule') {
          const definition = JSON.parse(JSON.stringify(form.definition));
          for (const step of definition.steps || []) for (const item of step.items || []) if (item.kind === 'appointment') item.preset_id = preset.id;
          form = await api().update(state.org, form.id, { definition });
        }
        await api().publish(state.org, form.id, form.revision);
      }
      state.forms = pickForms(await api().list(state.org));
      if (skipped.length) state.error = `Not added. ${skipped.join(' ')}`;
    } catch (error) {
      state.error = error?.message || 'Could not add the forms.';
    } finally {
      state.busy = false;
      draw();
    }
  }

  function signedOut(){
    app.innerHTML = `<div class="gate"><h1>Sign in to see your website forms</h1><p>This page shows the forms of the company you are signed in to, in its logo and colours.</p><a class="btn" href="/portal/?next=${encodeURIComponent(location.pathname + location.hash)}">Sign in</a></div>`;
  }

  function page(){
    const id = location.hash.replace(/^#\/?/, '');
    return PAGES.some((p) => p.id === id) ? id : 'home';
  }

  function missingNote(){
    const missing = SLOTS.filter((slot) => !state.forms[slot.id] || (state.forms[slot.id].demo && state.error));
    if (!missing.length) return '';
    const caps = state.context?.capabilities || {};
    const canAdd = missing.some((slot) => caps[slot.capability] === true);
    return `<div class="note"><div><b>${esc(state.name || 'This company')} has no published ${esc(missing.map((s) => s.name.toLowerCase()).join(', '))} form.</b>
      ${canAdd ? 'Add it from the standard template, published in this company\'s logo and colours. You can change it in Settings › Forms.' : 'Turn on website forms for this company to add it.'}
      ${state.error ? `<div class="err">${esc(state.error)}</div>` : ''}</div>
      ${canAdd ? `<button type="button" class="btn" data-add ${state.busy ? 'disabled' : ''}>${state.busy ? 'Adding…' : 'Add the missing forms'}</button>` : ''}</div>`;
  }

  function formSlot(id){
    const form = state.forms[id];
    if (!form) return `<div class="empty">No published form yet.</div>`;
    return `<div class="fm-embed" data-slot="${id}"></div>`;
  }

  function draw(){
    const brand = state.brand;
    const primary = /^#[0-9a-f]{6}$/i.test(brand.primary || '') ? brand.primary : '#1f4e79';
    const css = doc.documentElement.style;
    css.setProperty('--brand', primary);
    css.setProperty('--brand-dark', shade(primary, -0.55));
    css.setProperty('--brand-soft', shade(primary, 0.9));
    if (brand.font) css.setProperty('--font', `"${brand.font}"`);
    const name = state.name || 'Your company';
    doc.title = `${name} | Website forms`;
    const current = page();
    const logo = brand.logo ? `<img src="${esc(brand.logo)}" alt="${esc(name)}">` : `<span class="wordmark">${esc(name)}</span>`;
    const nav = PAGES.map((p) => `<a href="#${p.id === 'home' ? '' : p.id}" class="${p.id === current ? 'on' : ''}">${esc(p.label)}</a>`).join('');
    let body = '';
    if (current === 'home') {
      body = `<section class="hero"><div class="in"><div>
          <span class="eyebrow">${esc(name)}</span>
          <h1>Know your new roof price in 60 seconds.</h1>
          <p class="lead">Type your address. We measure your roof from satellite imagery and show real replacement options and prices, with no sales visit needed.</p>
          <ul class="ticks"><li>Instant, satellite-measured estimate</li><li>Workmanship warranty</li><li>Financing available</li></ul>
        </div><div class="card-form">${formSlot('estimate')}</div></div></section>
        <section class="section"><div class="cards">
          <a class="card" href="#estimate"><h3>Instant estimate</h3><p>Your price and options in about a minute, from your address alone.</p><div class="go">Get my estimate →</div></a>
          <a class="card" href="#schedule"><h3>Schedule a free estimate</h3><p>Pick a day and time that suits you. A specialist comes to you.</p><div class="go">Pick a time →</div></a>
          <a class="card" href="#contact"><h3>Questions? Talk to us</h3><p>Send a note and the right person will get back to you today.</p><div class="go">Contact us →</div></a>
        </div></section>`;
    } else if (current === 'estimate') {
      body = `<main class="narrow"><h1>Your instant estimate</h1><p class="lead">Enter your address and see your options and prices in about a minute.</p>${formSlot('estimate')}</main>`;
    } else if (current === 'schedule') {
      body = `<main class="split"><div class="side"><h1>Schedule your free estimate</h1><p>Choose a day and time that works for you. A specialist from ${esc(name)} will look at the job and walk you through your options. No obligation.</p>
          <div class="info"><div><b>We come to you</b>At your home or business</div><div><b>Free, no pressure</b>A written estimate the same day</div></div></div>
        <div class="card-form">${formSlot('schedule')}</div></main>`;
    } else {
      body = `<main class="split"><div class="side"><h1>Contact us</h1><p>Have a question about a repair, storm damage, insurance or a new project? Send us a note and we will get back to you today.</p></div>
        <div class="card-form">${formSlot('contact')}</div></main>`;
    }
    // The forms already drawn move into the new page rather than starting over.
    for (const entry of state.rendered.values()) entry.host.remove();
    app.innerHTML = `<header><div class="nav"><a href="#" class="logo">${logo}</a><nav>${nav}</nav></div></header>
      ${missingNote()}${body}
      <footer><div class="in"><div>© ${new Date().getFullYear()} ${esc(name)}</div><div>Sample website: the forms are live and create real leads in ${esc(name)}.</div></div></footer>`;
    app.querySelector('[data-add]')?.addEventListener('click', addMissing);
    for (const slot of app.querySelectorAll('.fm-embed')) mount(slot.dataset.slot, slot);
  }

  /** The public routes of a ready-made form, with the form drawn in this company's logo and colour. */
  function brandedTransport(key){
    const base = `/v1/forms/public/${encodeURIComponent(key)}`;
    const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
    const call = async (path, options = {}) => {
      const res = await fetch(base + path, { method: options.method || 'GET', credentials: 'omit', headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok === false) {
        const error = new Error(data?.message || 'We could not reach the server. Check your connection and try again.');
        error.status = res.status; error.code = data?.error || ''; error.data = data;
        throw error;
      }
      return data;
    };
    const brand = (style) => {
      if (!style || typeof style !== 'object') return;
      if (state.brand.primary) style.primary_color = state.brand.primary;
      style.logo_url = state.brand.logo || '';
      style.logo_enabled = !!state.brand.logo;
      if (state.brand.font) style.font_family = state.brand.font;
    };
    return {
      load: () => call('').then((data) => {
        const form = data.form;
        brand(form.presentation?.style);
        brand(form.flow?.style?.params);
        return form;
      }),
      availability: (item, date, address) => call(`/availability?${new URLSearchParams({ item_id: item.id, date, ...(address ? { address } : {}), ...(zone ? { tz: zone } : {}) })}`),
      measure: (item, address) => call('/measurement', { method: 'POST', body: { item_id: item.id, address } }),
      submit: (payload) => call('/submit', { method: 'POST', body: payload }),
      activity: () => {}
    };
  }

  function mount(id, slot){
    const form = state.forms[id];
    let entry = state.rendered.get(id);
    if (entry && entry.key !== form.public_key) { entry.controller?.destroy?.(); state.rendered.delete(id); entry = null; }
    if (!entry) {
      const host = doc.createElement('div');
      entry = { key: form.public_key, host, controller: root.FirstMateForms.render({ key: form.public_key, target: host, ...(form.demo ? { transport: brandedTransport(form.public_key) } : {}) }) };
      entry.controller?.ready?.catch?.(() => {});
      state.rendered.set(id, entry);
    }
    slot.appendChild(entry.host);
  }

  root.addEventListener('hashchange', () => { if (state.org) { draw(); root.scrollTo(0, 0); } });
  load().catch((error) => {
    app.innerHTML = `<div class="gate"><h1>Could not load your forms</h1><p>${esc(error?.message || error)}</p><a class="btn" href="/portal/">Open the portal</a></div>`;
  });
})(globalThis);

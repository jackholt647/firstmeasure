/* libraries/appointment-booking/widgets.js
 * The New appointment pop-up's pieces as platform widgets (docs/architecture/platform-widgets.md, "Appointment
 * widgets"): `appointment.type` (the type cards) and `appointment.slots` (the calendar and its times). Each piece has
 * ONE inline mount here, which the pop-up's steps (booking-blocks.js) and the catalog widgets both use:
 *
 *   FirstMateAppointmentWidgets.type.mount(el, options)    -> the shared appointment configuration (configuration.js)
 *                                                              drawn as type cards in `el` (+ the duration row and the
 *                                                              Advanced fields where the host gives them slots)
 *   FirstMateAppointmentWidgets.slots.mount(el, options)   -> the availability picker (availability.js) for a type's
 *                                                              configuration, a project and a duration
 *
 * The pop-up loads its times through the appointments API with the booking's own configuration; the widgets read the
 * published `appointment-booking.types` / `.availability` exports (permission-checked as the person) and report a
 * bounded selection: `{ type_id }` and `{ type_id, start_at, end_at, project_id?, resource_keys }`. Picking books
 * nothing: booking is the New appointment flow's, which the person confirms.
 */
(function(global){
  'use strict';
  if (global.FirstMateAppointmentWidgets) return;
  const clean = (value) => String(value ?? '').trim();
  const source = document.currentScript?.src || new URL('/libraries/appointment-booking/widgets.js', location.href).href;
  const version = () => new URL(source).searchParams.get('v') || '20261221-appointment-widgets';
  const loads = new Map();
  function load(file){
    if (!loads.has(file)) loads.set(file, new Promise((resolve, reject) => {
      const script = document.createElement('script'); const url = new URL(file, source); url.searchParams.set('v', version()); script.src = url.href;
      script.onload = resolve; script.onerror = () => { loads.delete(file); script.remove(); reject(new Error('The appointment picker could not load.')); };
      document.head.append(script);
    }));
    return loads.get(file);
  }
  async function ensure(){
    await Promise.all([!global.FirstMateAppointmentConfiguration ? load('configuration.js') : null, !global.FirstMateAvailability ? load('availability.js') : null]);
    global.FirstMateAppointmentConfiguration.ensureStyle();
  }
  /* The device's zone: the server shows times in it when the organization has none of its own (FM-504). */
  const deviceTimezone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

  /**
   * The type cards: the shared appointment configuration in its step form. `options` are configuration.js's mount
   * options (orgId, catalogAnswer, typeIds, projectId, onChange, onPreset, onNewType, staffSetup, onAddUsers); `quick`
   * and `advanced` are where the duration row and the Advanced fields go (left out: they are kept off screen).
   * Resolves with the configuration handle (value, choose(id), setProject, setDuration, setLocation, destroy...).
   */
  const type = {
    async mount(el, options = {}){
      await ensure();
      const { quick, advanced, ...rest } = options;
      return global.FirstMateAppointmentConfiguration.mount(null, { ...rest, slots: { type: el, quick: quick || document.createElement('div'), advanced: advanced || document.createElement('div') } });
    }
  };

  /**
   * The calendar and times for one configuration: `configuration` is the appointment's settings (a type's
   * configuration, or the booking's own), `load(requests, value)` answers each `{ date, days? }` asked with that date's
   * `{ slots, ... }` (the preview's shape) in order, in one request; `loadOne(date, days, value)` answers one date (the
   * pop-up asks its single dates this way; without it `load` is asked for one). `date` is the day to start on and
   * `pick` a time to choose once it is offered (an ISO instant, or HH:MM that day). `onChange(slot | null)`, `onSlots(answer)` and
   * `onDurationChange(days)` are the availability picker's. Returns the picker (value, refresh(), destroy()).
   */
  const slots = {
    mount(el, { configuration, load: loadDates, loadOne, date, pick, onChange, onSlots, onDurationChange } = {}){
      const A = global.FirstMateAvailability;
      const value = configuration || {};
      const dayMode = value.timing_mode === 'days';
      el.innerHTML = dayMode ? A.rangeMarkup({ submitLabel: '' }) : A.markup({ submitLabel: '' });
      const one = loadOne ? (day, days) => loadOne(day, days, value) : async (day, days) => (await loadDates([{ date: day, ...(dayMode ? { days } : {}) }], value))[0];
      return A[dayMode ? 'mountRange' : 'mount'](el, {
        days: value.duration_days, showFree: true, onSlots, onDurationChange, date, pick,
        loadAvailability: one,
        // A month of the calendar, or the next two weeks, in one request (GP-471).
        loadAvailabilityDays: !loadDates ? null : async (requests) => {
          const answers = await loadDates(requests, value);
          if (answers.length !== requests.length) throw new Error('Could not check availability.');
          return answers;
        },
        onChange
      });
    }
  };

  /* ---- The catalog widgets ---- */
  const css = `.fpw-appointment{display:block;font:inherit;color:var(--text,#1d2939);background:var(--panel,#fff);border:1px solid var(--border,#e4e7ec);border-radius:12px;min-width:0}
.fpw-appointment>header{padding:12px 14px 0}.fpw-appointment>header strong{display:block;font-size:14px;font-weight:600;overflow-wrap:anywhere}
.fpw-appointment>.fpw-appointment-body{padding:12px 14px;min-width:0}
.fpw-appointment>footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 14px 12px}.fpw-appointment>footer span{font-size:12px;color:var(--muted,#667085);min-width:0;overflow-wrap:anywhere}
.fpw-appointment>footer button{font:inherit;font-size:12px;font-weight:600;padding:8px 14px;border:1px solid var(--primary,#d93025);border-radius:8px;background:var(--primary,#d93025);color:var(--on-primary,#fff);cursor:pointer}.fpw-appointment>footer button:disabled{opacity:.5;cursor:default}`;
  function styles(){ if (document.getElementById('fpw-appointment-css')) return; const style = document.createElement('style'); style.id = 'fpw-appointment-css'; style.textContent = css; document.head.append(style); }
  /* The widget's chrome: the question, the piece, what is picked and one confirm (hidden where context.confirm === false). */
  function chrome(root, { prompt, fallback, confirm, context, notifySelection }){
    styles();
    root.innerHTML = '<section class="fpw-appointment" role="group"><header><strong></strong></header><div class="fpw-appointment-body"></div><footer><span role="status"></span><button type="button" disabled></button></footer></section>';
    const shell = root.firstElementChild, body = shell.querySelector('.fpw-appointment-body'), status = shell.querySelector('footer span'), button = shell.querySelector('footer button');
    shell.querySelector('header strong').textContent = clean(prompt) || fallback; shell.setAttribute('aria-label', clean(prompt) || fallback);
    if (context.confirm === false) button.hidden = true;
    let picked = null, sent = '';
    const sync = (report = true) => {
      const key = picked ? JSON.stringify(picked.value) : '';
      status.textContent = picked ? picked.label : 'Nothing selected yet';
      button.disabled = !picked || key === sent; button.textContent = picked && key === sent ? 'Selected' : confirm;
      if (report) notifySelection(picked ? picked.value : null, { label: picked?.label });
    };
    button.addEventListener('click', () => { if (!picked) return; sent = JSON.stringify(picked.value); notifySelection(picked.value, { confirmed: true, label: picked.label }); sync(false); });
    sync(false);
    return { body, set(next){ picked = next; sync(); }, get value(){ return picked?.value ?? null; } };
  }
  const reader = (context) => context.read || ((src, target) => global.PlatformAPI.publication.read(target.organizationId, { ...src, target }));
  const orgTarget = (reference, context) => { const target = reference.target || context.target || {}; return { scope: 'organization', organizationId: target.organizationId }; };
  async function readTypes(context, reference, data){
    if (data?.types) return data.types;
    const result = await reader(context)({ provider: 'appointment-booking', export: 'types' }, orgTarget(reference, context));
    if (result.status !== 'ready') throw new Error(result.message || 'Appointment types are unavailable.');
    return result.value.types || [];
  }

  function register(){
    const W = global.FirstMateWidgets;
    if (!W?.attachRenderer) return false;
    W.attachRenderer('appointment.type', '1', async (root, { data, config, context, reference, state, notifySelection }) => {
      const target = orgTarget(reference, context);
      const types = await readTypes(context, reference, data);
      const ui = chrome(root, { prompt: config.prompt, fallback: 'Choose an appointment type', confirm: 'Use this type', context, notifySelection });
      const host = document.createElement('div'); host.className = 'fm-booking-options-host'; ui.body.append(host);
      const label = (id) => types.find((entry) => entry.id === id)?.label || id;
      // Only the published types are offered (the person's departments): no Custom and no New type in a picker.
      const handle = await type.mount(host, { orgId: target.organizationId, typeIds: types.map((entry) => entry.id),
        onPreset: (id) => { if (id) ui.set({ value: { type_id: id }, label: label(id) }); } });
      const start = clean(state?.type_id || config.type_id);
      if (start && types.some((entry) => entry.id === start)) handle.choose(start);
      else if (types.length === 1) ui.set({ value: { type_id: types[0].id }, label: types[0].label });
      return { selection: () => ui.value, serialize: () => ui.value ? { type_id: ui.value.type_id } : {}, destroy(){ handle.destroy(); root.replaceChildren(); } };
    });

    W.attachRenderer('appointment.slots', '1', async (root, { data, config, context, reference, state, notifySelection }) => {
      await ensure();
      const target = orgTarget(reference, context);
      const types = await readTypes(context, reference, data);
      const chosen = types.find((entry) => entry.id === clean(state?.type_id || config.type_id)) || types[0];
      if (!chosen) throw new Error('There are no appointment types to book yet.');
      const projectId = clean(config.project_id);
      const value = { preset_id: chosen.id, timing_mode: chosen.timing_mode, duration_minutes: config.duration_minutes || chosen.duration_minutes, duration_days: config.duration_days || chosen.duration_days };
      const ui = chrome(root, { prompt: config.prompt, fallback: `Choose a time for ${chosen.label}`, confirm: 'Use this time', context, notifySelection });
      const host = document.createElement('div'); host.className = 'fm-availability'; ui.body.append(host);
      let days = value.duration_days;
      const picker = slots.mount(host, { configuration: value, date: clean(state?.date || config.date) || undefined,
        onDurationChange: (next) => { days = next; },
        async load(requests){
          const dates = requests.map((request) => request.date);
          const args = { type_id: chosen.id, dates, ...(projectId ? { project_id: projectId } : {}), ...(value.timing_mode === 'days' ? { duration_days: requests[0]?.days || days } : value.duration_minutes !== chosen.duration_minutes ? { duration_minutes: value.duration_minutes } : {}), ...(deviceTimezone() ? { timezone: deviceTimezone() } : {}) };
          const result = await reader(context)({ provider: 'appointment-booking', export: 'availability', args }, target);
          if (result.status !== 'ready') throw new Error(result.message || 'Could not check availability.');
          const byDate = new Map((result.value.days || []).map((day) => [day.date, day]));
          return dates.map((date) => ({ timezone: result.value.timezone, slots: (byDate.get(date)?.slots || []).map((slot) => ({ ...slot, window_end_at: slot.end_at })) }));
        },
        onChange(slot){
          if (!slot) { ui.set(null); return; }
          const start = new Date(slot.start_at || slot.start);
          const when = Number.isFinite(start.getTime()) ? start.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', ...(value.timing_mode === 'days' ? {} : { hour: 'numeric', minute: '2-digit' }) }) : '';
          ui.set({ value: { type_id: chosen.id, start_at: slot.start_at || slot.start, end_at: slot.end_at || slot.window_end_at || slot.start_at, ...(projectId ? { project_id: projectId } : {}), resource_keys: (slot.resource_keys || []).slice(0, 50) },
            label: [chosen.label, when].filter(Boolean).join(' · ') });
        } });
      return { selection: () => ui.value, serialize: () => ({ type_id: chosen.id, ...(picker?.value?.date ? { date: picker.value.date } : {}) }), destroy(){ picker?.destroy(); root.replaceChildren(); } };
    });
    return true;
  }

  global.FirstMateAppointmentWidgets = { type, slots, ensure, version };
  if (!register()) global.addEventListener('load', register, { once: true });
})(window);

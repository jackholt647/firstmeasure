// libraries/appointment-booking/booking-blocks.js
// The New appointment pop-up's blocks (GP-325, docs/architecture/flows.md): the flow `appointment_new` (config library
// `flow_template/appointment_new`) names each piece as a `module` block over this file, `options.part` saying which:
//
//   type     the appointment type cards, its Advanced settings and New type sheets (the style's sheets), the Advanced
//            head button
//   project  which project, a new one, an address, or No project; on a page New project opens its fields in a sheet
//   new      the new project's fields (all optional); its Next makes the project (projects API, create only)
//   when     the time: the summary, duration, the availability picker (availability.js) and who can go; its submit
//            books through PlatformAPI.appointments.book (the appointments writer), with the type's configuration
//   done     what was booked
//
// A phone and a page draw the same pieces: a phone one step at a time, a page side by side (the style's panels), with
// the booking so far in the footer (`frame.summary`) and what was made in place of the panels (`frame.done`).
// The style (`booking_dialog`, flows/styles/booking-dialog.js) draws the dialog, the progress and the footer; the host
// (booking.js, FirstMateBooking.open) plays the flow and moves between steps. The pieces share one booking (the type's
// configuration, the project, the slot), kept here per host: the host hands `ctx.services.booking` to every block.
// Each block returns the setup-step module handle: valid(), hint(), nav() (its footer: actions, the primary's kind and
// label), commit() (its primary: true to go on, or a step id), action(id), enter() (it is shown), focus(), destroy().
const clean = (value) => String(value ?? '').trim();
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
const STEP_LABELS = { type: 'Type', project: 'Project', when: 'Time' };
/* The device's zone: the server books in it when the organization has none of its own (FM-504). */
const deviceTimezone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const zoned = (body) => { const timezone = deviceTimezone(); return timezone ? { ...body, timezone } : body; };
const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const newEventId = () => `appointment_${crypto.randomUUID()}`;

/* What was booked, one fact per line under the step names (FM-503). */
function createdDetails(configuration, slot, where){
  const when = new Date(slot?.start_at || slot?.start);
  const day = Number.isFinite(when.getTime()) ? when.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) : '';
  const type = configuration.presetLabel || 'Custom', title = clean(configuration.value.title);
  const row = (label, ...values) => (values = values.map(clean).filter(Boolean)).length ? `<div><dt>${esc(label)}</dt><dd>${values.map((value) => `<span>${esc(value)}</span>`).join('')}</dd></div>` : '';
  return `${title && title !== clean(where) && title !== type ? `<p class="fm-booking-created-title">${esc(title)}</p>` : ''}<dl class="fm-booking-created-details">${row(STEP_LABELS.type, type)}${row(STEP_LABELS.project, where)}${row(STEP_LABELS.when, day, configuration.value.timing_mode === 'days' ? '' : slot?.label)}</dl>`;
}
/* The New project step's fields. Name and phone share a row with email under them, as in the project's details tray (FM-557). */
const NEW_FIELDS_HTML = () => `<div class="fm-booking-fields">${newField('address', 'Address', 'text', '')}<div class="fm-booking-contact"><span class="fm-booking-caption">Customer</span><div class="fm-booking-contact-row">${newField('name', 'Name', 'text', '')}${newField('phone', 'Phone', 'tel', '')}</div>${newField('email', 'Email', 'email', '')}</div></div>`;
const newField = (key, label, type, placeholder) => `<label class="fm-booking-field"><span>${label}</span><input type="${type}" data-new-field="${key}" autocomplete="off"${type === 'tel' ? ' inputmode="tel"' : type === 'email' ? ' inputmode="email" autocapitalize="off" spellcheck="false"' : ''} placeholder="${placeholder}" enterkeyhint="next"></label>`;
const addressParts = (components) => {
  const out = { street_number:'', route:'', city:'', state:'', state_short:'', zip:'', country:'' };
  for (const item of components || []) {
    const types = item.types || [];
    if (types.includes('street_number')) out.street_number = item.long_name;
    if (types.includes('route')) out.route = item.long_name;
    if (types.includes('locality')) out.city = item.long_name;
    if (types.includes('administrative_area_level_1')) { out.state = item.long_name; out.state_short = item.short_name; }
    if (types.includes('postal_code')) out.zip = item.long_name;
    if (types.includes('country')) out.country = item.short_name;
  }
  return out;
};
/* Google's own address suggestions on a field inside a modal dialog. The portal page loads Places; Google puts its list
   (.pac-container) on the page body, under the dialog's top layer, so this field's list moves into the dialog and sits
   under the field. onPlace gets the chosen place. */
function placesAutocomplete(dialog, input, onPlace){
  let autocomplete = null, list = null, timer = 0, attempts = 0, disposed = false, watcher = null;
  const place = () => {
    if (!list) return;
    const field = input.getBoundingClientRect(), box = dialog.getBoundingClientRect();
    list.style.setProperty('--fm-pac-top', `${Math.round(field.bottom - box.top - dialog.clientTop + 4)}px`);
    list.style.setProperty('--fm-pac-left', `${Math.round(field.left - box.left - dialog.clientLeft)}px`);
    list.style.setProperty('--fm-pac-width', `${Math.round(field.width)}px`);
  };
  const adopt = (node) => { list = node; list.classList.add('fm-booking-places'); dialog.append(list); place(); watcher?.disconnect(); watcher = null; };
  function start(){
    if (autocomplete || disposed || !dialog.isConnected) return;
    const Autocomplete = window.google?.maps?.places?.Autocomplete;
    if (!Autocomplete) { if (attempts++ < 40) timer = setTimeout(start, 150); return; }
    const before = new Set(document.querySelectorAll('.pac-container'));
    autocomplete = new Autocomplete(input, { fields:['formatted_address', 'geometry', 'address_components'], strictBounds:false });
    autocomplete.addListener('place_changed', () => {
      const chosen = autocomplete.getPlace() || {};
      if (!chosen.formatted_address) return;
      const location = chosen.geometry?.location;
      input.value = chosen.formatted_address;
      onPlace({ address:chosen.formatted_address, ...(location ? { lat:location.lat(), lng:location.lng() } : {}), address_components:addressParts(chosen.address_components) });
    });
    const added = [...document.querySelectorAll('.pac-container')].find((node) => !before.has(node));
    if (added) adopt(added);
    else {
      watcher = new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if (node.classList?.contains('pac-container') && !before.has(node)) return adopt(node); });
      watcher.observe(document.body, { childList:true });
    }
  }
  input.addEventListener('focus', start);
  input.addEventListener('input', place);
  const follow = () => requestAnimationFrame(place);
  dialog.addEventListener('scroll', follow, true); window.visualViewport?.addEventListener('resize', follow); window.addEventListener('resize', follow);
  return {
    /* The list is showing: Enter picks a suggestion rather than moving on. */
    get open(){ return !!list && list.style.display !== 'none' && !!list.querySelector('.pac-item'); },
    destroy(){
      disposed = true; clearTimeout(timer); watcher?.disconnect();
      dialog.removeEventListener('scroll', follow, true); window.visualViewport?.removeEventListener('resize', follow); window.removeEventListener('resize', follow);
      if (autocomplete) window.google?.maps?.event?.clearInstanceListeners?.(autocomplete);
      list?.remove();
    }
  };
}

/*
 * Who can go (GP-85). The times are the same whether or not anyone is set up: a type nobody can staff yet (no crews or
 * subcontractors, no one of its department) is booked unassigned, and a note above the times says so, with a Setup
 * pill that plays the workforce setup where it can play (the dialog closes for it and opens again after). The preview
 * says which requirements nobody can meet (`staffing[].unstaffed`) and how many crews and outside companies exist.
 * GP-144: a sales type with nobody to go (no one in its Sales department, `sales_department_ids`) offers the
 * salesperson setup (`sales.team.setup`) the same way, and so does the type step's Add users. GP-176: so does any other
 * role a type's department needs (a repair technician, anyone of it): the team setup (`team.setup`), for that
 * department and type.
 */
const guides = () => window.FirstMateGuides || (() => { try { return window.top?.FirstMateGuides; } catch (_) { return null; } })();
/*
 * Who does the company's work (GP-143): the company profile's `workforce` answer, read once each time the dialog opens.
 * A company that does the work itself ("just me") is never told about crews or subcontractors: nobody is assigned.
 */
function readWorkforce(api, orgId){
  if (!api?.publication?.read) return Promise.resolve('');
  return Promise.resolve(api.publication.read(orgId, { provider:'company-profile', export:'profile', target:{ scope:'organization', organizationId:orgId } }))
    .then((result) => { const read = result?.result ?? result; return clean((read?.value ?? read)?.workforce); }).catch(() => '');
}
// Crews and subcontractors are set up with the Operations workforce setup, which starts at how many there are when who
// does the work is answered (a phone tray, a modal on a wider screen); Scheduling's own Crew settings are not it.
const workforceSetup = () => guides()?.experience?.('operations.workforce.setup') ? 'operations.workforce.setup' : '';
const term = (path, fallback) => clean(window.PlatformTerminology?.get?.(path, fallback) || window.Portal?.terminology?.get?.(path, fallback)) || fallback;
/**
 * The setup that adds who a type needs, where it can play (a function that plays it), or null: crews and
 * subcontractors (`teams`), salespeople (`sales`), or anyone else a type's department needs (GP-176: `technician`, a
 * repair technician, or `people`), played as the team setup for that department and type.
 */
function staffSetup(need, gap = {}){
  if (need === 'sales') return guides()?.experience?.('sales.team.setup') ? () => guides().play('sales.team.setup', { replay: true, force: true }) : null;
  if (need === 'technician' || need === 'people') {
    const departmentId = clean(gap.department_id);
    if (!departmentId || !guides()?.experience?.('team.setup')) return null;
    const team_need = { department_id: departmentId, role: need, ...(clean(gap.preset_id) ? { preset_id: clean(gap.preset_id) } : {}) };
    return () => guides().play('team.setup', { replay: true, force: true, selections: { team_need } });
  }
  if (need !== 'teams') return null;
  // The workforce setup where it can play: Scheduling plays it through its own hook, which reloads the schedule after.
  const setupId = workforceSetup();
  return !setupId ? null : typeof window.FirstMateTeamsSetup === 'function' ? window.FirstMateTeamsSetup : () => guides().play(setupId, { replay: true, force: true });
}
/** The type step's Add users (configuration.js): which setup a type nobody can go to needs. */
const typeSetup = (entry) => entry?.sales ? staffSetup('sales') : entry?.teams && entry?.role !== 'technician' && entry?.role !== 'people' ? staffSetup('teams') : staffSetup(entry?.role, { department_id: entry?.department_id, preset_id: entry?.id });
function staffingNote(target, configuration, { dialog, workforceAnswer, runSetup }){
  let shown = '', workforce = null;
  const draw = (data) => {
    const host = target.querySelector('.fmle-time-panel [data-selected-day]') || target.querySelector('.fm-range-head');
    if (!host) return;
    const config = configuration.value, staffing = Array.isArray(data?.staffing) ? data.staffing : [], teams = data?.teams || {};
    const gaps = staffing.filter((entry) => entry.unstaffed);
    const noTeams = !Number(teams.groups) && !Number(teams.companies);
    // A type that sends crews, or one that leaves who goes to whoever books it (a subcontractor), in a company with none.
    const groups = gaps.some((entry) => entry.subject_type !== 'organization_user') || (noTeams && !config.requirements.length && config.requires_project === true && config.event_type_id !== 'sales_appointment');
    // Who a person's gap needs (GP-176, `role` from the preview): a salesperson (GP-144), a repair technician or
    // someone of the department. A preview without roles: a salesperson is someone of a Sales department.
    const salesIds = Array.isArray(data?.sales_department_ids) ? data.sales_department_ids : [];
    const roleOf = (entry) => clean(entry.role) || (config.event_type_id === 'sales_appointment' || salesIds.includes(entry.department_id) ? 'sales' : 'people');
    const gap = !groups ? gaps.find((entry) => entry.subject_type === 'organization_user') : null;
    const role = gap ? roleOf(gap) : '';
    // A company with no crews or subcontractors at all is told they are not added yet, not that none is free (GP-142).
    const key = groups ? (workforce === 'just_me' ? '' : noTeams ? 'none' : 'groups') : role;
    if (key === shown && (!key || target.querySelector('[data-staffing-note]'))) return;
    shown = key;
    target.querySelector('[data-staffing-note]')?.remove();
    if (!key) return;
    const crews = term('workforce.resource_group_plural', 'Crews'), subs = term('workforce.organization_connection_plural', 'Subcontractors');
    // One short note wherever there is a Setup (GP-184): nobody yet, or crews and subcontractors but none free.
    const text = key === 'groups' ? `No ${crews.toLowerCase()} or ${subs.toLowerCase()} available` : 'No one to assign';
    const setup = staffSetup(groups ? 'teams' : role, { department_id: gap?.department_id, preset_id: config.preset_id });
    const note = document.createElement('div');
    note.className = 'fm-booking-staffing'; note.dataset.staffingNote = key; note.setAttribute('role', 'note');
    note.title = 'Booked unassigned';
    note.innerHTML = `<i class="fas fa-user-slash" aria-hidden="true"></i><span><strong>${esc(text)}</strong></span>${setup ? `<button type="button" class="fm-booking-staffing-setup" data-staffing-setup><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc('Set up')}</button>` : ''}`;
    host.after(note);
    note.querySelector('[data-staffing-setup]')?.addEventListener('click', () => runSetup(setup));
  };
  // The note waits for who does the work, so a company that does it itself never sees it come and go.
  let latest = null;
  return (data) => {
    latest = data;
    if (workforce !== null) { draw(data); return; }
    workforceAnswer.then((answer) => { workforce = answer; if (latest === data && dialog.isConnected) draw(data); });
  };
}

/**
 * One booking, shared by the blocks of one pop-up. `hub` is the host's (booking.js): { api, orgId, options, layout,
 * dialog, frame, parts, current(), sync(), go(step, opts), advance(), close(), runSetup(setup) }.
 */
function createSession(hub){
  const { api, orgId, options, dialog, frame } = hub;
  const page = hub.layout === 'page';
  const lockedProject = options.lockProject && options.projectId ? options.projectId : '';
  const workforceAnswer = readWorkforce(api, orgId);
  const els = {}, handles = {};
  let configuration = null, select = null, picker = null, selected = null, saving = false, done = false, stale = true, started = false;
  let addressOverride = null, noProject = false, draft = null, creating = false, place = null, places = null;
  let advanceTimer = 0, sheetAdvances = false, advanced = null, advancedButton = null, typeSheet = null, typeEditor = null, savingType = false;
  let eventId = newEventId(), newSheet = null;
  // What a caller asked for ahead (FirstMateBooking.open's `prefill`, e.g. the assistant playing this flow): the type,
  // the time (HH:MM or an instant) and the duration are applied once; the project and the day arrive as projectId/date.
  const prefill = options.prefill && typeof options.prefill === 'object' ? options.prefill : {};
  let pickTime = clean(prefill.time || prefill.start_at), reported = '';
  const newEvent = () => { eventId = newEventId(); };
  // The project popover greys out while its search is disabled (a class instead of a rule that searches the popover for a disabled input, GP-447).
  const setProjectDisabled = (disabled) => { select?.setDisabled(disabled); els.project?.classList.toggle('fm-ap-project-disabled', !!disabled); };
  const projectId = () => lockedProject || select?.value || '';
  const chosen = () => !!(projectId() || addressOverride || noProject);
  /* A type that needs a project (FM-557) offers neither No project nor a bare address. */
  const needsProject = () => !!configuration?.requiresProject;
  const sync = () => hub.sync();
  const runSetup = (setup) => hub.runSetup(setup);
  const whereText = () => projectId() ? (lockedProject ? configuration.project.title : clean(select?.input?.value)) || 'Project' : addressOverride ? configuration.value.location.address : 'No project';

  function dropProjectless(){
    if (!needsProject()) return;
    // Only a type change makes one needed, and choosing a type already replaced the address's location with the type's.
    noProject = false; addressOverride = null;
  }
  function summary(){
    if (!configuration) return '';
    const type = configuration.presetLabel || 'Custom', where = whereText();
    const chip = (goto, icon, text) => goto ? `<button type="button" class="fm-booking-chip" data-goto="${goto}"><span aria-hidden="true">${icon}</span><span>${esc(text)}</span></button>` : `<span class="fm-booking-chip"><span aria-hidden="true">${icon}</span><span>${esc(text)}</span></span>`;
    return chip(hub.fixedType ? '' : 'type', '◆', type) + chip(lockedProject || !hub.parts.includes('project') ? '' : 'project', projectId() ? '▱' : '⌖', where);
  }
  /** A page's footer: the booking so far, as chips (the type in its colour, where, when). */
  function pageSummary(){
    if (!configuration) return '';
    const value = configuration.value, color = configuration.typeColor || 'var(--primary,#d93025)';
    const chip = (icon, text, cls = '') => text ? `<span class="fm-booking-chip${cls}">${icon}<span>${esc(text)}</span></span>` : '';
    const at = selected ? new Date(selected.start_at || selected.start) : null;
    const day = at && Number.isFinite(at.getTime()) ? at.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) : '';
    const time = value.timing_mode === 'days' ? `${value.duration_days || 1} day${(value.duration_days || 1) === 1 ? '' : 's'}` : clean(selected?.label);
    return chip(`<span class="fm-booking-dot" style="--fm-dot:${esc(color)}" aria-hidden="true"></span>`, configuration.presetLabel || 'Custom', ' type')
      + (needsProject() && !projectId() ? chip('<i class="fas fa-house" aria-hidden="true"></i>', 'Project', ' needed')
        : chip(`<i class="fas ${projectId() ? 'fa-house' : addressOverride ? 'fa-location-dot' : 'fa-ban'}" aria-hidden="true"></i>`, whereText(), projectId() || addressOverride ? '' : ' muted'))
      + (day ? chip('<i class="fas fa-calendar-day" aria-hidden="true"></i>', [day, time].filter(Boolean).join(' · '), ' when') : '');
  }
  /** What is chosen so far, for a caller that follows the booking (`options.onProgress`: the assistant's flow.play card). */
  function report(){
    if (typeof options.onProgress !== 'function' || !configuration) return;
    const value = configuration.value, at = selected ? new Date(selected.start_at || selected.start) : null;
    const when = at && Number.isFinite(at.getTime()) ? at.toLocaleString([], { weekday:'short', month:'short', day:'numeric', ...(value.timing_mode === 'days' ? {} : { hour:'numeric', minute:'2-digit' }) }) : '';
    const answers = { type:clean(value.preset_id) || 'custom', type_label:configuration.presetLabel || 'Custom', ...(projectId() ? { project:projectId() } : {}), where:whereText(),
      ...(selected ? { start_at:String(selected.start_at || selected.start) } : {}), ...(done ? { event_id:eventId } : {}) };
    const progress = { answers, done, summary:[done ? 'Booked' : '', answers.type_label, answers.where, when].filter(Boolean).join(' · ') };
    const key = JSON.stringify(progress);
    if (key === reported) return;
    reported = key;
    try { options.onProgress(progress); } catch (error) { console.warn('[booking] onProgress failed', error); }
  }
  /** The availability picker for the type and project as they are now (the time step, or the page). */
  function refresh(){
    if (!configuration || !els.when) return;
    if (!page && hub.current() !== 'when') { stale = true; return; }
    stale = false;
    const target = els.when.querySelector('.fm-availability');
    const date = picker?.value?.date || target.querySelector('[data-date][aria-pressed=true]')?.dataset.date || options.date;
    picker?.destroy(); selected = null; if (page) frame.status('');
    // The appointment.slots widget's inline mount, loading through the appointments API with this booking's settings.
    const project = () => projectId() ? { project_id:projectId() } : {};
    const pick = pickTime; pickTime = '';
    picker = window.FirstMateAppointmentWidgets.slots.mount(target, {
      configuration:configuration.value, date, pick,
      onSlots:staffingNote(target, configuration, { dialog, workforceAnswer, runSetup }),
      onDurationChange:(days) => { configuration.setDuration(days, false); newEvent(); },
      loadOne:(day, days, value) => api.appointments.preview(orgId, zoned({ ...project(), date:day, configuration:{ ...value, ...(value.timing_mode === 'days' ? { duration_days:days } : {}) } })),
      // A month of the calendar, or the next two weeks, in one request (GP-471); each answer is what one date gives.
      load:typeof api.appointments.previewDays === 'function' ? async (requests, value) => {
        const { days = [], ...shared } = await api.appointments.previewDays(orgId, zoned({ ...project(), requests:requests.map(({ date, days }) => value.timing_mode === 'days' ? { date, duration_days:days } : { date }), configuration:value }));
        return days.map(({ slots }) => ({ ...shared, slots }));
      } : null,
      onChange:(slot) => { selected = slot; sync(); }
    });
    sync();
  }
  function changed(){ newEvent(); stale = true; if (page || hub.current() === 'when') refresh(); else sync(); }
  function useAddress(address){
    noProject = false;
    addressOverride ||= { before:configuration.value.location };
    configuration.setLocation({ mode:'custom', address }, false);
    changed(); hub.go('when');
  }
  function useProject(value){
    if (!configuration) return;
    if (addressOverride) { configuration.setLocation(addressOverride.before, false); addressOverride = null; }
    configuration.setProject(value); changed();
  }
  function chooseNoProject(){
    if (!configuration || saving || needsProject()) return;
    if (select?.value) select.setValue(null);
    useProject(''); noProject = true; sync(); hub.go('when');
  }
  let skipProject = false;
  const advanceFromType = () => {
    if (hub.current() !== 'type') return;
    clearTimeout(advanceTimer);
    // A project given ahead with the type: straight to the time once the project is in (a prefilled booking).
    const toTime = skipProject; skipProject = false;
    advanceTimer = setTimeout(() => { if (!toTime) { hub.advance(); return; } Promise.resolve(select?.ready).then(() => { if (hub.current() === 'type') hub.go(chosen() ? 'when' : 'project'); }); }, reduceMotion() ? 0 : 200);
  };

  /* Advanced: this appointment's own settings (its name, location, staffing). It never saves a type. */
  function openAdvanced(){ if (!configuration || done || !advanced) return; advanced.open(); }
  /* New appointment type: a type name and the type's settings in their own sheet. Save type adds it to the catalog
     for everyone, then this booking continues with it chosen (FM-558). */
  async function openTypeSheet(){
    if (!configuration || done || saving || (!page && hub.current() !== 'type') || !typeSheet) return;
    clearTimeout(advanceTimer); sheetAdvances = false;
    typeEditor?.destroy(); typeEditor = null;
    const slot = typeSheet.body;
    slot.innerHTML = '<p class="fm-booking-hint">Loading…</p>'; typeSheet.status.textContent = ''; typeSheet.saveButton.disabled = true;
    typeSheet.open();
    try {
      const editor = await window.FirstMateAppointmentConfiguration.mount(slot, { orgId, typeMode:true });
      if (!typeSheet.isOpen() || !dialog.open) { editor.destroy(); return; }
      typeEditor = editor; typeSheet.saveButton.disabled = false;
      slot.querySelector('[data-type-name]')?.focus({ preventScroll:true });
    } catch (error) { if (typeSheet.isOpen()) { slot.innerHTML = ''; typeSheet.status.textContent = error.message || 'Could not load appointment settings.'; } }
  }
  async function saveNewType(){
    if (!typeEditor || savingType) return;
    const { saveButton, status } = typeSheet, body = typeSheet.scroller;
    savingType = true; typeSheet.busy(true); saveButton.disabled = true; body.inert = true; status.textContent = '';
    saveButton.textContent = 'Saving…';
    try {
      const saved = await typeEditor.saveType();
      savingType = false; typeSheet.busy(false); typeSheet.close({ focus:false });
      configuration.adoptType(saved.id, saved.response);
    } catch (error) {
      status.textContent = error.message || 'Could not save this type.';
    } finally {
      savingType = false; typeSheet.busy(false); saveButton.disabled = !typeEditor; saveButton.textContent = 'Save type'; body.inert = false;
      if (status.textContent === 'Name the type first.') typeSheet.el.querySelector('[data-type-name]')?.focus({ preventScroll:true });
    }
  }

  /* The new project's fields in `el` (the New project step, or a page's sheet); Enter moves on, the last one submits. */
  function mountNewFields(el, submit){
    els.new = el;
    el.innerHTML = NEW_FIELDS_HTML();
    const fields = [...el.querySelectorAll('[data-new-field]')], addressInput = el.querySelector('[data-new-field="address"]');
    places = placesAutocomplete(dialog, addressInput, (picked) => { place = picked; });
    addressInput.addEventListener('input', () => { if (place && clean(addressInput.value) !== place.address) place = null; });
    fields.forEach((input, index) => input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || (input === addressInput && places?.open)) return;
      event.preventDefault();
      if (fields[index + 1]) fields[index + 1].focus(); else submit();
    }));
    return fields;
  }
  /* New project: a fresh form each time, started from what was typed in the search. */
  function startNewProject(){
    if (saving || creating || !configuration || !els.new) return;
    draft = { id:`project_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`, created:false };
    const fields = [...els.new.querySelectorAll('[data-new-field]')];
    fields.forEach((field) => { field.value = ''; }); place = null;
    const typed = select?.value ? '' : clean(select?.input?.value);
    if (typed) els.new.querySelector(`[data-new-field="${/^\d/.test(typed) ? 'address' : 'name'}"]`).value = typed;
    if (page) { newSheet.status.textContent = ''; newSheet.open(); setTimeout(() => (fields.find((field) => !field.value) || fields[0]).focus({ preventScroll:true }), 60); return; }
    hub.go('new');
  }
  /* Creates the project through the projects API (create only: the server starts its scope, projects/create.ts),
     then links its contact. Every field may be blank. */
  async function createProject(){
    if (creating || saving || !draft) return false;
    const field = (key) => clean(els.new.querySelector(`[data-new-field="${key}"]`)?.value);
    const address = field('address'), name = field('name'), phone = field('phone'), email = field('email');
    const section = page ? newSheet.scroller : els.new.closest('[data-step]') || els.new;
    const say = (text) => { if (page) newSheet.status.textContent = text; else frame.status(text); };
    creating = true; section.inert = true; say('Creating project…'); sync();
    try {
      if (!api.projects?.save) throw new Error('Projects are unavailable in this session.');
      if (!draft.created) {
        const now = new Date().toISOString(), title = name || (address ? '' : 'New Project');
        const located = place && place.address === address ? { lat:place.lat, lng:place.lng, address_components:place.address_components } : {};
        const saved = await api.projects.save(orgId, draft.id, { id:draft.id, title, project_title:title, address, ...located, project_type:'residential', workflow_state:'draft',
          has_meaningful_activity:true, last_activity_at:now, measurement:{}, measurement_project:{}, events:[], proposals:[], updated_at:now }, {}, { createOnly:true })
          .catch((error) => { if (error?.code === 'project_exists') return { document:{ id:draft.id } }; throw error; });
        if (!saved?.document || saved.missing) throw new Error('Could not create the project.');
        draft.created = true;
      }
      if (name || phone || email) {
        try { await api.contacts.setProjectContacts(orgId, draft.id, [{ name, phone, email, primary:true }]); }
        catch (error) { throw new Error(`The project was created, but its contact was not saved: ${error.message || 'try again.'}`); }
      }
      const id = draft.id; draft = null; noProject = false;
      window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail:{ redraw:true } }));
      select.setValue({ id, title:name || address || 'New Project' });
      useProject(id);
      creating = false; section.inert = false; say('');
      return 'when';
    } catch (error) {
      creating = false; section.inert = false; sync();
      say(error.message || 'Could not create the project.');
      return false;
    }
  }

  /* Books the chosen time through the appointments writer, with the type's configuration. */
  async function book(){
    if (saving || !selected || (!page && !chosen())) return false;
    saving = true; setProjectDisabled(true);
    const configHost = els.type?.querySelector('[data-configuration]');
    const stage = page ? els.when : els.when.closest('[data-stage]') || els.when;
    stage.inert = true; if (configHost) configHost.inert = true; advancedButton?.disabled(true); sync();
    frame.status('Creating event…');
    try {
      const booked = await api.appointments.book(orgId, zoned({ ...(projectId() ? { project_id:projectId() } : {}), start_at:selected.start_at || selected.start, event_id:eventId, configuration:configuration.value }));
      window.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
      // What was booked, for a caller that records it (canvassing's knock names the event, GP-643).
      options.onBooked?.({ event_id:eventId, project_id:projectId(), event:booked?.event || null });
      const where = whereText();
      const details = createdDetails(configuration, selected, where);
      saving = false; stage.inert = false; done = true; frame.status('');
      picker?.destroy(); picker = null;
      if (page) {
        frame.done(`<div class="fm-booking-created" role="status"><h3 tabindex="-1">Event created</h3>${details}</div>`);
        setProjectDisabled(true);
        sync();
        dialog.querySelector('[data-finish]')?.focus({ preventScroll:true });
        return true;
      }
      if (els.done) els.done.querySelector('[data-done-summary]').innerHTML = details;
      return 'done';
    } catch (error) {
      saving = false; stage.inert = false; advancedButton?.disabled(false);
      if (configHost) configHost.inert = false;
      setProjectDisabled(page ? !!options.lockProject : false);
      frame.status(error.message || 'Could not create this event.');
      picker?.refresh(); sync();
      return false;
    }
  }

  /** Every part on screen: the type's configuration starts once the parts it draws into are there. */
  async function start(){
    if (started) return;
    started = true;
    try {
      {
        // The appointment.type widget's inline mount, with this booking's duration row and Advanced sheet.
        configuration = await window.FirstMateAppointmentWidgets.type.mount(els.type.querySelector('[data-slot-type]'), { orgId, projectId:lockedProject || options.projectId,
          typeIds:hub.typeIds, catalogAnswer:hub.catalog,
          quick:els.when?.querySelector('[data-slot-quick]'), advanced:advanced.body,
          onChange:() => { dropProjectless(); changed(); },
          onNewType:() => void openTypeSheet(),
          staffSetup:(entry) => !!typeSetup(entry),
          onAddUsers:(entry) => { const setup = typeSetup(entry); if (setup) runSetup(setup); },
          onPreset:(id) => {
            if (!id) { sheetAdvances = hub.current() === 'type'; openAdvanced(); return; }
            advanceFromType();
          } });
      }
      if (!dialog.isConnected) { configuration.destroy(); configuration = null; return; }
      // A type asked for ahead is chosen as if tapped (a phone then moves on, to the time when the project is given too).
      const askedType = clean(prefill.type);
      if (askedType && configuration.value.preset_id !== askedType) { skipProject = !page && !!(lockedProject || options.projectId); configuration.choose(askedType); }
      if (Number.isInteger(prefill.duration_minutes) || Number.isInteger(prefill.duration_days)) configuration.setDuration(configuration.value.timing_mode === 'days' ? prefill.duration_days || configuration.value.duration_days : prefill.duration_minutes || configuration.value.duration_minutes, false);
      // A page starts with the type used last (or the first), so its times show at once; Custom stays one click away.
      if (page && !configuration.value.preset_id && configuration.firstType) configuration.choose(configuration.firstType);
      if (page) { setProjectDisabled(!!lockedProject); refresh(); }
      // The type chosen already (one type offered) and the time step first: its times start now that the type is here.
      else if (hub.current() === 'when') refresh();
      sync();
    } catch (error) { frame.status(error.message || 'Could not load appointment settings.'); }
    finally { hub.ready?.(); }
  }
  function registered(part, handle){
    handles[part] = handle;
    if (hub.parts.every((name) => handles[name])) start();
    return handle;
  }

  const PARTS = {
    type(el){
      els.type = el;
      el.innerHTML = '<div data-slot-type></div>';
      // Advanced: the appointment's own settings in the style's sheet, opened from the head; New type in its own.
      advanced = frame.sheet({ id:'fm-booking-sheet', titleId:'fm-booking-sheet-title', title:'Advanced', done:'Done',
        onClose:({ focus }) => { if (sheetAdvances) { sheetAdvances = false; advanceFromType(); } else if (focus) advancedButton?.button.focus({ preventScroll:true }); } });
      typeSheet = frame.sheet({ id:'fm-booking-type-sheet', titleId:'fm-booking-type-title', className:'fm-booking-type-sheet', title:'New appointment type', cancel:'Cancel', save:'Save type',
        onSave:() => void saveNewType(),
        onClose:({ focus }) => { setTimeout(() => { if (!typeSheet.isOpen()) { typeEditor?.destroy(); typeEditor = null; } }, reduceMotion() ? 0 : 280); if (focus) els.type.querySelector('[data-new-type]')?.focus({ preventScroll:true }); } });
      advancedButton = frame.headAction({ id:'advanced', data:'advancedOpen', label:'Advanced', icon:'sliders', controls:'fm-booking-sheet', onPress:() => openAdvanced() });
      return registered('type', {
        valid: () => !!configuration,
        nav: () => ({}),
        destroy(){ clearTimeout(advanceTimer); typeEditor?.destroy(); }
      });
    },
    project(el){
      els.project = el;
      el.innerHTML = `<div data-project></div><div class="fm-booking-choices" data-choices><button type="button" class="fm-booking-choice new" data-new-project><span class="fm-booking-choice-icon" aria-hidden="true"></span><span>New project</span></button><button type="button" class="fm-booking-choice none" data-no-project aria-pressed="false"><span class="fm-booking-choice-icon" aria-hidden="true"></span><span>No project</span></button></div>`;
      el.querySelector('[data-new-project]').addEventListener('click', startNewProject);
      el.querySelector('[data-no-project]').addEventListener('click', chooseNoProject);
      select = window.FirstMateProjectSelector.mount(el.querySelector('[data-project]'), { orgId, projectId:options.projectId, inline:true, recent:false,
        extraRows:(query) => query.length >= 4 && configuration && !needsProject() ? [{ title:`Use “${query}”`, onSelect:() => useAddress(query) }] : [],
        onChange:useProject,
        onSelect:(value) => { noProject = !value && !needsProject(); sync(); if (page && el.contains(document.activeElement)) document.activeElement.blur(); hub.go('when'); } });
      /* Typing undoes the last choice (No project, or an address), so Next waits for a new one. */
      select.input.addEventListener('input', () => { noProject = false; if (addressOverride && configuration) { configuration.setLocation(addressOverride.before, false); addressOverride = null; changed(); } else sync(); });
      select.ready.then(() => { if (dialog.isConnected) sync(); });
      const choices = el.querySelector('[data-choices]');
      // A page has no New project step: its fields open in a sheet, and Create project makes it.
      if (page) {
        newSheet = frame.sheet({ id:'fm-booking-new-sheet', titleId:'fm-booking-new-title', className:'fm-booking-new-sheet', title:'New project', cancel:'Cancel', save:'Create project',
          onSave:async () => { if (await createProject()) newSheet.close({ focus:false }); },
          onClose:({ focus }) => { draft = null; if (focus) el.querySelector('[data-new-project]')?.focus({ preventScroll:true }); } });
        mountNewFields(newSheet.body, () => newSheet.saveButton.click());
      }
      return registered('project', {
        valid: () => chosen(),
        nav: () => ({ actions:[{ id:'new-project', label:'New project', icon:'plus' }] }),
        action: (id) => { if (id === 'new-project') startNewProject(); },
        enter(){
          choices.hidden = !!clean(select?.input?.value);
        },
        refresh(){
          choices.hidden = !!clean(select?.input?.value);
          const none = el.querySelector('[data-no-project]'), required = needsProject();
          none.hidden = required; none.setAttribute('aria-pressed', String(noProject));
          el.classList.toggle('fm-booking-project-locked', !!lockedProject);
          el.closest('.fm-booking-panel')?.classList.toggle('needed', page && required && !projectId());
          el.classList.toggle('fm-booking-project-chosen', !!(projectId() || noProject || addressOverride));
          if (lockedProject) choices.hidden = true;
        },
        focus(){ if (!select?.value) { select?.input?.focus({ preventScroll:true }); return true; } return false; },
        destroy(){ select?.destroy(); }
      });
    },
    new(el){
      const fields = mountNewFields(el, () => hub.advance());
      return registered('new', {
        valid: () => !creating,
        // Previous goes back to the project's choices; Next makes the project.
        nav: () => ({ back:'project' }),
        commit: () => createProject(),
        focus(){ (fields.find((field) => !field.value) || fields[0]).focus({ preventScroll:true }); return true; },
        destroy(){ places?.destroy(); }
      });
    },
    when(el){
      els.when = el;
      el.innerHTML = page ? '<div data-slot-quick></div><div class="fm-availability"></div>' : '<div class="fm-booking-summary" data-summary></div><div data-slot-quick></div><div class="fm-availability"></div>';
      return registered('when', {
        valid: () => !!selected && !saving && (page ? !needsProject() || !!projectId() : chosen()),
        nav: () => done ? { finish:true } : { submit:'Create event' },
        commit: () => book(),
        enter(){ if (stale) refresh(); },
        refresh(){ const box = el.querySelector('[data-summary]'); if (box) box.innerHTML = summary(); if (page && !done) frame.summary?.(pageSummary()); report(); },
        destroy(){ picker?.destroy(); }
      });
    },
    done(el){
      els.done = el;
      el.innerHTML = '<div class="fm-booking-created" data-done-summary></div>';
      return registered('done', { valid: () => true, nav: () => ({ finish:true }), focus: () => false, destroy(){} });
    }
  };

  return {
    mount(part, el){ const build = PARTS[part]; if (!build) { el.textContent = ''; return { valid: () => true }; } return build(el); },
    get busy(){ return saving || creating; },
    get done(){ return done; },
    get chosen(){ return chosen(); },
    destroy(){ clearTimeout(advanceTimer); configuration?.destroy(); configuration = null; }
  };
}

const sessions = new WeakMap();
const sessionOf = (hub) => { let session = sessions.get(hub); if (!session) { session = createSession(hub); sessions.set(hub, session); hub.session = session; } return session; };

/** The setup-step module contract (flows/blocks/module.js): `options.part` names the piece. */
export function mount(el, ctx){
  const hub = ctx?.services?.booking;
  if (!hub) { el.innerHTML = '<p class="fm-booking-hint">This part of the booking shows only in the New appointment window.</p>'; return { valid: () => true }; }
  return sessionOf(hub).mount(clean(ctx.block?.options?.part), el, ctx);
}
export default mount;

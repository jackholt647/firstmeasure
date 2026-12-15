/* libraries/apps/canvassing/appointment.js
 * Setting an appointment at the door (docs/architecture/canvassing.md, "Appointments at the door", GP-643).
 *
 *   const answer = await FirstMateCanvassing.setAppointment(door, { outcome, branchId, device, note, orgId });
 *   // { booked: true, event_id, project_id, door, knock } or { booked: false }
 *
 * 0. A door with no id yet (tapped on the map, never knocked) is saved where it was tapped (POST .../doors), and
 *    `onDoorSaved(door)` is told.
 * 1. The door becomes a lead if it is not one yet (POST .../doors/:id/promote with force: true, one lead per door).
 * 2. The platform's New appointment dialog opens for that project, locked to it (FirstMateBooking.open, the
 *    appointments domain: the dialog offers the types, finds the times and books; nothing here computes a slot or
 *    writes an event). On a phone it is the dialog's step-by-step form.
 * 3. Once the appointment is booked, the knock is recorded with the outcome and the event's id
 *    (POST .../knocks { door_id, outcome_id, event_id, idempotency_key }); the key comes from the event, so sending it
 *    again is the same knock. The server refuses an appointment knock whose event is not on the door's project.
 *
 * Closing the dialog without booking records nothing and answers { booked: false } (the door stays the lead it became).
 * `outcome` is the outcome the rep tapped (one with `appointment: true`); without it the first such outcome of the
 * branch's list is used. The dialog offers only the types the branch names as bookable at a door
 * (`settings.appointment_type_ids`, passed as the dialog's `typeIds`; one type opens straight on it, GP-658). The server
 * resolves that list: the types picked in Canvassing settings, or the branch's sales appointment types until anyone
 * picks (GP-661). The branch's config is read once for both.
 */
(function(){
  const root = window;
  const C = (root.FirstMateCanvassing = root.FirstMateCanvassing || {});
  if (C.setAppointment) return;
  const clean = (value) => String(value ?? '').trim();
  const enc = (value) => encodeURIComponent(clean(value));
  const source = document.currentScript?.src || new URL('/libraries/apps/canvassing/appointment.js', location.href).href;
  let bookingLoading = null, busy = null;

  const api = () => {
    const platform = root.PlatformAPI;
    if (!platform?.request) throw new Error('Canvassing is unavailable in this session.');
    return platform;
  };
  const orgIdOf = (options) => clean(options.orgId || root.Portal?.cfg?.userOrgId || root.__APP?.userOrgId);
  /** The canvassing routes beside the platform's (/v1/platform -> /v1/canvassing), as booking.js finds /v1/flows. */
  function canvassingBase(orgId){
    const platform = clean(api().baseUrl?.()) || `${location.origin}/v1/platform`;
    return new URL(platform.replace(/\/platform\/?$/, '/canvassing'), location.href).href.replace(/\/$/, '') + `/organizations/${enc(orgId)}`;
  }
  const platformPath = (orgId, suffix) => new URL((clean(api().baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/$/, '') + `/organizations/${enc(orgId)}${suffix}`, location.href).href;

  /** The booking dialog's library: on the page already, or loaded once from its place beside this file. */
  async function ensureBooking(){
    if (root.FirstMateBooking?.open) return root.FirstMateBooking;
    const needed = await root.FirstMateEmbeddableApps?.need?.('FirstMateBooking').catch(() => null);
    if (needed?.open) return needed;
    await (bookingLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('../../appointment-booking/booking.js', source).href;
      script.onload = resolve;
      script.onerror = () => { bookingLoading = null; script.remove(); reject(new Error('Could not load appointment booking.')); };
      document.head.append(script);
    }));
    if (!root.FirstMateBooking?.open) throw new Error('Could not load appointment booking.');
    return root.FirstMateBooking;
  }

  /** The branch's canvassing config (outcomes, settings), read once per appointment. */
  const branchConfig = (orgId, branchId) => api().request(`${canvassingBase(orgId)}/config?branch_id=${enc(branchId)}`);

  async function appointmentOutcome(given, config){
    if (typeof given === 'string' && clean(given)) return { id: clean(given) };
    if (given && clean(given.id)) return given;
    config = await config;
    const found = (Array.isArray(config?.outcomes) ? config.outcomes : []).find((outcome) => outcome?.appointment === true && !outcome.retired);
    if (!found) throw new Error('This branch has no outcome for an appointment set at the door.');
    return found;
  }

  /** The ids of the project's events now: what a booking adds is the one not in this list. */
  async function projectEventIds(orgId, projectId){
    const answer = await api().request(platformPath(orgId, `/projects/${enc(projectId)}`)).catch(() => null);
    const events = answer?.document?.data?.events || answer?.data?.events || [];
    return new Set((Array.isArray(events) ? events : []).map((event) => clean(event?.id)).filter(Boolean));
  }

  /** Waits for the dialog to close (or for nothing, when there is none). */
  const closed = (dialog) => new Promise((resolve) => {
    if (!dialog || typeof dialog.addEventListener !== 'function' || !dialog.isConnected) { resolve(); return; }
    dialog.addEventListener('close', () => resolve(), { once: true });
  });

  async function setAppointment(door, options = {}){
    if (busy) return busy;
    busy = run(door, options || {}).finally(() => { busy = null; });
    return busy;
  }

  async function run(door, options){
    if (clean(door?.id).startsWith('door_local_')) throw new Error('This door is not saved yet. Set the appointment once you are back online.');
    const orgId = orgIdOf(options);
    if (!orgId) throw new Error('Canvassing is unavailable in this session.');
    const branchId = clean(options.branchId || door.branch_id) || 'default';
    const base = canvassingBase(orgId);
    // One read of the branch's config: the outcome (when none was given) and the types bookable at a door. A config that
    // cannot be read offers every type; an outcome still has to be found in it.
    const config = branchConfig(orgId, branchId);
    config.catch(() => {});
    const [outcome, Booking, typeIds] = await Promise.all([
      appointmentOutcome(options.outcome, config),
      ensureBooking(),
      config.then((answer) => (Array.isArray(answer?.settings?.appointment_type_ids) ? answer.settings.appointment_type_ids : []).map(clean).filter(Boolean), () => [])
    ]);

    // 0. A door tapped on the map is saved first, where it was tapped (POST .../doors finds the door already at that
    //    spot or makes it): the appointment needs its lead.
    let doorId = clean(door?.id);
    if (!doorId) {
      if (!Number.isFinite(Number(door?.lat)) || !Number.isFinite(Number(door?.lng))) throw new Error('This door has no place on the map.');
      const made = await api().request(`${base}/doors`, { method: 'POST', body: {
        branch_id: branchId, door: { lat: Number(door.lat), lng: Number(door.lng), address: clean(door.address) || undefined, place_id: clean(door.place_id) || undefined }
      } });
      doorId = clean(made?.door?.id);
      if (!doorId) throw new Error('The door could not be saved.');
      door = made.door;
      options.onDoorSaved?.(made.door);
    }

    // 1. The door's lead.
    let projectId = clean(door.project_id);
    if (!projectId) {
      const promoted = await api().request(`${base}/doors/${enc(doorId)}/promote`, { method: 'POST', body: { force: true } });
      projectId = clean(promoted?.project?.id);
      if (!projectId) throw new Error('The door could not become a lead.');
      options.onPromoted?.(promoted);
    }

    // 2. The booking dialog, for that project only.
    const before = await projectEventIds(orgId, projectId);
    let recording = null, bookedEvent = '';
    const record = async (info) => {
      let eventId = clean(info?.event_id);
      // A page that holds an older booking dialog says only that it booked: the event is the one the project gained.
      if (!eventId) eventId = [...(await projectEventIds(orgId, projectId))].find((id) => !before.has(id)) || '';
      if (!eventId) throw new Error('The appointment was booked, but it could not be found to record the knock.');
      bookedEvent = eventId;
      // 3. The knock, named by the event so a retry is the same knock.
      const knock = await api().request(`${base}/knocks`, { method: 'POST', body: {
        branch_id: branchId, door_id: doorId, outcome_id: clean(outcome.id), event_id: eventId, idempotency_key: `appt:${eventId}`,
        ...(clean(options.note) ? { note: clean(options.note) } : {}),
        ...(options.device && Number.isFinite(Number(options.device.lat)) && Number.isFinite(Number(options.device.lng)) ? { device: options.device } : {})
      } });
      return knock;
    };
    const dialog = await Booking.open({
      orgId, projectId, lockProject: true,
      ...(typeIds.length ? { typeIds } : {}),
      onBooked: (info) => { recording ||= record(info); recording.catch(() => {}); }
    });
    await closed(dialog);
    if (!recording) return { booked: false, project_id: projectId };
    const knock = await recording;
    return { booked: true, event_id: bookedEvent, project_id: projectId, door: knock?.door || null, knock: knock?.knock || null };
  }

  C.setAppointment = setAppointment;
})();

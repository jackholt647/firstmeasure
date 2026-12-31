/* libraries/apps/canvassing/knock-sheet.js
 * What a door shows when it is tapped: on a phone inside the bottom sheet, on a desktop in the side panel. The
 * first row is one large button per outcome (one tap records the knock); then the optional details (name, phone,
 * email, note), Create lead for a lead-eligible door, and the door's knock history. It draws its parts once and
 * patches them on update(), so typing is never interrupted by a knock or a realtime change. A door on the door-knocking
 * list being worked shows the lead it is for, its place on the list and Skip this door (Put back once skipped).
 */
(function(){
  const fmtText = (text, vars) => String(text).replace(/\{(\w+)\}/g, (match, name) => vars && vars[name] != null ? String(vars[name]) : match);
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeColor = (value) => /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : '#64748b';
  const safeIcon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(String(value || '')) ? String(value) : 'fa-circle';

  function when(value){
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const sameDay = date.toDateString() === new Date().toDateString();
    return sameDay
      ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : date.toLocaleDateString([], { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }

  /**
   * render(body, ctx) → { update(ctx), setBusy(on), details(), destroy() }
   * ctx: { door, knocks, outcomes, you, people, territory, onKnock(outcome, details), onSaveDetails(details),
   *        onPromote(details), onArchive(), onOpenProject(id), onOpenAppointment(appointment), onClose(),
   *        appointment: { event_id, project_id, start_at, end_at, all_day, status } | null (the door read's, GP-683),
   *        storms: { orgId, onPick(day) } | null (the company has storms on: what fell on this door),
   *        listEntry: { list_name, position, label, state } | null, onListEntry(state), onNextDoor(), hasNextDoor }
   */
  /** The calling codes the platform offers (the signup options, as Settings' company phone reads them), once a page. */
  let phoneOptionsPromise = null;
  function phoneOptions(){
    const params = new URLSearchParams({ lang: window.PlatformLanguage?.context?.().locale || '', locale: navigator.language || '' });
    try { params.set('time_zone', Intl.DateTimeFormat().resolvedOptions().timeZone || ''); } catch {}
    phoneOptionsPromise ??= fetch(`/v1/platform/auth/signup-options?${params}`, { credentials: 'include' })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error('Phone countries unavailable')))
      .catch((error) => { phoneOptionsPromise = null; throw error; });
    return phoneOptionsPromise;
  }

  function render(body, initial){
    let ctx = { ...initial };
    body.innerHTML = `
      <div class="cv-sheet" data-cv-sheet>
        <div class="cv-sheet-head">
          <div class="cv-sheet-title" data-cv-address></div>
          <div class="cv-sheet-sub" data-cv-sub></div>
          <div class="cv-sheet-warn" data-cv-warn hidden></div>
          <div class="cv-sheet-list" data-cv-list-entry hidden></div>
        </div>
        <div class="cv-sheet-hail" data-cv-hail></div>
        <div class="cv-outcomes" data-cv-outcomes role="group" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_bc195f9dcdf974","Record a knock") ?? "Record a knock"))}"></div>
        <div class="cv-lead-row" data-cv-lead-row hidden></div>
        <section class="cv-info" data-cv-details-box>
          <button type="button" class="cv-info-toggle" data-cv-info-toggle aria-expanded="false">
            <span class="cv-info-icon" aria-hidden="true"><i class="fas fa-address-card"></i></span>
            <span class="cv-info-title"><strong>${esc((globalThis.PlatformLanguage?.text("canvassing","m_7ba58b31fd28bf","Name, phone and note") ?? "Name, phone and note"))}</strong><small data-cv-info-sum>${esc((globalThis.PlatformLanguage?.text("canvassing","ui_info_sum","Optional · saved with the knock") ?? "Optional · saved with the knock"))}</small></span>
            <i class="fas fa-chevron-down cv-info-chev" aria-hidden="true"></i>
          </button>
          <div class="cv-info-body" data-cv-info-body><div class="cv-info-inner">
            <label class="cv-input cv-input-wide"><i class="fas fa-user" aria-hidden="true"></i><input data-cv-name autocomplete="off" enterkeyhint="next" placeholder="${esc((globalThis.PlatformLanguage?.text("canvassing","m_8cf345002184e5","Name") ?? "Name"))}" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_8cf345002184e5","Name") ?? "Name"))}"></label>
            <div class="cv-input cv-input-phone" data-cv-phone-row><i class="fas fa-phone" aria-hidden="true"></i><input data-cv-phone type="tel" autocomplete="off" inputmode="tel" enterkeyhint="next" placeholder="${esc((globalThis.PlatformLanguage?.text("canvassing","m_ed04c65845180f","Phone") ?? "Phone"))}" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_ed04c65845180f","Phone") ?? "Phone"))}"></div>
            <label class="cv-input"><i class="fas fa-envelope" aria-hidden="true"></i><input data-cv-email type="email" autocomplete="off" inputmode="email" enterkeyhint="next" placeholder="${esc((globalThis.PlatformLanguage?.text("canvassing","m_5d2b9327181e33","Email") ?? "Email"))}" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_5d2b9327181e33","Email") ?? "Email"))}"></label>
            <label class="cv-input cv-input-wide cv-input-note"><i class="fas fa-pen" aria-hidden="true"></i><textarea data-cv-note rows="2" placeholder="${esc((globalThis.PlatformLanguage?.text("canvassing","ui_note_placeholder","Note for this door") ?? "Note for this door"))}" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_963906ea70bf9a","Note") ?? "Note"))}"></textarea></label>
            <div class="cv-info-error" data-cv-info-error role="alert" hidden></div>
            <div class="cv-info-foot"><span class="cv-detail-hint" data-cv-detail-hint></span><button type="button" class="cv-btn cv-btn-primary cv-btn-sm" data-cv-save-details><i class="fas fa-check" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","m_b4160d56f7d42f","Save details") ?? "Save details"))}</button></div>
          </div></div>
        </section>
        <section class="cv-history">
          <h3>${esc((globalThis.PlatformLanguage?.text("canvassing","m_b511a8d3576d8c","Knocks") ?? "Knocks"))}<span class="cv-history-count" data-cv-history-count hidden></span></h3>
          <ol data-cv-history></ol>
        </section>
        <div class="cv-manage" data-cv-manage hidden></div>
      </div>`;
    const $ = (selector) => body.querySelector(selector);

    /* The phone field is the platform's phone input (libraries/phone-input): a calling-code picker, the number in its
       country's format as it is typed, E.164 to save. Attached the first time the section opens. */
    let phone = null;
    function attachPhone(){
      const input = $('[data-cv-phone]');
      const library = window.FirstMatePhoneInput;
      if (phone || !library?.attach || input.__cvPhoneStart) return;
      input.__cvPhoneStart = phoneOptions().then((options) => {
        if (!input.isConnected || phone) return;
        const countries = options.phone_countries || options.countries || [];
        if (!countries.length) return;
        phone = library.attach({ input, countries, country: String(ctx.country || options.country || options.detected_country || 'US').toUpperCase() });
      }).catch(() => { input.__cvPhoneStart = null; });
    }
    /** What is wrong with the details typed, or ''. */
    function problem(){
      const phoneInput = $('[data-cv-phone]'), emailInput = $('[data-cv-email]');
      const typed = phoneInput.value.trim();
      if (typed) {
        const digits = typed.replace(/\D/g, '');
        const valid = phone?.valid ? phone.valid() : digits.length >= 7 && digits.length <= 15;
        if (!valid) return { field: phoneInput, text: (globalThis.PlatformLanguage?.text("canvassing","ui_phone_invalid","That phone number is not complete for the country chosen.") ?? "That phone number is not complete for the country chosen.") };
      }
      if (emailInput.value.trim() && !emailInput.checkValidity()) return { field: emailInput, text: (globalThis.PlatformLanguage?.text("canvassing","ui_email_invalid","That email address is not valid.") ?? "That email address is not valid.") };
      return null;
    }
    /** Shows what is wrong (opening the section) and answers false, or clears it and answers true. */
    function check(){
      const issue = problem();
      const box = $('[data-cv-info-error]');
      body.querySelectorAll('.cv-input.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
      if (!issue) { box.hidden = true; box.textContent = ''; return true; }
      setOpen(true);
      box.textContent = issue.text;
      box.hidden = false;
      issue.field.closest('.cv-input')?.classList.add('is-invalid');
      issue.field.focus();
      return false;
    }
    function setOpen(open){
      const section = $('[data-cv-details-box]');
      if (section.classList.contains('is-open') === open) return;
      section.classList.toggle('is-open', open);
      $('[data-cv-info-toggle]').setAttribute('aria-expanded', String(open));
      if (open) { attachPhone(); setTimeout(() => { if (section.classList.contains('is-open') && !body.contains(document.activeElement?.closest?.('.cv-info-inner') || null)) $('[data-cv-name]').focus({ preventScroll: true }); }, 220); }
    }
    function details(){
      const typedPhone = $('[data-cv-phone]').value.trim();
      const contact = { name: $('[data-cv-name]').value.trim(), phone: typedPhone ? (phone?.e164?.() || typedPhone) : '', email: $('[data-cv-email]').value.trim() };
      const note = $('[data-cv-note]').value.trim();
      return { contact: contact.name || contact.phone || contact.email ? contact : null, note };
    }
    function clearDetails(){ for (const input of body.querySelectorAll('[data-cv-name],[data-cv-phone],[data-cv-email],[data-cv-note]')) input.value = ''; $('[data-cv-info-error]').hidden = true; }

    function outcomeById(id){ return (ctx.outcomes || []).find((outcome) => String(outcome.id) === String(id)) || null; }

    function drawHead(){
      const door = ctx.door || {};
      const address = $('[data-cv-address]');
      const text = door.address || (door.locating ? (globalThis.PlatformLanguage?.text("canvassing","m_dfea2cb44cae00","Finding the address…") ?? "Finding the address…") : `${Number(door.lat).toFixed(5)}, ${Number(door.lng).toFixed(5)}`);
      if (address.textContent !== text) address.textContent = text;
      if (ctx.onTitle) {
        // GP-657: the sheet's title is the address, not "Door": the street, and the town under it (no country).
        const parts = door.address ? text.split(',').map((part) => part.trim()).filter(Boolean) : [text];
        const rest = parts.slice(1);
        if (rest.length > 2) rest.pop();
        ctx.onTitle(parts[0] || text, rest.join(', '));
        address.hidden = true;
      }
      const outcome = outcomeById(door.outcome_id);
      const parts = [];
      if (outcome) parts.push(`<span class="cv-chip" style="--chip:${safeColor(outcome.color)}"><i class="fas ${safeIcon(outcome.icon)}" aria-hidden="true"></i>${esc(outcome.label)}</span>`);
      const leadLabel = ctx.listEntry?.label ? ((values) => globalThis.PlatformLanguage?.text("canvassing","dl_lead_label","Lead · {label}",values) ?? fmtText("Lead · {label}",values))({ label: ctx.listEntry.label }) : '';
      if (door.project_id || leadLabel) parts.push(`<span class="cv-chip cv-chip-lead" data-cv-lead-chip><i class="fas fa-star" aria-hidden="true"></i>${esc(leadLabel || (globalThis.PlatformLanguage?.text("canvassing","m_a63709a1d4eb08","Lead") ?? "Lead"))}</span>`);
      if (!door.id) {
        parts.push(`<span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_66d8a4b428767b","New door") ?? "New door"))}</span>`);
        // A dropped pin can be dragged onto the right house before the first knock saves it.
        // The address can be wrong (a neighbour's): a door already at it elsewhere is offered, never merged into.
        const same = ctx.sameAddress;
        if (door.draft && same?.id) parts.push(`<button type="button" class="cv-draft-same" data-cv-open-same="${esc(same.id)}"><i class="fas fa-location-dot" aria-hidden="true"></i>${esc(((values) => globalThis.PlatformLanguage?.text("canvassing","ui_draft_same","This address already has a door {distance} m away · Open it",values) ?? fmtText("This address already has a door {distance} m away · Open it",values))({ distance: same.distance }))}</button>`);
        if (door.draft) parts.push(`<span class="cv-draft-hint"><i class="fas fa-hand-pointer" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","ui_draft_hint","Drag the pin onto the right house") ?? "Drag the pin onto the right house"))}</span>`);
      }
      // When it was last knocked and when to come back, as one quiet line after the chips (the count is on Knocks).
      const times = [];
      if (door.outcome_at) times.push(`<span>${esc(when(door.outcome_at))}</span>`);
      if (door.revisit_after) times.push(`<span class="${new Date(door.revisit_after) <= new Date() ? 'cv-due' : ''}"><i class="fas fa-rotate" aria-hidden="true"></i>${esc(((values) => globalThis.PlatformLanguage?.text("canvassing","m_b6e3b3e5c12dc9","Revisit {date}",values) ?? fmtText("Revisit {date}",values))({ date: when(door.revisit_after) }))}</span>`);
      if (times.length) parts.push(`<span class="cv-sheet-when">${times.join('<span aria-hidden="true">·</span>')}</span>`);
      const html = parts.join('');
      const sub = $('[data-cv-sub]');
      if (sub.innerHTML !== html) sub.innerHTML = html;
      const warn = $('[data-cv-warn]');
      const message = door.do_not_knock ? (globalThis.PlatformLanguage?.text("canvassing","m_29533bf7bff593","This home asked not to be knocked.") ?? "This home asked not to be knocked.")
        : ctx.territory?.kind === 'no_knock' ? ((values) => globalThis.PlatformLanguage?.text("canvassing","m_cbe3055a414c3d","Inside a no-knock area: {name}",values) ?? fmtText("Inside a no-knock area: {name}",values))({ name: ctx.territory.name || '' }) : '';
      warn.hidden = !message;
      if (warn.textContent !== message) warn.textContent = message;
      drawListEntry();
      // Nothing to say under the title: no empty row (and gap) above the outcomes.
      const head = $('.cv-sheet-head');
      const empty = address.hidden && !html && !message && $('[data-cv-list-entry]').hidden;
      if (head.hidden !== empty) head.hidden = empty;
    }

    function drawListEntry(){
      const entry = ctx.listEntry;
      const host = $('[data-cv-list-entry]');
      let html = '';
      if (entry) {
        const where = ((values) => globalThis.PlatformLanguage?.text("canvassing","dl_on_list","#{n} on {name}",values) ?? fmtText("#{n} on {name}",values))({ n: entry.position || '', name: entry.list_name || '' });
        const stateText = entry.state === 'knocked' ? (globalThis.PlatformLanguage?.text("canvassing","dl_state_knocked","Knocked") ?? "Knocked")
          : entry.state === 'skipped' ? (globalThis.PlatformLanguage?.text("canvassing","dl_state_skipped","Skipped") ?? "Skipped")
          : (globalThis.PlatformLanguage?.text("canvassing","dl_state_pending","To knock") ?? "To knock");
        const button = entry.state === 'pending'
          ? `<button type="button" class="cv-btn cv-btn-quiet" data-cv-list-state="skipped" ${ctx.listBusy ? 'disabled' : ''}><i class="fas fa-forward" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","dl_skip_door","Skip this door") ?? "Skip this door"))}</button>`
          : entry.state === 'skipped'
            ? `<button type="button" class="cv-btn cv-btn-quiet" data-cv-list-state="pending" ${ctx.listBusy ? 'disabled' : ''}><i class="fas fa-rotate-left" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","dl_put_back","Put back") ?? "Put back"))}</button>`
            : '';
        // Once this door is done (knocked or skipped) the way on is the next door, here, since the sheet covers the bar.
        const next = entry.state !== 'pending' && ctx.onNextDoor && ctx.hasNextDoor
          ? `<button type="button" class="cv-btn cv-btn-primary" data-cv-list-next><i class="fas fa-person-walking" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","dl_next_door","Next door") ?? "Next door"))}</button>` : '';
        html = `<i class="fas fa-route" aria-hidden="true"></i><span class="cv-sheet-list-text"><strong>${esc(where)}</strong><span class="cv-sheet-list-state is-${esc(entry.state)}">${esc(stateText)}</span></span>${button}${next}`;
      }
      if (host.dataset.html !== html) { host.dataset.html = html; host.innerHTML = html; }
      host.hidden = !html;
    }

    function drawOutcomes(){
      const door = ctx.door || {};
      const list = (ctx.outcomes || []).slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
      const host = $('[data-cv-outcomes]');
      const sig = list.map((o) => `${o.id}|${o.label}|${o.color}|${o.icon}`).join(';');
      if (host.dataset.sig !== sig) {
        host.dataset.sig = sig;
        host.innerHTML = list.map((outcome) => `
          <button type="button" class="cv-outcome" data-cv-outcome="${esc(outcome.id)}" style="--outcome:${safeColor(outcome.color)}">
            <i class="fas ${safeIcon(outcome.icon)}" aria-hidden="true"></i><span>${esc(outcome.label)}</span>
          </button>`).join('');
      }
      for (const button of host.querySelectorAll('[data-cv-outcome]')) {
        button.classList.toggle('is-current', button.dataset.cvOutcome === String(door.outcome_id || ''));
        button.disabled = !!ctx.busy;
      }
      if (host.dataset.fitSig !== sig) { host.dataset.fitSig = sig; fitOutcomes(); }
    }

    /* GP-657: the outcome buttons sit in one row when every label fits; otherwise in as few rows as fit, as even as
       possible (5 → 3 + 2, never 4 + 1). Run when the buttons or the width change; writes only when the count changes. */
    let fitWidth = 0;
    function fitOutcomes(){
      const host = $('[data-cv-outcomes]');
      const buttons = [...host.children];
      const count = buttons.length;
      const width = host.clientWidth;
      if (!count || !width) return;
      fitWidth = width;
      const overflows = () => buttons.some((button) => { const label = button.lastElementChild; return label && label.scrollWidth > label.clientWidth + 1; });
      const set = (cols) => { const value = String(cols); if (host.style.getPropertyValue('--cv-cols') !== value) host.style.setProperty('--cv-cols', value); host.classList.toggle('is-one-row', cols >= count); };
      for (let rows = 1; rows <= count; rows++) {
        const cols = Math.ceil(count / rows);
        set(cols);
        if (cols === 1 || !overflows()) return;
      }
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      const width = $('[data-cv-outcomes]')?.clientWidth || 0;
      if (width && Math.abs(width - fitWidth) > 1) fitOutcomes();
    }) : null;

    /* The door's appointment (GP-683): the door read's, or, before it arrives (or from a server without it), the newest
       knock that names a booked event on the door's lead. */
    function appointmentOf(door){
      const given = ctx.appointment;
      if (given?.event_id && door.project_id && String(given.project_id || door.project_id) === String(door.project_id)) return given;
      const knock = door.project_id && (Array.isArray(ctx.knocks) ? ctx.knocks : []).find((item) => item?.event_id);
      return knock ? { event_id: knock.event_id, project_id: door.project_id } : null;
    }
    function appointmentWhen(appointment){
      const date = new Date(appointment.start_at || '');
      if (!appointment.start_at || Number.isNaN(date.getTime())) return '';
      const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
      const day = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year });
      return appointment.all_day ? day : `${day} · ${date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    }
    const CANCELED = new Set(['canceled', 'cancelled', 'no_show', 'declined', 'deleted']);

    function drawLead(){
      const door = ctx.door || {};
      const outcome = outcomeById(door.outcome_id);
      const row = $('[data-cv-lead-row]');
      let html = '';
      const card = (attr, icon, label, extra = '', sub = '', style = '') => `<button type="button" class="cv-lead-card${extra}" ${attr}${style ? ` style="${style}"` : ''}><span class="cv-info-icon" aria-hidden="true"><i class="fas ${icon}"></i></span><span class="cv-info-title"><strong>${esc(label)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</span><i class="fas fa-chevron-right cv-info-chev" aria-hidden="true"></i></button>`;
      const appointment = appointmentOf(door);
      if (appointment) {
        const canceled = CANCELED.has(String(appointment.status || '').toLowerCase());
        const sub = [appointmentWhen(appointment), canceled ? (globalThis.PlatformLanguage?.text("canvassing","ui_appt_canceled","Canceled") ?? "Canceled") : ''].filter(Boolean).join(' · ');
        const color = (ctx.outcomes || []).find((item) => item?.appointment && !item.retired)?.color;
        html += card(`data-cv-open-appointment="${esc(appointment.event_id)}"`, 'fa-calendar-check', (globalThis.PlatformLanguage?.text("canvassing","ui_appt_open","Appointment") ?? "Appointment"), ` is-appointment${canceled ? ' is-canceled' : ''}`, sub, color ? `--cv-appt:${safeColor(color)}` : '');
      }
      if (door.project_id) html += card('data-cv-open-project', 'fa-star', (globalThis.PlatformLanguage?.text("canvassing","m_f9d8e7d0b34c79","Open lead") ?? "Open lead"));
      else if (door.id && outcome?.lead_eligible) html += card('data-cv-promote', 'fa-plus', (globalThis.PlatformLanguage?.text("canvassing","m_e4a20c313e6511","Create lead") ?? "Create lead"), ' is-create');
      if (row.dataset.html !== html) { row.dataset.html = html; row.innerHTML = html; }
      row.hidden = !html;
      const save = $('[data-cv-save-details]');
      save.hidden = !door.id;
      const hint = door.id ? '' : (globalThis.PlatformLanguage?.text("canvassing","m_9d7fadc6984452","Fill these in first and they are saved with the knock.") ?? "Fill these in first and they are saved with the knock.");
      const hintEl = $('[data-cv-detail-hint]');
      if (hintEl.textContent !== hint) hintEl.textContent = hint;
      const manage = $('[data-cv-manage]');
      const manageHtml = door.id && ctx.you?.can_manage ? `<button type="button" class="cv-archive" data-cv-archive><i class="fas fa-box-archive" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","m_e39d30d55f16a1","Archive door") ?? "Archive door"))}</button>` : '';
      if (manage.dataset.html !== manageHtml) { manage.dataset.html = manageHtml; manage.innerHTML = manageHtml; }
      manage.hidden = !manageHtml;
    }

    function drawHistory(){
      const list = $('[data-cv-history]');
      const section = list.closest('.cv-history');
      if (section.hidden !== !ctx.door?.id) section.hidden = !ctx.door?.id; // a new door has no knocks to show yet
      const knocks = Array.isArray(ctx.knocks) ? ctx.knocks : [];
      const loading = !!ctx.door?.id && !ctx.knocksLoaded;
      const count = $('[data-cv-history-count]');
      const total = String(Math.max(knocks.length, Number(ctx.door?.knock_count || 0)) || '');
      if (count.textContent !== total) count.textContent = total;
      count.hidden = !total;
      const sig = knocks.map((knock) => knock.id).join(',') + `|${ctx.outcomes?.length || 0}|${loading}`;
      if (list.dataset.sig === sig) return;
      list.dataset.sig = sig;
      if (!knocks.length) { list.innerHTML = `<li class="cv-history-empty">${esc(loading ? (globalThis.PlatformLanguage?.text("canvassing","m_d2da77452877dd","Loading…") ?? "Loading…") : (globalThis.PlatformLanguage?.text("canvassing","m_db73e444996105","Not knocked yet.") ?? "Not knocked yet."))}</li>`; return; }
      list.innerHTML = knocks.map((knock) => {
        const outcome = outcomeById(knock.outcome_id);
        const who = ctx.people?.get?.(String(knock.user_id || ''))?.name || '';
        const meta = [who, when(knock.at), Number.isFinite(Number(knock.distance_m)) && knock.distance_m != null ? ((values) => globalThis.PlatformLanguage?.text("canvassing","m_1586a1f9ad9f6b","{metres} m away",values) ?? fmtText("{metres} m away",values))({ metres: Math.round(Number(knock.distance_m)) }) : ''].filter(Boolean).join(' · ');
        return `<li data-knock-id="${esc(knock.id)}">
          <span class="cv-dot" style="--chip:${safeColor(outcome?.color)}"></span>
          <div><strong>${esc(outcome?.label || knock.outcome_id || '')}</strong><div class="cv-meta">${esc(meta)}</div>${knock.note ? `<div class="cv-note">${esc(knock.note)}</div>` : ''}</div>
        </li>`;
      }).join('');
    }

    function draw(){ drawHead(); drawOutcomes(); drawLead(); drawHistory(); }

    function onClick(event){
      const outcomeButton = event.target.closest('[data-cv-outcome]');
      if (outcomeButton && !outcomeButton.disabled) {
        const outcome = outcomeById(outcomeButton.dataset.cvOutcome);
        if (outcome && check()) Promise.resolve(ctx.onKnock?.(outcome, details())).then((ok) => { if (ok) clearDetails(); });
        return;
      }
      if (event.target.closest('[data-cv-info-toggle]')) { setOpen(!$('[data-cv-details-box]').classList.contains('is-open')); return; }
      if (event.target.closest('[data-cv-save-details]')) { if (check()) Promise.resolve(ctx.onSaveDetails?.(details())).then((ok) => { if (ok) clearDetails(); }); return; }
      if (event.target.closest('[data-cv-promote]')) { if (check()) ctx.onPromote?.(details()); return; }
      if (event.target.closest('[data-cv-open-project]')) { ctx.onOpenProject?.(ctx.door?.project_id); return; }
      if (event.target.closest('[data-cv-open-appointment]')) { const appointment = appointmentOf(ctx.door || {}); if (appointment) ctx.onOpenAppointment?.(appointment); return; }
      if (event.target.closest('[data-cv-archive]')) { ctx.onArchive?.(); return; }
      const same = event.target.closest('[data-cv-open-same]');
      if (same) { ctx.onOpenDoor?.(same.dataset.cvOpenSame); return; }
      const listState = event.target.closest('[data-cv-list-state]');
      if (listState && !listState.disabled) { ctx.onListEntry?.(listState.dataset.cvListState); return; }
      if (event.target.closest('[data-cv-list-next]')) { ctx.onNextDoor?.(); return; }
    }
    body.addEventListener('click', onClick);
    const hail = ctx.storms && NS.Storms ? NS.Storms.house($('[data-cv-hail]'), ctx.storms) : null;
    draw();
    hail?.update(ctx.door);
    resize?.observe($('[data-cv-outcomes]'));

    return {
      update(next){ ctx = { ...ctx, ...next }; draw(); hail?.update({ ...ctx.door }); },
      setBusy(on){ ctx.busy = !!on; drawOutcomes(); },
      details,
      door: () => ctx.door,
      destroy(){ hail?.destroy(); resize?.disconnect(); body.removeEventListener('click', onClick); body.innerHTML = ''; }
    };
  }

  NS.KnockSheet = { render };
})();

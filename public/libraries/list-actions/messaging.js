/* public/libraries/list-actions/messaging.js
 * The messaging list actions (docs/architecture/list-actions.md, "Messaging actions"): `text` and `email` everyone
 * in a set, and `direct_mail` (coming soon, with a waitlist). Each is a handler registered with FirstMateListActions.
 *
 * Text is an SMS broadcast (docs/architecture/phone-marketing.md): this file writes a draft, adds the set's contacts
 * and launches it through the phone-marketing published contracts; the engine checks consent, registration and
 * sending hours. Email is an email run on the organization's email delivery (comms/list-messaging.ts). Nothing is
 * sent until the person has seen how many get it, how many are skipped and why, and pressed Send.
 */
(function(root){
  'use strict';
  const FLA = root.FirstMateListActions;
  if (!FLA?.registerHandler || root.FirstMateListMessaging) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const { esc } = FLA.ui;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const L = (key, fallback, values) => FLA.ui.text(`msg_${key}`, fallback, values);
  const term = (key, fallback) => root.PlatformTerminology?.get?.(key, fallback) || fallback;
  const uid = () => (root.crypto?.randomUUID ? root.crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^a-zA-Z0-9]/g, '');
  const api = () => root.PlatformAPI;
  const commsBase = () => new URL((text(api()?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/comms'), location.href).href.replace(/\/$/, '');
  const comms = (orgId, path, options) => api().request(`${commsBase()}/organizations/${encodeURIComponent(orgId)}${path}`, options);
  const target = (orgId, id) => ({ scope: 'organization', organizationId: orgId, ...(id ? { id } : {}) });
  const invoke = async (orgId, action, id, input) => obj((await api().publication.invoke(orgId, action, target(orgId, id), input, { idempotencyKey: uid() }))?.value);
  const PLACEHOLDERS = [['first_name', () => L('ph_first_name', 'First name')], ['last_name', () => L('ph_last_name', 'Last name')], ['name', () => L('ph_name', 'Full name')], ['company_name', () => L('ph_company', 'Company')]];
  const CHUNK = 500;
  const chunks = (list) => { const out = []; for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK)); return out; };
  const count = (n) => Number(n || 0).toLocaleString();
  const people = (n) => Number(n) === 1 ? L('one_person', '1 person') : L('n_people', '{n} people', { n: count(n) });
  const dateTime = (value) => { const t = Date.parse(text(value)); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''; };

  function ensureStyles(){
    if (document.querySelector('link[data-flm-styles]')) return;
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.dataset.flmStyles = '';
    link.href = SCRIPT_SRC ? SCRIPT_SRC.replace(/messaging\.js(\?.*)?$/, (m, q) => `messaging.css${q || ''}`) : '../libraries/list-actions/messaging.css';
    document.head.appendChild(link);
  }

  // ---- The sheet: one dialog at a time; a click outside never throws a message away -------------------------------
  let open = null;
  function sheet(title, options = {}){
    open?.close(false); ensureStyles();
    const overlay = document.createElement('div'); overlay.className = 'flm-overlay';
    const titleId = `flm-title-${uid().slice(0, 8)}`;
    overlay.innerHTML = `<div class="flm-place"><div class="flm-sheet" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <header class="flm-head"><h2 id="${titleId}">${esc(title)}</h2>${options.results ? `<button type="button" class="flm-link" data-flm-results>${esc(L('past_sends', 'Past sends'))}</button>` : ''}<button type="button" class="flm-x" data-flm-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
      <div class="flm-body"></div></div></div>`;
    document.body.appendChild(overlay);
    const previous = document.activeElement;
    let settled = false, resolve; const done = new Promise((r) => { resolve = r; });
    const handle = {
      overlay, body: overlay.querySelector('.flm-body'), done, stops: [],
      setTitle(value){ overlay.querySelector('h2').textContent = value; },
      close(result = false){ if (settled) return; settled = true; handle.stops.forEach((stop) => { try { stop(); } catch (_) {} }); document.removeEventListener('keydown', onKey, true); overlay.remove(); if (open === handle) open = null; previous?.focus?.({ preventScroll: true }); options.onClose?.(result); resolve(result); }
    };
    const onKey = (event) => { if (event.key === 'Escape' && overlay.isConnected) { event.preventDefault(); event.stopPropagation(); handle.close(handle.result ?? false); } };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (event) => {
      if (event.target.closest('[data-flm-close]')) handle.close(handle.result ?? false);
      else if (event.target.closest('[data-flm-results]')) { const orgId = options.orgId; handle.close(handle.result ?? false); void openResults({ orgId }); }
    });
    open = handle;
    return handle;
  }
  const busy = (button, on) => { if (!button) return; button.disabled = on; button.setAttribute('aria-busy', on ? 'true' : 'false'); };
  const errorBox = (body, message) => { const el = body.querySelector('.flm-error'); if (el) { el.textContent = message || ''; el.hidden = !message; } };
  const failure = (error) => text(error?.message) || L('failed', 'That did not work. Try again.');

  function placeholderBar(){
    return `<div class="flm-chips" role="group" aria-label="${esc(L('placeholders', 'Insert a field'))}">${PLACEHOLDERS.map(([key, label]) => `<button type="button" class="flm-chip" data-flm-insert="{{${key}}}">${esc(label())}</button>`).join('')}</div>`;
  }
  function whenFields(){
    return `<fieldset class="flm-when"><legend>${esc(L('when', 'When'))}</legend>
      <label><input type="radio" name="flm-when" value="now" checked> ${esc(L('when_now', 'Now'))}</label>
      <label><input type="radio" name="flm-when" value="later"> ${esc(L('when_later', 'At a time'))}</label>
      <input type="datetime-local" name="flm-at" aria-label="${esc(L('when_at', 'Date and time'))}" hidden></fieldset>`;
  }
  function wireCompose(body){
    if (body.dataset.flmWired) return; body.dataset.flmWired = '1';
    let last = null;
    body.addEventListener('focusin', (event) => { if (event.target.matches('textarea, input[type=text]')) last = event.target; });
    body.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-flm-insert]'); if (!chip) return;
      if (!last?.isConnected) last = body.querySelector('textarea');
      if (!last) return;
      const at = last.selectionStart ?? last.value.length, end = last.selectionEnd ?? at;
      last.value = last.value.slice(0, at) + chip.dataset.flmInsert + last.value.slice(end);
      last.focus(); last.selectionStart = last.selectionEnd = at + chip.dataset.flmInsert.length;
      last.dispatchEvent(new Event('input', { bubbles: true }));
    });
    body.addEventListener('input', () => errorBox(body, ''));
    body.addEventListener('change', (event) => { if (event.target.name === 'flm-when') body.querySelector('[name="flm-at"]').hidden = body.querySelector('[name="flm-when"]:checked').value !== 'later'; });
  }
  /** "" for now, an ISO time for later, or null (with the error shown) when the time is missing or past. */
  function readWhen(body){
    if (body.querySelector('[name="flm-when"]:checked')?.value !== 'later') return '';
    const at = Date.parse(body.querySelector('[name="flm-at"]').value);
    if (!Number.isFinite(at) || at <= Date.now()) { errorBox(body, L('when_invalid', 'Choose a time in the future.')); return null; }
    return new Date(at).toISOString();
  }

  /** Which contact each subject reaches (the server decides: a project's primary contact, what the person may see). */
  async function audience(orgId, subjects){
    const contacts = [], unresolved = { no_contact: 0, unavailable: 0 };
    for (const part of chunks(subjects.map((s) => s.type === 'contact' ? { type: 'contact', contact_id: s.contact_id } : { type: 'project', project_id: s.project_id, ...(text(s.contact_id) ? { contact_id: s.contact_id } : {}) }))) {
      const result = await comms(orgId, '/list-actions/audience', { method: 'POST', body: { subjects: part } });
      contacts.push(...arr(result.contacts));
      unresolved.no_contact += Number(result.unresolved?.no_contact || 0); unresolved.unavailable += Number(result.unresolved?.unavailable || 0);
    }
    return { contacts, unresolved };
  }

  const REASONS = {
    no_contact: () => L('skip_no_contact', 'No contact on the project'),
    unavailable: () => L('skip_unavailable', 'Not available to you'),
    no_phone: () => L('skip_no_phone', 'No mobile number, or the same number as someone else in the set'),
    no_email: () => L('skip_no_email', 'No email address'),
    duplicate: () => L('skip_duplicate', 'Same address as someone else in the set'),
    opted_out: () => L('skip_opted_out', 'Unsubscribed from marketing email'),
    email_changed: () => L('skip_email_changed', 'Email address changed'),
    empty: () => L('skip_empty', 'The message would be empty'),
    send_refused: () => L('skip_send_refused', 'Could not be sent')
  };
  // The broadcast engine gives its reasons as sentences; anything not in REASONS is shown as it came.
  const reasonLabel = (reason) => REASONS[reason]?.() || text(reason) || L('skip_other', 'Other');
  function reviewHtml({ eligible, total, reasons, sample, sampleSubject, note, blocked, sendLabel }){
    const skipped = Object.entries(reasons).filter(([, n]) => Number(n) > 0);
    return `<div class="flm-review">
      <p class="flm-count"><strong>${esc(L('review_count', '{n} of {total} will get it', { n: count(eligible), total: count(total) }))}</strong></p>
      ${skipped.length ? `<div class="flm-skips"><h3>${esc(L('review_skipped', 'Skipped'))}</h3><ul>${skipped.map(([reason, n]) => `<li><span>${esc(reasonLabel(reason))}</span><b>${esc(count(n))}</b></li>`).join('')}</ul></div>` : ''}
      ${sample ? `<div class="flm-sample"><h3>${esc(L('review_sample', 'The first one reads'))}</h3>${sampleSubject ? `<p class="flm-sample-subject">${esc(sampleSubject)}</p>` : ''}<p>${esc(sample)}</p></div>` : ''}
      ${note ? `<p class="flm-note">${esc(note)}</p>` : ''}
      <p class="flm-error" role="alert" ${blocked ? '' : 'hidden'}>${esc(blocked || '')}</p>
      <footer class="flm-foot"><button type="button" class="flm-btn" data-flm-back>${esc(L('back', 'Back'))}</button><button type="button" class="flm-btn flm-primary" data-flm-send ${blocked || !eligible ? 'disabled' : ''}>${esc(sendLabel)}</button></footer>
    </div>`;
  }
  const COUNT_LABELS = [['delivered', () => L('r_delivered', 'Delivered')], ['sent', () => L('r_sent', 'Sent')], ['queued', () => L('r_queued', 'On the way')], ['pending', () => L('r_pending', 'Waiting')], ['skipped', () => L('r_skipped', 'Skipped')], ['failed', () => L('r_failed', 'Failed')], ['canceled', () => L('r_canceled', 'Canceled')], ['replied', () => L('r_replied', 'Replied')], ['opted_out', () => L('r_opted_out', 'Unsubscribed')]];
  const STATUS_LABELS = { running: () => L('s_running', 'Sending'), paused: () => L('s_paused', 'Paused'), completed: () => L('s_completed', 'Finished'), canceled: () => L('s_canceled', 'Canceled'), draft: () => L('s_draft', 'Draft') };
  const statusLabel = (status) => STATUS_LABELS[status]?.() || text(status);
  function reportHtml(report){
    const counts = obj(report.counts), reasons = Object.entries(obj(report.reasons)).filter(([, n]) => Number(n) > 0);
    return `<div class="flm-report" data-flm-report><p class="flm-status">${esc(statusLabel(report.status))}${report.scheduled_for && Date.parse(report.scheduled_for) > Date.now() ? ` · ${esc(L('starts_at', 'Starts {time}', { time: dateTime(report.scheduled_for) }))}` : ''}</p>
      <dl class="flm-counts">${COUNT_LABELS.filter(([key]) => key in counts && (Number(counts[key]) > 0 || ['sent', 'skipped', 'failed'].includes(key))).map(([key, label]) => `<div><dt>${esc(label())}</dt><dd data-flm-count="${key}">${esc(count(counts[key]))}</dd></div>`).join('')}</dl>
      ${reasons.length ? `<ul class="flm-reasons">${reasons.map(([reason, n]) => `<li><span>${esc(reasonLabel(reason))}</span><b>${esc(count(n))}</b></li>`).join('')}</ul>` : ''}</div>`;
  }
  const textReport = async (orgId, id) => { const read = await api().publication.read(orgId, { provider: 'phone-marketing', export: 'broadcast_report', target: target(orgId, id) }); if (read?.status !== 'ready') throw new Error(text(read?.message) || L('failed', 'That did not work. Try again.')); return obj(read.value); };
  const emailReport = (orgId, id) => comms(orgId, `/list-email/runs/${encodeURIComponent(id)}/report`);

  /** The last step: what happened so far, kept current while the sheet is open and on screen. */
  function showResult(handle, load, lead){
    const draw = (report) => {
      const going = !['completed', 'canceled'].includes(report.status);
      const leadEl = handle.body.querySelector('.flm-lead'); if (leadEl) leadEl.hidden = !going;
      const html = `${lead ? `<p class="flm-lead" ${going ? '' : 'hidden'}>${esc(lead)}</p>` : ''}${reportHtml(report)}<footer class="flm-foot"><button type="button" class="flm-btn flm-primary" data-flm-close>${esc(L('done', 'Done'))}</button></footer>`;
      const current = handle.body.querySelector('[data-flm-report]');
      // A refresh patches the numbers in place; it never redraws the step (incremental refresh).
      if (current && handle.body.dataset.flmStep === 'result') { const next = document.createElement('div'); next.innerHTML = reportHtml(report); if (current.innerHTML !== next.firstElementChild.innerHTML) current.innerHTML = next.firstElementChild.innerHTML; }
      else { handle.body.dataset.flmStep = 'result'; handle.body.innerHTML = html; handle.body.querySelector('[data-flm-close]').focus(); }
      return ['completed', 'canceled'].includes(report.status);
    };
    let poll = null, last = '';
    const refresh = async () => { try { const report = await load(); const key = JSON.stringify([report.status, report.counts, report.reasons]); if (key !== last) { last = key; if (draw(report)) poll?.stop(); } } catch (_) { /* the next tick tries again */ } };
    void refresh();
    if (root.PlatformAttention?.every) { poll = root.PlatformAttention.every(5000, refresh); handle.stops.push(() => poll.stop()); }
  }

  // ---- text -------------------------------------------------------------------------------------------------------
  function openOneToOne(subject){
    const project = { id: subject.project_id, ...(text(subject.name) ? { name: subject.name } : {}) };
    const openProject = root.Portal?.modules?.request?.openProject;
    if (openProject) openProject(project, { tab: 'comms' });
    else root.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, tab: 'comms' } }));
  }
  async function textHandler({ subjects, orgId }){
    if (!subjects.length) return false;
    // One person on a project: the ordinary conversation, not a broadcast.
    if (subjects.length === 1 && subjects[0].type === 'project' && text(subjects[0].project_id)) { openOneToOne(subjects[0]); return false; }
    const handle = sheet(L('text_to', 'Text {people}', { people: people(subjects.length) }), { results: true, orgId });
    const draft = { id: `crm${uid()}`.slice(0, 40), revision: 0, audienceAdded: false, launched: false, added: { invalid: 0, duplicates: 0 }, unresolved: {} };
    handle.body.innerHTML = `<p class="flm-loading">${esc(L('loading', 'Loading…'))}</p>`;
    let setup;
    try { setup = await comms(orgId, '/list-actions/text-setup'); } catch (error) { setup = { allowed: false, senders: [], error: failure(error) }; }
    const senders = arr(setup.senders);
    const compose = (values = {}) => {
      handle.body.dataset.flmStep = 'compose';
      if (!senders.length) {
        handle.body.innerHTML = `<p class="flm-note">${esc(setup.error || (setup.allowed === false ? L('text_not_allowed', 'You need permission to manage phone settings and send messages to text a set of people.') : L('text_no_sender', 'There is no registered text line you can send from yet. Set one up in Phone settings.')))}</p><footer class="flm-foot"><button type="button" class="flm-btn" data-flm-close>${esc(L('close', 'Close'))}</button></footer>`;
        return;
      }
      handle.body.innerHTML = `<form class="flm-form" novalidate>
        <label class="flm-field"><span>${esc(L('from', 'From'))}</span><select name="sender">${senders.map((s) => `<option value="${esc(s.id)}" ${s.id === values.sender ? 'selected' : ''}>${esc(s.label === s.address ? s.address : `${s.label} · ${s.address}`)}</option>`).join('')}</select></label>
        <label class="flm-field"><span>${esc(L('message', 'Message'))}</span><textarea name="message" rows="5" maxlength="1600" required>${esc(values.message || '')}</textarea></label>
        ${placeholderBar()}
        ${whenFields()}
        <p class="flm-note">${esc(L('text_rules', 'Goes only to people who agreed to marketing texts, and only during your sending hours.'))}</p>
        <p class="flm-error" role="alert" hidden></p>
        <footer class="flm-foot"><button type="button" class="flm-btn" data-flm-close>${esc(L('cancel', 'Cancel'))}</button><button type="submit" class="flm-btn flm-primary">${esc(L('review', 'Review'))}</button></footer></form>`;
      wireCompose(handle.body);
      handle.body.querySelector('form').addEventListener('submit', async (event) => {
        event.preventDefault(); errorBox(handle.body, '');
        const form = event.target, message = text(form.message.value), sender = senders.find((s) => s.id === form.sender.value) || senders[0];
        if (!message) return errorBox(handle.body, L('message_required', 'Write a message.'));
        const scheduledFor = readWhen(handle.body); if (scheduledFor === null) return;
        const button = form.querySelector('[type=submit]'); busy(button, true);
        try { await review({ sender: sender.id, schedule: sender.schedule, message, scheduledFor }); }
        catch (error) { errorBox(handle.body, failure(error)); busy(button, false); }
      });
      handle.body.querySelector('textarea').focus();
    };
    const review = async (values) => {
      const saved = await invoke(orgId, 'phone-marketing.broadcast.save', draft.id, {
        label: L('text_label', '{crm} text, {date}', { crm: term('crm.settings_tab', 'CRM'), date: new Date().toLocaleDateString() }), sender_identity_id: values.sender, template: values.message,
        ...(values.schedule ? { schedule: values.schedule } : {}), timezone_mode: 'contact', unknown_timezone: 'fallback', scheduled_for: values.scheduledFor, revision: draft.revision
      });
      draft.revision = saved.revision;
      if (!draft.audienceAdded) {
        const reached = await audience(orgId, subjects); draft.unresolved = reached.unresolved;
        for (const part of chunks(reached.contacts)) {
          const added = await invoke(orgId, 'phone-marketing.broadcast.audience.add', draft.id, { contacts: part, revision: draft.revision });
          draft.revision = added.revision;
        }
        draft.contacts = reached.contacts.length; draft.audienceAdded = true;
      }
      let eligible = 0, examined = 0, total = 0, cursor = '', sample = ''; const reasons = {};
      do {
        const page = await invoke(orgId, 'phone-marketing.broadcast.preview', draft.id, { limit: CHUNK, ...(cursor ? { cursor } : {}) });
        eligible += Number(page.eligible || 0); examined += Number(page.examined || 0); total = Number(page.total || 0); cursor = text(page.nextCursor);
        for (const [reason, n] of Object.entries(obj(page.reasons))) reasons[reason] = (reasons[reason] || 0) + Number(n);
        sample = sample || text(arr(page.samples).find((s) => s.eligible)?.text || arr(page.samples)[0]?.text);
      } while (cursor);
      // The engine keeps one recipient per number and leaves out contacts without one; the set says how many that was.
      const left = Math.max(0, Number(draft.contacts || 0) - total);
      if (left) reasons.no_phone = left;
      for (const [reason, n] of Object.entries(draft.unresolved)) if (n) reasons[reason] = n;
      handle.body.dataset.flmStep = 'review';
      handle.body.innerHTML = reviewHtml({ eligible, total: subjects.length, reasons, sample, sendLabel: values.scheduledFor ? L('schedule_for', 'Schedule for {people}', { people: people(eligible) }) : L('text_to', 'Text {people}', { people: people(eligible) }), note: values.scheduledFor ? L('starts_at', 'Starts {time}', { time: dateTime(values.scheduledFor) }) : '' });
      handle.body.querySelector('[data-flm-back]').addEventListener('click', () => compose(values));
      const send = handle.body.querySelector('[data-flm-send]');
      send.addEventListener('click', async () => {
        busy(send, true); errorBox(handle.body, '');
        try {
          await invoke(orgId, 'phone-marketing.broadcast.control', draft.id, { action: 'start', revision: draft.revision, confirmed: true });
          draft.launched = true; handle.result = { kind: 'text', broadcast_id: draft.id, eligible };
          showResult(handle, () => textReport(orgId, draft.id), values.scheduledFor ? L('text_scheduled', 'Scheduled. It will go out during your sending hours.') : L('text_started', 'On its way. Texts go out at the pace your line allows, during your sending hours.'));
        } catch (error) { errorBox(handle.body, failure(error)); busy(send, false); }
      });
      (eligible ? send : handle.body.querySelector('[data-flm-back]')).focus();
    };
    compose();
    const result = await handle.done;
    // A draft the person walked away from is canceled so it does not sit in Phone settings as unfinished.
    if (!draft.launched && draft.revision) void invoke(orgId, 'phone-marketing.broadcast.control', draft.id, { action: 'cancel', revision: draft.revision, confirmed: true }).catch(() => {});
    return result;
  }

  // ---- email ------------------------------------------------------------------------------------------------------
  async function emailHandler({ subjects, orgId }){
    if (!subjects.length) return false;
    const handle = sheet(L('email_to', 'Email {people}', { people: people(subjects.length) }), { results: true, orgId });
    const draft = { id: `crm${uid()}`.slice(0, 40), revision: 0, audienceAdded: false, launched: false, unresolved: {} };
    const runPath = (suffix = '') => `/list-email/runs/${encodeURIComponent(draft.id)}${suffix}`;
    const compose = (values = {}) => {
      handle.body.dataset.flmStep = 'compose';
      handle.body.innerHTML = `<form class="flm-form" novalidate>
        <label class="flm-field"><span>${esc(L('subject', 'Subject'))}</span><input type="text" name="subject" maxlength="300" value="${esc(values.subject || '')}" required></label>
        <label class="flm-field"><span>${esc(L('message', 'Message'))}</span><textarea name="message" rows="8" maxlength="20000" required>${esc(values.message || '')}</textarea></label>
        ${placeholderBar()}
        ${whenFields()}
        <p class="flm-note">${esc(L('email_rules', 'Each person gets their own email, with a link to stop marketing email from you. People who used that link are skipped.'))}</p>
        <p class="flm-error" role="alert" hidden></p>
        <footer class="flm-foot"><button type="button" class="flm-btn" data-flm-close>${esc(L('cancel', 'Cancel'))}</button><button type="submit" class="flm-btn flm-primary">${esc(L('review', 'Review'))}</button></footer></form>`;
      wireCompose(handle.body);
      handle.body.querySelector('form').addEventListener('submit', async (event) => {
        event.preventDefault(); errorBox(handle.body, '');
        const form = event.target, subject = text(form.subject.value), message = text(form.message.value);
        if (!subject) return errorBox(handle.body, L('subject_required', 'Write a subject.'));
        if (!message) return errorBox(handle.body, L('message_required', 'Write a message.'));
        const scheduledFor = readWhen(handle.body); if (scheduledFor === null) return;
        const button = form.querySelector('[type=submit]'); busy(button, true);
        try { await review({ subject, message, scheduledFor }); }
        catch (error) { errorBox(handle.body, failure(error)); busy(button, false); }
      });
      handle.body.querySelector('input[name=subject]').focus();
    };
    const review = async (values) => {
      const saved = await comms(orgId, runPath(), { method: 'PUT', body: { label: L('email_label', '{crm} email, {date}', { crm: term('crm.settings_tab', 'CRM'), date: new Date().toLocaleDateString() }), subject: values.subject, body: values.message, footer: L('email_footer', 'To stop getting marketing email from us, use this link:'), scheduled_for: values.scheduledFor, revision: draft.revision } });
      draft.revision = saved.run.revision;
      if (!draft.audienceAdded) {
        const reached = await audience(orgId, subjects); draft.unresolved = reached.unresolved;
        for (const part of chunks(reached.contacts)) draft.revision = (await comms(orgId, runPath('/audience'), { method: 'POST', body: { contacts: part, revision: draft.revision } })).revision;
        draft.audienceAdded = true;
      }
      const preview = await comms(orgId, runPath('/preview'));
      const reasons = { ...obj(preview.reasons) };
      for (const [reason, n] of Object.entries(draft.unresolved)) if (n) reasons[reason] = (reasons[reason] || 0) + n;
      const sample = arr(preview.samples).find((s) => s.eligible) || arr(preview.samples)[0];
      handle.body.dataset.flmStep = 'review';
      handle.body.innerHTML = reviewHtml({ eligible: Number(preview.eligible || 0), total: subjects.length, reasons, sample: text(sample?.text), sampleSubject: text(sample?.subject), blocked: preview.ready === false ? L('email_off', 'Email is switched off for this organization.') : '', sendLabel: values.scheduledFor ? L('schedule_for', 'Schedule for {people}', { people: people(preview.eligible) }) : L('email_to', 'Email {people}', { people: people(preview.eligible) }), note: values.scheduledFor ? L('starts_at', 'Starts {time}', { time: dateTime(values.scheduledFor) }) : '' });
      handle.body.querySelector('[data-flm-back]').addEventListener('click', () => compose(values));
      const send = handle.body.querySelector('[data-flm-send]');
      send.addEventListener('click', async () => {
        busy(send, true); errorBox(handle.body, '');
        try {
          await comms(orgId, runPath('/control'), { method: 'POST', body: { action: 'start', revision: draft.revision, confirmed: true } });
          draft.launched = true; handle.result = { kind: 'email', run_id: draft.id, eligible: Number(preview.eligible || 0) };
          showResult(handle, () => emailReport(orgId, draft.id), values.scheduledFor ? L('email_scheduled', 'Scheduled.') : L('email_started', 'On its way. Emails go out a few at a time.'));
        } catch (error) { errorBox(handle.body, failure(error)); busy(send, false); }
      });
      (send.disabled ? handle.body.querySelector('[data-flm-back]') : send).focus();
    };
    compose();
    const result = await handle.done;
    if (!draft.launched && draft.revision) void comms(orgId, runPath('/control'), { method: 'POST', body: { action: 'cancel', revision: draft.revision, confirmed: true } }).catch(() => {});
    return result;
  }

  // ---- results: what past texts and emails to sets did ------------------------------------------------------------
  async function openResults({ orgId } = {}){
    orgId = text(orgId) || text(root.__APP?.userOrgId || root.__APP?.orgId);
    const handle = sheet(L('results_title', 'Past sends'), { orgId });
    handle.body.dataset.flmStep = 'results';
    handle.body.innerHTML = `<p class="flm-loading">${esc(L('loading', 'Loading…'))}</p>`;
    const [texts, emails] = await Promise.all([
      comms(orgId, '/phone/marketing').then((r) => arr(r.broadcasts).filter((b) => b.status !== 'draft' && b.started_at).map((b) => ({ kind: 'text', id: b.id, label: text(b.label), status: b.status, at: text(b.started_at) }))).catch(() => []),
      comms(orgId, '/list-email/runs').then((r) => arr(r.runs).map((e) => ({ kind: 'email', id: e.id, label: text(e.subject) || text(e.label), status: e.status, at: text(e.started_at) }))).catch(() => [])
    ]);
    const rows = [...texts, ...emails].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
    if (!handle.overlay.isConnected) return handle.done;
    handle.body.innerHTML = rows.length
      ? `<ul class="flm-runs">${rows.map((row, index) => `<li><button type="button" class="flm-run" data-flm-run="${index}" aria-expanded="false"><i class="fas ${row.kind === 'text' ? 'fa-comment' : 'fa-envelope'}" aria-hidden="true"></i><span class="flm-run-label">${esc(row.label)}</span><span class="flm-run-meta">${esc(statusLabel(row.status))} · ${esc(dateTime(row.at))}</span></button><div class="flm-run-detail" hidden></div></li>`).join('')}</ul>`
      : `<p class="flm-note">${esc(L('results_empty', 'Nothing has been sent to a set yet.'))}</p>`;
    handle.body.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-flm-run]'); if (!button) return;
      const row = rows[Number(button.dataset.flmRun)], detail = button.nextElementSibling, opening = detail.hidden;
      detail.hidden = !opening; button.setAttribute('aria-expanded', String(opening));
      if (!opening || detail.dataset.loaded) return;
      detail.innerHTML = `<p class="flm-loading">${esc(L('loading', 'Loading…'))}</p>`;
      try { detail.innerHTML = reportHtml(await (row.kind === 'text' ? textReport(orgId, row.id) : emailReport(orgId, row.id))); detail.dataset.loaded = '1'; }
      catch (error) { detail.innerHTML = `<p class="flm-error" role="alert">${esc(failure(error))}</p>`; }
    });
    return handle.done;
  }

  // ---- direct mail: coming soon, with a waitlist ------------------------------------------------------------------
  async function directMailHandler({ action, orgId, anchor }){
    ensureStyles();
    const waitlist = text(action?.run?.waitlist) || 'direct_mail';
    const draw = (state) => `<div class="flm-soon" data-flm-soon>
      <p class="flm-soon-tag">${esc(L('soon_tag', 'Coming soon'))}</p>
      <h3>${esc(L('direct_mail_title', 'Direct mail'))}</h3>
      <p>${esc(L('direct_mail_body', 'Soon the {crm} will send postcards, letters and other print to your prospects and customers by itself, from the same sets and automations you use for texts and email.', { crm: term('crm.settings_tab', 'CRM') }))}</p>
      ${state.joined
        ? `<p class="flm-soon-joined" role="status"><i class="fas fa-circle-check" aria-hidden="true"></i> ${esc(L('waitlist_joined', 'You are on the waitlist. We will tell you when it is ready.'))}</p>`
        : `<p class="flm-error" role="alert" ${state.error ? '' : 'hidden'}>${esc(state.error || '')}</p><button type="button" class="flm-btn flm-primary" data-flm-join ${state.loading ? 'disabled' : ''}>${esc(L('waitlist_join', 'Join the waitlist'))}</button>`}
    </div>`;
    const el = FLA.ui.popover(anchor, draw({ loading: true }), { width: 320, alignRight: true, label: L('direct_mail_title', 'Direct mail') });
    const set = (state) => { if (!el.isConnected) return; el.innerHTML = draw(state); el.querySelector('[data-flm-join]')?.addEventListener('click', join); };
    async function join(event){
      busy(event.currentTarget, true);
      try { const saved = await invoke(orgId, 'list-actions.waitlist.join', '', { waitlist }); set({ joined: saved.joined !== false }); }
      catch (error) { set({ error: failure(error) }); }
    }
    try { set(await comms(orgId, `/list-waitlists/${encodeURIComponent(waitlist)}`)); } catch (_) { set({}); }
    return false;
  }

  FLA.registerHandler('text', textHandler);
  FLA.registerHandler('email', emailHandler);
  FLA.registerHandler('direct_mail', directMailHandler);
  // Is the channel set up? The menu shows a Set up pill when it is not, which plays the action's `setup.experience` and
  // then carries on with the same subjects. The blast (libraries/blast/blast.js, docs/architecture/blasts.md) answers
  // when it is on the page; without it, texting asks for a line this person may send from. Someone who may not send at
  // all is not asked to set anything up: the handler says why.
  const readiness = (channel) => async ({ action, orgId, count }) => {
    const experience = String(action?.setup?.experience || '');
    // One project on text opens the ordinary conversation, which sends from the person's own line.
    if (channel === 'sms' && count === 1) return { ready: true };
    if (root.FirstMateBlast?.check) {
      const answer = await root.FirstMateBlast.check({ channel, organizationId: orgId });
      return { ready: answer?.status !== 'needs_setup', experience };
    }
    if (channel !== 'sms') return { ready: true };
    const setup = await comms(orgId, '/list-actions/text-setup');
    return { ready: !(setup?.allowed === true && !(Array.isArray(setup.senders) && setup.senders.length)), experience };
  };
  FLA.registerReadiness?.('text', readiness('sms'));
  FLA.registerReadiness?.('email', readiness('email'));
  root.FirstMateListMessaging = Object.freeze({ openResults });
})(window);

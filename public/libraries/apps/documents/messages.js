/* public/libraries/apps/documents/messages.js
 *
 * Templates' Messages tab (docs/architecture/message-editor.md, "The Messages tab"): every text and email the company has,
 * the ones people pick while writing and the ones FirstMate sends by itself. Nothing is stored here. A place below reads
 * the record that has the message, and what is written goes back to that record through the same API its settings use.
 * studio.js loads this file when the tab is first opened and draws the cards with the list every tab has.
 */
const EF = () => window.FirstMateEditorFrame;
const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const arr = (value) => (Array.isArray(value) ? value : []);
const text = (value) => String(value ?? '').trim();
const lt = (key, fallback, vars) => {
  let value = globalThis.PlatformLanguage?.text('documents', key, fallback, vars) ?? fallback;
  for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
  return value;
};
const at = (path) => `${window.location.origin}/v1/${path}`;
const enc = encodeURIComponent;
const FIELDS = { sms: ['body'], email: ['subject', 'body'] };
const same = (a, b) => ['subject', 'body'].every((name) => text(obj(a)[name]) === text(obj(b)[name]));

// The card's top line is its mark and its menu; the message starts under them, and fades out where it goes on.
const CSS = `
.fmsg-pic.fmdx-thumb{display:block;padding:0;text-align:left}
.fmsg-pic>div{position:absolute;inset:52px 14px 0;overflow:hidden;-webkit-mask-image:linear-gradient(#000 calc(100% - 30px),transparent);mask-image:linear-gradient(#000 calc(100% - 30px),transparent)}
.fmsg-pic[data-channel=sms]>div{inset-inline:9px 14px}
.fmdx-thumb.fmsg-pic img{width:auto;height:auto;align-self:auto;box-shadow:none;border-radius:0;background:none;animation:none}
.fmsg-pic.is-off>div{opacity:.55}
.fmsg-blank{position:relative;display:grid;place-items:center;width:104px;height:56px;margin-left:7px;border-radius:19px;background:#f4f6f9;color:#667085;font-size:15px}
.fmsg-pic[data-channel=sms] .fmsg-blank::after{content:"";position:absolute;left:-6px;bottom:0;width:16px;height:17px;background:inherit;clip-path:path("M16 0C16 9 11 16 0 17C4 14 6 10 6 4V0Z")}
.fmsg-pic[data-channel=email] .fmsg-blank{width:100%;height:100%;margin:0;border-radius:12px 12px 0 0}
.fmsg-mark{position:absolute;z-index:1;left:10px;top:12px;height:24px;padding:0 10px;border-radius:999px;display:inline-flex;align-items:center;font-size:11.5px;font-weight:700;line-height:1;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467)}
.fmsg-screen{height:100%;min-height:0;display:flex;flex-direction:column}
@container fmdx-studio (max-width:560px){.fmsg-pic>div{inset:44px 10px 0}.fmsg-pic[data-channel=sms]>div{inset-inline:5px 10px}.fmsg-mark{left:8px;top:9px}}
`;
function styles() {
  if (document.getElementById('fmsg-css')) return;
  const style = document.createElement('style');
  style.id = 'fmsg-css';
  style.textContent = CSS;
  document.head.append(style);
}
let editorRead = null;
const editor = () => (editorRead ||= Promise.resolve(window.FirstMateMessageEditor || window.FirstMateEmbeddableApps?.need?.('FirstMateMessageEditor'))
  .then((library) => library || window.FirstMateMessageEditor).then((library) => { if (!library?.picture) throw new Error(lt('msg_failed', 'The messages could not load.')); return library; })
  .catch((error) => { editorRead = null; throw error; }));

/** Who sends it, in the order the list has: what the team picks first. */
const SENDERS = {
  team: () => [lt('msg_by_team', 'Your team'), 'fa-user-pen'],
  replies: () => [lt('msg_by_replies', 'Automatic replies'), 'fa-reply'],
  scheduling: () => [lt('msg_by_scheduling', 'Scheduling'), 'fa-calendar-days'],
  feedback: () => [lt('msg_by_feedback', 'Feedback'), 'fa-star'],
  reminders: () => [lt('msg_by_reminders', 'Payment reminders'), 'fa-file-invoice-dollar'],
  forms: () => [lt('msg_by_forms', 'Forms'), 'fa-clipboard-list'],
  automations: () => [lt('msg_by_automations', 'Automations'), 'fa-bolt']
};
const CHANNEL = { sms: () => [lt('msg_text', 'Text'), 'fa-message', 0], email: () => [lt('msg_email', 'Email'), 'fa-envelope', 1] };

/**
 * host: { orgId, branchId, places() -> Set (which of the places below this person has), can(capability), navigate(route),
 * openForm(id), menu(trigger, items), rename({ value, onSave }), confirm(words), toast(words, ok), changed() }
 */
export function openMessages(host) {
  styles();
  const org = enc(host.orgId), branch = enc(host.branchId);
  const request = (path, options) => window.PlatformAPI.request(at(path), options);
  let kit = null, rows = [], loading = null, failed = null, open = null;

  /**
   * One place each. read() -> its record; list(record) -> its messages; value(record, row) -> a message's words now, null
   * when it is gone; put(record, row, value) -> the record after saving. A row: { id, name, channel, by, off, value, about
   * (the editor's options), ready (it can be saved), settings (where its other settings are), go (its own editor) }.
   */
  const PLACES = {
    templates: {
      read: () => window.CommsAPI.templates.list(host.orgId),
      list: (record) => arr(record.templates).filter((one) => host.can(one.channel === 'email' ? 'comms.email' : 'comms.sms')).map((one) => ({
        id: `template.${one.id}`, record: one, name: text(one.name), channel: one.channel === 'email' ? 'email' : 'sms', by: 'team', off: one.active === false,
        value: { subject: one.subject || '', body: one.body || '' }, about: { ...team(), key: one.id },
        settings: { tab: 'company_settings', sub: 'comms', settingsView: 'templates', settingsEntity: one.id }
      })),
      value: (record, row) => arr(record.templates).find((one) => one.id === row.record.id) || null,
      put: async (record, row, value) => {
        const body = { ...(row.channel === 'email' ? { subject: text(value.subject) } : {}), body: value.body, variables: window.FirstMateMessageTemplates.extractVariables(`${value.subject || ''} ${value.body}`) };
        const saved = obj((await window.CommsAPI.templates.update(host.orgId, row.record.id, body)).template);
        return { templates: arr(record.templates).map((one) => one.id === saved.id ? saved : one) };
      },
      ready: (value) => !!text(value.body)
    },
    replies: {
      read: async () => obj(await window.CommsAPI.customer(host.orgId, 'phone')).messaging,
      list: (record) => [['auto_reply_open', lt('msg_reply_open', 'Reply while you are open')], ['auto_reply_closed', lt('msg_reply_closed', 'Reply while you are closed')], ...(host.can('comms.voice') ? [['missed_call_reply', lt('msg_reply_missed', 'After a missed call')]] : [])]
        .map(([path, name]) => ({ id: `reply.${path}`, path, name, channel: 'sms', by: 'replies', value: { body: obj(record)[path] || '' }, about: { key: `comms.phone:messaging.${path}` }, settings: { tab: 'company_settings', sub: 'comms', settingsView: 'texts', settingsEntity: '' } })),
      value: (record, row) => ({ body: obj(record)[row.path] || '' }),
      put: async (record, row, value) => {
        const { revision, id, kind, created_at, updated_at, organization_id, branch_id, owner_id, ...policy } = obj(record);
        return obj(await window.CommsAPI.customer(host.orgId, 'phone/messaging', { revision: Number(revision) || 0, policy: { ...policy, [row.path]: value.body } }, 'PUT')).policy;
      }
    },
    visits: {
      read: () => window.PlatformAPI.appointments.settings(host.orgId, host.branchId),
      list: (record) => {
        const settings = obj(record.settings), channels = obj(settings.channels), words = obj(settings.messages);
        const about = kit.places.confirmation({ portal: () => settings.include_portal_link === true }), way = kit.places.onMyWay(), soon = kit.places.visitReminder(), reminder = obj(settings.reminder), where = (page) => ({ tab: 'company_settings', sub: 'scheduling', settingsView: 'messages', settingsEntity: page });
        const one = (channel) => ({ id: `confirmation.${channel}`, name: about.label, channel, by: 'scheduling', off: settings.enabled !== true || channels[channel] === false, keys: channel === 'email' ? { subject: 'email_subject', body: 'email_body' } : { body: 'sms_text' }, about, settings: where('confirm') });
        const early = (channel) => ({ id: `visit_reminder.${channel}`, name: soon.label, channel, by: 'scheduling', off: reminder.enabled !== true || obj(reminder.channels)[channel] !== true, keys: channel === 'email' ? { subject: 'reminder_email_subject', body: 'reminder_email_body' } : { body: 'reminder_sms_text' }, about: soon, settings: where('reminder') });
        return [one('sms'), one('email'), early('sms'), early('email'), { id: 'on_my_way', name: way.label, channel: 'sms', by: 'scheduling', keys: { body: 'on_my_way_text' }, about: way, settings: where('way') }]
          .map((row) => ({ ...row, value: named(words, row.keys) }));
      },
      value: (record, row) => named(obj(obj(record.settings).messages), row.keys),
      put: async (record, row, value) => {
        const settings = obj(record.settings);
        const saved = await window.PlatformAPI.appointments.saveSettings(host.orgId, host.branchId, { ...settings, messages: { ...obj(settings.messages), ...stored(value, row.keys) }, ...(record.revision ? { expected_revision: record.revision } : {}) });
        window.PlatformScheduling?.setConfirmationSettings?.(saved.settings);
        document.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
        return saved;
      }
    },
    feedback: {
      read: () => request(`feedback/organizations/${org}/branches/${branch}/settings`),
      list: (record) => {
        const settings = obj(record.settings), there = obj(record.available_channels), about = kit.places.feedback();
        return ['sms', 'email'].filter((channel) => there[channel] !== false).map((channel) => {
          const keys = channel === 'email' ? { subject: 'email_subject', body: 'email_body' } : { body: 'sms_text' };
          return { id: `feedback.${channel}`, name: about.label, channel, by: 'feedback', off: settings.enabled === false || obj(settings.channels)[channel] === false, keys, value: named(obj(settings.messages), keys), about, settings: { tab: 'feedback', feedbackView: 'delivery' } };
        });
      },
      value: (record, row) => named(obj(obj(record.settings).messages), row.keys),
      put: (record, row, value) => {
        const settings = obj(record.settings);
        return request(`feedback/organizations/${org}/branches/${branch}/settings`, { method: 'PUT', body: { ...settings, messages: { ...obj(settings.messages), ...stored(value, row.keys) }, expected_revision: record.revision || undefined } });
      }
    },
    reminders: {
      read: async () => obj(await window.PaymentsAPI.request(`/organizations/${org}/reminders`)).reminders,
      list: (record) => [...arr(obj(record).steps)].sort((a, b) => a.offset_days - b.offset_days).map((step) => {
        const { read, write, ...about } = kit.places.reminder(step.id), late = Number(step.offset_days) || 0;
        const name = !late ? lt('msg_reminder_due', 'On the due date') : late < 0 ? lt(late === -1 ? 'msg_reminder_day_before' : 'msg_reminder_before', late === -1 ? '1 day before it is due' : '{n} days before it is due', { n: -late }) : lt(late === 1 ? 'msg_reminder_day_late' : 'msg_reminder_late', late === 1 ? '1 day late' : '{n} days late', { n: late });
        return { id: `reminder.${step.id}`, step: step.id, name, channel: 'email', by: 'reminders', off: record.enabled !== true, value: { subject: read(step.subject), body: read(step.message) }, about, write, settings: { tab: 'company_settings', sub: 'money', settingsView: 'payments', settingsEntity: '' } };
      }),
      value: (record, row) => { const step = arr(obj(record).steps).find((one) => one.id === row.step), { read } = kit.places.reminder(row.step); return step ? { subject: read(step.subject), body: read(step.message) } : null; },
      put: async (record, row, value) => obj(await window.PaymentsAPI.request(`/organizations/${org}/reminders`, { method: 'PUT', body: {
        steps: arr(record.steps).map((step) => step.id === row.step ? { ...step, subject: text(row.write(value.subject)), message: text(row.write(value.body)) } : step) } })).reminders,
      ready: (value) => !!text(value.subject) && !!text(value.body)
    },
    // The two below are part of something larger, saved with it (a form is published, an automation makes a version): the
    // card shows the message, and opens what it belongs to.
    forms: {
      read: () => request(`forms/organizations/${org}/forms`),
      list: (record) => arr(record.forms).map((form) => ({ form, mail: obj(obj(obj(form.definition).settings).customer_email), done: obj(obj(obj(form.definition).presentation).success) })).filter(({ mail }) => mail.enabled === true).map(({ form, mail, done }) => ({
        id: `form.${form.id}`, name: text(form.name), channel: 'email', by: 'forms', off: form.status !== 'live', about: { rich: false },
        value: { subject: mail.subject || done.title || form.name || '', body: [mail.intro || done.body || '', text(mail.cta_label)].filter(Boolean).join('\n\n') }, go: () => host.openForm(form.id)
      }))
    },
    automations: {
      read: () => request(`automations/organizations/${org}/inventory?messages=1&branch_id=${branch}`),
      list: (record) => arr(record.entries).flatMap((entry) => {
        const sent = arr(entry.actions).filter((action) => action.message);
        return sent.map(({ message }, index) => ({
          id: `automation.${entry.ref}.${index}`, name: sent.length > 1 ? `${text(entry.title)} (${index + 1})` : text(entry.title), channel: message.channel, by: 'automations', off: entry.enabled === false,
          value: { subject: message.subject, body: message.text }, about: { rich: false }, go: () => window.FirstMateAutomationEditor?.open({ organizationId: host.orgId, branchId: host.branchId, target: { ref: entry.ref }, onSaved: () => void load() })
        }));
      })
    }
  };
  // A template is sent by a person, so its empty bubble only asks for words.
  function team() { return { ...kit.places.template(), placeholder: { body: lt('msg_write', 'Write your message') } }; }
  function named(words, keys) { return Object.fromEntries(Object.entries(keys).map(([field, key]) => [field, String(words[key] ?? '')])); }
  function stored(value, keys) { return Object.fromEntries(Object.entries(keys).map(([field, key]) => [key, String(value[field] ?? '')])); }

  /** What sends its own few keeps their order; what the company made is by name. */
  const made = new Set(['templates', 'forms', 'automations']);
  const dressed = (id, list) => list.map((row, index) => ({ order: made.has(id) ? 0 : index, ...row, place: id, tags: [row.by], updated_at: '' }));
  const unwritten = (row) => !text(row.value.body);
  /** Every place this person has, together. One that cannot be read keeps what it had and never hides the others. */
  function load() {
    loading ||= (async () => {
      try {
        kit = await editor();
        const mine = Object.keys(PLACES).filter((id) => host.places().has(id));
        const read = await Promise.allSettled(mine.map(async (id) => dressed(id, PLACES[id].list(await PLACES[id].read() || {}))));
        const lost = read.find((one) => one.status === 'rejected');
        for (const one of read) if (one.status === 'rejected') console.warn('[messages] one place could not be read', one.reason);
        failed = lost && read.every((one) => one.status === 'rejected') ? lost.reason : null;
        rows = read.flatMap((one, index) => one.status === 'fulfilled' ? one.value : rows.filter((row) => row.place === mine[index]));
      } catch (error) { failed = rows.length ? null : error; }
      finally { loading = null; api.ready = true; }
      host.changed();
    })();
    return loading;
  }
  const put = (row) => { rows = rows.some((one) => one.id === row.id) ? rows.map((one) => one.id === row.id ? row : one) : [...rows, row]; host.changed(); };

  // ---------------------------------------------------------------- the card
  function paint(el, row) {
    const empty = unwritten(row), key = JSON.stringify([row.channel, row.value, row.off, empty]);
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.classList.add('fmsg-pic');
    el.dataset.channel = row.channel;
    el.classList.toggle('is-off', row.off === true && !empty);
    el.fmsgPicture?.destroy();
    const box = document.createElement('div');
    el.replaceChildren(box);
    if (empty) { el.fmsgPicture = null; box.innerHTML = '<span class="fmsg-blank"><i class="fas fa-pen" aria-hidden="true"></i></span>'; }
    else el.fmsgPicture = kit.picture(box, { ...row.about, channels: [row.channel], value: row.value });
    const mark = empty ? lt('msg_unwritten', 'Not written') : row.off ? lt('msg_off', 'Off') : '';
    if (mark) { const pill = document.createElement('span'); pill.className = 'fmsg-mark'; pill.textContent = mark; el.append(pill); }
  }

  // -------------------------------------------------------------- the editor
  /** A new template: a record only once it has words, since a message without any is not one. */
  const fresh = (channel, name) => ({
    id: '', place: 'templates', record: null, name: text(name) || (channel === 'email' ? lt('msg_new_email', 'New email') : lt('msg_new_text', 'New text')), channel, by: 'team', tags: ['team'],
    value: { subject: '', body: '' }, about: team(), settings: null
  });
  /**
   * The message in the editor frame, filling `el`. back(): the way out; made(row): a new one has its record now.
   * -> { row, close() }: close saves what is left.
   */
  function edit(row, el, { back, made, gone }) {
    const place = PLACES[row.place];
    let value = Object.fromEntries(FIELDS[row.channel].map((name) => [name, row.value[name] || ''])), base = value, theirs = null, force = false, message = null, touched = false;
    const listeners = new Set(), tell = () => listeners.forEach((run) => run()), ready = () => !place.ready || place.ready(value);
    const saver = EF().saver({ after: 700, onState: tell, async save() {
      if (!ready()) return;
      const mine = value;
      if (!row.id) {
        const saved = obj((await window.CommsAPI.templates.create(host.orgId, { name: row.name, channel: row.channel, subject: text(mine.subject), body: mine.body, variables: window.FirstMateMessageTemplates.extractVariables(`${mine.subject || ''} ${mine.body}`) })).template);
        row = dressed('templates', place.list({ templates: [saved] }))[0];
        base = mine; put(row); made?.(row);
        return;
      }
      for (let turn = 0; ; turn += 1) {
        const record = await place.read(), now = place.value(record, row);
        if (!now) throw Object.assign(new Error(lt('msg_gone', 'This message was deleted.')), { status: 404 });
        // Someone else wrote in the same message: theirs is never lost without asking.
        if (!force && !same(now, base) && !same(now, mine)) { theirs = now; throw Object.assign(new Error('changed'), { status: 409 }); }
        try {
          const after = same(now, mine) ? record : await place.put(record, row, mine);
          base = place.value(after, row) || mine; force = false;
          break;
        } catch (error) { if (Number(error?.status) !== 409 || turn > 2) throw error; }
      }
      row = { ...row, value: { ...base } };
      put(row);
    } });
    const source = {
      get name() { return row.name; },
      ...(row.place === 'templates' ? { rename: (name) => rename(row, name).then((next) => { row = next; tell(); }) } : {}),
      state: () => !touched ? { id: row.id ? 'saved' : 'loading' } : !ready() ? { id: 'error', text: FIELDS[row.channel].length > 1 && place !== PLACES.templates ? lt('msg_needs_both', 'It needs a subject and a message') : lt('msg_needs_words', 'It needs some words') } : { id: saver.state, text: saver.error?.message },
      subscribe(run) { listeners.add(run); return () => listeners.delete(run); },
      settle(mine) {
        force = mine; base = theirs || base;
        if (!mine && theirs) { value = Object.fromEntries(FIELDS[row.channel].map((name) => [name, theirs[name] || ''])); message.set(value); }
        return saver.settle(mine);
      },
      get retry() { return ready() ? () => saver.retry() : undefined; }
    };
    const [sender, mark] = SENDERS[row.by](), screen = document.createElement('div');
    screen.className = 'fmsg-screen';
    el.replaceChildren(screen);
    message = kit.mount(screen, {
      ...row.about, channels: [row.channel], value, label: row.name, source,
      onChange(next) { value = { ...next }; touched = true; saver.touch(); },
      frame: {
        back: { label: lt('msg_title', 'Messages'), run: back }, tab: 'documents_studio',
        note: () => row.by === 'team' ? null : { label: row.off ? lt('msg_note_off', '{sender} · Off', { sender }) : sender, icon: mark, tip: row.off ? lt('msg_off_tip', 'It is switched off in its settings') : lt('msg_sent_tip', 'FirstMate sends it by itself') },
        actions: () => row.settings ? [{ id: 'settings', icon: 'fa-gear', label: lt('msg_settings', 'Settings'), tip: row.by === 'team' ? lt('msg_settings_team', 'Where your team finds it') : lt('msg_settings_tip', 'When it is sent, on or off'), run: () => host.navigate(row.settings) }] : [],
        ...(row.place === 'templates' ? { menu: () => row.id ? [{ icon: 'fa-copy', label: lt('msg_duplicate', 'Duplicate'), run: () => void duplicate(row) }, '-', { icon: 'fa-trash-can', label: lt('msg_delete', 'Delete'), danger: true, run: async () => { if (await remove(row)) gone(); } }] : [] } : {})
      }
    });
    open = { get row() { return row; }, flush: () => saver.flush(), async close() { open = null; await (touched && ready() ? saver.destroy() : 0); message.destroy(); listeners.clear(); } };
    return open;
  }

  // ------------------------------------------------------------- what can be done to one
  async function rename(row, name) {
    if (!row.id) return { ...row, name };
    const saved = obj((await window.CommsAPI.templates.update(host.orgId, row.record.id, { name })).template), next = { ...row, record: saved, name: text(saved.name) || name };
    put(next);
    return next;
  }
  async function duplicate(row) {
    const { name, channel, category, subject, body, variables } = row.record;
    try {
      const saved = obj((await window.CommsAPI.templates.create(host.orgId, { name: lt('msg_copy_of', '{name} (copy)', { name }).slice(0, 120), channel, category: category || '', subject: subject || '', body, variables: arr(variables) })).template);
      put(dressed('templates', PLACES.templates.list({ templates: [saved] }))[0]);
      host.toast(lt('msg_duplicated', 'Duplicated'), true);
    } catch (error) { host.toast(text(error?.message) || lt('msg_duplicate_failed', 'It could not be duplicated.'), false); }
  }
  async function remove(row) {
    if (!await host.confirm(lt('msg_delete_sure', 'Delete “{name}”?', { name: row.name }))) return false;
    try { await window.CommsAPI.templates.remove(host.orgId, row.record.id); rows = rows.filter((one) => one.id !== row.id); host.changed(); return true; }
    catch (error) { host.toast(text(error?.message) || lt('msg_delete_failed', 'It could not be deleted.'), false); return false; }
  }

  const api = {
    ready: false,
    get error() { return failed; },
    load, edit, paint,
    rows: () => rows,
    find: (id) => rows.find((row) => row.id === id) || null,
    fresh: async (channel, name) => { kit = await editor(); return fresh(channel, name); },
    /** The two New makes, of the channels the company has. */
    makes: () => !host.places().has('templates') ? [] : ['sms', 'email'].filter((channel) => host.can(`comms.${channel}`)).map((channel) => ({ id: channel, label: CHANNEL[channel]()[0], icon: CHANNEL[channel]()[1] })),
    type(row) { const [label, icon, place] = CHANNEL[row.channel](); return { id: row.channel, label, icon, at: place }; },
    /** Its place in the list: by who sends it. */
    place: (row) => Object.keys(SENDERS).indexOf(row.by) * 1000 + row.order,
    sender: (id) => { const [label, icon] = SENDERS[id]?.() || ['', 'fa-bolt']; return { label, icon }; },
    senders: () => Object.keys(SENDERS).filter((id) => rows.some((row) => row.by === id)),
    menu: (trigger, row, openRow) => host.menu(trigger, [
      { icon: 'fa-pen', label: lt('msg_edit', 'Edit'), onSelect: () => openRow(row) },
      ...(row.place === 'templates' ? [
        { icon: 'fa-i-cursor', label: lt('msg_rename', 'Rename'), onSelect: () => host.rename({ value: row.name, onSave: (name) => rename(row, name) }) },
        { icon: 'fa-copy', label: lt('msg_duplicate', 'Duplicate'), onSelect: () => void duplicate(row) }] : []),
      ...(row.settings ? [{ icon: 'fa-gear', label: lt('msg_settings', 'Settings'), onSelect: () => host.navigate(row.settings) }] : []),
      ...(row.place === 'templates' ? [{ icon: 'fa-trash-can', label: lt('msg_delete', 'Delete'), danger: true, onSelect: () => void remove(row) }] : [])
    ]),
    flush: () => open?.flush(),
    destroy() { void open?.close(); }
  };
  return api;
}

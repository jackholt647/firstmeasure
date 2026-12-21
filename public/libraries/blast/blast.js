/* libraries/blast/blast.js
 * Text and email blasts (docs/architecture/blasts.md): send ONE text or email to the people picked in the CRM (a stage,
 * a view or checked rows), with the agent on by default. It is the agentic flow `blast` (config library
 * `flow_template/blast`) played by the one flow player (libraries/flows/agentic.js) with its host widget `blast`, laid out
 * as the automation editor is: beside the conversation when its own box is 720px or wider, in the conversation (a tray
 * on a phone) when narrower, switching as the box changes. Without the assistant or the flow the same form opens alone.
 *
 *   FirstMateBlast.open({ channel: 'sms'|'email', organizationId, selection, onDone?, onClose?, agent?, style? })
 *     -> { el, close(), result: Promise<Result> }      // a window over the page; a bottom tray when the overlay is narrow
 *   FirstMateBlast.mount(el, sameOptions) -> { destroy(), result }   // in place
 *   FirstMateBlast.check({ channel, organizationId }) -> Promise<{ status: 'ready'|'needs_setup'|'not_allowed', reason }>
 *
 *   selection: { subjects: [{ type: 'project', project_id, contact_id?, name? } | { type: 'contact', contact_id, name? }],
 *                source?: { kind: 'stage'|'view'|'selection', label?, template_id?, stage_id?, view_id? } }
 *              (or { project_ids, contact_ids } for short)
 *   Result: { status: 'sent'|'scheduled', channel, id, recipients, scheduled_for? }
 *         | { status: 'needs_setup', channel, reason }   (nothing opened: the caller's Set up pill runs the channel setup)
 *         | { status: 'not_allowed', channel } | { status: 'closed', channel }
 *   onDone(result) runs once with the same result.
 *
 * Who: POST /v1/comms/organizations/:org/blast/recipients (comms/blast.ts), one row per person; left out automatically:
 * no phone or email, opted out (STOP) or never agreed to marketing texts, unsubscribed from marketing email, duplicates.
 * The person can untick anyone. What: the message with merge fields, a count of characters and segments for a text, and a
 * preview for a real recipient (a phone bubble; for an email the subject, the body and the unsubscribe footer). The agent
 * writes or rewrites it with `blast_fill`; it never sends. Send: through the writers the messaging list actions use, the
 * SMS broadcast (phone-marketing published actions) and the email run (/v1/comms/.../list-email/runs), with only the
 * ticked people, now or at a time (the writer's own `scheduled_for`), then progress ("38 of 42 sent") and failures.
 */
(function(){
  'use strict';
  const root = window;
  if (root.FirstMateBlast) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const FLOW_ID = 'blast', WIDGET = 'blast', DRAFT_RENDER = 'blast_draft';
  const FLOWS_VERSION = '20261215-bl1';  // fast open, preload and onError (docs/architecture/flows.md, "Fast open")
  const SCHEDULE_TYPES = { sms: 'marketing_text', email: 'marketing_email' };
  const MERGE_FIELDS = ['first_name', 'last_name', 'name', 'company_name'];
  const SMS_MAX = 1600, SUBJECT_MAX = 300, EMAIL_MAX = 20000, CHUNK = 500;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const fill = (message, values) => values ? String(message).replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : message;
  const L = (key, fallback, values) => fill(root.PlatformLanguage?.text?.('crm', `bl_${key}`, fallback, values) ?? fallback, values);
  const term = (key, fallback) => text(root.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const shortId = () => Math.random().toString(36).slice(2, 10);
  const uid = () => (root.crypto?.randomUUID ? root.crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^a-zA-Z0-9]/g, '');
  const enc = encodeURIComponent;
  const v1 = (path) => `${location.origin}/v1/${path}`;
  const api = () => root.PlatformAPI;
  const count = (n) => Number(n || 0).toLocaleString();
  const people = (n) => Number(n) === 1 ? L('one_person', '1 person') : L('n_people', '{n} people', { n: count(n) });
  const dateTime = (value) => { const t = Date.parse(text(value)); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''; };

  // ---- Pure parts (exported as `model` for tests) ----------------------------------------------------------------
  /** What one recipient gets: the merge fields filled; any other {{field}} is left as typed (and refused before a send). */
  const renderMerge = (template, recipient) => String(template ?? '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, name) => MERGE_FIELDS.includes(name) ? text(obj(recipient)[name]) : all);
  const unknownMergeFields = (...templates) => [...new Set(templates.flatMap((t) => [...String(t ?? '').matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1].trim())).filter((name) => !MERGE_FIELDS.includes(name)))];
  // A carrier's count (the broadcast engine's estimatedSmsSegments): GSM-7 160 / 153 per part, else UCS-2 70 / 67.
  const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'), GSM_EXT = new Set('^{}\\[~]|€\f');
  function smsCount(value){
    const s = String(value ?? '');
    if (!s.length) return { characters: 0, segments: 0, unicode: false, perSegment: 160 };
    let septets = 0, unicode = false;
    for (const ch of s) { if (GSM_EXT.has(ch)) septets += 2; else if (GSM.has(ch)) septets++; else { unicode = true; break; } }
    if (unicode) return { characters: [...s].length, segments: Math.max(1, Math.ceil(s.length / (s.length > 70 ? 67 : 70))), unicode: true, perSegment: s.length > 70 ? 67 : 70 };
    return { characters: [...s].length, segments: Math.max(1, Math.ceil(septets / (septets > 160 ? 153 : 160))), unicode: false, perSegment: septets > 160 ? 153 : 160 };
  }
  /** The selection as subjects: `subjects`, or `project_ids` / `contact_ids`; one per project or contact, in order. */
  function subjectsOf(selection){
    const sel = obj(selection), out = [], seen = new Set();
    const add = (subject) => { const k = subject.type === 'project' ? `p:${subject.project_id}:${text(subject.contact_id)}` : `c:${subject.contact_id}`; if (seen.has(k)) return; seen.add(k); out.push(subject); };
    for (const s of arr(sel.subjects)) {
      const type = text(s?.type) || (text(s?.project_id) ? 'project' : 'contact');
      if (type === 'project' && text(s.project_id)) add({ type, project_id: text(s.project_id), ...(text(s.contact_id) ? { contact_id: text(s.contact_id) } : {}), ...(text(s.name) ? { name: text(s.name).slice(0, 200) } : {}) });
      else if (type === 'contact' && text(s.contact_id)) add({ type, contact_id: text(s.contact_id), ...(text(s.name) ? { name: text(s.name).slice(0, 200) } : {}) });
    }
    for (const id of arr(sel.project_ids)) if (text(id)) add({ type: 'project', project_id: text(id) });
    for (const id of arr(sel.contact_ids)) if (text(id)) add({ type: 'contact', contact_id: text(id) });
    return out;
  }
  /**
   * Every chunk's rows as one list (comms/blast.ts answers 500 at a time): what the server left out stays out; a second
   * row for the same address or person, across chunks too, is a duplicate (the first one stays in).
   */
  function mergeRecipients(chunks){
    const seen = new Set(), persons = new Set();
    return arr(chunks).flat().map((row) => {
      const next = { ...row };
      if (!next.excluded || next.excluded === 'duplicate') {
        const address = text(next.address).toLowerCase();
        next.excluded = seen.has(address) || persons.has(text(next.contact_id)) ? 'duplicate' : '';
        if (!next.excluded) { seen.add(address); persons.add(text(next.contact_id)); }
      }
      return next;
    });
  }
  /** Who gets it now: included rows the person has not unticked. */
  const chosen = (rows, unticked) => arr(rows).filter((row) => !row.excluded && !unticked.has(row.key));
  /** How many are left out, by reason, in the widget's order. */
  const REASON_ORDER = ['no_phone', 'no_email', 'opted_out', 'no_consent', 'unsubscribed', 'duplicate', 'no_contact', 'unavailable'];
  function exclusions(rows){
    const out = {};
    for (const row of arr(rows)) if (row.excluded) out[row.excluded] = (out[row.excluded] || 0) + 1;
    return REASON_ORDER.filter((r) => out[r]).map((reason) => ({ reason, n: out[reason] })).concat(Object.keys(out).filter((r) => !REASON_ORDER.includes(r)).map((reason) => ({ reason, n: out[reason] })));
  }
  /** Problems that stop a send, in words; '' when there are none. */
  function problemOf(state){
    if (!chosen(state.rows, state.unticked).length) return L('need_people', 'Nobody is ticked to get it.');
    const body = text(state.message.body), subject = text(state.message.subject);
    if (state.channel === 'email' && !subject) return L('need_subject', 'Write a subject.');
    if (!body) return L('need_message', 'Write the message.');
    if (state.channel === 'sms' && body.length > SMS_MAX) return L('too_long', 'A text can be at most {n} characters.', { n: count(SMS_MAX) });
    const unknown = unknownMergeFields(body, subject);
    if (unknown.length) return L('bad_fields', 'These fields do not exist: {fields}. Use the buttons under the message.', { fields: unknown.map((f) => `{{${f}}}`).join(', ') });
    if (state.when.mode === 'later') { const at = Date.parse(state.when.at); if (!Number.isFinite(at) || at <= Date.now() + 60000) return L('need_time', 'Choose a time in the future.'); }
    if (state.channel === 'sms' && !text(state.senderId)) return L('need_line', 'Choose the line to text from.');
    return '';
  }
  /** Progress from a writer's report: done of total, sent, failed (with reasons), and whether it has finished. */
  function progressOf(report){
    const c = obj(report?.counts), total = Number(c.total || 0);
    const sent = Number(c.sent || 0) + Number(c.delivered || 0), failed = Number(c.failed || 0), skipped = Number(c.skipped || 0), canceled = Number(c.canceled || 0);
    const status = text(report?.status);
    const finished = ['completed', 'canceled'].includes(status) || (total > 0 && sent + failed + skipped + canceled >= total);
    return { total, sent, failed, skipped, canceled, waiting: Math.max(0, total - sent - failed - skipped - canceled), finished, status, reasons: obj(report?.reasons), lastError: text(report?.last_error) };
  }

  // ---- Talking to the server: the writers the messaging list actions use --------------------------------------------
  const comms = (orgId, path, options) => api().request(v1(`comms/organizations/${enc(orgId)}${path}`), options);
  const target = (orgId, id) => ({ scope: 'organization', organizationId: orgId, ...(id ? { id } : {}) });
  const invoke = async (orgId, action, id, input) => obj((await api().publication.invoke(orgId, action, target(orgId, id), input, { idempotencyKey: uid() }))?.value);
  const chunked = (list, size = CHUNK) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };

  async function check({ channel, organizationId, orgId } = {}){
    const org = text(organizationId || orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    const ch = channel === 'email' ? 'email' : 'sms';
    try { const answer = await comms(org, `/blast/setup?channel=${ch}`); if (answer.status === 'ready') void preload(org); return { status: text(answer.status) || 'ready', reason: text(answer.reason), channel: ch, senders: arr(answer.senders), schedule: answer.schedule === true }; }
    catch (error) { if ([401, 403].includes(Number(error?.status))) return { status: 'not_allowed', reason: 'permission', channel: ch, senders: [] }; throw error; }
  }
  async function loadRecipients(orgId, channel, subjects){
    const parts = [];
    for (const part of chunked(subjects)) parts.push(arr((await comms(orgId, '/blast/recipients', { method: 'POST', body: { channel, subjects: part } }))?.recipients));
    return mergeRecipients(parts);
  }
  /**
   * Sends (or schedules) one blast through the existing writer and resolves to `{ id, kind, event_id? }`. Only `contacts`
   * (the ticked people) are added. Now: the draft is written and started. At a time: the draft is written and left
   * unstarted (the writer never gets a time) and a schedule action event is made whose sweep starts it when it comes due
   * (docs/architecture/schedule-events.md: the event is the one clock, so moving or deleting it moves or cancels the
   * send). A draft that fails before it starts or is scheduled is canceled, so nothing half-made is left behind.
   */
  async function launch({ orgId, channel, contacts, message, scheduledFor, sender, label }){
    const id = `bl${uid()}`.slice(0, 40);
    const sms = channel === 'sms', runPath = (suffix = '') => `/list-email/runs/${enc(id)}${suffix}`;
    const control = (action, revision) => sms ? invoke(orgId, 'phone-marketing.broadcast.control', id, { action, revision, confirmed: true }) : comms(orgId, runPath('/control'), { method: 'POST', body: { action, revision, confirmed: true } });
    let revision = 0;
    try {
      if (sms) {
        revision = (await invoke(orgId, 'phone-marketing.broadcast.save', id, { label, sender_identity_id: sender.id, template: message.body, ...(sender.schedule ? { schedule: sender.schedule } : {}), timezone_mode: 'contact', unknown_timezone: 'fallback', scheduled_for: '', revision })).revision;
        for (const part of chunked(contacts)) revision = (await invoke(orgId, 'phone-marketing.broadcast.audience.add', id, { contacts: part, revision })).revision;
      } else {
        revision = (await comms(orgId, runPath(), { method: 'PUT', body: { label, subject: message.subject, body: message.body, footer: L('email_footer', 'To stop getting marketing email from us, use this link:'), scheduled_for: '', revision } })).run.revision;
        for (const part of chunked(contacts)) revision = (await comms(orgId, runPath('/audience'), { method: 'POST', body: { contacts: part, revision } })).revision;
      }
      if (scheduledFor) {
        const made = await api().request(v1(`crm/organizations/${enc(orgId)}/schedule-actions`), { method: 'POST', body: { type_id: SCHEDULE_TYPES[channel], label, input: {}, audience: { kind: 'broadcast', channel, run_id: id }, start_at: scheduledFor, repeat: null, time_zone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { return ''; } })() } });
        return { id, kind: sms ? 'text' : 'email', event_id: text(made?.action?.id || made?.id) };
      }
      await control('start', revision);
      return { id, kind: sms ? 'text' : 'email' };
    } catch (error) {
      if (revision) void Promise.resolve(control('cancel', revision)).catch(() => {});
      throw error;
    }
  }
  async function report(orgId, channel, id){
    if (channel === 'email') return comms(orgId, `/list-email/runs/${enc(id)}/report`);
    const read = await api().publication.read(orgId, { provider: 'phone-marketing', export: 'broadcast_report', target: target(orgId, id) });
    if (read?.status !== 'ready') throw new Error(text(read?.message) || L('failed', 'That did not work. Try again.'));
    return obj(read.value);
  }

  // ---- Styles ------------------------------------------------------------------------------------------------------
  const STYLES = `
.fmbl{--bl-accent-c:var(--bl-accent,var(--fm-accent,var(--fm-primary,#2563eb)));--bl-surface-c:var(--bl-surface,var(--fm-surface,#fff));--bl-text-c:var(--bl-text,var(--fm-text,#101828));--bl-muted-c:var(--bl-muted,var(--fm-text-3,#667085));--bl-line-c:var(--bl-line,var(--fm-border,#e4e7ec));--bl-soft-c:var(--bl-soft,var(--fm-surface-2,#f8fafc));--bl-radius-c:var(--bl-radius,12px);
  font:inherit;color:var(--bl-text-c);display:flex;flex-direction:column;gap:12px;min-width:0;container:fmbl/inline-size}
.fmbl *{box-sizing:border-box}
.fmbl-card{border:1px solid var(--bl-line-c);border-radius:var(--bl-radius-c);background:var(--bl-surface-c);padding:12px;display:flex;flex-direction:column;gap:10px;min-width:0}
.fmbl-card-head{display:flex;align-items:center;gap:8px}
.fmbl-card-head h3{margin:0;font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--bl-muted-c);flex:1}
.fmbl-count{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.fmbl-count strong{font-size:22px;line-height:1.1}
.fmbl-count span{font-size:13px;color:var(--bl-muted-c)}
.fmbl-source{font-size:12.5px;color:var(--bl-muted-c);display:flex;align-items:center;gap:6px}
.fmbl-out{display:flex;flex-direction:column;gap:4px;font-size:12.5px;margin:0;padding:8px 10px;border-radius:8px;background:var(--bl-soft-c)}
.fmbl-out-title{font-weight:600}
.fmbl-out ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.fmbl-out li{display:flex;justify-content:space-between;gap:10px;color:var(--bl-muted-c)}
.fmbl-out b{color:var(--bl-text-c);font-weight:600}
.fmbl-list{list-style:none;margin:0;padding:0;max-height:min(320px,46vh);overflow:auto;border:1px solid var(--bl-line-c);border-radius:8px}
.fmbl-list li{display:flex;align-items:center;gap:10px;padding:7px 10px;border-top:1px solid var(--bl-line-c);font-size:13px;min-width:0}
.fmbl-list li:first-child{border-top:0}
.fmbl-list label{display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer}
.fmbl-list input{width:16px;height:16px;flex:none;accent-color:var(--bl-accent-c)}
.fmbl-who{display:flex;flex-direction:column;min-width:0;flex:1}
.fmbl-who b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmbl-who span{font-size:12px;color:var(--bl-muted-c);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmbl-list .is-out{opacity:.62}
.fmbl-why{font-size:11.5px;color:var(--bl-muted-c);flex:none;padding:2px 8px;border-radius:999px;background:var(--bl-soft-c);white-space:nowrap}
.fmbl-field{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:var(--bl-muted-c)}
.fmbl input[type=text],.fmbl input[type=datetime-local],.fmbl textarea,.fmbl select{font:inherit;font-size:14px;color:var(--bl-text-c);background:var(--bl-surface-c);border:1px solid var(--bl-line-c);border-radius:8px;padding:8px 10px;width:100%}
.fmbl textarea{resize:vertical;min-height:96px;line-height:1.45}
.fmbl input:focus,.fmbl textarea:focus,.fmbl select:focus{outline:2px solid color-mix(in srgb,var(--bl-accent-c) 35%,transparent);border-color:var(--bl-accent-c)}
.fmbl-chips{display:flex;flex-wrap:wrap;gap:5px;align-items:center;font-size:12px;color:var(--bl-muted-c)}
.fmbl-chip{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border:1px solid var(--bl-line-c);border-radius:999px;font-size:12px;background:var(--bl-surface-c);color:var(--bl-text-c)}
.fmbl-chip:hover,.fmbl-chip:focus-visible{border-color:var(--bl-accent-c);outline:none}
.fmbl-meter{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--bl-muted-c)}
.fmbl-meter.is-warn{color:#b54708}
.fmbl-preview{display:flex;flex-direction:column;gap:8px}
.fmbl-preview-head{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--bl-muted-c)}
.fmbl-preview-head .fmbl-grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmbl-phone{align-self:center;width:min(300px,100%);border-radius:26px;border:1px solid var(--bl-line-c);background:var(--bl-soft-c);padding:14px 12px 16px;display:flex;flex-direction:column;gap:6px}
.fmbl-phone-to{text-align:center;font-size:11.5px;color:var(--bl-muted-c)}
.fmbl-bubble{align-self:flex-end;max-width:86%;background:var(--bl-accent-c);color:#fff;padding:8px 12px;border-radius:18px 18px 4px 18px;font-size:14px;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere}
.fmbl-bubble.is-empty{background:var(--bl-line-c);color:var(--bl-muted-c)}
.fmbl-mail{border:1px solid var(--bl-line-c);border-radius:10px;overflow:hidden;font-size:13.5px}
.fmbl-mail-head{padding:8px 12px;background:var(--bl-soft-c);border-bottom:1px solid var(--bl-line-c);display:flex;flex-direction:column;gap:2px}
.fmbl-mail-head span{font-size:12px;color:var(--bl-muted-c)}
.fmbl-mail-head b{font-size:14px}
.fmbl-mail-body{padding:12px;white-space:pre-wrap;line-height:1.5;overflow-wrap:anywhere}
.fmbl-mail-foot{padding:10px 12px;border-top:1px dashed var(--bl-line-c);font-size:12px;color:var(--bl-muted-c)}
.fmbl-mail-foot u{color:var(--bl-accent-c)}
.fmbl-when{display:flex;flex-wrap:wrap;gap:8px}
.fmbl-seg{all:unset;cursor:pointer;flex:1;min-width:120px;display:flex;align-items:center;gap:8px;padding:9px 12px;border:1px solid var(--bl-line-c);border-radius:10px;font-size:13.5px;font-weight:600}
.fmbl-seg[aria-pressed="true"]{border-color:var(--bl-accent-c);background:color-mix(in srgb,var(--bl-accent-c) 8%,var(--bl-surface-c));color:var(--bl-accent-c)}
.fmbl-seg:focus-visible{outline:2px solid var(--bl-accent-c)}
.fmbl-btn{all:unset;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 14px;border-radius:9px;font-size:13.5px;font-weight:600;border:1px solid var(--bl-line-c);background:var(--bl-surface-c);color:var(--bl-text-c)}
.fmbl-btn:focus-visible{outline:2px solid var(--bl-accent-c)}
.fmbl-btn.is-primary{background:var(--bl-accent-c);border-color:var(--bl-accent-c);color:#fff}
.fmbl-btn.is-link{border-color:transparent;background:transparent;color:var(--bl-accent-c);padding:4px 6px;font-size:12.5px}
.fmbl-btn.is-small{padding:4px 8px;font-size:12px}
.fmbl-btn[disabled]{opacity:.55;cursor:default}
.fmbl-note{font-size:12px;color:var(--bl-muted-c);line-height:1.45;margin:0}
.fmbl-error{font-size:12.5px;color:#b42318;margin:0}
.fmbl-foot{display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap}
.fmbl-foot .fmbl-grow{flex:1}
/* The send and confirm buttons stay in sight wherever the form scrolls (the conversation on a phone, the pane beside it on a
   desktop): pinned to the bottom of the scroller, on the form's own surface so nothing behind them shows through (the second shadow fills a scroller's bottom padding,
   which a sticky bar sits above: the conversation keeps 48px there). */
.fmbl-dock{position:sticky;bottom:0;z-index:2;display:flex;flex-direction:column;gap:8px;padding:10px 0 12px;background:var(--bl-surface-c);box-shadow:0 -10px 12px -12px rgba(16,24,40,.35),0 56px 0 0 var(--bl-surface-c)}
.fmbl-confirm{border:1px solid color-mix(in srgb,var(--bl-accent-c) 40%,var(--bl-line-c));background:color-mix(in srgb,var(--bl-accent-c) 5%,var(--bl-surface-c))}
.fmbl-confirm h4{margin:0;font-size:15px}
.fmbl-bar{height:8px;border-radius:999px;background:var(--bl-line-c);overflow:hidden;display:flex}
.fmbl-bar i{display:block;height:100%;background:var(--bl-accent-c);transition:width .3s ease}
.fmbl-bar i.is-failed{background:#d92d20}
.fmbl-progress{font-size:15px;font-weight:600}
.fmbl-loading{padding:24px;text-align:center;color:var(--bl-muted-c);font-size:13px}
.fmbl-setup{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
@container fmbl (max-width:420px){.fmbl-foot .fmbl-btn{flex:1}.fmbl-count strong{font-size:20px}}
.fmbl-overlay{position:fixed;inset:0;z-index:2147483300;container:fmbl-overlay/size;background:rgba(16,24,40,.45)}
.fmbl-frame{height:100%;display:flex;align-items:flex-end;justify-content:center}
.fmbl-sheet{width:100%;height:92%;display:flex;flex-direction:column;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border-radius:18px 18px 0 0;box-shadow:0 -12px 40px rgba(16,24,40,.25);overflow:hidden;padding-bottom:env(safe-area-inset-bottom,0);transform:translateY(16px);opacity:0;transition:transform .2s ease,opacity .2s ease}
.fmbl-overlay.is-open .fmbl-sheet{transform:none;opacity:1}
@media(prefers-reduced-motion:reduce){.fmbl-sheet{transition:none}}
.fmbl-grab{flex:none;width:40px;height:4px;border-radius:2px;background:var(--fm-border,#d0d5dd);margin:8px auto 2px}
.fmbl-sheet-body{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.fmbl-sheet-body>.fmbl-solo{overflow:auto;padding:14px 16px 18px}
.fmbl-solo-head{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.fmbl-solo-head h2{margin:0;font-size:16px;flex:1}
.fmbl-sheet-body>.fmaf{flex:1;min-height:0}
[data-bl-layout=side] .fmaf .fmaf-chips,[data-bl-layout=side] .fmaf .fma-wcard{display:none}
@container fmbl-overlay (min-width:720px){
  .fmbl-frame{align-items:center;padding:24px}
  .fmbl-sheet{width:min(1200px,92cqw);height:min(86cqh,calc(100% - 48px));border-radius:18px;box-shadow:0 24px 60px rgba(16,24,40,.3);padding-bottom:0}
  .fmbl-grab{display:none}
}
`;
  function ensureStyles(){
    if (document.getElementById('fmbl-styles')) return;
    const style = document.createElement('style'); style.id = 'fmbl-styles'; style.textContent = STYLES; document.head.appendChild(style);
  }
  const applyStyle = (el, style) => { for (const [name, value] of Object.entries(obj(style))) if (/^--[a-z0-9-]+$/i.test(name) && text(value)) el.style.setProperty(name, text(value)); };

  const REASONS = {
    no_phone: () => L('why_no_phone', 'No mobile number'),
    no_email: () => L('why_no_email', 'No email address'),
    opted_out: () => L('why_opted_out', 'Opted out of texts'),
    no_consent: () => L('why_no_consent', 'Has not agreed to marketing texts'),
    unsubscribed: () => L('why_unsubscribed', 'Unsubscribed from marketing email'),
    duplicate: () => L('why_duplicate', 'Already on the list'),
    no_contact: () => L('why_no_contact', 'No contact on the project'),
    unavailable: () => L('why_unavailable', 'Not available to you')
  };
  const reasonLabel = (reason) => REASONS[reason]?.() || text(reason) || L('why_other', 'Other');
  const sourceLabel = (source) => {
    const s = obj(source), label = text(s.label);
    if (s.kind === 'stage') return label ? L('from_stage', 'From the {stage} {word}', { stage: label, word: term('work.stage', 'stage').toLowerCase() }) : L('from_a_stage', 'From a {word}', { word: term('work.stage', 'stage').toLowerCase() });
    if (s.kind === 'view') return label ? L('from_view', 'From the view {view}', { view: label }) : L('from_a_view', 'From a view');
    return L('from_picked', 'Picked by hand');
  };

  // ---- The form: one blast -----------------------------------------------------------------------------------------
  /** Draws and runs one blast in `el`. Returns `{ applyDraft(draft, note), context(), destroy(), refresh(), ready, result }`. */
  function createForm(el, options, ctx = null){
    ensureStyles();
    const orgId = text(options.organizationId || options.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    const channel = options.channel === 'email' ? 'email' : 'sms';
    const selection = obj(options.selection);
    const subjects = subjectsOf(selection);
    const state = {
      channel, rows: [], unticked: new Set(), listOpen: false, outOpen: false, loading: true, error: '', note: '',
      message: { subject: '', body: '' }, previewAt: 0, when: { mode: 'now', at: '' }, senders: arr(options.senders), senderId: '',
      phase: 'compose', launched: null, progress: null, sendError: '', destroyed: false, canSchedule: options.schedule === true
    };
    state.senderId = text(state.senders[0]?.id);
    let settle; const result = new Promise((resolve) => { settle = resolve; });
    el.classList.add('fmbl');
    applyStyle(el, options.style);
    el.innerHTML = `<div class="fmbl-loading">${esc(L('loading', 'Finding who gets it…'))}</div>`;

    const isSms = channel === 'sms';
    const included = () => chosen(state.rows, state.unticked);
    const previewRow = () => { const list = included(); return list.length ? list[Math.min(state.previewAt, list.length - 1)] : null; };
    const sample = () => previewRow() || { first_name: L('sample_first', 'Alex'), last_name: L('sample_last', 'Rivera'), name: L('sample_name', 'Alex Rivera'), company_name: '' };
    const fieldLabel = { first_name: () => L('f_first', 'First name'), last_name: () => L('f_last', 'Last name'), name: () => L('f_name', 'Full name'), company_name: () => L('f_company', 'Company') };

    // ---- Drawing ----
    function whoHtml(){
      const list = included(), out = exclusions(state.rows), outTotal = out.reduce((n, e) => n + e.n, 0), unticked = state.rows.filter((r) => !r.excluded && state.unticked.has(r.key)).length;
      const canEdit = state.phase === 'compose';
      return `<section class="fmbl-card" data-bl-who aria-labelledby="fmblWho">
        <div class="fmbl-card-head"><h3 id="fmblWho">${esc(L('who', 'Who gets it'))}</h3>${state.rows.some((r) => !r.excluded) ? `<button type="button" class="fmbl-btn is-link" data-bl-list aria-expanded="${state.listOpen}">${esc(state.listOpen ? L('hide_list', 'Hide the list') : L('see_list', 'See the list'))}</button>` : ''}</div>
        <div class="fmbl-count"><strong data-bl-count>${esc(people(list.length))}</strong>${unticked ? `<span>${esc(L('unticked', '{n} unticked', { n: count(unticked) }))}</span>` : ''}</div>
        <p class="fmbl-source"><i class="fas ${selection.source?.kind === 'stage' ? 'fa-table-columns' : selection.source?.kind === 'view' ? 'fa-filter' : 'fa-hand-pointer'}" aria-hidden="true"></i>${esc(sourceLabel(selection.source))} · ${esc(L('selected', '{n} selected', { n: count(subjects.length) }))}</p>
        ${outTotal ? `<div class="fmbl-out" data-bl-out><div class="fmbl-card-head"><span class="fmbl-out-title" style="flex:1">${esc(L('left_out', '{n} left out automatically', { n: count(outTotal) }))}</span><button type="button" class="fmbl-btn is-link" data-bl-out-toggle aria-expanded="${state.outOpen}">${esc(state.outOpen ? L('hide', 'Hide') : L('show_who', 'Show who'))}</button></div><ul>${out.map((e) => `<li data-bl-reason="${esc(e.reason)}"><span>${esc(reasonLabel(e.reason))}</span><b>${esc(count(e.n))}</b></li>`).join('')}</ul></div>` : ''}
        ${state.listOpen || state.outOpen ? `<ul class="fmbl-list" data-bl-rows>${state.rows.filter((r) => state.listOpen ? true : !!r.excluded).filter((r) => state.outOpen || !r.excluded).map((row) => row.excluded
          ? `<li class="is-out" data-bl-row="${esc(row.key)}"><div class="fmbl-who"><b>${esc(row.name || L('no_name', 'No name'))}</b><span>${esc(row.address || '')}</span></div><span class="fmbl-why">${esc(reasonLabel(row.excluded))}</span></li>`
          : `<li data-bl-row="${esc(row.key)}"><label><input type="checkbox" data-bl-tick="${esc(row.key)}" ${state.unticked.has(row.key) ? '' : 'checked'} ${canEdit ? '' : 'disabled'}><div class="fmbl-who"><b>${esc(row.name || L('no_name', 'No name'))}</b><span>${esc(row.address)}</span></div></label></li>`).join('')}</ul>` : ''}
      </section>`;
    }
    function chipsHtml(){
      return `<div class="fmbl-chips" role="group" aria-label="${esc(L('insert', 'Insert a field'))}"><span>${esc(L('insert', 'Insert a field'))}</span>${MERGE_FIELDS.map((f) => `<button type="button" class="fmbl-chip" data-bl-field="${f}">${esc(fieldLabel[f]())}</button>`).join('')}</div>`;
    }
    function meterHtml(){
      if (!isSms) return '';
      const rendered = renderMerge(state.message.body, sample()), c = smsCount(rendered);
      return `<div class="fmbl-meter ${c.segments > 1 || c.characters > SMS_MAX ? 'is-warn' : ''}" data-bl-meter aria-live="polite"><span>${esc(L('chars', '{n} characters', { n: count(c.characters) }))}${c.unicode ? ` · ${esc(L('unicode', 'emoji or special characters: {n} a part', { n: c.perSegment }))}` : ''}</span><span>${esc(c.segments === 1 ? L('one_segment', '1 segment') : L('segments', '{n} segments', { n: count(c.segments) }))}</span></div>`;
    }
    function previewHtml(){
      const row = previewRow(), r = sample(), list = included();
      const head = `<div class="fmbl-preview-head"><i class="fas fa-eye" aria-hidden="true"></i><span class="fmbl-grow">${esc(row ? L('preview_for', 'Preview for {name}', { name: row.name || row.address }) : L('preview_sample', 'Preview'))}</span>${list.length > 1 ? `<button type="button" class="fmbl-btn is-small" data-bl-prev aria-label="${esc(L('prev', 'Previous person'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button><button type="button" class="fmbl-btn is-small" data-bl-next aria-label="${esc(L('next', 'Next person'))}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>` : ''}</div>`;
      if (isSms) {
        const body = renderMerge(state.message.body, r);
        return `<div class="fmbl-preview" data-bl-preview>${head}<div class="fmbl-phone"><div class="fmbl-phone-to">${esc(row ? row.address : '')}</div><div class="fmbl-bubble ${body ? '' : 'is-empty'}" data-bl-bubble>${esc(body || L('bubble_empty', 'Your text shows here'))}</div></div></div>`;
      }
      return `<div class="fmbl-preview" data-bl-preview>${head}<div class="fmbl-mail"><div class="fmbl-mail-head"><span>${esc(L('to', 'To'))}: ${esc(row ? row.address : '')}</span><b data-bl-mail-subject>${esc(renderMerge(state.message.subject, r) || L('subject_empty', '(no subject)'))}</b></div>
        <div class="fmbl-mail-body" data-bl-mail-body>${esc(renderMerge(state.message.body, r) || L('body_empty', 'Your email shows here'))}</div>
        <div class="fmbl-mail-foot" data-bl-footer>${esc(L('email_footer', 'To stop getting marketing email from us, use this link:'))} <u>${esc(L('unsubscribe_link', 'unsubscribe link'))}</u></div></div>
        <p class="fmbl-note">${esc(L('email_rules', 'Each person gets their own email. The unsubscribe line is always added, and people who used it are left out.'))}</p></div>`;
    }
    function whatHtml(){
      const locked = state.phase !== 'compose';
      const sender = isSms && state.senders.length > 1 ? `<label class="fmbl-field">${esc(L('from', 'From'))}<select data-bl-sender ${locked ? 'disabled' : ''}>${state.senders.map((s) => `<option value="${esc(s.id)}" ${s.id === state.senderId ? 'selected' : ''}>${esc(s.label === s.address ? s.address : `${s.label} · ${s.address}`)}</option>`).join('')}</select></label>` : '';
      return `<section class="fmbl-card" data-bl-what aria-labelledby="fmblWhat">
        <div class="fmbl-card-head"><h3 id="fmblWhat">${esc(isSms ? L('the_text', 'The text') : L('the_email', 'The email'))}</h3></div>
        ${sender}
        ${isSms ? '' : `<label class="fmbl-field">${esc(L('subject', 'Subject'))}<input type="text" data-bl-subject maxlength="${SUBJECT_MAX}" value="${esc(state.message.subject)}" ${locked ? 'disabled' : ''}></label>`}
        <label class="fmbl-field">${esc(L('message', 'Message'))}<textarea data-bl-body rows="${isSms ? 4 : 7}" maxlength="${isSms ? SMS_MAX : EMAIL_MAX}" placeholder="${esc(isSms ? L('sms_ph', 'Hi {{first_name}}, …') : L('email_ph', 'Hi {{first_name}},'))}" ${locked ? 'disabled' : ''}>${esc(state.message.body)}</textarea></label>
        ${locked ? '' : chipsHtml()}
        ${meterHtml()}
        ${state.note ? `<p class="fmbl-note" data-bl-note><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ${esc(state.note)}</p>` : ''}
        ${previewHtml()}
      </section>`;
    }
    function whenHtml(){
      const locked = state.phase !== 'compose';
      const min = new Date(Date.now() + 5 * 60000); min.setSeconds(0, 0);
      const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      return `<section class="fmbl-card" data-bl-when aria-labelledby="fmblWhen">
        <div class="fmbl-card-head"><h3 id="fmblWhen">${esc(L('when', 'When'))}</h3></div>
        ${state.canSchedule ? `<div class="fmbl-when" role="group" aria-labelledby="fmblWhen">
          <button type="button" class="fmbl-seg" data-bl-mode="now" aria-pressed="${state.when.mode === 'now'}" ${locked ? 'disabled' : ''}><i class="fas fa-paper-plane" aria-hidden="true"></i>${esc(L('now', 'Send now'))}</button>
          <button type="button" class="fmbl-seg" data-bl-mode="later" aria-pressed="${state.when.mode === 'later'}" ${locked ? 'disabled' : ''}><i class="fas fa-clock" aria-hidden="true"></i>${esc(L('later', 'Schedule'))}</button>
        </div>` : `<p class="fmbl-note" data-bl-now><i class="fas fa-paper-plane" aria-hidden="true"></i> ${esc(L('now_only', 'It goes out as soon as you press Send.'))}</p>`}
        ${state.when.mode === 'later' ? `<label class="fmbl-field">${esc(L('at', 'Date and time'))}<input type="datetime-local" data-bl-at min="${local(min)}" value="${esc(state.when.at)}" ${locked ? 'disabled' : ''}></label>` : ''}
        ${isSms ? `<p class="fmbl-note">${esc(L('sms_rules', 'Texts go out at the pace your line allows, during your sending hours.'))}</p>` : ''}
      </section>`;
    }
    function footHtml(){
      const n = included().length, later = state.when.mode === 'later';
      if (state.phase === 'confirm') {
        const at = later ? dateTime(new Date(Date.parse(state.when.at)).toISOString()) : '';
        return `<div class="fmbl-dock"><section class="fmbl-card fmbl-confirm" data-bl-confirm role="group" aria-labelledby="fmblConfirm">
          <h4 id="fmblConfirm">${esc(later ? (isSms ? L('confirm_sms_later', 'Text {people} on {time}?', { people: people(n), time: at }) : L('confirm_email_later', 'Email {people} on {time}?', { people: people(n), time: at })) : (isSms ? L('confirm_sms', 'Text {people} now?', { people: people(n) }) : L('confirm_email', 'Email {people} now?', { people: people(n) })))}</h4>
          <p class="fmbl-note">${esc(L('confirm_note', 'Once it starts it cannot be taken back.'))}</p>
          ${state.sendError ? `<p class="fmbl-error" role="alert" data-bl-send-error>${esc(state.sendError)}</p>` : ''}
          <div class="fmbl-foot"><button type="button" class="fmbl-btn" data-bl-back>${esc(L('back', 'Back'))}</button><button type="button" class="fmbl-btn is-primary" data-bl-go>${esc(later ? L('go_schedule', 'Yes, schedule it') : L('go_send', 'Yes, send it'))}</button></div>
        </section></div>`;
      }
      if (state.phase === 'sending') return `<section class="fmbl-card" data-bl-progress aria-live="polite"><p class="fmbl-progress">${esc(L('starting', 'Starting…'))}</p></section>`;
      if (state.phase === 'done') return progressHtml();
      return `<div class="fmbl-dock">${state.error ? `<p class="fmbl-error" role="alert" data-bl-error>${esc(state.error)}</p>` : ''}<div class="fmbl-foot"><span class="fmbl-grow"></span><button type="button" class="fmbl-btn is-primary" data-bl-send ${n ? '' : 'disabled'}>${esc(later ? L('schedule_for', 'Schedule for {people}', { people: people(n) }) : (isSms ? L('text_people', 'Text {people}', { people: people(n) }) : L('email_people', 'Email {people}', { people: people(n) })))}</button></div></div>`;
    }
    function progressHtml(){
      const launched = state.launched, p = state.progress;
      if (launched?.scheduledFor && Date.parse(launched.scheduledFor) > Date.now() && !(p && (p.sent || p.failed))) {
        return `<section class="fmbl-card" data-bl-progress><p class="fmbl-progress" data-bl-scheduled><i class="fas fa-clock" aria-hidden="true"></i> ${esc(L('scheduled', 'Scheduled for {time}', { time: dateTime(launched.scheduledFor) }))}</p><p class="fmbl-note">${esc(L('scheduled_note_event', '{people} will get it then. It is on the schedule: move or delete it there to change or cancel it.', { people: people(launched.recipients) }))}</p></section>`;
      }
      const total = p?.total || launched?.recipients || 0, sent = p?.sent || 0, failed = p?.failed || 0, skipped = p?.skipped || 0;
      const pct = (n) => total ? Math.min(100, Math.round((n / total) * 100)) : 0;
      const reasons = Object.entries(obj(p?.reasons)).filter(([, n]) => Number(n) > 0);
      return `<section class="fmbl-card" data-bl-progress aria-live="polite">
        <p class="fmbl-progress" data-bl-progress-line>${esc(p?.finished ? L('finished', 'Finished: {sent} of {total} sent', { sent: count(sent), total: count(total) }) : L('progress', '{sent} of {total} sent', { sent: count(sent), total: count(total) }))}</p>
        <div class="fmbl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${sent}"><i style="width:${pct(sent)}%"></i><i class="is-failed" style="width:${pct(failed)}%"></i></div>
        ${failed || skipped ? `<div class="fmbl-out" data-bl-failures><ul>${failed ? `<li><span>${esc(L('failed_n', 'Failed'))}</span><b data-bl-failed>${esc(count(failed))}</b></li>` : ''}${skipped ? `<li><span>${esc(L('skipped_n', 'Skipped when sending'))}</span><b>${esc(count(skipped))}</b></li>` : ''}${reasons.map(([reason, n]) => `<li><span>${esc(reasonLabel(reason))}</span><b>${esc(count(n))}</b></li>`).join('')}</ul></div>` : ''}
        ${p?.lastError ? `<p class="fmbl-error">${esc(p.lastError)}</p>` : ''}
        ${p?.finished ? '' : `<p class="fmbl-note">${esc(isSms ? L('sending_sms', 'Texts go out at the pace your line allows. You can close this; it keeps going.') : L('sending_email', 'Emails go out a few at a time. You can close this; it keeps going.'))}</p>`}
      </section>`;
    }
    function draw(){
      if (state.destroyed) return;
      if (state.loading) return;
      const active = document.activeElement && el.contains(document.activeElement) ? (document.activeElement.matches('[data-bl-body]') ? '[data-bl-body]' : document.activeElement.matches('[data-bl-subject]') ? '[data-bl-subject]' : '') : '';
      const caret = active ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
      el.innerHTML = `${whoHtml()}${whatHtml()}${state.phase === 'done' ? '' : whenHtml()}${footHtml()}`;
      if (active) { const field = el.querySelector(active); if (field) { field.focus({ preventScroll: true }); try { field.setSelectionRange(caret[0], caret[1]); } catch (_) {} } }
    }
    /** Only the parts that follow the message, so typing never loses the caret. */
    function redrawLive(){
      const meter = el.querySelector('[data-bl-meter]'); if (meter) meter.outerHTML = meterHtml();
      const preview = el.querySelector('[data-bl-preview]'); if (preview) preview.outerHTML = previewHtml();
    }

    // ---- Editing ----
    let lastField = null;
    el.addEventListener('focusin', (event) => { if (event.target.matches('[data-bl-body],[data-bl-subject]')) lastField = event.target; });
    el.addEventListener('input', (event) => {
      const t = event.target;
      if (t.matches('[data-bl-body]')) state.message.body = t.value;
      else if (t.matches('[data-bl-subject]')) state.message.subject = t.value;
      else return;
      state.error = ''; el.querySelector('[data-bl-error]')?.remove(); redrawLive();
    });
    el.addEventListener('change', (event) => {
      const t = event.target;
      if (t.matches('[data-bl-tick]')) { if (t.checked) state.unticked.delete(t.dataset.blTick); else state.unticked.add(t.dataset.blTick); state.previewAt = 0; draw(); return; }
      if (t.matches('[data-bl-at]')) { state.when.at = t.value; state.error = ''; draw(); return; }
      if (t.matches('[data-bl-sender]')) { state.senderId = t.value; }
    });
    el.addEventListener('click', (event) => {
      const b = event.target.closest('button'); if (!b || !el.contains(b)) return;
      if (b.dataset.blField) {
        const field = lastField?.isConnected ? lastField : el.querySelector('[data-bl-body]'); if (!field) return;
        const token = `{{${b.dataset.blField}}}`, at = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? at;
        field.value = field.value.slice(0, at) + token + field.value.slice(end);
        if (field.matches('[data-bl-subject]')) state.message.subject = field.value; else state.message.body = field.value;
        field.focus(); field.selectionStart = field.selectionEnd = at + token.length; redrawLive(); return;
      }
      if (b.hasAttribute('data-bl-list')) { state.listOpen = !state.listOpen; draw(); return; }
      if (b.hasAttribute('data-bl-out-toggle')) { state.outOpen = !state.outOpen; draw(); return; }
      if (b.hasAttribute('data-bl-prev') || b.hasAttribute('data-bl-next')) { const n = included().length; state.previewAt = (state.previewAt + (b.hasAttribute('data-bl-next') ? 1 : -1) + n) % n; redrawLive(); return; }
      if (b.dataset.blMode && state.canSchedule) { state.when.mode = b.dataset.blMode === 'later' ? 'later' : 'now'; state.error = ''; draw(); if (state.when.mode === 'later') el.querySelector('[data-bl-at]')?.focus(); return; }
      if (b.hasAttribute('data-bl-send')) { askToSend(); return; }
      if (b.hasAttribute('data-bl-back')) { state.phase = 'compose'; state.sendError = ''; draw(); return; }
      if (b.hasAttribute('data-bl-go')) { void send(); }
    });

    function askToSend(){
      const problem = problemOf(state);
      if (problem) { state.error = problem; draw(); el.querySelector('[data-bl-error]')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); return; }
      state.phase = 'confirm'; state.sendError = ''; draw();
      el.querySelector('[data-bl-confirm]')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      el.querySelector('[data-bl-go]')?.focus({ preventScroll: true });
    }
    async function send(){
      if (state.phase !== 'confirm') return;
      const recipients = included(), scheduledFor = state.when.mode === 'later' ? new Date(Date.parse(state.when.at)).toISOString() : '';
      state.phase = 'sending'; draw();
      try {
        const sender = state.senders.find((s) => s.id === state.senderId) || state.senders[0];
        const label = isSms ? L('label_sms', '{crm} text, {date}', { crm: term('crm.settings_tab', 'CRM'), date: new Date().toLocaleDateString() }) : L('label_email', '{crm} email, {date}', { crm: term('crm.settings_tab', 'CRM'), date: new Date().toLocaleDateString() });
        const launched = await (options.launch || launch)({ orgId, channel, contacts: recipients.map((r) => ({ project_id: text(r.project_id), contact_id: text(r.contact_id) })), message: { subject: text(state.message.subject), body: text(state.message.body) }, scheduledFor, sender, label });
        state.launched = { ...launched, scheduledFor, recipients: recipients.length };
        state.phase = 'done'; draw();
        const outcome = { status: scheduledFor ? 'scheduled' : 'sent', channel, id: launched.id, recipients: recipients.length, ...(scheduledFor ? { scheduled_for: scheduledFor } : {}) };
        settle(outcome);
        if (ctx?.say) { try { ctx.say(scheduledFor ? L('said_scheduled', 'I scheduled it for {people} on {time}.', { people: people(recipients.length), time: dateTime(scheduledFor) }) : (state.channel === 'sms' ? L('said_started', 'I started it for {people}. It goes out at the pace your line allows; the progress is below.', { people: people(recipients.length) }) : L('said_started_email', 'I started it for {people}; the progress is below.', { people: people(recipients.length) })), { bl_state: scheduledFor ? 'scheduled' : 'sent' }); } catch (_) {} }
        watch();
      } catch (error) {
        state.phase = 'confirm'; state.sendError = text(error?.message) || L('failed', 'That did not work. Try again.'); draw();
      }
    }
    let poll = null;
    function watch(){
      const id = state.launched?.id; if (!id) return;
      const tick = async () => {
        if (state.destroyed) return;
        try {
          const p = progressOf(await (options.report || report)(orgId, channel, id));
          const changed = JSON.stringify(p) !== JSON.stringify(state.progress);
          state.progress = p;
          if (changed) { const box = el.querySelector('[data-bl-progress]'); if (box) box.outerHTML = progressHtml(); else draw(); }
          if (p.finished) poll?.stop?.();
        } catch (_) { /* the next tick tries again */ }
      };
      void tick();
      poll = root.PlatformAttention?.every ? root.PlatformAttention.every(3000, tick) : (() => { const t = setInterval(tick, 3000); return { stop: () => clearInterval(t) }; })();
    }

    const ready = (async () => {
      if (!subjects.length) { state.rows = []; state.loading = false; draw(); return; }
      state.rows = await loadRecipients(orgId, channel, subjects);
      state.loading = false; draw();
    })().catch((error) => { state.loading = false; el.innerHTML = `<p class="fmbl-error" role="alert">${esc(text(error?.message) || L('load_failed', 'The people could not be read.'))}</p>`; throw error; });
    ready.catch(() => {});
    return {
      ready, result,
      get state(){ return state; },
      /** The agent's draft (the `blast_draft` render). */
      applyDraft(draft, note){
        if (state.phase !== 'compose') return false;
        const d = obj(draft);
        if ('body' in d) state.message.body = text(d.body);
        if (!isSms && 'subject' in d) state.message.subject = text(d.subject);
        state.note = text(note); state.error = '';
        draw(); return true;
      },
      /** What the agent is told each turn (ui_context scalars, at most 200 characters each). */
      context(){
        const cut = (v) => text(v).slice(0, 200), out = exclusions(state.rows);
        return {
          bl_channel: channel, bl_count: String(included().length), bl_source: cut(sourceLabel(selection.source)),
          bl_excluded: cut(out.map((e) => `${e.n} ${reasonLabel(e.reason).toLowerCase()}`).join(', ') || 'none'),
          bl_subject: cut(state.message.subject), bl_body: cut(state.message.body),
          bl_when: state.when.mode === 'later' && state.when.at ? cut(dateTime(new Date(Date.parse(state.when.at)).toISOString())) : 'now',
          bl_state: state.phase === 'done' ? (state.launched?.scheduledFor ? 'scheduled' : 'sent') : state.phase
        };
      },
      refresh(){ draw(); },
      close(){ if (!state.launched) settle({ status: 'closed', channel }); },
      destroy(){ state.destroyed = true; poll?.stop?.(); if (!state.launched) settle({ status: 'closed', channel }); el.innerHTML = ''; el.classList.remove('fmbl'); }
    };
  }

  // ---- The agent around it: the agentic flow, or the form alone ----------------------------------------------------
  const loading = new Map();
  function need(path, ready, version){
    if (ready()) return Promise.resolve();
    if (!loading.has(path)) loading.set(path, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = SCRIPT_SRC ? new URL(`../${path}?v=${version}`, SCRIPT_SRC).href : `/libraries/${path}?v=${version}`;
      tag.onload = () => ready() ? resolve() : reject(new Error(L('load_failed', 'The blast could not be loaded.')));
      tag.onerror = () => { tag.remove(); loading.delete(path); reject(new Error(L('load_failed', 'The blast could not be loaded.'))); };
      document.head.appendChild(tag);
    }));
    return loading.get(path);
  }
  const needPlayer = () => need('flows/agentic.js', () => !!root.FirstMateAgenticFlow?.open, FLOWS_VERSION).then(() => root.FirstMateAgenticFlow);
  const isNarrow = (el) => (el?.getBoundingClientRect?.().width || root.innerWidth) < 720;
  /** Gets a blast ready to open at once (the player and the flow); a menu calls it when Text or Email becomes likely. */
  function preload(orgId){
    orgId = text(orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    if (!orgId || !root.PlatformAssistant?.workspace) return Promise.resolve();
    return needPlayer().then((Flow) => Flow?.preload?.(orgId, FLOW_ID)).then(() => undefined, () => undefined);
  }
  const titleOf = (channel) => channel === 'email' ? L('title_email', 'Email blast') : L('title_sms', 'Text blast');

  function mountIn(el, options, { inSheet = false, close = null } = {}){
    ensureStyles();
    const orgId = text(options.organizationId || options.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    if (!orgId) throw new Error('An organization is required.');
    const channel = options.channel === 'email' ? 'email' : 'sms';
    let form = null, player = null, watch = null, destroyed = false, failedOver = false, settle;
    const result = new Promise((resolve) => { settle = resolve; });
    const adopt = (f) => { form = f; f.result.then((r) => settle(r)); };
    /** The form alone: a new one, or (`body` given) the one already drawn, moved out of a player that could not open. */
    const solo = (headed, extra, body = null) => {
      const box = document.createElement('div');
      box.className = 'fmbl-solo';
      if (headed) box.innerHTML = `<div class="fmbl-solo-head"><h2>${esc(titleOf(channel))}</h2>${close ? `<button type="button" class="fmbl-btn is-link" data-bl-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</div>`;
      const fresh = !body;
      body = body || document.createElement('div');
      box.append(body); el.replaceChildren(box);
      box.querySelector('[data-bl-close]')?.addEventListener('click', () => close?.());
      if (fresh) adopt(createForm(body, { ...options, ...extra })); else form?.refresh();
    };
    const start = async () => {
      // Not set up: nothing is drawn; the caller's Set up pill runs the channel's setup flow (this flow never sets up).
      const setup = options.setup || await check({ channel, organizationId: orgId });
      if (destroyed) return;
      if (setup.status !== 'ready') { settle({ status: setup.status === 'not_allowed' ? 'not_allowed' : 'needs_setup', channel, reason: text(setup.reason) }); return; }
      const extra = { senders: arr(setup.senders), schedule: setup.schedule === true };
      const key = `${channel}.${shortId()}`;
      if (options.agent === false || !root.PlatformAssistant?.workspace) { if (!destroyed) solo(inSheet, extra); return; }
      const Flow = await needPlayer().catch(() => null);
      if (!Flow || destroyed) { if (!destroyed) solo(inSheet, extra); return; }
      if (destroyed) return;
      const box = document.createElement('div');
      let say = null;
      adopt(createForm(box, { ...options, ...extra }, { say: (message, context) => say?.(message, context) }));
      const play = (wide) => {
        if (destroyed) return;
        if (player) { const old = player; player = null; try { old.close({ quiet: true }); } catch (_) {} }
        el.replaceChildren();
        el.dataset.blLayout = wide ? 'side' : 'chat';
        // Wide (the box's own width): the conversation on one side and the form on the other from the start. Narrow:
        // the form in the conversation, as on a phone. `fast`: the opening line and the form show at once.
        player = Flow.open(el, {
          orgId, flowId: FLOW_ID, subject: { blast_key: key }, inChat: !wide, phone: !wide, fast: true, ...(wide ? { open: WIDGET } : {}),
          title: titleOf(channel),
          widgets: { [WIDGET]: {
            label: channel === 'email' ? L('widget_email', 'Email') : L('widget_sms', 'Text'), size: 'normal', phone: 'inline',
            mount(host, ctx){ say = ctx?.say ? (message, context) => ctx.say(message, context) : null; host.replaceChildren(box); return { refresh(){ form?.refresh(); }, destroy(){ if (box.parentNode === host) box.remove(); } }; }
          } },
          getContext: () => form?.context?.() || {},
          onReply(message){
            const render = arr(message?.data?.renders).find((r) => r?.type === DRAFT_RENDER);
            if (render) setTimeout(() => form?.applyDraft(render.draft, render.note), 0);
          },
          // No flow here, or no assistant: the same form alone, with what was already typed.
          onError(){ if (destroyed || failedOver) return; failedOver = true; watch?.disconnect(); const was = player; player = null; try { was?.close?.({ quiet: true }); } catch (_) {} delete el.dataset.blLayout; solo(inSheet, extra, box); },
          onClose(){ if (!destroyed && player) close?.(); }
        });
      };
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      if (destroyed) return;
      let wide = !isNarrow(el);
      play(wide);
      if (typeof ResizeObserver === 'function') {
        watch = new ResizeObserver(() => { const now = !isNarrow(el); if (now !== wide && !destroyed && !failedOver) { wide = now; play(wide); } });
        watch.observe(el);
      }
    };
    start().catch((error) => { if (!destroyed) el.innerHTML = `<p class="fmbl-error" role="alert">${esc(text(error?.message) || L('load_failed', 'The blast could not be loaded.'))}</p>`; });
    return {
      result,
      get form(){ return form; },
      refresh(){ form?.refresh(); },
      destroy(){ destroyed = true; watch?.disconnect(); const was = player; player = null; try { was?.close?.({ quiet: true }); } catch (_) {} form?.destroy?.(); settle({ status: 'closed', channel }); el.replaceChildren(); delete el.dataset.blLayout; }
    };
  }

  function finish(options, promise){
    let called = false;
    return promise.then((outcome) => { if (!called) { called = true; try { options.onDone?.(outcome); } catch (error) { console.warn('[blast] onDone failed', error); } } return outcome; });
  }
  /** In place (a panel, a page): the host's own box, no window. */
  function mount(el, options = {}){
    if (!(el instanceof Element)) throw new Error('A host element is required.');
    const view = mountIn(el, options);
    return { destroy: view.destroy, refresh: view.refresh, get form(){ return view.form; }, result: finish(options, view.result) };
  }

  let opened = 0;
  /** Over the page: a window when the overlay is wide, a bottom tray when it is narrow. Not set up: nothing opens. */
  function open(options = {}){
    ensureStyles();
    const channel = options.channel === 'email' ? 'email' : 'sms';
    const id = `fmbl-${++opened}`;
    const overlay = document.createElement('div');
    overlay.className = 'fmbl-overlay';
    overlay.dataset.fmblOverlay = channel;
    overlay.innerHTML = `<div class="fmbl-frame"><div class="fmbl-sheet" role="dialog" aria-modal="true" aria-label="${esc(titleOf(channel))}" tabindex="-1"><div class="fmbl-grab" aria-hidden="true"></div><div class="fmbl-sheet-body"></div></div></div>`;
    const sheet = overlay.querySelector('.fmbl-sheet');
    applyStyle(sheet, options.style);
    const before = document.activeElement;
    let closed = false, view = null, handle = null;
    const remove = () => { if (closed) return; closed = true; view?.destroy(); overlay.remove(); try { options.onClose?.(); } catch (_) {} if (before?.focus && before.isConnected) before.focus(); };
    const close = () => (handle?.close ? handle.close('close') : remove());
    // A click outside never throws a message away: only the X, Escape or the phone's back close it.
    overlay.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !handle) { event.stopPropagation(); close(); } });
    const body = overlay.querySelector('.fmbl-sheet-body');
    // Checked first, so a channel that is not set up opens nothing.
    const setup = check({ channel, organizationId: options.organizationId || options.orgId });
    const result = finish(options, setup.then((answer) => {
      if (answer.status !== 'ready') return { status: answer.status === 'not_allowed' ? 'not_allowed' : 'needs_setup', channel, reason: answer.reason };
      document.body.appendChild(overlay);
      handle = root.Portal?.modals?.register?.(overlay, { id, closeOnBackdrop: false, onClose: remove });
      view = mountIn(body, { ...options, setup: answer }, { inSheet: true, close });
      requestAnimationFrame(() => overlay.classList.add('is-open'));
      sheet.focus({ preventScroll: true });
      return view.result;
    }, (error) => { console.warn('[blast] setup check failed', error); return { status: 'needs_setup', channel, reason: 'unknown' }; }));
    return { el: overlay, close, result, get form(){ return view?.form; } };
  }

  // ---- The list actions: `text` and `email` on a stage, a view or checked rows open the blast -----------------------
  function register(){
    const FLA = root.FirstMateListActions;
    if (!FLA?.registerHandler) return false;
    const handler = (channel) => async ({ subjects, scope, orgId, context, ui }) => {
      if (!arr(subjects).length) return false;
      // One person on a project: the ordinary conversation on the project, as before.
      if (channel === 'sms' && subjects.length === 1 && subjects[0].type === 'project' && text(subjects[0].project_id)) {
        const project = { id: subjects[0].project_id, ...(text(subjects[0].name) ? { name: subjects[0].name } : {}) };
        const openProject = root.Portal?.modules?.request?.openProject;
        if (openProject) openProject(project, { tab: 'comms' }); else root.dispatchEvent(new CustomEvent('fm:projects:open', { detail: { project, tab: 'comms' } }));
        return false;
      }
      const s = obj(scope);
      const source = { kind: s.kind === 'stage' ? 'stage' : s.kind === 'view' ? 'view' : 'selection', ...(text(s.label || obj(context).label) ? { label: text(s.label || obj(context).label) } : {}), ...(text(s.template_id) ? { template_id: text(s.template_id) } : {}), ...(text(s.stage_id) ? { stage_id: text(s.stage_id) } : {}) };
      const outcome = await open({ channel, organizationId: orgId, selection: { subjects, source } }).result;
      if (outcome.status === 'needs_setup' || outcome.status === 'not_allowed') {
        document.dispatchEvent(new CustomEvent('fm:blast:needs-setup', { detail: { channel, reason: outcome.reason, status: outcome.status } }));
        ui?.toast?.(outcome.status === 'not_allowed' ? L('not_allowed', 'You need permission to send messages to customers.') : (channel === 'email' ? L('setup_email', 'Email is not set up yet. Use Set up to turn it on.') : L('setup_sms', 'Texting is not set up yet. Use Set up to get a line.')), false);
        return false;
      }
      return outcome.status === 'closed' ? false : outcome;
    };
    FLA.registerHandler('text', handler('sms'));
    FLA.registerHandler('email', handler('email'));
    return true;
  }
  // messaging.js registers the old compose first; this replaces it (and waits for the list actions if they load later).
  if (!register()) document.addEventListener('DOMContentLoaded', register, { once: true });

  root.FirstMateBlast = Object.freeze({
    open, mount, check, preload,
    model: Object.freeze({ renderMerge, unknownMergeFields, smsCount, subjectsOf, mergeRecipients, chosen, exclusions, problemOf, progressOf, launch, MERGE_FIELDS })
  });
})();

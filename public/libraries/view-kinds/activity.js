/**
 * Activity (docs/architecture/feed-views.md, "Activity"): what happened, newest first, by day, each line a sentence.
 *
 * SAYS is the one table: event type -> icon, sentence and where a press goes. The server (crm/kinds/activity-events.ts)
 * decides which events are a line and which fold into one; every type it can send has a sentence here, or
 * tests/view-kinds.test.ts fails. The layouts `projects` and `people` put the same lines under their project or person,
 * newest first, a few of each until the rest is asked for. A sentence is whole (`L('activity_...')`), never glued from words.
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || V.has('activity')) return;
  const { esc, text, arr, L } = V;

  // ---- What a line says ------------------------------------------------------------------------------------------
  // A name in a sentence is bold: it is marked before the sentence is made and the marks become <b> after escaping.
  const B0 = '\uE000', B1 = '\uE001';
  const bold = (value) => value ? `${B0}${text(value).replace(/[\uE000\uE001]/g, '')}${B1}` : '';
  const html = (sentence) => esc(sentence).replaceAll(B0, '<b>').replaceAll(B1, '</b>');
  const plain = (sentence) => String(sentence).replaceAll(B0, '').replaceAll(B1, '');
  /** A sentence may start with "the customer": its first letter is a capital. */
  const capital = (sentence) => String(sentence).replace(/^([\uE000]?)(\p{Ll})/u, (_, mark, letter) => mark + letter.toLocaleUpperCase());
  const locale = () => globalThis.PlatformLanguage?.locale?.() || undefined;
  function money(cents, currency){
    const n = Number(cents) / 100; if (!Number.isFinite(n) || !n) return '';
    const digits = Number.isInteger(n) ? 0 : 2;
    try { return n.toLocaleString(locale(), { style:'currency', currency: text(currency).toUpperCase() || 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }); } catch { return n.toFixed(digits); }
  }
  function when(d){
    const at = new Date(text(d.start_at)); if (Number.isNaN(at.getTime())) return '';
    return at.toLocaleString(locale(), { weekday:'short', month:'short', day:'numeric', ...(d.all_day ? {} : { hour:'numeric', minute:'2-digit' }) });
  }
  function worked(seconds){
    const minutes = Math.round(Number(seconds) / 60); if (!(minutes > 0)) return '';
    return minutes < 60 ? L('activity_minutes', '{minutes} min', { minutes }) : L('activity_hours', '{hours} h {minutes} min', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  }
  /** Sentences by who did it: a person here, FirstMate by itself, or nobody to name. Each is asked for only when it is said. */
  const by = (r, person, nobody, auto) => (r.by === 'person' && r.actor_name ? person : r.by === 'auto' ? auto || nobody : nobody)();
  const kindOfFile = (item) => /^image\//.test(text(item.content_type)) ? 'photo' : /^video\//.test(text(item.content_type)) ? 'video' : text(item.content_type) ? 'file' : /photo|image/.test(text(item.detail?.kind)) ? 'photo' : 'file';
  function files(r){
    const kinds = new Set(arr(r.items).map(kindOfFile)), count = r.count;
    if (kinds.size === 1 && kinds.has('photo')) return L('activity_photos', '{count, plural, one {a photo} other {# photos}}', { count });
    if (kinds.size === 1 && kinds.has('video')) return L('activity_videos', '{count, plural, one {a video} other {# videos}}', { count });
    return kinds.has('file') ? L('activity_files', '{count, plural, one {a file} other {# files}}', { count }) : L('activity_photos_videos', '{count} photos and videos', { count });
  }
  const tidied = (person, nobody) => ({ icon:'fa-note-sticky', go:'overview', say: (r, v) => by(r, () => person(v), () => nobody(v)) });
  const paid = { icon:'fa-dollar-sign', tone:'good', go:'payment', sum: (r) => r.total('amount_cents'), say: (r, v) => L('activity_payment_received', '{count, plural, one {Payment received} other {# payments received}}', v) };
  const note = { icon:'fa-note-sticky', go:'overview', say: (r, v) => by(r, () => L('activity_note_by', '{who} wrote {count, plural, one {a note} other {# notes}}', v), () => L('activity_note', '{count, plural, one {A note was written} other {# notes were written}}', v)) };

  // `say(r, v)`: r is the line, v its names ready for a sentence. `sum` is an amount said after it, `more` a few quiet words.
  const SAYS = {
    // Work
    'work.node.completed': { icon:'fa-check', go:'overview', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_steps_by', '{who} finished {count, plural, one {# step} other {# steps}}', v), () => L('activity_steps', '{count, plural, one {# step was finished} other {# steps were finished}}', v), () => L('activity_steps_auto', 'FirstMate marked {count, plural, one {# step} other {# steps}} as done', v))
      : r.node_kind === 'stage' ? by(r, () => L('activity_stage_by', '{who} finished the stage {title}', v), () => L('activity_stage', 'The stage {title} is done', v))
      : by(r, () => L('activity_step_by', '{who} finished {title}', v), () => L('activity_step', '{title} was finished', v), () => L('activity_step_auto', 'FirstMate marked {title} as done', v)), title: () => L('activity_a_step', 'a step') },
    'work.plan.started': { icon:'fa-play', go:'overview', say: (r, v) => L('activity_scope_started', '{title} started', v), title: () => L('activity_the_work', 'the work') },
    'work.plan.completed': { icon:'fa-flag-checkered', tone:'good', go:'overview', say: (r, v) => r.count > 1 ? L('activity_scopes_done', '{count, plural, one {# scope is} other {# scopes are}} finished', v) : L('activity_scope_done', '{title} is finished', v), title: () => L('activity_the_work', 'the work') },
    'work.plan.stage_manually_set': { icon:'fa-arrow-right', go:'overview', say: (r, v) => by(r, () => L('activity_moved_by', '{who} moved it to {stage}', v), () => L('activity_moved', 'It moved to {stage}', v), () => L('activity_moved_auto', 'FirstMate moved it to {stage}', v)) },
    'project.created': { icon:'fa-house', go:'overview', say: (r, v) => by(r, () => L('activity_project_by', '{who} made {count, plural, one {this project} other {# projects}}', v), () => L('activity_project', '{count, plural, one {The project was made} other {# projects were made}}', v)) },
    'project.deleted': { icon:'fa-trash', say: (r, v) => by(r, () => L('activity_project_deleted_by', '{who} deleted {count, plural, one {a project} other {# projects}}', v), () => L('activity_project_deleted', '{count, plural, one {A project was deleted} other {# projects were deleted}}', v)) },
    'project.contact.attached': { icon:'fa-user-plus', go:'overview', say: (r, v) => by(r, () => L('activity_contact_attached_by', '{who} added {count, plural, one {a contact} other {# contacts}} to the project', v), () => L('activity_contact_attached', '{count, plural, one {A contact was added} other {# contacts were added}} to the project', v)) },
    'project.completion.requested': { icon:'fa-clipboard-check', go:'overview', say: (r, v) => by(r, () => L('activity_signoff_asked_by', '{who} asked {customer} to sign off the job', v), () => L('activity_signoff_asked', '{customer} was asked to sign off the job', v), () => L('activity_signoff_asked_auto', 'FirstMate asked {customer} to sign off the job', v)) },
    'project.completion.signed': { icon:'fa-clipboard-check', tone:'good', go:'overview', say: (r, v) => L('activity_signoff', '{customer} signed off the job', v) },
    'project.closeout.completed': { icon:'fa-lock', tone:'good', go:'overview', sum: (r) => r.total('total_cents'), say: (r, v) => by(r, () => L('activity_closed_by', '{who} closed out the project', v), () => L('activity_closed', 'The project was closed out', v)) },
    'project.closeout.reopened': { icon:'fa-lock-open', go:'overview', more: (r) => r.detail.reason, say: (r, v) => by(r, () => L('activity_closeout_reopened_by', '{who} reopened the project', v), () => L('activity_closeout_reopened', 'The project was reopened', v)) },
    'opportunity.won': { icon:'fa-trophy', tone:'good', go:'overview', say: (r, v) => by(r, () => L('activity_won_by', '{who} won the sale', v), () => L('activity_won', 'The sale was won', v)) },
    'opportunity.lost': { icon:'fa-circle-xmark', go:'overview', more: (r) => r.detail.reason, say: (r, v) => by(r, () => L('activity_lost_by', '{who} marked the sale as lost', v), () => L('activity_lost', 'The sale was lost', v)) },
    'opportunity.reopened': { icon:'fa-rotate-left', go:'overview', say: (r, v) => by(r, () => L('activity_sale_reopened_by', '{who} reopened the sale', v), () => L('activity_sale_reopened', 'The sale was reopened', v)) },
    'labor.list.committed': { icon:'fa-helmet-safety', go:'work', sum: (r) => r.total('total_cents'), say: (r, v) => by(r, () => L('activity_work_given_by', '{who} gave the work to {assignee}', v), () => L('activity_work_given', 'The work went to {assignee}', v)) },
    'labor.list.delivered': { icon:'fa-helmet-safety', go:'work', say: (r, v) => L('activity_work_reached', 'The work order reached {assignee}', v) },
    'labor.list.released': { icon:'fa-helmet-safety', go:'work', say: (r, v) => by(r, () => L('activity_work_back_by', '{who} took the work back from {assignee}', v), () => L('activity_work_back', 'The work was taken back from {assignee}', v)) },
    'labor.list.finalized': { icon:'fa-helmet-safety', tone:'good', go:'work', sum: (r) => r.total('total_cents'), say: (r, v) => L('activity_work_done', 'The work of {assignee} is finished', v) },
    'labor.list.reopened': { icon:'fa-helmet-safety', go:'work', more: (r) => r.detail.reason, say: (r, v) => by(r, () => L('activity_work_reopened_by', '{who} reopened the work of {assignee}', v), () => L('activity_work_reopened', 'The work of {assignee} was reopened', v)) },
    'crew.checklist.completed': { icon:'fa-list-check', tone:'good', go:'checklists', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_checklists_by', '{who} finished {count, plural, one {# checklist} other {# checklists}}', v), () => L('activity_checklists', '{count, plural, one {# checklist was finished} other {# checklists were finished}}', v))
      : by(r, () => L('activity_checklist_by', '{who} finished the checklist {title}', v), () => L('activity_checklist', 'The checklist {title} was finished', v)), title: () => '' },
    'punch_list.requested': { icon:'fa-list-ul', go:'checklists', say: (r, v) => by(r, () => L('activity_punch_asked_by', '{who} asked {customer} for a punch list', v), () => L('activity_punch_asked', '{customer} was asked for a punch list', v), () => L('activity_punch_asked_auto', 'FirstMate asked {customer} for a punch list', v)) },
    'punch_list.submitted': { icon:'fa-list-ul', go:'checklists', say: (r, v) => L('activity_punch_sent', '{customer} sent the punch list', v) },
    'punch_list.reopened': { icon:'fa-list-ul', go:'checklists', say: (r, v) => by(r, () => L('activity_punch_reopened_by', '{who} reopened the punch list', v), () => L('activity_punch_reopened', 'The punch list was reopened', v)) },
    'punch_list.work_completed': { icon:'fa-list-check', go:'checklists', say: (r, v) => by(r, () => L('activity_punch_done_by', '{who} finished the punch list', v), () => L('activity_punch_done', 'The punch list is done', v)) },
    'punch_list.accepted': { icon:'fa-list-check', tone:'good', go:'checklists', say: (r, v) => L('activity_punch_accepted', '{customer} accepted the punch list', v) },
    'material.lines.created': { icon:'fa-boxes-stacked', go:'materials', more: (r) => r.detail.line_count && r.count === 1 ? L('activity_items', '{count, plural, one {# item} other {# items}}', { count: Number(r.detail.line_count) }) : '', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_lists_by', '{who} made {count, plural, one {# material list} other {# material lists}}', v), () => L('activity_lists', '{count, plural, one {# material list was made} other {# material lists were made}}', v), () => L('activity_lists_auto', 'FirstMate made {count, plural, one {# material list} other {# material lists}}', v))
      : by(r, () => L('activity_list_by', '{who} made the material list', v), () => L('activity_list', 'The material list was made', v), () => L('activity_list_auto', 'FirstMate made the material list', v)) },
    'material.order.placed': { icon:'fa-cart-shopping', go:'materials', say: (r, v) => by(r, () => L('activity_order_by', '{who} placed {count, plural, one {a material order} other {# material orders}}', v), () => L('activity_order', '{count, plural, one {Materials were ordered} other {# material orders were placed}}', v), () => L('activity_order_auto', 'FirstMate placed {count, plural, one {a material order} other {# material orders}}', v)) },
    'material.delivery.completed': { icon:'fa-truck', tone:'good', go:'materials', say: (r, v) => L('activity_delivery', '{count, plural, one {Materials were delivered} other {# deliveries arrived}}', v) },
    'measurement.report.ordered': { icon:'fa-ruler-combined', go:'measurements', say: (r, v) => by(r, () => L('activity_report_by', '{who} ordered {count, plural, one {a measurement report} other {# measurement reports}}', v), () => L('activity_report', '{count, plural, one {A measurement report was ordered} other {# measurement reports were ordered}}', v), () => L('activity_report_auto', 'FirstMate ordered {count, plural, one {a measurement report} other {# measurement reports}}', v)) },
    'measurement.report.completed': { icon:'fa-ruler-combined', tone:'good', go:'measurements', say: (r, v) => L('activity_report_ready', '{count, plural, one {The measurements are ready} other {# measurement reports are ready}}', v) },
    'media.uploaded': { icon:'fa-camera', go:'photo', say: (r, v) => by(r, () => L('activity_media_by', '{who} added {files}', v), () => L('activity_media', 'Added: {files}', v), () => L('activity_media_auto', 'FirstMate added {files}', v)) },
    'media.shared': { icon:'fa-share-nodes', go:'photo', say: (r, v) => by(r, () => L('activity_media_shared_by', '{who} shared {files} with {customer}', v), () => L('activity_media_shared', 'Shared with {customer}: {files}', v)) },
    'note.created': note, 'project.note.created': note,
    'project.note.shared': tidied((v) => L('activity_note_shared_by', '{who} shared {count, plural, one {a note} other {# notes}}', v), (v) => L('activity_note_shared', '{count, plural, one {A note was shared} other {# notes were shared}}', v)),
    'project.note.edited': tidied((v) => L('activity_note_edited_by', '{who} changed a note', v), (v) => L('activity_note_edited', 'A note was changed', v)),
    'project.note.deleted': tidied((v) => L('activity_note_deleted_by', '{who} deleted a note', v), (v) => L('activity_note_deleted', 'A note was deleted', v)),
    'project.note.restored': tidied((v) => L('activity_note_restored_by', '{who} brought back a note', v), (v) => L('activity_note_restored', 'A note was brought back', v)),
    'project.note.pinned': tidied((v) => L('activity_note_pinned_by', '{who} pinned a note', v), (v) => L('activity_note_pinned', 'A note was pinned', v)),
    'project.note.unpinned': tidied((v) => L('activity_note_unpinned_by', '{who} unpinned a note', v), (v) => L('activity_note_unpinned', 'A note was unpinned', v)),

    // Leads and people
    'lead.received': { icon:'fa-user-plus', tone:'good', go:'overview', more: (r) => r.count === 1 ? SOURCES[text(r.detail.source_kind)]?.() || '' : '', say: (r, v) => r.count > 1 ? L('activity_leads', '{count, plural, one {# new lead} other {# new leads}}', v) : v.lead ? L('activity_lead', 'New lead: {lead}', v) : L('activity_a_lead', 'A new lead', v) },
    'lead.form.submitted': { icon:'fa-rectangle-list', go:'overview', more: (r) => r.detail.form_name, say: (r, v) => L('activity_form', '{customer} filled in a form', v) },
    'lead.instant_estimate.generated': { icon:'fa-calculator', go:'overview', sum: (r) => r.count > 1 ? '' : [r.detail.low_cents, r.detail.high_cents].map((n) => money(n, r.detail.currency)).filter(Boolean).join(' – '), say: (r, v) => L('activity_estimate', '{customer} got {count, plural, one {an instant estimate} other {# instant estimates}}', v) },
    'lead.conversation': { icon:'fa-comment', go:'comms', say: (r, v) => r.count > 1 ? L('activity_lead_talks', '{customer} was in touch {count, plural, one {# time} other {# times}}', v) : /CALL/i.test(text(r.detail.channel)) ? L('activity_lead_called', '{customer} called', v) : L('activity_lead_wrote', '{customer} sent a message', v) },
    'canvassing.door.promoted': { icon:'fa-door-open', tone:'good', go:'overview', say: (r, v) => by(r, () => L('activity_door_by', '{who} turned {count, plural, one {a door into a lead} other {# doors into leads}}', v), () => L('activity_door', '{count, plural, one {A door became a lead} other {# doors became leads}}', v)) },
    'canvassing.knock.recorded': { icon:'fa-door-closed', go:'canvassing', more: (r) => r.count === 1 ? r.detail.outcome_label : '', say: (r, v) => r.count > 1 || !v.address
      ? by(r, () => L('activity_knocks_by', '{who} knocked on {count, plural, one {a door} other {# doors}}', v), () => L('activity_knocks', '{count, plural, one {A door was knocked on} other {# doors were knocked on}}', v))
      : by(r, () => L('activity_knock_by', '{who} knocked at {address}', v), () => L('activity_knock', 'Knocked at {address}', v)) },
    'weather.storm.hit': { icon:'fa-cloud-showers-heavy', tone:'bad', go:'canvassing', more: (r) => r.count === 1 && Number(r.detail.doors_hit) ? L('activity_doors', '{count, plural, one {# door} other {# doors}}', { count: Number(r.detail.doors_hit) }) : '', say: (r, v) => r.count === 1 && v.place ? L('activity_storm_at', 'A hailstorm hit {place}', v) : L('activity_storm', '{count, plural, one {A hailstorm} other {# hailstorms}} hit your area', v) },
    'canvassing.territory.assigned': { icon:'fa-map', go:'canvassing', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_areas_by', '{who} handed out {count, plural, one {# area} other {# areas}}', v), () => L('activity_areas', '{count, plural, one {# area was handed out} other {# areas were handed out}}', v))
      : by(r, () => L('activity_area_by', '{who} handed out the area {title}', v), () => L('activity_area', 'The area {title} was handed out', v)), title: () => '' },
    'contact.created': { icon:'fa-user-plus', go:'contact', say: (r, v) => r.count > 1 || !v.name
      ? by(r, () => L('activity_contacts_by', '{who} added {count, plural, one {a contact} other {# contacts}}', v), () => L('activity_contacts', '{count, plural, one {A contact was added} other {# contacts were added}}', v))
      : by(r, () => L('activity_contact_by', '{who} added the contact {name}', v), () => L('activity_contact', 'The contact {name} was added', v)) },
    'contact.merged': { icon:'fa-code-merge', go:'contact', say: (r, v) => by(r, () => L('activity_merged_by', '{who} merged contacts that were the same', v), () => L('activity_merged', 'Contacts that were the same were merged', v), () => L('activity_merged_auto', 'FirstMate merged contacts that were the same', v)) },
    'contact.tagged': { icon:'fa-tag', go:'contact', say: (r, v) => r.count > 1 || !v.tag
      ? by(r, () => L('activity_tags_by', '{who} added {count, plural, one {a tag} other {# tags}} to contacts', v), () => L('activity_tags', '{count, plural, one {A tag was added} other {# tags were added}} to contacts', v))
      : by(r, () => L('activity_tag_by', '{who} tagged a contact {tag}', v), () => L('activity_tag', 'A contact was tagged {tag}', v)) },
    'crm.disposition.recorded': { icon:'fa-pen', go:'overview', more: (r) => r.count === 1 ? r.detail.outcome_label || r.detail.disposition_label : '', say: (r, v) => by(r, () => L('activity_result_by', '{who} wrote down {count, plural, one {a result} other {# results}}', v), () => L('activity_result', '{count, plural, one {A result was written down} other {# results were written down}}', v)) },
    'flow.run.completed': { icon:'fa-diagram-project', go:'overview', say: (r, v) => by(r, () => L('activity_flow_by', '{who} finished a flow', v), () => L('activity_flow', 'A flow was finished', v)) },
    'organization.created': { icon:'fa-building', say: (r, v) => L('activity_company', 'Your company started with FirstMate', v) },
    'organization.user.invited': { icon:'fa-user-plus', go:'people', say: (r, v) => r.count > 1 || !v.person ? L('activity_invites', '{count, plural, one {Someone was invited} other {# people were invited}}', v) : by(r, () => L('activity_invite_by', '{who} invited {person}', v), () => L('activity_invite', '{person} was invited', v)) },
    'organization.user.joined': { icon:'fa-user-check', tone:'good', go:'people', say: (r, v) => by(r, () => L('activity_joined_by', '{who} joined', v), () => L('activity_joined', '{count, plural, one {Someone joined} other {# people joined}}', v)) },
    'tagging.mentioned': { icon:'fa-at', go:'overview', say: (r, v) => by(r, () => L('activity_mention_by', '{who} mentioned someone', v), () => L('activity_mention', 'Someone was mentioned', v)) },

    // Messages and the customer's side
    'call.completed': { icon:'fa-phone', go:'comms', say: (r, v) => by(r, () => r.count > 1 ? L('activity_calls_by', '{who} made {count, plural, one {# call} other {# calls}}', v) : L('activity_call_by', '{who} was on a call with {customer}', v), () => L('activity_calls', '{count, plural, one {A call was made} other {# calls were made}}', v)) },
    'communication.sent': { icon:'fa-paper-plane', go:'comms', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_messages_by', '{who} sent {count, plural, one {# message} other {# messages}}', v), () => L('activity_messages', '{count, plural, one {# message was sent} other {# messages were sent}}', v), () => L('activity_messages_auto', 'FirstMate sent {count, plural, one {# message} other {# messages}}', v))
      : r.detail.channel === 'email'
        ? by(r, () => L('activity_email_by', '{who} emailed {customer}', v), () => L('activity_email', '{customer} was sent an email', v), () => L('activity_email_auto', 'FirstMate emailed {customer}', v))
        : by(r, () => L('activity_text_by', '{who} texted {customer}', v), () => L('activity_text', '{customer} was sent a text', v), () => L('activity_text_auto', 'FirstMate texted {customer}', v)) },
    'communication.auto_replied': { icon:'fa-reply', go:'comms', say: (r, v) => r.count > 1 ? L('activity_replies', 'FirstMate answered {count, plural, one {# message} other {# messages}}', v) : L('activity_reply', 'FirstMate answered {customer}', v) },
    'communication.received': { icon:'fa-comment', go:'comms', say: (r, v) => r.count > 1 ? L('activity_wrote_many', '{customer} sent {count, plural, one {# message} other {# messages}}', v) : r.detail.channel === 'email' ? L('activity_wrote_email', '{customer} sent an email', v) : L('activity_wrote_text', '{customer} sent a text', v) },
    'chat.conversation.started': { icon:'fa-comments', go:'chat', say: (r, v) => L('activity_chat', '{count, plural, one {Someone started a chat on your website} other {# people started a chat on your website}}', v) },
    'chat.offline.message': { icon:'fa-comments', go:'chat', say: (r, v) => L('activity_chat_message', '{count, plural, one {Someone left a message on your website} other {# people left a message on your website}}', v) },
    'chat.ai.handoff': { icon:'fa-comments', go:'chat', say: (r, v) => L('activity_chat_handed', 'FirstMate handed a chat to your team', v) },
    'chat.conversation.linked': { icon:'fa-comments', go:'chat', say: (r, v) => L('activity_chat_linked', 'A chat was put with its customer', v) },
    'chat.conversation.closed': { icon:'fa-comments', go:'chat', say: (r, v) => L('activity_chat_closed', 'A chat ended', v) },
    'portal.visited': { icon:'fa-eye', go:'overview', say: (r, v) => r.count > 1 ? L('activity_portal_times', '{customer} opened their portal {count, plural, one {# time} other {# times}}', v) : L('activity_portal', '{customer} opened their portal', v) },
    'customer.comment.added': { icon:'fa-comment', go:'photo', say: (r, v) => L('activity_comments', '{customer} wrote {count, plural, one {a comment on a photo} other {# comments on photos}}', v) },
    'customer.upload.added': { icon:'fa-upload', go:'photo', say: (r, v) => L('activity_upload', '{customer} sent {count, plural, one {a file} other {# files}}', v) },
    'customer.upload.withdrawn': { icon:'fa-upload', go:'photos', say: (r, v) => L('activity_upload_back', '{customer} took back {count, plural, one {a file} other {# files}}', v) },
    'feedback.request.sent': { icon:'fa-star', go:'overview', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_reviews_by', '{who} asked {count, plural, one {# customer} other {# customers}} for a review', v), () => L('activity_reviews', '{count, plural, one {# customer was asked} other {# customers were asked}} for a review', v), () => L('activity_reviews_auto', 'FirstMate asked {count, plural, one {# customer} other {# customers}} for a review', v))
      : by(r, () => L('activity_review_by', '{who} asked {customer} for a review', v), () => L('activity_review', '{customer} was asked for a review', v), () => L('activity_review_auto', 'FirstMate asked {customer} for a review', v)) },
    'feedback.rating.recorded': { icon:'fa-star', go:'overview', say: (r, v) => Number(r.detail.rating) ? L('activity_rating', '{customer} gave {rating} of {scale} stars', { ...v, rating: Number(r.detail.rating), scale: Number(r.detail.scale) || 5 }) : L('activity_rated', '{customer} gave a rating', v) },
    'feedback.review.link_clicked': { icon:'fa-star', tone:'good', go:'overview', say: (r, v) => L('activity_review_open', '{customer} went to write a review', v) },

    // Documents
    'document.created': { icon:'fa-file-lines', go:'document', say: (r, v) => r.several('document_title') ? by(r, () => L('activity_docs_made_by', '{who} made {count, plural, one {# document} other {# documents}}', v), () => L('activity_docs_made', '{count, plural, one {# document was made} other {# documents were made}}', v), () => L('activity_docs_made_auto', 'FirstMate made {count, plural, one {# document} other {# documents}}', v)) : by(r, () => L('activity_doc_made_by', '{who} made {document}', v), () => L('activity_doc_made', '{document} was made', v), () => L('activity_doc_made_auto', 'FirstMate made {document}', v)) },
    'document.ingested': { icon:'fa-file-arrow-up', go:'document', say: (r, v) => by(r, () => L('activity_doc_added_by', '{who} added {document}', v), () => L('activity_doc_added', '{document} was added', v), () => L('activity_doc_added_auto', 'FirstMate filed {document}', v)) },
    'document.sent': { icon:'fa-paper-plane', go:'document', say: (r, v) => by(r, () => L('activity_doc_sent_by', '{who} sent {document} to {customer}', v), () => L('activity_doc_sent', '{document} was sent to {customer}', v), () => L('activity_doc_sent_auto', 'FirstMate sent {document} to {customer}', v)) },
    'document.viewed': { icon:'fa-eye', go:'document', say: (r, v) => r.count > 1 ? L('activity_doc_opened_times', '{customer} opened {document} {count, plural, one {# time} other {# times}}', v) : L('activity_doc_opened', '{customer} opened {document}', v) },
    'document.signature.accepted': { icon:'fa-signature', go:'document', say: (r, v) => L('activity_doc_signature', '{signer} signed one place in {document}', v) },
    'document.signed': { icon:'fa-signature', tone:'good', go:'document', sum: (r) => money(r.total_cents, r.detail.currency), say: (r, v) => L('activity_doc_signed', '{signer} signed {document}', v) },
    'document.completed': { icon:'fa-file-circle-check', tone:'good', go:'document', say: (r, v) => L('activity_doc_complete', '{document} is complete', v) },
    'document.declined': { icon:'fa-file-circle-xmark', tone:'bad', go:'document', say: (r, v) => L('activity_doc_declined', '{customer} declined {document}', v) },
    'document.signing.expired': { icon:'fa-hourglass-end', go:'document', say: (r, v) => L('activity_doc_expired', 'The time to sign {document} ran out', v) },
    'document.voided': { icon:'fa-ban', go:'document', more: (r) => r.detail.reason, say: (r, v) => by(r, () => L('activity_doc_voided_by', '{who} voided {document}', v), () => L('activity_doc_voided', '{document} was voided', v)) },
    'proposal.created': { icon:'fa-file-lines', go:'docs', say: (r, v) => by(r, () => L('activity_proposal_by', '{who} made {count, plural, one {a proposal} other {# proposals}}', v), () => L('activity_proposal', '{count, plural, one {A proposal was made} other {# proposals were made}}', v)) },
    'proposal.sent': { icon:'fa-paper-plane', go:'docs', say: (r, v) => by(r, () => L('activity_proposal_sent_by', '{who} sent {customer} {count, plural, one {a proposal} other {# proposals}}', v), () => L('activity_proposal_sent', '{customer} was sent {count, plural, one {a proposal} other {# proposals}}', v)) },
    'proposal.viewed': { icon:'fa-eye', go:'docs', say: (r, v) => r.count > 1 ? L('activity_proposal_opened_times', '{customer} opened the proposal {count, plural, one {# time} other {# times}}', v) : L('activity_proposal_opened', '{customer} opened the proposal', v) },
    'proposal.choice.selected': { icon:'fa-hand-pointer', go:'docs', say: (r, v) => L('activity_proposal_choice', '{customer} chose an option in the proposal', v) },
    'proposal.archived': { icon:'fa-box-archive', go:'docs', say: (r, v) => by(r, () => L('activity_proposal_archived_by', '{who} archived {count, plural, one {a proposal} other {# proposals}}', v), () => L('activity_proposal_archived', '{count, plural, one {A proposal was archived} other {# proposals were archived}}', v)) },
    'crew.change_order.created': { icon:'fa-file-pen', go:'docs', say: (r, v) => by(r, () => L('activity_change_by', '{who} started {count, plural, one {a change order} other {# change orders}}', v), () => L('activity_change', '{count, plural, one {A change order was started} other {# change orders were started}}', v)) },

    // Money
    'payment.received': paid, 'document.payment.received': paid, 'proposal.payment.received': paid,
    'payment.failed': { icon:'fa-triangle-exclamation', tone:'bad', go:'payment', sum: (r) => r.total('amount_cents'), more: (r) => r.count === 1 ? r.detail.reason : '', say: (r, v) => L('activity_payment_failed', '{count, plural, one {A payment did not go through} other {# payments did not go through}}', v) },
    'payment.refunded': { icon:'fa-rotate-left', go:'payment', sum: (r) => r.total('amount_cents'), say: (r, v) => by(r, () => L('activity_refund_by', '{who} refunded {count, plural, one {a payment} other {# payments}}', v), () => L('activity_refund', '{count, plural, one {A payment was refunded} other {# payments were refunded}}', v)) },
    'proposal.payment.pay_later': { icon:'fa-clock', go:'money', say: (r, v) => L('activity_pay_later', '{customer} chose to pay later', v) },
    'invoice.created': { icon:'fa-file-invoice-dollar', go:'invoice', sum: (r) => r.total('total_cents'), say: (r, v) => r.count > 1 || !v.number
      ? by(r, () => L('activity_invoices_by', '{who} made {count, plural, one {an invoice} other {# invoices}}', v), () => L('activity_invoices', '{count, plural, one {An invoice was made} other {# invoices were made}}', v), () => L('activity_invoices_auto', 'FirstMate made {count, plural, one {an invoice} other {# invoices}}', v))
      : by(r, () => L('activity_invoice_by', '{who} made invoice {number}', v), () => L('activity_invoice', 'Invoice {number} was made', v), () => L('activity_invoice_auto', 'FirstMate made invoice {number}', v)) },
    'invoice.sent': { icon:'fa-file-invoice-dollar', go:'invoice', sum: (r) => r.total('total_cents'), say: (r, v) => r.count > 1 || !v.number
      ? by(r, () => L('activity_invoices_sent_by', '{who} sent {count, plural, one {an invoice} other {# invoices}}', v), () => L('activity_invoices_sent', '{count, plural, one {An invoice was sent} other {# invoices were sent}}', v), () => L('activity_invoices_sent_auto', 'FirstMate sent {count, plural, one {an invoice} other {# invoices}}', v))
      : by(r, () => L('activity_invoice_sent_by', '{who} sent invoice {number}', v), () => L('activity_invoice_sent', 'Invoice {number} was sent', v), () => L('activity_invoice_sent_auto', 'FirstMate sent invoice {number}', v)) },
    'invoice.voided': { icon:'fa-ban', go:'invoice', more: (r) => r.count === 1 ? r.detail.reason : '', say: (r, v) => r.count > 1 || !v.number
      ? by(r, () => L('activity_invoices_voided_by', '{who} voided {count, plural, one {an invoice} other {# invoices}}', v), () => L('activity_invoices_voided', '{count, plural, one {An invoice was voided} other {# invoices were voided}}', v))
      : by(r, () => L('activity_invoice_voided_by', '{who} voided invoice {number}', v), () => L('activity_invoice_voided', 'Invoice {number} was voided', v)) },
    'invoice.production_hold_changed': { icon:'fa-hand', go:'invoice', say: (r, v) => r.detail.enabled === false || r.detail.enabled === 'false'
      ? by(r, () => L('activity_hold_off_by', '{who} let the work go ahead', v), () => L('activity_hold_off', 'The work can go ahead', v))
      : by(r, () => L('activity_hold_by', '{who} held the work until an invoice is paid', v), () => L('activity_hold', 'The work is held until an invoice is paid', v)) },
    'expense.recorded': { icon:'fa-receipt', go:'money', sum: (r) => r.total('amount_cents'), more: (r) => r.count === 1 ? r.detail.title || r.detail.payee_name : '', say: (r, v) => by(r, () => L('activity_expense_by', '{who} added {count, plural, one {an expense} other {# expenses}}', v), () => L('activity_expense', '{count, plural, one {An expense was added} other {# expenses were added}}', v), () => L('activity_expense_auto', 'FirstMate added {count, plural, one {an expense} other {# expenses}}', v)) },
    'receipt.uploaded': { icon:'fa-receipt', go:'money', say: (r, v) => by(r, () => L('activity_receipt_by', '{who} added {count, plural, one {a receipt} other {# receipts}}', v), () => L('activity_receipt', '{count, plural, one {A receipt was added} other {# receipts were added}}', v)) },
    'payroll.batch.run': { icon:'fa-money-check-dollar', go:'payroll', sum: (r) => r.total('total_cents'), say: (r, v) => by(r, () => L('activity_payroll_by', '{who} ran {count, plural, one {payroll} other {# payrolls}}', v), () => L('activity_payroll', '{count, plural, one {Payroll was run} other {# payrolls were run}}', v), () => L('activity_payroll_auto', 'FirstMate ran {count, plural, one {payroll} other {# payrolls}}', v)) },
    'payroll.batch.paid': { icon:'fa-money-check-dollar', tone:'good', go:'payroll', sum: (r) => r.total('total_cents'), say: (r, v) => by(r, () => L('activity_payroll_paid_by', '{who} marked {count, plural, one {payroll} other {# payrolls}} as paid', v), () => L('activity_payroll_paid', '{count, plural, one {Payroll was paid} other {# payrolls were paid}}', v)) },
    'payroll.earning.accrued': { icon:'fa-money-check-dollar', go:'payroll', sum: (r) => r.total('amount_cents'), say: (r, v) => L('activity_earned', 'Pay was earned', v) },
    'payroll.earnings.changed': { icon:'fa-money-check-dollar', go:'payroll', say: (r, v) => L('activity_earnings_changed', 'What someone is owed changed', v) },

    // Schedule
    'project.event_scheduled': { icon:'fa-calendar-plus', go:'schedule', more: (r) => r.count === 1 ? when(r.detail) : '', say: (r, v) => r.count > 1
      ? by(r, () => L('activity_booked_many_by', '{who} booked {count, plural, one {# appointment} other {# appointments}}', v), () => L('activity_booked_many', '{count, plural, one {# appointment was booked} other {# appointments were booked}}', v), () => L('activity_booked_many_auto', 'FirstMate booked {count, plural, one {# appointment} other {# appointments}}', v))
      : by(r, () => L('activity_booked_by', '{who} booked {title}', v), () => L('activity_booked', '{title} was booked', v), () => L('activity_booked_auto', 'FirstMate booked {title}', v)), title: () => L('activity_an_appointment', 'an appointment') },
    'project.event.started': { icon:'fa-calendar-day', go:'schedule', say: (r, v) => by(r, () => L('activity_event_started_by', '{who} started {title}', v), () => L('activity_event_started', '{title} started', v)), title: () => L('activity_an_appointment', 'an appointment') },
    'project.event.completed': { icon:'fa-calendar-check', tone:'good', go:'schedule', say: (r, v) => by(r, () => L('activity_event_done_by', '{who} finished {title}', v), () => L('activity_event_done', '{title} is over', v)), title: () => L('activity_an_appointment', 'an appointment') },
    'appointment.confirmed': { icon:'fa-calendar-check', tone:'good', go:'schedule', say: (r, v) => L('activity_confirmed', '{customer} confirmed the appointment', v) },
    'appointment.confirmation.declined': { icon:'fa-calendar-xmark', tone:'bad', go:'schedule', say: (r, v) => L('activity_cannot_come', '{customer} cannot make the appointment', v) },
    'recurrence.series.created': { icon:'fa-repeat', go:'schedule', say: (r, v) => by(r, () => L('activity_series_by', '{who} set up the repeating visit {title}', v), () => L('activity_series', 'The repeating visit {title} was set up', v)), title: () => '' },
    'recurrence.series.canceled': { icon:'fa-calendar-xmark', go:'schedule', say: (r, v) => by(r, () => L('activity_series_off_by', '{who} stopped the repeating visit {title}', v), () => L('activity_series_off', 'The repeating visit {title} was stopped', v)), title: () => '' },
    'recurrence.occurrence.completed': { icon:'fa-calendar-check', tone:'good', go:'schedule', say: (r, v) => by(r, () => L('activity_visit_done_by', '{who} finished {count, plural, one {a repeating visit} other {# repeating visits}}', v), () => L('activity_visit_done', '{count, plural, one {A repeating visit is done} other {# repeating visits are done}}', v)) },
    'recurrence.occurrence.skipped': { icon:'fa-forward', go:'schedule', say: (r, v) => by(r, () => L('activity_visit_skipped_by', '{who} skipped {count, plural, one {a repeating visit} other {# repeating visits}}', v), () => L('activity_visit_skipped', '{count, plural, one {A repeating visit was skipped} other {# repeating visits were skipped}}', v)) },
    'crew.clock.in': { icon:'fa-clock', go:'timesheets', say: (r, v) => r.people > 1 ? L('activity_clocked_in_many', '{people, plural, one {# person} other {# people}} clocked in', v) : by(r, () => L('activity_clocked_in_by', '{who} clocked in', v), () => L('activity_clocked_in', 'Someone clocked in', v)) },
    'crew.clock.out': { icon:'fa-clock', go:'timesheets', more: (r) => r.count === 1 ? worked(r.detail.worked_seconds) : '', say: (r, v) => r.people > 1 ? L('activity_clocked_out_many', '{people, plural, one {# person} other {# people}} clocked out', v) : by(r, () => L('activity_clocked_out_by', '{who} clocked out', v), () => L('activity_clocked_out', 'Someone clocked out', v)) }
  };
  /** Where a lead came from, for the sources with a name everyone knows. */
  const SOURCES = {
    web_form: () => L('activity_from_website', 'Website'), embedded_form: () => L('activity_from_website', 'Website'), form: () => L('activity_from_website', 'Website'),
    email_lead: () => L('activity_from_email', 'Email'), referral: () => L('activity_from_referral', 'Referral'), yard_sign: () => L('activity_from_sign', 'Yard sign'), chat: () => L('activity_from_chat', 'Website chat')
  };

  /** A line or one of its parts, ready to be said. */
  function ready(row){
    const items = arr(row.items).length ? row.items : [row], people = new Set(items.map((item) => text(item.actor_id)).filter(Boolean)).size;
    return { ...row, detail: row.detail || {}, items, count: items.length, people, several: (key) => new Set(items.map((item) => text(item[key]))).size > 1,
      total: (key) => money(items.reduce((sum, item) => sum + (Number(item.detail?.[key]) || 0), 0), row.detail?.currency) };
  }
  /** What a line says: { icon, tone, html, text, sum, more, go }, or null for a type without a sentence, which is not shown. */
  function say(row){
    const said = SAYS[text(row.type)]; if (!said) return null;
    const r = ready(row), d = r.detail, customer = text(row.customer_name) || text(d.contact_name);
    const v = {
      count: r.count, people: r.people, who: bold(row.actor_name), customer: bold(customer) || L('activity_the_customer', 'the customer'), signer: bold(row.signer_name || customer) || L('activity_the_customer', 'the customer'),
      title: bold((text(row.type).startsWith('work.') ? row.subject : d.title || d.name || row.subject)) || (said.title ? said.title() : ''), document: bold(row.document_title || d.document_title) || L('activity_a_document', 'a document'), files: said.go === 'photo' ? files(r) : '',
      stage: bold(d.to_stage_title) || L('activity_another_stage', 'another stage'), assignee: bold(d.assignee_name) || L('activity_someone', 'someone'), lead: bold(d.contact_name || d.title || customer), name: bold(d.name), tag: bold(d.tag),
      person: bold(row.about_name), address: bold(d.address), place: bold(d.place), number: bold(d.invoice_number)
    };
    const words = (line, names) => capital(String(said.say(line, names)).replace(/ {2,}/g, ' ').trim()), sentence = words(r, v);
    // A sentence that reads the same for one and for several says how many times.
    const times = r.count > 1 && words({ ...r, count: 1 }, { ...v, count: 1, files: v.files && files({ ...r, count: 1 }) }) === sentence ? L('activity_times', '{count, plural, one {# time} other {# times}}', { count: r.count }) : '';
    return { icon: said.icon, tone: said.tone || '', go: said.go || '', html: html(sentence), text: plain(sentence), words: r.count === 1 ? text(row.words) : '', sum: text(said.sum?.(r)), more: [text(said.more?.(r)), times].filter(Boolean).join(' · ') };
  }

  // ---- Where a line goes -----------------------------------------------------------------------------------------
  const tabOf = (app) => { try { return window.Portal?.projectContentOnly ? null : window.Portal?.tabs?.list?.().find((tab) => tab.app_id === app)?.id || null; } catch { return null; } };
  const goTo = (tab, more = {}) => window.Portal.navigation.navigate({ tab, ...more }, { source:'activity', ownedKeys: ['tab', ...Object.keys(more)] });
  const PROJECT_TAB = { overview:'', docs:'docs', document:'docs', photos:'photos', photo:'photos', materials:'materials', work:'materials', measurements:'measurements', checklists:'checklists', comms:'comms', schedule:'schedule', money:'money', invoice:'money', payment:'money' };
  const APP = { money:'portal.financials', payroll:'portal.payroll', timesheets:'portal.timesheets', canvassing:'portal.canvassing', chat:'portal.chat', comms:'portal.channels', schedule:'portal.scheduling', people:'portal.company_settings' };
  /** Opens a document over the page, as the Documents app does. */
  async function openDocument(host, item){
    const id = text(item.document_id);
    if (!window.FMDocViewer || !window.DocumentsAPI) await window.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/documents-api/documents-api.js', '/libraries/doc-viewer/firstmate-doc-viewer.js']).catch(() => null);
    const viewer = window.FMDocViewer, api = window.DocumentsAPI;
    if (!viewer?.open || !api) return host.open.project?.(item.project_id, 'docs');
    viewer.open({ orgId: host.orgId, document: { id }, subtitle: text(item.project_title), load: async () => { const found = await api.documents.get(host.orgId, id); return { document: found?.document || found?.doc || {} }; } });
  }
  /** A photo among those of its line, in the shared viewer; without it, the project's photos. */
  function openPhoto(host, item, among, tile){
    if (host.open.photo) return host.open.photo(item.media_id, among);
    if (window.FirstMatePhotoViewer?.open) return window.FirstMatePhotoViewer.open({ orgId: host.orgId, items: among, id: item.media_id, tile });
    return host.open.project?.(item.project_id, 'photos');
  }
  /** What pressing one thing opens: a function, or null when it has nowhere to go. */
  function target(host, row){
    const go = SAYS[text(row.type)]?.go, project = text(row.project_id), inProject = project && host.open?.project;
    const tab = () => host.open.project(project, PROJECT_TAB[go] || undefined);
    if (go === 'document' && row.document_id) return () => openDocument(host, row);
    if (go === 'photo' && row.media_id && kindOfFile(row) !== 'file') return () => openPhoto(host, row, [row]);
    if (go === 'invoice' || go === 'payment') {
      const id = text(go === 'invoice' ? row.invoice_id : row.payment_id), money = id && tabOf('portal.financials');
      if (money) return () => goTo(money, { financeView:'in', financeRecord:`${go}:${id}` });
    }
    if (go === 'contact' && row.contact_id && window.Portal?.modules?.contacts?.open) return () => window.Portal.modules.contacts.open({ id: text(row.contact_id) });
    if (inProject && !['timesheets', 'payroll', 'people', 'chat', 'canvassing'].includes(go)) return tab;
    const app = tabOf(APP[go] || (go === 'contact' ? 'portal.contacts' : ['invoice', 'payment'].includes(go) ? 'portal.financials' : ''));
    if (app) return () => goTo(app, go === 'people' ? { sub:'people' } : {});
    return inProject ? tab : null;
  }

  // ---- The page --------------------------------------------------------------------------------------------------
  const EASE = 'cubic-bezier(.22,1,.36,1)';
  const STYLES = `
.vka-days{width:min(900px,100%);margin:0 auto;font-size:14px}
.fmvk-activity .fmvk-scroll{overflow-anchor:none}
.vka-item{position:relative;border-radius:12px;transition:background .15s ease}
.vka-item.is-open{background:var(--fm-surface-2,#f8fafc)}
.vka-row{position:relative;display:grid;grid-template-columns:34px minmax(0,1fr) auto;align-items:center;column-gap:12px;min-height:50px;padding:7px 10px;border-radius:12px;transition:background .15s ease}
.vka-row.goes:hover{background:var(--vk-hover)}
.vka-main{display:block;min-width:0;padding:0;border:0;background:none;color:inherit;font:inherit;line-height:1.35;text-align:left;overflow-wrap:anywhere}
button.vka-main{cursor:pointer}
button.vka-main::after{content:'';position:absolute;inset:0;border-radius:12px}
button.vka-main:focus-visible{outline:none}
button.vka-main:focus-visible::after{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
.vka-main b{font-weight:650}
.vka-sum{font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}
.vka-more{color:var(--vk-muted)}
.vka-mark{position:relative;display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:var(--fm-pressed,rgba(16,24,40,.08));color:var(--fm-text-2,#344054);font-size:13px}
.vka-mark.good{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
.vka-mark.bad{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.vka-mark img{width:100%;height:100%;border-radius:50%;object-fit:cover}
.vka-side{display:flex;align-items:center;gap:14px;color:var(--vk-muted);font-size:13px}
.vka-where{position:relative;z-index:1;max-width:230px;padding:4px 0;border:0;background:none;color:inherit;font:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;border-radius:6px}
.vka-where:hover{color:var(--vk-text);text-decoration:underline;text-underline-offset:3px}
.vka-where:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.vka-side time{min-width:62px;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.vka-turn{width:12px;font-size:11px;text-align:center;transition:transform .28s ${EASE}}
.is-open>.vka-row .vka-turn{transform:rotate(180deg)}
.vka-fold{display:grid;grid-template-rows:0fr;visibility:hidden;transition:grid-template-rows .28s ${EASE},visibility 0s linear .28s}
.vka-fold>div{min-height:0;overflow:hidden}
.vka-fold.is-shown{grid-template-rows:1fr;visibility:visible;transition:grid-template-rows .32s ${EASE},visibility 0s}
.vka-parts{padding:0 0 8px 46px}
.vka-parts .vka-row{grid-template-columns:minmax(0,1fr) auto;min-height:40px;padding:5px 10px}
.vka-strip{display:flex;flex-wrap:wrap;gap:6px;height:64px;margin:0 10px 0 56px;padding-bottom:8px;overflow:hidden}
.vka-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:6px;padding:2px 10px 4px}
.vka-shot{position:relative;flex:none;width:56px;height:56px;padding:0;border:0;border-radius:8px;overflow:hidden;background:var(--fm-surface-3,#e4e7ec);cursor:pointer}
.vka-shot img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .25s ease}
.vka-shot:hover img{transform:scale(1.04)}
.vka-shot:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.vka-shot i{position:absolute;right:5px;top:5px;color:#fff;font-size:10px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
.vka-grid .vka-shot{width:auto;height:auto;aspect-ratio:1}
.vka-paper{width:46px;height:56px;border-radius:5px;background:#fff;box-shadow:inset 0 0 0 1px var(--vk-line)}
.vka-paper img{object-position:top}
.vka-paper::after{content:'';position:absolute;inset:0;border-radius:5px;box-shadow:inset 0 0 0 1px rgba(16,24,40,.12)}
.vka-words{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin-top:2px;color:var(--fm-text-2,#344054)}
.vka-group{padding:6px 0 10px;border-bottom:1px solid var(--vk-line)}
.vka-group:last-child{border-bottom:0}
.vka-head{display:flex;align-items:center;gap:12px;min-height:44px;padding:8px 10px 4px}
.vka-head .fmvk-face{width:34px;height:34px}
.vka-name{min-width:0;padding:0;border:0;background:none;color:inherit;font:inherit;font-size:15px;font-weight:700;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button.vka-name{cursor:pointer;border-radius:6px}
button.vka-name:hover{text-decoration:underline;text-underline-offset:3px}
button.vka-name:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.vka-sub{flex:1;min-width:0;color:var(--vk-muted);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vka-rest,.vka-earlier{border:0;background:none;color:var(--vk-muted);font:inherit;font-size:13px;font-weight:600;cursor:pointer;border-radius:8px;transition:background .15s ease,color .15s ease}
.vka-rest{display:flex;align-items:center;gap:8px;min-height:34px;margin-left:46px;padding:4px 10px}
.vka-rest:hover,.vka-earlier:hover{background:var(--vk-hover);color:var(--vk-text)}
.vka-rest:focus-visible,.vka-earlier:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
.vka-rest i{font-size:11px;transition:transform .28s ${EASE}}
.vka-rest[aria-expanded=true] i{transform:rotate(180deg)}
.vka-earlier{display:block;min-height:40px;margin:12px auto 0;padding:8px 18px}
.vka-item.is-new{animation:vka-in .42s ${EASE}}
@keyframes vka-in{from{opacity:0;transform:translateY(-10px)}}
@container vk (max-width:640px){
.vka-row{grid-template-columns:34px minmax(0,1fr) auto;align-items:start;row-gap:1px;padding:8px 6px}
.vka-row>.vka-mark{grid-row:1/3}
.vka-main{align-self:center}
.vka-row:not(.has-where)>.vka-main{grid-row:1/3}
.vka-row:not(.has-where) .vka-side{grid-column:3;grid-row:1/3;align-self:center}
.vka-side{gap:6px;font-size:12px}
.has-where .vka-side{display:contents}
.has-where .vka-where{grid-column:2/4;grid-row:2;justify-self:start;max-width:100%;padding:0}
.vka-side time{min-width:0;grid-column:3;grid-row:1;align-self:start;font-size:12px;line-height:20px}
.vka-turn.is-none{display:none}
.has-where .vka-turn{grid-column:3;grid-row:2;align-self:center;justify-self:end}
.vka-strip{margin:0 6px 0 52px}
.vka-parts{padding-left:46px}.vka-parts .vka-row{padding:5px 6px}
}
@container vk (max-width:330px){
.vka-row{grid-template-columns:28px minmax(0,1fr) auto;column-gap:8px;padding:7px 2px}
.vka-mark{width:28px;height:28px;font-size:11px}
.vka-strip{margin:0 2px 0 38px;height:54px}.vka-strip .vka-shot{width:46px;height:46px}.vka-strip .vka-paper{width:38px}
.vka-parts{padding-left:36px}.vka-parts .vka-row{padding:5px 2px}
}
@container vk (max-width:640px){.vka-head{padding:6px}.vka-rest{margin-left:42px}}
@media (pointer:coarse){.vka-rest{min-height:44px}.vka-row{min-height:54px}.vka-parts .vka-row{min-height:46px}}
`;
  /** By project or person: how many lines of each stand open, and how many pages are read before the next ones are asked for. */
  const FEW = 3, PAGES = 4;
  const isPicture = (item) => /^(image|video)\//.test(text(item.content_type));

  function mount(root, host){
    // A line is known by its first event we saw: a later one of the same fold joins it, so what is open stays open.
    const lines = new Map(), keyOf = new Map(), folds = new Map(), open = new Set(), shown = new Set(), urls = new Map(), sections = new Map();
    const opened = new Set(), layout = () => ['projects', 'people'].includes(host.definition().layout) ? host.definition().layout : 'list';
    let asked = '', drawnAs = layout(), budget = PAGES, dead = false, drawn = [], fresh = new Set(), watch = null;
    const forget = () => { for (const kept of [lines, keyOf, folds, open, shown, opened]) kept.clear(); drawn = []; budget = PAGES; for (const day of sections.values()) day.signature = 'old'; };
    /** Rows as they come: each finds the line it belongs to, across pages and later reads. */
    function arrived(rows){
      for (const row of rows) {
        const items = arr(row.items).length ? row.items : [row], fold = folds.get(row.fold);
        const known = items.map((item) => keyOf.get(item.id)).find(Boolean) || (fold && row.at <= fold.at && row.at >= fold.until ? fold.key : '');
        const key = known || row.id, line = lines.get(key) || { key, items: new Map(), media: new Map(), row, turn: 0 };
        if (row.at >= line.row.at) line.row = row;
        for (const item of items) { line.items.set(item.id, item); keyOf.set(item.id, key); }
        for (const picture of arr(row.media)) line.media.set(picture.id, picture);
        line.turn++; lines.set(key, line); row.line = key;
        if (!fold || fold.key === key || row.at < fold.until) folds.set(row.fold, { key, at: line.row.at, until: text(line.row.fold_until) });
        window.PlatformAPI?.media?.noteDirect?.(host.orgId, arr(row.media));
      }
    }
    const pager = V.pager(host, { limit: 40, arrived, same: (a, b) => a.count === b.count && a.at === b.at && a.document_title === b.document_title && a.project_title === b.project_title && a.actor_name === b.actor_name });
    /** One line as it is said, worked out again only when something joined it. */
    function lineOf(line){
      if (line.made?.turn === line.turn) return line.made;
      const items = [...line.items.values()].sort((a, b) => a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1), several = (key) => new Set(items.map((item) => text(item[key]))).size > 1;
      const made = { ...line.row, key: line.key, turn: line.turn, items, count: items.length, media: [...line.media.values()], ...(several('project_id') ? { project_id:'', project_title:'', customer_name:'' } : {}), ...(several('actor_id') ? { actor_id:'', actor_name:'', actor_avatar:'' } : {}) };
      made.said = say(made);
      return line.made = made;
    }
    /** The lines of what has been read, each once. */
    function read(){
      const seen = new Set(), all = [], how = layout();
      for (const row of pager.items) { const line = lines.get(row.line); if (!line || seen.has(row.line)) continue; seen.add(row.line); const made = lineOf(line); if (made.said) all.push(...(how === 'list' ? [made] : split(line, made, how))); }
      return all;
    }
    /** Whose a thing is where lines stand under their project or person. */
    const groupOf = (item, how) => how === 'projects' ? text(item.project_id) : item.by === 'person' && item.actor_name ? text(item.actor_id) : item.by === 'customer' || item.by === 'auto' ? `:${item.by}` : '';
    /** A line of several projects or people, as one for each. */
    function split(line, made, how){
      if (line.parted?.turn === line.turn && line.parted.how === how) return line.parted.lines;
      const groups = new Map();
      for (const item of made.items) { const id = groupOf(item, how); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(item); }
      const parts = groups.size < 2 ? [{ ...made, group: groupOf(made.items[0], how) }] : [...groups].map(([group, items]) => {
        const ids = new Set(items.map((item) => item.media_id)), part = { ...made, ...items[0], key: `${line.key}@${group}`, group, items, count: items.length, media: made.media.filter((item) => ids.has(item.id)), picture: '' };
        for (const key of ['project_id', 'actor_id']) if (new Set(items.map((item) => text(item[key]))).size > 1) Object.assign(part, key === 'project_id' ? { project_id:'', project_title:'', customer_name:'' } : { actor_id:'', actor_name:'', actor_avatar:'' });
        return Object.assign(part, { said: say(part) });
      });
      line.parted = { turn: line.turn, how, lines: parts };
      return parts;
    }
    const named = (group) => Number(!!group && group[0] !== ':');
    /** What has been read, under its project or person: the one something happened to last comes first, what has neither last. */
    function byGroup(lines, how){
      const groups = new Map();
      for (const line of lines) { if (!groups.has(line.group)) groups.set(line.group, []); groups.get(line.group).push(line); }
      return [...groups].map(([group, items]) => ({ key: `${how}:${group}`, group, items: items.sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0) })).sort((a, b) => named(b.group) - named(a.group) || (a.items[0].at < b.items[0].at ? 1 : -1));
    }
    /** The day of a line where no day stands above it; today's say the time. */
    const stamp = (at) => { const key = V.dayKey(at), now = new Date(); return key === V.dayKey(now) ? V.clock(at) : new Date(at).toLocaleDateString(locale(), { month:'short', day:'numeric', ...(new Date(at).getFullYear() === now.getFullYear() ? {} : { year:'numeric' }) }); };
    function headHtml({ group, items }, how){
      const line = items[0], who = line.items.find((item) => groupOf(item, how) === group) || line;
      const name = how === 'projects' ? group ? text(who.project_title) : L('activity_no_project', 'Not on a project')
        : group === ':customer' ? L('activity_customers', 'Customers') : group === ':auto' ? L('activity_by_itself', 'FirstMate') : group ? text(who.actor_name) : L('activity_no_name', 'No name recorded');
      const customer = how === 'projects' && !name.toLowerCase().includes(text(who.customer_name).toLowerCase()) ? text(who.customer_name) : '';
      return `<div class="vka-head" data-key="head">${how === 'people' && group && group[0] !== ':' ? V.face({ id: group, name, avatar: text(who.actor_avatar) }) : ''}${how === 'projects' && group && host.open?.project ? `<button type="button" class="vka-name" data-where="${esc(group)}">${esc(name)}</button>` : `<span class="vka-name">${esc(name)}</span>`}<span class="vka-sub">${esc(customer)}</span></div>`;
    }
    function groupHtml(section, how){
      const { key, items } = section, rest = items.slice(FEW), isOpen = opened.has(key);
      return `${headHtml(section, how)}${items.slice(0, FEW).map(lineHtml).join('')}${rest.length ? `<div class="vka-fold${isOpen ? ' is-shown' : ''}" data-key="rest"><div>${shown.has(key) ? rest.map(lineHtml).join('') : ''}</div></div><button type="button" class="vka-rest" data-key="more" data-more="${esc(key)}" aria-expanded="${isOpen}"><i class="fas fa-chevron-down" aria-hidden="true"></i>${esc(isOpen ? L('activity_fewer', 'Show fewer') : L('activity_show_more', 'Show {count} more', { count: rest.length }))}</button>` : ''}`;
    }

    root.innerHTML = `<div class="fmvk-scroll" tabindex="-1"><div class="vka-days" data-days></div><button type="button" class="vka-earlier" data-earlier hidden>${esc(L('activity_earlier', 'Show earlier'))}</button><div class="fmvk-wait" data-wait><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div><div class="fmvk-end" data-end></div></div>`;
    const scroll = root.querySelector('.fmvk-scroll'), days = root.querySelector('[data-days]'), wait = root.querySelector('[data-wait]'), earlier = root.querySelector('[data-earlier]');
    /** The same address for a picture every time it is drawn, so a refresh never loads it again. */
    const pictureUrl = (id) => { if (!urls.has(id)) urls.set(id, window.PlatformAPI?.media?.imageUrl?.(host.orgId, id, 'thumb_320') || ''); return urls.get(id); };
    const scoped = () => !!(host.scope?.project_id || host.scope?.contact_id);
    const markHtml = (line) => {
      const photo = layout() !== 'people' && line.said && line.by === 'person' && text(line.actor_avatar);
      if (photo) return `<span class="vka-mark"><img src="${esc(photo)}" alt="" loading="lazy" decoding="async"></span>`;
      return `<span class="vka-mark ${line.said.tone}"><i class="fas ${line.said.icon}" aria-hidden="true"></i></span>`;
    };
    const saidHtml = ({ html: sentence, sum, more, words }) => `${sentence}${sum ? `, <span class="vka-sum">${esc(sum)}</span>` : ''}${more ? ` <span class="vka-more">· ${esc(more)}</span>` : ''}${words ? `<span class="vka-words">${esc(words)}</span>` : ''}`;
    const shotHtml = (item, line) => `<button type="button" class="vka-shot" data-key="${esc(item.media_id)}" data-shot="${esc(item.media_id)}" data-line="${esc(line.key)}" aria-label="${esc(/^video/.test(text(item.content_type)) ? L('activity_open_video', 'Open video') : L('activity_open_photo', 'Open photo'))}"><img src="${esc(pictureUrl(item.media_id))}" alt="" loading="lazy" decoding="async">${/^video/.test(text(item.content_type)) ? '<i class="fas fa-play" aria-hidden="true"></i>' : ''}</button>`;
    const pictures = (line) => line.items.filter((item) => item.media_id && isPicture(item));
    const stripHtml = (line) => {
      if (line.media.length) return line.media.slice(0, 12).map((item) => shotHtml(item, line)).join('');
      const paper = line.type === 'document.signed' && text(line.picture);
      return paper ? `<button type="button" class="vka-shot vka-paper" data-key="paper" data-paper="${esc(line.key)}" aria-label="${esc(L('activity_open_document', 'Open document'))}"><img src="${esc(paper)}" alt="" loading="lazy" decoding="async"></button>` : '';
    };
    function partHtml(item){
      const said = say({ ...item, items: [item] }); if (!said) return '';
      const inner = saidHtml(said), goes = !!target(host, item);
      return `<div class="vka-row${goes ? ' goes' : ''}" data-key="${esc(item.id)}">${goes ? `<button type="button" class="vka-main" data-part="${esc(item.id)}">${inner}</button>` : `<div class="vka-main">${inner}</div>`}<span class="vka-side"><time datetime="${esc(item.at)}">${esc(layout() === 'list' ? V.clock(item.at) : stamp(item.at))}</time></span></div>`;
    }
    function lineHtml(line){
      const folded = line.count > 1, isOpen = folded && open.has(line.key), goes = folded || !!target(host, line), strip = stripHtml(line), how = layout(), where = !scoped() && how !== 'projects' && line.project_id ? text(line.project_title) : '';
      const main = goes ? `<button type="button" class="vka-main" data-line="${esc(line.key)}"${folded ? ` aria-expanded="${isOpen}"` : ''}>${saidHtml(line.said)}</button>` : `<div class="vka-main">${saidHtml(line.said)}</div>`;
      // Photos open as the photos themselves, everything else as its parts; drawn from the first time it is opened.
      const shots = folded ? pictures(line) : [], parts = !shown.has(line.key) ? '' : shots.length === line.count ? `<div class="vka-grid">${shots.map((item) => shotHtml(item, line)).join('')}</div>` : line.items.map(partHtml).join('');
      return `<div class="vka-item${isOpen ? ' is-open' : ''}${fresh.has(line.key) ? ' is-new' : ''}" data-key="${esc(line.key)}"><div class="vka-row${goes ? ' goes' : ''}${where ? ' has-where' : ''}">${markHtml(line)}${main}<span class="vka-side">${where ? `<button type="button" class="vka-where" data-where="${esc(line.project_id)}">${esc(where)}</button>` : ''}<time datetime="${esc(line.at)}">${esc(how === 'list' ? V.clock(line.at) : stamp(line.at))}</time><i class="${folded ? 'fas fa-chevron-down vka-turn' : 'vka-turn is-none'}" aria-hidden="true"></i></span></div>${strip ? `<div class="vka-fold${isOpen ? '' : ' is-shown'}" data-key="strip"><div><div class="vka-strip">${strip}</div></div></div>` : ''}${folded ? `<div class="vka-fold${isOpen ? ' is-shown' : ''}" data-key="parts"><div><div class="vka-parts">${parts}</div></div></div>` : ''}</div>`;
    }
    function draw(){
      if (dead) return;
      drawn = read();
      // A day is drawn again only when one of its lines changed: a year of them costs no more than a week.
      const patch = window.PlatformUI?.patchChildren, today = V.dayKey(new Date()), how = layout(), now = how === 'list' ? V.byDay(drawn) : byGroup(drawn, how), keep = new Set(now.map((day) => day.key));
      for (const [key, day] of sections) if (!keep.has(key)) { day.node.remove(); sections.delete(key); }
      if (!sections.size) days.replaceChildren();
      let place = days.firstElementChild;
      for (const section of now) {
        const { key, items } = section, signature = [today, scoped(), opened.has(key), shown.has(key), ...items.map((line) => `${line.key}:${line.turn}:${open.has(line.key)}:${shown.has(line.key)}:${fresh.has(line.key)}`)].join('|');
        let day = sections.get(key);
        if (!day) { day = { node: document.createElement('section'), signature:'' }; day.node.className = how === 'list' ? '' : 'vka-group'; sections.set(key, day); }
        if (day.node !== place) days.insertBefore(day.node, place); else place = place.nextElementSibling;
        if (day.signature === signature) continue;
        const page = how === 'list' ? `<h3 class="fmvk-day" data-key="day">${esc(V.dayLabel(key))}</h3>${items.map(lineHtml).join('')}` : groupHtml(section, how);
        if (patch && day.signature) patch(day.node, page, { key: (node) => node.dataset?.key ?? null }); else day.node.innerHTML = page;
        day.signature = signature;
      }
      // Few lines of each stand open, so a screen could read the whole history to fill itself: past a few pages it is asked for.
      const asks = how !== 'list' && !budget && !pager.done && !pager.error;
      earlier.hidden = !asks; wait.hidden = asks || pager.done || !!pager.error;
      if (!drawn.length && !pager.loading && (pager.done || pager.error)) { sections.clear(); days.innerHTML = `<div class="fmvk-empty"><i class="fas ${pager.error ? 'fa-triangle-exclamation' : 'fa-bolt'}" aria-hidden="true"></i><span>${esc(pager.error ? L('load_failed', 'This could not be loaded.') : L('no_activity', 'No activity'))}</span></div>`; }
    }
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    async function load(){ asked = question(); drawnAs = layout(); wait.hidden = false; forget(); if (await pager.load() && !dead) { scroll.scrollTop = 0; draw(); near.again(); } }
    // A page can hold nothing new to draw (it only added to a line above): read on until the end is out of sight.
    const near = V.whenNear(scroll, root.querySelector('[data-end]'), async () => { if (pager.loading || pager.done || pager.error && !pager.items.length) return; if (layout() !== 'list') { if (!budget) return; budget--; } await pager.more(); if (dead) return; draw(); if (!pager.done && !pager.error) near.again(); });

    /** New things come in at the top. Someone who has scrolled, or has a line open, keeps what they are reading where it is. */
    async function refresh(){
      if (pager.error && !pager.items.length) return load();
      const before = new Set(drawn.map((line) => line.key));
      if (!await pager.refresh() || dead) return;
      const reading = scroll.scrollTop > 4 || open.size, top = scroll.getBoundingClientRect().top;
      const held = reading ? [...days.querySelectorAll('.vka-item')].find((node) => node.getBoundingClientRect().bottom > top + 40) : null, at = held?.getBoundingClientRect().top;
      fresh = new Set(read().map((line) => line.key).filter((key) => !before.has(key)));
      draw(); fresh = new Set();
      if (held?.isConnected) { const moved = held.getBoundingClientRect().top - at; if (Math.abs(moved) > .5) scroll.scrollTop += moved; }
    }
    const find = (key) => drawn.find((line) => line.key === key);
    function toggle(line){
      const key = line.key, opening = !open.has(key), node = [...days.querySelectorAll('.vka-item')].find((item) => item.dataset.key === key);
      if (opening && !shown.has(key)) { shown.add(key); draw(); node?.offsetHeight; }
      if (opening) open.add(key); else open.delete(key);
      draw();
    }
    /** The picture of a photo in its line as it is drawn now: the viewer grows out of it and goes back into it. */
    const shotOf = (key, id) => [...root.querySelectorAll('[data-shot]')].find((node) => node.dataset.shot === id && node.dataset.line === key && node.offsetWidth && getComputedStyle(node).visibility !== 'hidden') || null;
    root.addEventListener('click', (event) => {
      const at = (name) => event.target.closest(`[data-${name}]`)?.dataset[name];
      const shot = at('shot');
      if (shot) { const line = find(at('line')); if (line) { const among = pictures(line).length ? pictures(line) : line.media.map((item) => ({ ...item, project_id: line.project_id, project_title: line.project_title, at: line.at })); openPhoto(host, among.find((item) => item.media_id === shot) || among[0], among, (id) => shotOf(line.key, id)); } return; }
      if (at('paper')) { const line = find(at('paper')); if (line) openDocument(host, line); return; }
      if (event.target.closest('[data-earlier]')) { budget = PAGES; draw(); near.again(); return; }
      if (at('more')) { const key = at('more'); if (!opened.has(key) && !shown.has(key)) { shown.add(key); draw(); days.offsetHeight; } if (opened.has(key)) opened.delete(key); else opened.add(key); draw(); return; }
      if (at('where')) { host.open.project?.(at('where')); return; }
      if (at('part')) { for (const line of drawn) { const item = line.items.find((one) => one.id === at('part')); if (item) { target(host, item)?.(); return; } } return; }
      if (at('line')) { const line = find(at('line')); if (line) { if (line.count > 1) toggle(line); else target(host, line)?.(); } }
    });
    // A picture that cannot be read is left out; a face becomes the line's icon.
    root.addEventListener('error', (event) => { const image = event.target; if (image?.nodeName !== 'IMG') return; const mark = image.closest('.vka-mark'), line = find(image.closest('.vka-item')?.dataset.key); if (mark && line) mark.innerHTML = `<i class="fas ${line.said.icon}" aria-hidden="true"></i>`; else image.closest('.vka-shot')?.setAttribute('hidden', ''); }, true);
    load();
    watch = window.PlatformAttention?.every?.(45_000, () => { void refresh(); }, { onShow: true }) || null;
    return { update(){ if (question() !== asked) load(); else { if (drawnAs !== layout()) { drawnAs = layout(); budget = PAGES; scroll.scrollTop = 0; } draw(); near.again(); } }, refresh, focus: () => scroll.focus({ preventScroll:true }), destroy(){ dead = true; near.stop(); watch?.stop?.(); } };
  }
  /** A line pressed where the host draws the rows. */
  const openLine = (row, host) => target({ open:{}, ...host }, row)?.();
  V.register('activity', { styles: STYLES, mount, open: openLine });
  V.activity = { say, types: () => Object.keys(SAYS) };
})();

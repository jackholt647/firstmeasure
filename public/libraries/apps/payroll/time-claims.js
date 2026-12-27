/* public/libraries/apps/payroll/time-claims.js
 *
 * "End time to decide": a shift not clocked out on time (docs/architecture/time-clock-edge-cases.md), settled in the
 * shift's own panel in Timesheets (timesheets.js). The person says they stopped earlier than the clock recorded, or the
 * clock closed the shift by itself. Whoever approves takes the time they said, keeps the clock's (with a note: they are
 * told why) or sets another. A shift whose end is open is never approved; the server refuses it too.
 *
 *   const claims = await core.view('time-claims');
 *   claims.html(shift, clock, draft)     the decision; `draft` is { pick, out, note }, kept by the caller
 *   claims.payload(shift, clock, draft)  what PayrollAPI.timesheets.decideClockOut takes; throws what is missing
 *
 * `clock` writes and reads times in the shift's own zone: { time(iso), input(iso), iso(input) }.
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, obj, num, t, tip, esc, ui } = core;
  const reviewOf = (shift) => obj(shift?.clock_out_review);

  function evidence(review, clock){
    const seen = obj(review.evidence);
    if (seen.result === 'supports') return t('ts_ev_supports', 'Location shows them leaving the job at {time}.', { time:clock.time(seen.last_at_work_at || review.claimed_out_at) });
    if (seen.reason === 'at_work_later') return t('ts_ev_later', 'Location shows them still at the job at {time}.', { time:clock.time(seen.last_at_work_at) });
    if (seen.reason === 'left_earlier') return t('ts_ev_earlier', 'Location shows them leaving the job at {time}.', { time:clock.time(seen.first_away_at) });
    return '';
  }

  function html(shift, clock, draft = {}){
    const review = reviewOf(shift), id = esc(shift.id);
    const recorded = review.recorded_out_at || shift.clocked_out_at;
    const choice = (pick, label, time, tooltip = '', main = false) => `<button type="button" class="fmp-ts-choice${main ? ' main' : ''}" data-ts-claim="${pick}" data-id="${id}" aria-pressed="${draft.pick === pick}"${tip(tooltip)}><small>${esc(label)}</small><b>${time}</b></button>`;
    const seen = evidence(review, clock), said = clean(review.claimed_note);
    const reveal = (pick, inner) => `<div class="fmp-ts-reveal${draft.pick === pick ? ' open' : ''}"${draft.pick === pick ? '' : ' inert'}><div>${inner}</div></div>`;
    const note = (label, required) => `<label class="fmp-ts-field wide"><span>${esc(label)}</span><input type="text" data-ts-claim-field="note" data-id="${id}" value="${esc(draft.note || '')}" autocomplete="off"${required ? ' aria-required="true"' : ''}></label>`;
    return `<section class="fmp-ts-claim" aria-label="${esc(t('ts_end_to_decide', 'End time to decide'))}">
      <div class="fmp-ts-choices" role="group">
        ${review.claimed_out_at ? choice('claimed', t('ts_they_said', 'They said'), esc(clock.time(review.claimed_out_at)), '', true) : ''}
        ${choice('keep', review.auto_closed ? t('ts_clock_automatic', 'Clocked out by itself') : t('ts_clock_said', 'Clock said'), esc(clock.time(recorded)), review.auto_closed && num(review.auto_clock_out_hours) ? t('ts_auto_after', 'The clock closed this shift {hours} hours after they clocked in.', { hours:num(review.auto_clock_out_hours) }) : '')}
        ${choice('other', t('ts_other_time', 'Another time'), ui.icon('fa-pen'))}
      </div>
      ${said ? `<p class="fmp-ts-said">${ui.icon('fa-comment')}<span>${esc(said)}</span></p>` : ''}
      ${seen ? `<p class="fmp-ts-said">${ui.icon('fa-location-dot')}<span>${esc(seen)}</span></p>` : ''}
      ${reveal('keep', `<div class="fmp-ts-form">${note(t('ts_keep_why', 'Why (they are told)'), true)}<div class="fmp-ts-row">${ui.button({ label:t('ts_keep_time', 'Keep {time}', { time:clock.time(recorded) }), tone:'primary', attrs:`data-ts-act="decide" data-id="${id}"` })}</div></div>`)}
      ${reveal('other', `<div class="fmp-ts-form"><label class="fmp-ts-field wide"><span>${esc(t('clocked_out', 'Clocked out'))}</span><input type="datetime-local" data-ts-claim-field="out" data-id="${id}" value="${esc(draft.out || clock.input(review.claimed_out_at || recorded))}"></label>${note(t('note_optional', 'Note (optional)'), false)}<div class="fmp-ts-row">${ui.button({ label:t('save', 'Save'), tone:'primary', attrs:`data-ts-act="decide" data-id="${id}"` })}</div></div>`)}
    </section>`;
  }

  function payload(shift, clock, draft = {}){
    const review = reviewOf(shift), note = clean(draft.note), base = { expected_revision:num(shift.revision) };
    if (draft.pick === 'keep') {
      if (!note) throw new Error(t('ts_keep_needs_why', 'Say why the clock\u2019s time stands. They are told.'));
      return { ...base, decision:'reject', note };
    }
    if (draft.pick === 'other') {
      const out = clock.iso(draft.out || clock.input(review.claimed_out_at || review.recorded_out_at || shift.clocked_out_at));
      if (!out) throw new Error(t('ts_set_end_first', 'Set when the shift ended.'));
      return { ...base, decision:'approve', clocked_out_at:out, ...(note ? { note } : {}) };
    }
    return { ...base, decision:'approve' };
  }

  core.defineView('time-claims', { html, payload });
})();

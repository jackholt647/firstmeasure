/* public/libraries/apps/payroll/time-claims.js
 *
 * "End times to decide": shifts not clocked out on time (docs/architecture/time-clock-edge-cases.md), drawn at the top
 * of Timesheets › Needs approval through the mount point in apps/payroll/app.js:
 *
 *   window.FirstMatePayrollTimeClaims.mount(host, { orgId, from, through, branchIds, refresh }) -> { update(data), destroy() }
 *
 * Each open review is one line: "<person> was clocked out at <time> but says they stopped at <time> (forgot to clock
 * out)", or the clock closed it by itself and they have not answered. Approve the claimed time, edit and approve, or
 * keep the recorded time with a note (the person is told). Every decision is `payroll.timesheet.clockOutDecide`
 * (PayrollAPI.timesheets.decideClockOut), checked on the server. A shift whose end time is open is never approved.
 */
(function(){
  'use strict';

  const clean = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (match, name) => (values && values[name] != null ? String(values[name]) : match));
  const t = (key, fallback, values) => { const readable = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('payroll', key, readable, values) ?? readable; };
  const tip = (text) => (text ? ` data-fm-tooltip="${esc(text)}"` : '');
  const kit = () => window.FirstMatePeople?.kit;
  const toast = (title, message, ok = true) => { try { window.Portal?.ui?.showToast?.(title, message, ok); } catch (_) {} };
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.() || undefined;
  const timeLabel = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit' }).format(date) : ''; };
  const dayLabel = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale(), { weekday:'short', month:'short', day:'numeric' }).format(date) : ''; };
  const localInput = (value) => { const date = new Date(clean(value)); if (!Number.isFinite(date.getTime())) return ''; const pad = (n) => String(n).padStart(2, '0'); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
  const isOpen = (shift) => clean(obj(shift.clock_out_review).status) === 'open';
  const failure = (error) => clean(error?.message) || t('ts_stop_failed', 'The end time could not be saved.');

  function evidenceText(review){
    const evidence = obj(review.evidence);
    if (evidence.result === 'supports') return t('ts_ev_supports', 'Location shows them leaving the job at {time}.', { time:timeLabel(evidence.last_at_work_at || review.claimed_out_at) });
    if (evidence.reason === 'at_work_later') return t('ts_ev_later', 'Location shows them still at the job at {time}.', { time:timeLabel(evidence.last_at_work_at) });
    if (evidence.reason === 'left_earlier') return t('ts_ev_earlier', 'Location shows them leaving the job at {time}.', { time:timeLabel(evidence.first_away_at) });
    return review.claimed_out_at ? t('ts_ev_none', 'No location to check this against.') : '';
  }

  function row(shift){
    const review = obj(shift.clock_out_review);
    const name = clean(shift.user?.name) || clean(shift.user_id);
    const what = review.claimed_out_at
      ? t('ts_stop_claim_line', '{name} was clocked out at {recorded} but says they stopped at {claimed} (forgot to clock out).', { name, recorded:timeLabel(review.recorded_out_at), claimed:timeLabel(review.claimed_out_at) })
      : t('ts_stop_auto_line', '{name} was clocked out automatically at {recorded}, {hours} hours after clocking in, and has not said when they stopped.', { name, recorded:timeLabel(review.recorded_out_at), hours:num(review.auto_clock_out_hours) });
    const detail = [`${dayLabel(shift.clocked_in_at)} · ${t('ts_clocked_in_at', 'In {time}', { time:timeLabel(shift.clocked_in_at) })}`, clean(review.claimed_note) ? `“${clean(review.claimed_note)}”` : '', evidenceText(review)].filter(Boolean).join(' · ');
    const id = esc(shift.id);
    const buttons = [
      review.claimed_out_at ? `<button type="button" class="pp-btn" data-ts-stop-approve="${id}">${esc(t('ts_approve_time', 'Approve {time}', { time:timeLabel(review.claimed_out_at) }))}</button>` : '',
      `<button type="button" class="pp-btn quiet" data-ts-stop="${id}">${esc(review.claimed_out_at ? t('ts_edit_approve', 'Edit and approve') : t('ts_set_end', 'Set end time'))}</button>`,
      `<button type="button" class="pp-btn quiet" data-ts-stop-keep="${id}"${tip(t('ts_keep_time_tip', 'Reject their stop time and keep the time the clock recorded. Say why; they are told.'))}>${esc(t('ts_keep_time', 'Keep {time}', { time:timeLabel(review.recorded_out_at) }))}</button>`
    ].join('');
    // One cell with the buttons on a row of their own beneath, so nothing is cut off on a phone.
    return `<tr data-shift="${id}"><td class="lead"><div class="fmp-stop-what">${esc(what)}</div><div class="fmp-muted">${esc(detail)}</div><div class="fmp-stop-actions" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${buttons}</div></td></tr>`;
  }

  function draw(open){
    if (!open.length) return '';
    const title = t('ts_stop_times', 'End times to decide');
    const tooltip = t('ts_stop_times_tip', 'Shifts not clocked out on time. Each waits here until you settle when it ended; until then it cannot be approved or paid.');
    return `<section class="fmp-card" data-section="stop-times"><header><h2${tip(tooltip)}>${esc(title)}</h2>${kit()?.info ? kit().info(tooltip) : ''}<span class="fmp-count">${open.length}</span><div class="fmp-card-actions"></div></header>`
      + `<table class="fmp-table" aria-label="${esc(title)}"><tbody>${open.map(row).join('')}</tbody></table></section>`;
  }

  function mount(host, initial){
    let data = { ...obj(initial) };
    let shifts = [];
    let seq = 0;
    let busy = false;
    let destroyed = false;
    // branchIds is the view's own branch filter (a string, or a list).
    const branches = () => (Array.isArray(data.branchIds) ? data.branchIds.map(clean).filter(Boolean).join(',') : clean(data.branchIds));
    const key = () => [data.orgId, data.from, data.through, branches()].join('|');
    let loadedKey = '';

    // Drawn again only when what it shows changed, so an open form or focus is never thrown away.
    let drawn = null;
    const render = () => { if (destroyed) return; const html = draw(shifts.filter(isOpen)); if (html !== drawn) { drawn = html; host.innerHTML = html; } };
    async function load(){
      const mine = ++seq;
      loadedKey = key();
      try {
        const result = await window.PayrollAPI.timesheets.list(data.orgId, { from:data.from, through:data.through, limit:1000, ...(branches() ? { branch_ids:branches() } : {}) });
        if (mine !== seq || destroyed) return;
        shifts = arr(result?.timesheets);
      } catch (_) { if (mine === seq) shifts = []; }
      render();
    }
    const shiftOf = (id) => shifts.find((shift) => clean(shift.id) === clean(id));
    async function settle(shift, payload){
      busy = true;
      try {
        await window.PayrollAPI.timesheets.decideClockOut(data.orgId, shift.id, { ...payload, expected_revision:num(shift.revision) });
        window.PayrollAPI.pay?.refreshEarnings?.(data.orgId, [{ type:'organization_user', id:clean(shift.user_id) }])?.catch?.(() => null);
        await load();
        try { data.refresh?.(); } catch (_) {}
        toast(t('ts_stop_done', 'End time settled'), payload.decision === 'approve' ? t('ts_fixed_needs_approval', 'A fixed shift needs approving again; its pay follows the approval.') : t('ts_stop_kept_toast', 'The recorded time stands. They were told why.'));
        return true;
      } catch (error) { toast(t('ts_stop_done', 'End time settled'), failure(error), false); return false; }
      finally { busy = false; }
    }
    async function onClick(event){
      if (busy) return;
      const approve = event.target.closest('[data-ts-stop-approve]');
      if (approve) { const shift = shiftOf(approve.dataset.tsStopApprove); if (shift) await settle(shift, { decision:'approve' }); return; }
      const edit = event.target.closest('[data-ts-stop]');
      if (edit) {
        const shift = shiftOf(edit.dataset.tsStop);
        if (!shift || !kit()?.form) return;
        const review = obj(shift.clock_out_review);
        const values = await kit().form(edit, { title:t('ts_set_end_title', 'When did this shift end?'), submitLabel:t('approve', 'Approve'), fields:[
          { id:'out', label:t('clocked_out', 'Clocked out'), type:'datetime-local', value:localInput(review.claimed_out_at || review.recorded_out_at || shift.clocked_out_at), required:true },
          { id:'note', label:t('note_optional', 'Note (optional)'), value:'' }
        ] });
        if (values) await settle(shift, { decision:'approve', clocked_out_at:new Date(values.out).toISOString(), ...(clean(values.note) ? { note:clean(values.note) } : {}) });
        return;
      }
      const keep = event.target.closest('[data-ts-stop-keep]');
      if (keep) {
        const shift = shiftOf(keep.dataset.tsStopKeep);
        if (!shift || !kit()?.form) return;
        const values = await kit().form(keep, { title:t('ts_keep_title', 'Keep the recorded end time'), submitLabel:t('ts_keep', 'Keep it'), fields:[{ id:'note', label:t('ts_keep_why', 'Why (they are told)'), required:true }] });
        if (values) await settle(shift, { decision:'reject', note:clean(values.note) });
      }
    }
    host.addEventListener('click', onClick);
    load();
    return {
      // The Timesheets view redraws often; read again only when the dates or branches changed.
      update(next){ data = { ...data, ...obj(next) }; if (key() !== loadedKey) load(); },
      destroy(){ destroyed = true; seq += 1; host.removeEventListener('click', onClick); }
    };
  }

  window.FirstMatePayrollTimeClaims = { mount };
  try { window.FirstMatePayrollTimesheets?.refresh?.(); } catch (_) {}
})();

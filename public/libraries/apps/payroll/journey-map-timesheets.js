/*
 * Timesheets › Map and each shift's map button (docs/architecture/assignee-tracking.md, "The map in Timesheets").
 *
 * Timesheets is drawn by payroll/app.js, which the page has at start, so its extension hook (docs/architecture/
 * timesheets.md, "Extending") is filled at start too. The viewer itself (payroll/journey-map.js, about 110 KB) waits
 * (docs/architecture/lazy-apps.md) and is loaded through FirstMateEmbeddableApps.need() the first time a map opens.
 * Shown to Timesheets managers (`all`) when the organization's Location Tracking switch is on with Payroll or the
 * Timesheets app; the server checks the same.
 */
(function(){
  'use strict';
  if (window.__fmJourneyMapTimesheets) return;
  window.__fmJourneyMapTimesheets = true;

  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const t = (key, fallback) => globalThis.PlatformLanguage?.text?.('payroll', `journey_${key}`, fallback) ?? fallback;
  const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  // The day the map opens on: the last one of the week anybody worked, else its last day, never one to come.
  function lastDay({ through, shifts } = {}){
    const today = todayKey(), key = clean(through), end = /^\d{4}-\d{2}-\d{2}$/.test(key) && key < today ? key : today;
    const latest = (Array.isArray(shifts) ? shifts : []).reduce((last, shift) => (clean(shift?.clocked_in_at) > clean(last?.clocked_in_at) ? shift : last), null);
    if (!latest) return end;
    let day = '';
    try { day = new Intl.DateTimeFormat('en-CA', { timeZone:clean(latest.time_zone) || undefined, year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date(latest.clocked_in_at)); } catch (_) {}
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < end ? day : end;
  }

  function trackingShown(all){
    const state = (window.Portal?.capabilities || window.PlatformAPI?.capabilities)?.current?.();
    const on = (key) => state?.effective_by_key?.[key] === true;
    return all === true && on('crew.location_tracking') && (on('apps.payroll') || on('apps.timesheets'));
  }

  // The viewer, loaded once; a page without the apps runtime (tests, a page that has every file) uses what it has.
  function viewer(){
    if (window.FirstMateJourneyMap) return Promise.resolve(window.FirstMateJourneyMap);
    const apps = window.FirstMateEmbeddableApps;
    if (typeof apps?.need !== 'function') return Promise.reject(new Error('journey map unavailable'));
    return Promise.resolve(apps.need('FirstMateJourneyMap'));
  }

  // Mounts the viewer in `host` once it has loaded; destroy() before then cancels it. A failed load says so with Retry.
  function mountWhenReady(host, options){
    let handle = null, gone = false;
    const load = () => {
      host.innerHTML = `<div class="jm-loading" role="status" style="padding:24px;color:var(--fm-text-3,#667085)">${esc(t('loading', 'Loading the day…'))}</div>`;
      viewer().then((map) => {
        if (gone) return;
        host.innerHTML = '';
        handle = map.mount(host, options);
      }).catch(() => {
        if (gone) return;
        host.innerHTML = `<div role="alert" style="padding:24px;color:var(--fm-text-3,#667085)">${esc(t('load_failed', 'The day could not be loaded.'))} <button type="button" class="fmp-btn jm-retry">${esc(t('retry', 'Try again'))}</button></div>`;
        host.querySelector('.jm-retry')?.addEventListener('click', load, { once:true });
      });
    };
    load();
    return { setDate(date){ handle?.setDate?.(date); return !!handle; }, destroy(){ gone = true; try { handle?.destroy?.(); } catch (_) {} handle = null; } };
  }

  // Before Timesheets can switch to a view from a row (ctx.showView), the shift's map opens in a sheet of its own.
  // The sheet is styled by the viewer, so it opens once the viewer has loaded.
  function openShiftSheet(shift, orgId){
    viewer().then(() => drawShiftSheet(shift, orgId)).catch(() => {});
  }
  function drawShiftSheet(shift, orgId){
    const sheet = document.createElement('div');
    sheet.className = 'jm-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.innerHTML = `<div class="jm-sheet-box"><button type="button" class="jm-sheet-close" aria-label="${esc(t('close', 'Close'))}"><i class="fas fa-times" aria-hidden="true"></i></button><div class="jm-sheet-host"></div></div>`;
    document.body.appendChild(sheet);
    const handle = mountWhenReady(sheet.querySelector('.jm-sheet-host'), { orgId, shiftId:clean(shift?.id), canEditColors:true, canManage:true });
    const close = () => { handle.destroy(); sheet.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    sheet.addEventListener('click', (event) => { if (event.target === sheet || event.target.closest('.jm-sheet-close')) close(); });
    document.addEventListener('keydown', onKey);
  }

  let extended = false;
  function extendTimesheets(){
    const api = window.FirstMatePayrollTimesheets;
    if (extended || typeof api?.extend !== 'function') return;
    extended = true;
    api.extend({
      rowActions(shift, { all } = {}){
        if (!trackingShown(all)) return [];
        return [{ id:'journey-map', label:t('map', 'Map'), icon:'fa-route', tooltip:t('route_tip', 'Map of where they went on this shift.'),
          run(row, ctx = {}){
            if (typeof ctx.showView === 'function') ctx.showView('map', { shiftId:clean(row?.id) });
            else openShiftSheet(row, clean(ctx.orgId));
          } }];
      },
      views:[{ id:'map', label:t('map', 'Map'), icon:'fa-route',
        available:({ all } = {}) => trackingShown(all),
        mount(host, data = {}){
          let shiftId = clean(data.params?.shiftId), date = lastDay(data), userId = clean(data.person), through = clean(data.through), known = Array.isArray(data.shifts) && data.shifts.length > 0;
          // The day reads in the time zone the hours beside it are in, not the viewer's.
          const zoneOf = (d) => { const list = Array.isArray(d.shifts) ? d.shifts : []; return clean((list.find((shift) => clean(shift?.id) === shiftId) || list.find((shift) => clean(shift?.time_zone)))?.time_zone); };
          const open = (d) => mountWhenReady(host, { orgId:clean(d.orgId), shiftId, date, userId, timeZone:zoneOf(d), canEditColors:true, canManage:true });
          let handle = open(data);
          return {
            // Another shift, person or week opens there. The same ones leave the map as the person has it, whatever
            // day they went to; only shifts that were still being read when it opened may move it.
            update(next = {}){
              const wanted = clean(next.params?.shiftId), who = clean(next.person), week = clean(next.through);
              const moved = week !== through || (!known && next.shifts?.length > 0), day = moved ? lastDay(next) : date;
              known = next.shifts?.length > 0 || (known && week === through); through = week;
              if ((wanted && wanted !== shiftId) || who !== userId) { shiftId = wanted; userId = who; date = day; handle.destroy(); handle = open(next); return; }
              if (day === date) return;
              shiftId = ''; date = day;
              if (!handle.setDate(date)) { handle.destroy(); handle = open(next); }
            },
            destroy(){ handle.destroy(); }
          };
        } }]
    });
  }
  extendTimesheets();
  if (!extended) document.addEventListener('DOMContentLoaded', extendTimesheets, { once:true });
  // The switch is read from the organization's capabilities, which load after the page: redraw an open Timesheets.
  window.addEventListener('fm:capabilities:updated', () => { try { window.FirstMatePayrollTimesheets?.refresh?.(); } catch (_) {} });
})();

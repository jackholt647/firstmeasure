/* public/libraries/apps/payroll/journey-map.js
 *
 * Payroll › Timesheets › Map: where field assignees went on one day, rebuilt from the phone app's location readings
 * while they were clocked in. Draws GET /v1/payroll/organizations/:orgId/tracking/day (contract: assignee location tracking, "Server →
 * viewer"); it computes nothing the server decides (segments, stops, visits, colours) and only reads.
 *
 *   map        each person's track in their colour (close shades of their group's), drawn as honestly as the readings
 *              allow: solid where the server smoothed or snapped it to roads, dashed where it only had a few readings
 *              and joined them straight, dotted and faint where there were none (a gap, labelled with its length).
 *              Projects of the day are pins with their geofence and who arrived and left when; stops away from a
 *              project are markers (a supplier stop carries its receipt); events (clock, breaks, photos, notes,
 *              receipts, payments, permission changes) are small icons with where the location came from.
 *   timeline   per person, the day in order; a row pans the map. The scrubber replays the day: people move along
 *              their tracks, and people in the same place at the same time stack into one marker with a count.
 *   permission why a track is missing or broken: no app, never allowed, only while open, turned off, services off.
 *
 * Layout follows the space it is given (container queries): a side panel on a wide container, a bottom sheet on a
 * narrow one. Google Maps comes from the portal's own tag, as in projects/map-view.js; the timeline works without it.
 *
 *   FirstMateJourneyMap.mount(host, { orgId, date, shiftId, canEditColors, canManage, load?, saveGroupColor?, settings?, onOpen?, openTarget? })
 *     → { destroy(), refresh(), setDate(date) }
 * Projects and receipts open by id (the server sends no URLs): projects through Portal.navigation, receipts in their
 * project's Finances (else Receipts), as Financials does. canManage shows the tracking settings (GET/PUT …/tracking/settings).
 * Every day request carries the browser's time zone (tz).
 */
(function(){
  'use strict';
  if (window.FirstMateJourneyMap) return;

  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const finite = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (match, name) => (values && values[name] != null ? String(values[name]) : match));
  // Copy lives in the payroll namespace (loaded with the Payroll app) under journey_ keys.
  const t = (key, fallback, values) => { const readable = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('payroll', `journey_${key}`, readable, values) ?? readable; };
  const FALLBACK_COLOR = '#667085';
  const safeColor = (value) => /^#[0-9a-f]{3,8}$/i.test(clean(value)) ? clean(value) : FALLBACK_COLOR;
  const ms = (value) => { const n = Date.parse(clean(value)); return Number.isFinite(n) ? n : null; };
  const MINUTE = 60000;

  // ---- Words for what the server sends ------------------------------------------------------------------------

  const PERMISSIONS = {
    ok:{ tone:'ok', icon:'fa-location-arrow', label:() => t('perm_ok', 'Tracking'), short:() => t('perm_ok', 'Tracking'), why:() => t('perm_ok_why', 'Location is shared in the background while clocked in.') },
    no_app:{ tone:'muted', icon:'fa-mobile-screen', label:() => t('perm_no_app', 'No app'), short:() => t('perm_no_app', 'No app'), why:() => t('perm_no_app_why', 'They have not installed the FirstMate app on a phone, so there is no track. Clocking in from a browser or tablet records no location.') },
    never_granted:{ tone:'warn', icon:'fa-ban', label:() => t('perm_never', 'Location never allowed'), short:() => t('perm_never_short', 'Not allowed'), why:() => t('perm_never_why', 'The app asked for their location and they have not allowed it, so nothing was recorded.') },
    foreground_only:{ tone:'warn', icon:'fa-eye', label:() => t('perm_foreground', 'Only while the app is open'), short:() => t('perm_foreground_short', 'App open only'), why:() => t('perm_foreground_why', 'Background location is denied, so the track stops whenever the app is closed or the phone is locked. Ask them to allow location "All the time".') },
    denied:{ tone:'danger', icon:'fa-location-pin-lock', label:() => t('perm_denied', 'Location turned off'), short:() => t('perm_denied_short', 'Turned off'), why:() => t('perm_denied_why', 'They turned off location for the app in their phone settings.') },
    services_off:{ tone:'danger', icon:'fa-satellite-dish', label:() => t('perm_services', 'Location services off'), short:() => t('perm_services_short', 'Location off'), why:() => t('perm_services_why', 'Location services were switched off on the phone, for every app.') },
    tracking_off:{ tone:'muted', icon:'fa-toggle-off', label:() => t('perm_tracking_off', 'Tracking off'), short:() => t('perm_tracking_off', 'Tracking off'), why:() => t('perm_tracking_off_why', 'Tracking was switched off on their phone, so nothing was recorded.') },
    not_included:{ tone:'muted', icon:'fa-user-slash', label:() => t('perm_not_included', 'Not included'), short:() => t('perm_not_included', 'Not included'), why:() => t('perm_not_included_why', 'They are not included in location tracking.') }
  };
  const permissionOf = (state) => PERMISSIONS[clean(state)] || PERMISSIONS.ok;

  const EVENTS = {
    clock_in:{ icon:'fa-right-to-bracket', label:() => t('ev_clock_in', 'Clocked in') },
    clock_out:{ icon:'fa-right-from-bracket', label:() => t('ev_clock_out', 'Clocked out') },
    break_start:{ icon:'fa-mug-hot', label:() => t('ev_break_start', 'Started a break') },
    break_end:{ icon:'fa-play', label:() => t('ev_break_end', 'Ended a break') },
    visit_start:{ icon:'fa-location-dot', label:() => t('ev_visit_start', 'Arrived') },
    visit_stop:{ icon:'fa-flag-checkered', label:() => t('ev_visit_stop', 'Left') },
    note:{ icon:'fa-note-sticky', label:() => t('ev_note', 'Note') },
    photo:{ icon:'fa-camera', label:() => t('ev_photo', 'Photos') },
    checklist:{ icon:'fa-list-check', label:() => t('ev_checklist', 'Checklist done') },
    task:{ icon:'fa-square-check', label:() => t('ev_task', 'Task done') },
    receipt:{ icon:'fa-receipt', label:() => t('ev_receipt', 'Receipt') },
    payment:{ icon:'fa-credit-card', label:() => t('ev_payment', 'Payment') },
    permission:{ icon:'fa-shield-halved', label:() => t('ev_permission', 'Location permission changed') }
  };
  const eventOf = (kind) => EVENTS[clean(kind)] || { icon:'fa-circle', label:() => clean(kind) };
  const LOCATED = {
    device:(acc) => acc ? t('located_device_acc', 'From the phone at that moment (within {m})', { m:distanceLabel(acc, true) }) : t('located_device', 'From the phone at that moment'),
    breadcrumb:(acc) => acc ? t('located_breadcrumb_acc', 'The nearest reading on their track (within {m})', { m:distanceLabel(acc, true) }) : t('located_breadcrumb', 'The nearest reading on their track'),
    project:() => t('located_project', 'The project’s address: the phone gave no location'),
    none:() => t('located_none', 'No location')
  };
  function locatedText(item){
    const base = (LOCATED[item?.located] || LOCATED.device)(item?.acc);
    const offset = Math.abs(num(item?.offset_s));
    return item?.located === 'breadcrumb' && offset >= 60 ? `${base} · ${t('located_offset', '{d} from that moment', { d:durationLabel(offset) })}` : base;
  }
  // What a receipt's time means: printed on it, or when it was uploaded.
  const receiptTimeNote = (receipt) => receipt?.time_from === 'uploaded' ? t('receipt_time_uploaded', 'Time it was uploaded: no time printed on the receipt') : receipt?.time_from === 'printed' ? t('receipt_time_printed', 'Time printed on the receipt') : '';
  // Things a card or row can open: a project, a receipt (in its project's Finances, else Receipts), or a plain link.
  const projectLink = (project, label) => project?.id ? { open:`project:${project.id}`, url:clean(project.url), label } : null;
  const receiptLink = (id, projectId, url, label) => id ? { open:`receipt:${id}:${clean(projectId)}`, url:clean(url), label } : null;
  function linkHtml(link, cls = ''){
    if (!link) return '';
    if (link.url) return `<a href="${esc(link.url)}" class="${cls}" data-jm-link>${esc(link.label)}</a>`;
    return `<button type="button" class="jm-link ${cls}" data-jm-open="${esc(link.open)}">${esc(link.label)}</button>`;
  }
  const STOP_ICONS = { project:'fa-house-chimney', receipt:'fa-receipt', home_base:'fa-warehouse', unknown:'fa-circle-pause' };

  // ---- Time, distance and geometry ---------------------------------------------------------------------------

  const locale = () => clean(globalThis.PlatformLanguage?.locale?.() || document.documentElement.lang || navigator.language || 'en-US');
  const useMiles = () => /-(US|GB|LR|MM)$/i.test(locale()) || /^en$/i.test(locale());
  let zone = '';
  function timeLabel(value){
    const when = typeof value === 'number' ? value : ms(value);
    if (when == null) return '';
    try { return new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit', ...(zone ? { timeZone:zone } : {}) }).format(new Date(when)); }
    catch (_) { return new Date(when).toLocaleTimeString(); }
  }
  function dateLabel(key){
    try { return new Intl.DateTimeFormat(locale(), { weekday:'short', month:'short', day:'numeric', timeZone:'UTC' }).format(new Date(`${key}T12:00:00Z`)); }
    catch (_) { return key; }
  }
  function durationLabel(seconds){
    const minutes = Math.max(0, Math.round(num(seconds) / 60));
    if (minutes < 60) return t('dur_min', '{m} min', { m:minutes });
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return m ? t('dur_h_m', '{h} h {m} m', { h, m }) : t('dur_h', '{h} h', { h });
  }
  function distanceLabel(meters, short = false){
    const m = num(meters);
    if (useMiles()) {
      if (short || m < 160) return t('dist_ft', '{n} ft', { n:Math.round(m * 3.28084) });
      return t('dist_mi', '{n} mi', { n:(m / 1609.344).toFixed(m < 16093 ? 1 : 0) });
    }
    if (short || m < 1000) return t('dist_m', '{n} m', { n:Math.round(m) });
    return t('dist_km', '{n} km', { n:(m / 1000).toFixed(m < 10000 ? 1 : 0) });
  }
  function money(cents){
    try { return new Intl.NumberFormat(locale(), { style:'currency', currency:'USD' }).format(num(cents) / 100); }
    catch (_) { return `$${(num(cents) / 100).toFixed(2)}`; }
  }
  function haversine(a, b){
    const R = 6371008.8, rad = Math.PI / 180;
    const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const pathMeters = (path) => arr(path).reduce((sum, point, i, list) => (i ? sum + haversine(list[i - 1], point) : 0), 0);
  const validPoint = (point) => Array.isArray(point) && finite(point[0]) && finite(point[1]) && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180;

  /* Shift a path sideways by `meters` (left of travel), so tracks on the same road stay visible side by side. */
  function offsetPath(path, meters){
    if (!meters || path.length < 2) return path;
    const k = 111320;
    return path.map((point, i) => {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
      const cos = Math.cos(point[0] * Math.PI / 180);
      const dx = (b[1] - a[1]) * k * cos, dy = (b[0] - a[0]) * k;
      const length = Math.hypot(dx, dy);
      if (!length) return point;
      const nx = -dy / length, ny = dx / length;
      return [point[0] + (ny * meters) / k, point[1] + (nx * meters) / (k * (cos || 1)), point[2]];
    });
  }
  /* The part of a path up to `time`, with the point between readings interpolated. */
  function clipPath(path, time){
    if (time == null) return path;
    const out = [];
    for (let i = 0; i < path.length; i++) {
      const point = path[i];
      if (!finite(point[2]) || point[2] <= time) { out.push(point); continue; }
      const prev = path[i - 1];
      if (prev && finite(prev[2]) && point[2] > prev[2]) {
        const f = (time - prev[2]) / (point[2] - prev[2]);
        out.push([prev[0] + (point[0] - prev[0]) * f, prev[1] + (point[1] - prev[1]) * f, time]);
      }
      break;
    }
    return out;
  }

  /* Where someone was at `time`: on a segment (interpolated), at a stop, or last seen before a gap. Null outside shifts. */
  function positionAt(person, time){
    const shifts = arr(person.shifts);
    const onShift = shifts.some((shift) => { const a = ms(shift.clocked_in_at), b = ms(shift.clocked_out_at) ?? Date.now(); return a != null && time >= a && time <= b; });
    if (!onShift) return null;
    let last = null;
    for (const segment of arr(person.track?.segments)) {
      const start = ms(segment.start), end = ms(segment.end);
      const path = arr(segment.path).filter(validPoint);
      if (start == null || end == null || !path.length) continue;
      if (time < start) break;
      if (segment.kind === 'gap') {
        if (time <= end) return last ? { lat:last[0], lng:last[1], state:'lost', since:last[2] ?? start } : null;
        continue;
      }
      if (time <= end) {
        const clipped = clipPath(path, time);
        const point = clipped[clipped.length - 1] || path[0];
        return { lat:point[0], lng:point[1], state:segment.kind === 'still' ? 'still' : 'moving', since:start };
      }
      last = path[path.length - 1];
    }
    if (last) return { lat:last[0], lng:last[1], state:'lost', since:last[2] ?? time };
    return null;
  }

  /* The day of one person, in order, as rows for the timeline. Each row may carry a point (to pan to) and a link. */
  function buildTimeline(person, day){
    const rows = [];
    const projects = new Map(arr(day.projects).map((project) => [project.id, project]));
    const stops = arr(person.stops).map((stop) => ({ ...stop, a:ms(stop.arrived_at), b:ms(stop.left_at) })).filter((stop) => stop.a != null);
    const events = arr(person.events);
    const receipts = arr(person.receipts);
    const stopAt = (time) => stops.find((stop) => time >= stop.a - MINUTE && time <= (stop.b ?? stop.a) + MINUTE);
    const placeName = (stop) => clean(stop?.place?.label) || clean(projects.get(stop?.place?.project_id)?.title);
    const pointOf = (item) => (finite(item?.lat) && finite(item?.lng) ? [Number(item.lat), Number(item.lng)] : null);
    const timelineStates = arr(person.permission?.timeline).map((entry) => ({ ...entry, t:ms(entry.at) })).filter((entry) => entry.t != null).sort((a, b) => a.t - b.t);
    const stateDuring = (a, b) => {
      const inside = timelineStates.filter((entry) => entry.t >= a - MINUTE && entry.t <= b && entry.state !== 'ok');
      if (inside.length) return inside[0].state;
      const before = timelineStates.filter((entry) => entry.t <= a).pop();
      return before && before.state !== 'ok' ? before.state : '';
    };
    for (const shift of arr(person.shifts)) {
      const a = ms(shift.clocked_in_at), b = ms(shift.clocked_out_at);
      const inEvent = events.find((event) => event.kind === 'clock_in' && Math.abs(ms(event.at) - a) < 5 * MINUTE);
      const outEvent = events.find((event) => event.kind === 'clock_out' && b != null && Math.abs(ms(event.at) - b) < 5 * MINUTE);
      const where = (time) => placeName(stopAt(time));
      if (a != null) rows.push({ at:a, order:0, kind:'clock_in', icon:EVENTS.clock_in.icon, text:where(a) ? t('tl_clock_in_at', 'Clocked in at {place}', { place:where(a) }) : t('tl_clock_in', 'Clocked in'), point:pointOf(inEvent), event:inEvent?.id, note:inEvent && inEvent.located !== 'device' ? locatedText({ ...inEvent, located:inEvent.located || 'none' }) : '' });
      for (const pause of arr(shift.breaks)) {
        const s = ms(pause.start), e = ms(pause.end);
        if (s != null) rows.push({ at:s, end:e, order:3, kind:'break', icon:EVENTS.break_start.icon, text:t('tl_break', 'Break'), duration:e != null ? (e - s) / 1000 : null, tone:'quiet' });
      }
      if (b != null) rows.push({ at:b, order:9, kind:'clock_out', icon:EVENTS.clock_out.icon, text:where(b) ? t('tl_clock_out_at', 'Clocked out at {place}', { place:where(b) }) : t('tl_clock_out', 'Clocked out'), point:pointOf(outEvent), event:outEvent?.id, note:outEvent && outEvent.located !== 'device' ? locatedText({ ...outEvent, located:outEvent.located || 'none' }) : '' });
    }
    for (const segment of arr(person.track?.segments)) {
      const a = ms(segment.start), b = ms(segment.end);
      if (a == null || b == null) continue;
      const path = arr(segment.path).filter(validPoint);
      if (segment.kind === 'gap') {
        if (b - a < 2 * MINUTE) continue;
        const state = stateDuring(a, b);
        rows.push({ at:a, end:b, order:2, kind:'gap', icon:'fa-signal', tone:'gap', text:t('tl_gap', 'No location for {d}', { d:durationLabel((b - a) / 1000) }), note:state ? permissionOf(state).label() : t('tl_gap_why', 'Phone off, no signal or the app was closed'), point:path[0] || null, segment });
        continue;
      }
      if (segment.kind !== 'drive' && segment.kind !== 'walk') continue;
      const next = stops.filter((stop) => stop.a >= b - 2 * MINUTE).sort((x, y) => x.a - y.a)[0];
      const to = next && next.a - b < 10 * MINUTE ? placeName(next) : '';
      const verb = segment.kind === 'walk' ? (to ? t('tl_walk_to', 'Walked {d} to {place}', { d:durationLabel((b - a) / 1000), place:to }) : t('tl_walk', 'Walked {d}', { d:durationLabel((b - a) / 1000) }))
        : (to ? t('tl_drive_to', 'Drove {d} to {place}', { d:durationLabel((b - a) / 1000), place:to }) : t('tl_drive', 'Drove {d}', { d:durationLabel((b - a) / 1000) }));
      rows.push({ at:a, end:b, order:2, kind:segment.kind, icon:segment.kind === 'walk' ? 'fa-person-walking' : 'fa-car-side', text:verb, detail:distanceLabel(pathMeters(path)), note:segment.method === 'straight' ? t('tl_straight', 'Few readings: drawn as a straight line') : '', point:path[Math.floor(path.length / 2)] || null, bounds:path, segment });
    }
    for (const stop of stops) {
      const kind = clean(stop.place?.kind) || 'unknown';
      const name = placeName(stop);
      const duration = stop.duration_s ?? ((stop.b ?? stop.a) - stop.a) / 1000;
      const text = kind === 'project' ? t('tl_on_site', 'On site at {place}', { place:name })
        : kind === 'home_base' ? t('tl_at_base', 'At {place}', { place:name || t('home_base', 'the shop') })
        : name ? t('tl_stop_at', 'Stop at {place}', { place:name }) : t('tl_stop', 'Stopped');
      const project = kind === 'project' ? projects.get(stop.place.project_id) : null;
      rows.push({ at:stop.a, end:stop.b, order:1, kind:'stop', place:kind, icon:STOP_ICONS[kind] || STOP_ICONS.unknown, text, duration, point:pointOf(stop), stop:stop.id, link:projectLink(project, t('open_project', 'Open project')) });
      for (const receipt of receipts.filter((entry) => entry.stop_id === stop.id)) rows.push(receiptRow(receipt));
    }
    for (const receipt of receipts.filter((entry) => !stops.some((stop) => stop.id === entry.stop_id))) rows.push(receiptRow(receipt));
    function receiptRow(receipt){
      return { at:ms(receipt.at), order:4, kind:'receipt', icon:EVENTS.receipt.icon, tone:'money', text:t('tl_receipt', 'Bought materials at {vendor}, {time}, {total}', { vendor:clean(receipt.vendor) || t('supplier', 'a supplier'), time:timeLabel(receipt.at), total:money(receipt.total_cents) }), point:pointOf(receipt), link:receiptLink(receipt.id, receipt.project_id, receipt.url, t('open_receipt', 'Receipt')), note:receiptTimeNote(receipt) };
    }
    const folded = new Set(['clock_in', 'clock_out', 'break_start', 'break_end', 'receipt']);
    for (const event of events) {
      const when = ms(event.at);
      if (when == null) continue;
      if (folded.has(event.kind) && (event.kind !== 'receipt' || receipts.length)) continue;
      if ((event.kind === 'visit_start' || event.kind === 'visit_stop') && stops.some((stop) => stop.place?.project_id === event.project_id)) continue;
      const kind = eventOf(event.kind);
      rows.push({ at:when, order:5, kind:'event', icon:kind.icon, tone:event.kind === 'permission' ? 'warn' : 'minor', text:clean(event.label) || kind.label(), point:pointOf(event), event:event.id, link:event.ref?.type === 'receipt' ? receiptLink(event.ref.id, event.project_id, event.ref.url, t('open_receipt', 'Receipt')) : event.ref?.url ? { url:event.ref.url, label:t('open', 'Open') } : null, note:event.located && event.located !== 'device' ? locatedText(event) : '' });
    }
    return rows.filter((row) => row.at != null).sort((a, b) => a.at - b.at || a.order - b.order);
  }

  function filterPeople(day, filters){
    const projects = new Map(arr(day.projects).map((project) => [project.id, project]));
    return arr(day.people).filter((person) => {
      if (filters.person && person.user_id !== filters.person) return false;
      if (filters.group && clean(person.group_id) !== filters.group) return false;
      if (filters.branch) {
        const branches = arr(person.branch_ids).length ? arr(person.branch_ids) : [clean(person.branch_id)].filter(Boolean);
        if (branches.length && !branches.includes(filters.branch)) return false;
      }
      if (filters.project) {
        const project = projects.get(filters.project);
        const assigned = arr(project?.assigned_user_ids).includes(person.user_id);
        const visited = arr(person.visits).some((visit) => visit.project_id === filters.project) || arr(person.stops).some((stop) => stop.place?.project_id === filters.project);
        if (!assigned && !visited) return false;
      }
      return true;
    });
  }

  /* Items closer than `radius` pixels join one cluster (greedy, in order). */
  function clusterPoints(items, radius){
    const clusters = [];
    for (const item of items) {
      const hit = clusters.find((cluster) => Math.hypot(cluster.x - item.x, cluster.y - item.y) <= radius);
      if (hit) { hit.items.push(item); hit.x = hit.items.reduce((s, i) => s + i.x, 0) / hit.items.length; hit.y = hit.items.reduce((s, i) => s + i.y, 0) / hit.items.length; }
      else clusters.push({ x:item.x, y:item.y, items:[item] });
    }
    return clusters;
  }

  // ---- Styles ---------------------------------------------------------------------------------------------------

  const STYLES = `
  .jm-sheet{position:fixed;inset:0;z-index:2147483100;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(16,24,40,.45)}
  .jm-sheet-box{position:relative;width:min(1400px,100%);max-height:100%}
  .jm-sheet-box .jm-root{--jm-height:min(86vh,920px)}
  .jm-sheet-close{position:absolute;top:-12px;right:-12px;z-index:5;width:32px;height:32px;border-radius:50%;border:1px solid #eaecf0;background:#fff;cursor:pointer;box-shadow:0 2px 8px rgba(16,24,40,.18)}
  .jm-root{--jm-panel-w:380px;position:relative;display:flex;flex-direction:column;height:var(--jm-height,min(82vh,920px));min-height:460px;box-sizing:border-box;border:1px solid #eaecf0;border-radius:14px;overflow:hidden;background:#fff;container:jm/inline-size;isolation:isolate;font-size:13px;color:#101828}
  .jm-root *{box-sizing:border-box}
  .jm-root.is-off .jm-panel,.jm-root.is-off .jm-scrub,.jm-root.is-off .jm-legend{display:none}
  .jm-root.is-off .jm-body{grid-template-columns:minmax(0,1fr)}
  .jm-toolbar{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #eaecf0;background:#fcfcfd}
  .jm-date{display:inline-flex;align-items:center;border:1px solid #d0d5dd;border-radius:9px;background:#fff;overflow:hidden}
  .jm-date button{width:32px;height:34px;border:0;background:transparent;color:#475467;cursor:pointer}
  .jm-date button:hover{background:#f2f4f7}
  .jm-date input{height:34px;border:0;border-left:1px solid #eaecf0;border-right:1px solid #eaecf0;padding:0 8px;font:inherit;font-weight:700;color:#101828;background:#fff}
  .jm-select{height:34px;max-width:200px;border:1px solid #d0d5dd;border-radius:9px;padding:0 28px 0 10px;font:inherit;font-weight:650;color:#344054;background:#fff}
  .jm-select.is-set{border-color:var(--primary,#d93025);color:#101828}
  .jm-clear{height:34px;border:0;border-radius:9px;padding:0 10px;background:transparent;color:#475467;font:inherit;font-weight:700;cursor:pointer}
  .jm-clear:hover{background:#f2f4f7}
  .jm-body{position:relative;flex:1 1 auto;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) var(--jm-panel-w)}
  .jm-stage{position:relative;min-width:0;min-height:0;background:#e9edf1}
  .jm-canvas{position:absolute;inset:0}
  .jm-canvas .gm-style{font-family:inherit}
  .jm-panel{position:relative;display:flex;flex-direction:column;min-height:0;border-left:1px solid #eaecf0;background:#fff}
  .jm-panel-head{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #f2f4f7}
  .jm-panel-head strong{font-size:14px}
  .jm-panel-head span{color:#667085;font-weight:650}
  .jm-grip{display:none}
  .jm-people{flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px 8px 12px;scrollbar-width:thin}
  .jm-person{border-radius:12px;margin:4px 0;border:1px solid transparent}
  .jm-person.is-focus{border-color:color-mix(in srgb,var(--c) 40%,#eaecf0);background:color-mix(in srgb,var(--c) 4%,#fff)}
  .jm-person-head{width:100%;display:flex;align-items:center;gap:10px;padding:8px;border:0;border-radius:11px;background:transparent;text-align:left;font:inherit;color:inherit;cursor:pointer}
  .jm-person-head:hover{background:#f9fafb}
  .jm-av{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;background:var(--c);color:#fff;font-size:11px;font-weight:900;letter-spacing:.2px;box-shadow:0 0 0 2px #fff,0 0 0 3px color-mix(in srgb,var(--c) 45%,transparent)}
  .jm-person-main{flex:1 1 auto;min-width:0}
  .jm-person-name{display:block;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .jm-person-sub{display:block;margin-top:1px;color:#667085;font-size:11.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .jm-badge{flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;max-width:150px;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .jm-badge.ok{background:#ecfdf3;color:#067647}
  .jm-badge.warn{background:#fffaeb;color:#b54708}
  .jm-badge.danger{background:#fef3f2;color:#b42318}
  .jm-badge.muted{background:#f2f4f7;color:#475467}
  .jm-caret{flex:0 0 auto;color:#98a2b3;font-size:11px;transition:transform .2s ease}
  .jm-person-head[aria-expanded="true"] .jm-caret{transform:rotate(90deg)}
  .jm-person-body{padding:0 4px 8px 0}
  .jm-person-body[hidden]{display:none}
  .jm-perm{margin:2px 4px 8px 8px;padding:9px 10px;border-radius:10px;background:#f9fafb;color:#344054;font-size:12px;line-height:1.4}
  .jm-perm.warn{background:#fffaeb}
  .jm-perm.danger{background:#fef3f2}
  .jm-perm b{display:block;margin-bottom:2px}
  .jm-perm ol{margin:6px 0 0;padding:0;list-style:none}
  .jm-perm li{display:flex;gap:8px;padding:2px 0;color:#475467}
  .jm-perm li time{flex:0 0 58px;color:#667085;font-variant-numeric:tabular-nums}
  .jm-tl{margin:0;padding:0;list-style:none;position:relative}
  .jm-tl::before{content:'';position:absolute;left:82px;top:6px;bottom:6px;width:2px;background:color-mix(in srgb,var(--c) 22%,#eaecf0)}
  .jm-row{position:relative;display:grid;grid-template-columns:62px 18px minmax(0,1fr);gap:0 8px;align-items:start;padding:5px 4px;border-radius:8px;cursor:pointer}
  .jm-row:hover,.jm-row.is-hot{background:#f2f4f7}
  .jm-row time{color:#667085;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;text-align:right;padding-top:2px;white-space:nowrap}
  .jm-row-icon{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:#fff;color:var(--c);font-size:10px;box-shadow:0 0 0 2px color-mix(in srgb,var(--c) 30%,#fff)}
  .jm-row-text{min-width:0;font-weight:650;line-height:1.35}
  .jm-row-text small{display:block;color:#667085;font-size:11.5px;font-weight:600}
  .jm-row-text a{color:var(--primary-readable,var(--primary,#d93025));font-weight:800;text-decoration:none;margin-left:4px;white-space:nowrap}
  .jm-row-text a:hover{text-decoration:underline}
  .jm-link{border:0;padding:0;background:none;font:inherit;color:var(--primary-readable,var(--primary,#d93025));font-weight:800;cursor:pointer;white-space:nowrap}
  .jm-row-text .jm-link{margin-left:4px}
  .jm-link:hover{text-decoration:underline}
  .jm-dropped{margin:0 4px 8px 8px;color:#667085;font-size:11.5px;line-height:1.4}
  .jm-dropped i{margin-right:5px}
  .jm-gear{margin-left:auto;width:34px;height:34px;flex:0 0 auto;border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#475467;cursor:pointer}
  .jm-gear[aria-expanded="true"]{border-color:var(--primary,#d93025);color:var(--primary,#d93025)}
  .jm-settings{position:absolute;right:12px;top:12px;z-index:25;width:min(340px,calc(100% - 24px));max-height:calc(100% - 24px);overflow:auto;border-radius:14px;background:#fff;box-shadow:0 18px 44px rgba(15,23,42,.24),0 0 0 1px rgba(15,23,42,.06);font-size:12.5px;color:#344054}
  .jm-settings form{display:grid;gap:10px;padding:12px 14px 14px}
  .jm-settings h3{margin:0;font-size:14px;font-weight:900;color:#101828}
  .jm-settings label{display:grid;gap:4px;font-weight:700}
  .jm-settings label small,.jm-settings .jm-hint{color:#667085;font-weight:550;font-size:11.5px;line-height:1.35}
  .jm-settings input[type=number]{height:32px;width:100%;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:8px;padding:0 8px;font:inherit}
  .jm-settings .jm-check{display:flex;align-items:flex-start;gap:8px;font-weight:650}
  .jm-settings .jm-check input{margin-top:2px}
  .jm-settings fieldset{margin:0;padding:0;border:0;display:grid;gap:5px}
  .jm-settings legend{padding:0;margin-bottom:2px;font-weight:700}
  .jm-settings details summary{cursor:pointer;font-weight:700}
  .jm-settings details[open]{display:grid;gap:8px}
  .jm-settings .jm-two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .jm-settings .jm-actions{display:flex;justify-content:flex-end;gap:8px}
  .jm-settings .jm-actions button{height:32px;border-radius:8px;padding:0 12px;font:inherit;font-weight:800;cursor:pointer;border:1px solid #d0d5dd;background:#fff;color:#344054}
  .jm-settings .jm-actions button[type=submit]{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:#fff}
  .jm-settings .jm-error{color:#b42318;font-weight:700}
  .jm-row-side{color:#475467;font-weight:700;white-space:nowrap;margin-left:6px}
  .jm-row.minor .jm-row-text{font-weight:550;color:#475467}
  .jm-row.quiet .jm-row-icon{color:#667085}
  .jm-row.gap .jm-row-icon{color:#98a2b3;box-shadow:0 0 0 2px #eaecf0}
  .jm-row.gap .jm-row-text{color:#667085;font-style:italic}
  .jm-row.warn .jm-row-icon{color:#b54708}
  .jm-row.money .jm-row-icon{color:#067647}
  .jm-row.stop .jm-row-text{font-weight:800}
  .jm-empty-person{color:#667085;font-size:12px;padding:4px 0 6px}

  .jm-legend{position:absolute;left:12px;top:12px;z-index:3;max-width:min(300px,calc(100% - 80px));border-radius:12px;background:rgba(255,255,255,.94);box-shadow:0 8px 22px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.06);font-size:12px}
  .jm-legend summary{list-style:none;display:flex;align-items:center;gap:8px;padding:8px 11px;font-weight:800;cursor:pointer}
  .jm-legend summary::-webkit-details-marker{display:none}
  .jm-legend-body{padding:0 11px 10px;display:grid;gap:7px}
  .jm-legend h4{margin:4px 0 0;color:#667085;font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.4px}
  .jm-lg{display:flex;align-items:center;gap:8px;color:#344054;font-weight:650}
  .jm-swatch{position:relative;flex:0 0 auto;width:18px;height:18px;border-radius:6px;background:var(--c);box-shadow:inset 0 0 0 1px rgba(0,0,0,.08)}
  .jm-swatch input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:0;padding:0}
  .jm-swatch.is-edit::after{content:'\\f303';font:900 8px/1 'Font Awesome 6 Free','Font Awesome 5 Free';position:absolute;right:-4px;bottom:-4px;width:12px;height:12px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#fff;color:#475467;box-shadow:0 1px 2px rgba(0,0,0,.2)}
  .jm-shades{display:inline-flex;gap:2px;margin-left:auto}
  .jm-shades i{width:8px;height:8px;border-radius:50%;background:var(--c)}
  .jm-line{flex:0 0 auto;width:30px;height:0;border-top:4px solid #475467;border-radius:2px}
  .jm-line.dashed{border-top-style:dashed;border-top-width:3px}
  .jm-line.dotted{border-top:3px dotted #98a2b3}

  .jm-state{position:absolute;inset:0;z-index:6;display:flex;align-items:center;justify-content:center;padding:16px;pointer-events:none}
  .jm-state[hidden]{display:none}
  .jm-state-card{pointer-events:auto;max-width:360px;padding:16px 18px;border-radius:14px;background:rgba(255,255,255,.97);box-shadow:0 14px 36px rgba(15,23,42,.16);color:#344054;font-weight:650;line-height:1.45;text-align:center}
  .jm-state-card i{display:block;margin-bottom:8px;color:#98a2b3;font-size:20px}
  .jm-state-card strong{display:block;color:#101828;font-size:14px;margin-bottom:4px}
  .jm-state-card button{margin-top:10px;height:32px;padding:0 12px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;font:inherit;font-weight:800;cursor:pointer}
  .jm-state.is-note{inset:12px 60px auto 60px;align-items:flex-start;padding:0}
  .jm-state.is-note .jm-state-card{max-width:420px;padding:9px 14px;font-size:12px;text-align:left}
  .jm-state.is-note .jm-state-card i{display:none}

  .jm-scrub{position:absolute;left:12px;right:12px;bottom:12px;z-index:4;display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:14px;background:rgba(255,255,255,.95);box-shadow:0 10px 28px rgba(15,23,42,.16),0 0 0 1px rgba(15,23,42,.06)}
  .jm-scrub[hidden]{display:none}
  .jm-play{flex:0 0 auto;width:34px;height:34px;border:0;border-radius:50%;background:var(--primary,#d93025);color:var(--on-primary,#fff);cursor:pointer;font-size:12px}
  .jm-range{flex:1 1 auto;min-width:60px;accent-color:var(--primary,#d93025)}
  .jm-now{flex:0 0 auto;min-width:64px;font-weight:900;font-variant-numeric:tabular-nums;text-align:center}
  .jm-speed,.jm-whole{flex:0 0 auto;height:30px;padding:0 9px;border:1px solid #e4e7ec;border-radius:8px;background:#fff;font:inherit;font-weight:800;color:#475467;cursor:pointer}
  .jm-whole[hidden]{display:none}

  .jm-layer{position:absolute;left:0;top:0;width:0;height:0}
  .jm-mk{position:absolute;left:0;top:0;width:0;height:0}
  .jm-mk>button,.jm-mk>div{position:absolute;transform:translate(-50%,-50%);border:0;padding:0;font:inherit;cursor:pointer}
  .jm-mk.is-faded{opacity:.28}
  .jm-mk.is-hidden{display:none}
  .jm-proj{z-index:2}
  .jm-proj>button{transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center;background:transparent}
  .jm-proj-pin{width:30px;height:30px;display:flex;align-items:center;justify-content:center;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#101828;border:2.5px solid #fff;box-shadow:0 4px 10px rgba(15,23,42,.35)}
  .jm-proj-pin i{transform:rotate(45deg);color:#fff;font-size:11px}
  .jm-proj-label{margin-top:4px;display:flex;align-items:center;gap:4px;max-width:170px;padding:3px 8px;border-radius:999px;background:#101828;color:#fff;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 2px 6px rgba(15,23,42,.25)}
  .jm-proj-label span{overflow:hidden;text-overflow:ellipsis}
  .jm-proj-label i{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:var(--c);box-shadow:0 0 0 1px #fff}
  .jm-stop{z-index:3}
  .jm-stop>button{width:26px;height:26px;border-radius:8px;background:#fff;color:var(--c);font-size:11px;box-shadow:0 0 0 2.5px var(--c),0 3px 8px rgba(15,23,42,.3)}
  .jm-ev{z-index:4}
  .jm-ev>button{width:20px;height:20px;border-radius:50%;background:var(--c);color:#fff;font-size:9px;box-shadow:0 0 0 2px #fff,0 2px 5px rgba(15,23,42,.3)}
  .jm-ev.is-located-project>button,.jm-ev.is-located-breadcrumb>button{background:#fff;color:var(--c);box-shadow:0 0 0 2px var(--c),0 2px 5px rgba(15,23,42,.3)}
  .jm-gap{z-index:1}
  .jm-gap>div{padding:2px 7px;border-radius:999px;background:rgba(255,255,255,.92);color:#667085;font-size:10.5px;font-weight:800;white-space:nowrap;box-shadow:0 1px 4px rgba(15,23,42,.18);cursor:default}
  .jm-who{z-index:6}
  .jm-who>button{width:32px;height:32px;border-radius:50%;background:var(--c);color:#fff;font-size:11px;font-weight:900;box-shadow:0 0 0 3px #fff,0 4px 12px rgba(15,23,42,.4);transition:transform .15s ease}
  .jm-who.is-lost>button{background:#fff;color:var(--c);box-shadow:0 0 0 2px var(--c),0 0 0 4px #fff,0 2px 6px rgba(15,23,42,.3);opacity:.85}
  .jm-who.is-still>button::after{content:'';position:absolute;right:-1px;bottom:-1px;width:9px;height:9px;border-radius:50%;background:#12b76a;box-shadow:0 0 0 2px #fff}
  .jm-stack{z-index:7}
  .jm-stack>button{display:flex;align-items:center;padding:3px 8px 3px 3px;border-radius:999px;background:#fff;box-shadow:0 4px 14px rgba(15,23,42,.3),0 0 0 1px rgba(15,23,42,.08)}
  .jm-stack-dots{display:flex}
  .jm-stack-dots span{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-left:-8px;border-radius:50%;background:var(--c);color:#fff;font-size:9.5px;font-weight:900;box-shadow:0 0 0 2px #fff}
  .jm-stack-dots span:first-child{margin-left:0}
  .jm-stack b{margin-left:6px;font-size:12px;font-weight:900;color:#101828}
  .jm-stack.is-small>button{padding:2px 6px 2px 2px}
  .jm-stack.is-small .jm-stack-dots span{width:16px;height:16px;font-size:8px;margin-left:-6px}
  .jm-stack.is-small b{font-size:10.5px;margin-left:4px}
  .jm-fan{position:absolute;width:0;height:0;z-index:8}
  .jm-fan::before{content:'';position:absolute;left:var(--r-neg);top:var(--r-neg);width:var(--d);height:var(--d);border-radius:50%;background:rgba(255,255,255,.55);box-shadow:0 0 0 1px rgba(15,23,42,.12);pointer-events:none}
  .jm-card{position:absolute;z-index:20;width:290px;transform:translate(-50%,calc(-100% - 22px));border-radius:14px;background:#fff;box-shadow:0 18px 44px rgba(15,23,42,.24),0 0 0 1px rgba(15,23,42,.06);cursor:default;font-size:12.5px}
  .jm-card::after{content:'';position:absolute;left:50%;bottom:-6px;width:12px;height:12px;margin-left:-6px;background:#fff;transform:rotate(45deg)}
  .jm-card-stripe{height:4px;border-radius:14px 14px 0 0;background:var(--c,#101828)}
  .jm-card-body{position:relative;z-index:1;padding:10px 12px 12px;max-height:280px;overflow:auto}
  .jm-card-x{position:absolute;right:6px;top:8px;width:24px;height:24px;border:0;border-radius:7px;background:transparent;color:#98a2b3;cursor:pointer}
  .jm-card-x:hover{background:#f2f4f7;color:#344054}
  .jm-card h3{margin:0 26px 2px 0;font-size:14px;font-weight:900;line-height:1.25}
  .jm-card p{margin:3px 0;color:#475467;line-height:1.4}
  .jm-card .jm-meta{color:#667085;font-size:11.5px;font-weight:650}
  .jm-card ul{margin:6px 0 0;padding:0;list-style:none}
  .jm-card li{display:flex;align-items:center;gap:7px;padding:3px 0;border-top:1px solid #f2f4f7}
  .jm-card li:first-child{border-top:0}
  .jm-card li .jm-av{width:20px;height:20px;font-size:8.5px;box-shadow:none}
  .jm-card li span{flex:1 1 auto;min-width:84px}
  .jm-card li em{font-style:normal;color:#475467;font-weight:700;text-align:right;font-variant-numeric:tabular-nums}
  .jm-card li button{border:0;background:transparent;padding:0;font:inherit;font-weight:700;color:#101828;cursor:pointer;text-align:left}
  .jm-card a{color:var(--primary-readable,var(--primary,#d93025));font-weight:800;text-decoration:none}
  .jm-card a:hover{text-decoration:underline}

  @container jm (max-width: 760px){
    .jm-body{grid-template-columns:minmax(0,1fr)}
    .jm-panel{position:absolute;left:0;right:0;bottom:0;z-index:9;height:min(48%,420px);border-left:0;border-top:1px solid #eaecf0;border-radius:16px 16px 0 0;box-shadow:0 -10px 30px rgba(15,23,42,.16);transition:height .28s cubic-bezier(.2,.8,.2,1)}
    .jm-root.is-sheet-low .jm-panel{height:52px}
    .jm-root.is-sheet-low .jm-people{display:none}
    .jm-grip{display:block;position:absolute;left:50%;top:5px;width:44px;height:16px;margin-left:-22px;border:0;background:transparent;cursor:pointer}
    .jm-grip::before{content:'';display:block;width:36px;height:4px;margin:6px auto 0;border-radius:2px;background:#d0d5dd}
    .jm-panel-head{padding-top:16px}
    .jm-scrub{bottom:calc(min(48%,420px) + 10px);left:8px;right:8px;gap:6px;padding:6px 8px}
    .jm-root.is-sheet-low .jm-scrub{bottom:62px}
    .jm-speed{display:none}
    .jm-legend{left:8px;top:8px}
    .jm-state.is-note{inset:56px 8px auto 8px}
    .jm-toolbar{flex-wrap:nowrap;overflow-x:auto;padding:8px;scrollbar-width:none}
    .jm-toolbar::-webkit-scrollbar{display:none}
    .jm-select,.jm-date,.jm-clear{flex:0 0 auto;max-width:170px}
    .jm-settings{right:8px;top:8px;width:calc(100% - 16px)}
  }
  `;
  function injectCss(){
    if (document.getElementById('fm-journey-map-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-journey-map-css';
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

  // ---- Google Maps (the portal's own tag, as projects/map-view.js) ---------------------------------------------

  const mapsReady = () => !!(window.google?.maps?.Map && window.google?.maps?.OverlayView && window.google?.maps?.Polyline);
  let mapsPromise = null;
  function ensureMaps(timeout = 20000){
    if (mapsReady()) return Promise.resolve(true);
    if (mapsPromise) return mapsPromise;
    mapsPromise = (async () => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (mapsReady()) return true;
        if (typeof window.google?.maps?.importLibrary === 'function') {
          try { await window.google.maps.importLibrary('maps'); if (mapsReady()) return true; } catch (_) {}
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return mapsReady();
    })().finally(() => { mapsPromise = null; });
    return mapsPromise;
  }
  const MAP_STYLES = [
    { featureType:'poi', stylers:[{ visibility:'off' }] },
    { featureType:'transit', stylers:[{ visibility:'off' }] },
    { featureType:'road', elementType:'labels.icon', stylers:[{ visibility:'off' }] },
    { featureType:'landscape', stylers:[{ saturation:-70 }, { lightness:14 }] },
    { featureType:'road', stylers:[{ saturation:-85 }] },
    { featureType:'water', stylers:[{ saturation:-35 }, { lightness:8 }] }
  ];

  // ---- The server --------------------------------------------------------------------------------------------

  // The payroll API's base, as payroll-api.js finds it: /v1/payroll/organizations/:orgId/tracking/…
  function apiBase(){
    const app = window.__APP || {};
    if (app.payrollApiBase) return clean(app.payrollApiBase).replace(/\/+$/, '');
    if (app.platformApiBase) return clean(app.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/payroll').replace(/\/+$/, '');
    return `${location.origin}/v1/payroll`;
  }
  async function requestJson(url, options = {}){
    const go = globalThis.PlatformAPI?.fetch || fetch;
    const headers = { Accept:'application/json', ...(options.body ? { 'Content-Type':'application/json' } : {}) };
    const session = clean(window.__APP?.platformSessionCookieName || 'fm_platform_session');
    const csrf = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${session}_csrf=`));
    if (options.method && options.method !== 'GET' && csrf) headers['X-Platform-CSRF'] = decodeURIComponent(csrf.slice(session.length + 6));
    const response = await go(url, { method:options.method || 'GET', credentials:'include', cache:'no-store', headers, body:options.body ? JSON.stringify(options.body) : undefined });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok === false) { const error = new Error(clean(data?.error?.message || data?.message || data?.error) || `HTTP ${response.status}`); error.status = response.status; throw error; }
    return data;
  }
  const defaultLoad = (orgId, params) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => clean(value)));
    return requestJson(`${apiBase()}/organizations/${encodeURIComponent(orgId)}/tracking/day?${query}`);
  };
  const defaultSettings = (orgId, body) => requestJson(`${apiBase()}/organizations/${encodeURIComponent(orgId)}/tracking/settings`, body ? { method:'PUT', body } : {});
  // Opens a project or a receipt the way the rest of the portal does (financials' receipts, the navigator's projects).
  function defaultOpen(target){
    const nav = window.Portal?.navigation;
    if (target.type === 'project') {
      if (nav?.navigate) return void nav.navigate({ project:target.id }, { source:'journey-map', ownedKeys:['project'] });
      return void window.FirstMateProjectWindows?.open?.({ id:target.id });
    }
    if (target.type === 'receipt') {
      if (target.project_id && nav?.navigate) return void nav.navigate({ project:target.project_id, projectTab:'money', receipt:target.id }, { source:'journey-map', ownedKeys:['project', 'projectTab', 'receipt'] });
      return void nav?.push?.({ tab:'receipts', receipt:target.id }, { source:'journey-map', ownedKeys:['receipt'] });
    }
  }
  const browserZone = () => { try { return clean(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch (_) { return ''; } };
  const defaultSaveColor = (orgId, groupId, color) => requestJson(`${apiBase()}/organizations/${encodeURIComponent(orgId)}/tracking/groups/${encodeURIComponent(groupId)}/color`, { method:'PUT', body:{ color } });

  function todayKey(){ const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function shiftDay(key, days){ const d = new Date(`${key}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }

  // ---- The viewer ------------------------------------------------------------------------------------------

  function mount(host, options = {}){
    injectCss();
    const state = {
      orgId:clean(options.orgId), date:clean(options.date) || todayKey(), shiftId:clean(options.shiftId),
      day:null, error:'', loading:true,
      filters:{ person:clean(options.userId), group:'', branch:'', project:'' },
      focus:'', open:new Set(), time:null, playing:false, speed:1, sheetLow:false,
      map:null, layer:null, mapsFailed:false, overlays:{ lines:[], circles:[], accuracy:null },
      markers:[], card:null, expanded:'', destroyed:false, settings:null, raf:0, lastFrame:0, rows:new Map()
    };
    const load = options.load || ((params) => defaultLoad(state.orgId, params));
    const saveGroupColor = options.saveGroupColor || ((groupId, color) => defaultSaveColor(state.orgId, groupId, color));
    const settingsApi = options.settings || ((body) => defaultSettings(state.orgId, body));
    const openTarget = options.openTarget || defaultOpen;

    host.innerHTML = `<div class="jm-root" data-journey-map>
      <div class="jm-toolbar" data-jm-toolbar></div>
      <div class="jm-body">
        <div class="jm-stage">
          <div class="jm-canvas" data-jm-canvas></div>
          <details class="jm-legend" data-jm-legend></details>
          <div class="jm-settings" data-jm-settings hidden></div>
          <div class="jm-state" data-jm-state hidden></div>
          <div class="jm-scrub" data-jm-scrub hidden></div>
        </div>
        <aside class="jm-panel" data-jm-panel aria-label="${esc(t('timeline', 'Timeline'))}">
          <button type="button" class="jm-grip" data-jm-grip aria-label="${esc(t('toggle_sheet', 'Show or hide the timeline'))}"></button>
          <div class="jm-panel-head" data-jm-panel-head></div>
          <div class="jm-people" data-jm-people></div>
        </aside>
      </div>
    </div>`;
    const root = host.querySelector('[data-journey-map]');
    const $ = (selector) => root.querySelector(selector);
    zone = '';

    // -- Derived --
    const day = () => state.day || {};
    const terms = () => ({ group:clean(day().terms?.group) || t('group', 'Group'), groups:clean(day().terms?.groups) || t('groups', 'Groups') });
    const people = () => filterPeople(day(), state.filters);
    const personById = (id) => arr(day().people).find((person) => person.user_id === id);
    const groupById = (id) => arr(day().groups).find((group) => group.id === id);
    const colorOf = (person) => safeColor(person?.color || person?.group_color);
    const canEdit = () => options.canEditColors === true;
    const canManage = () => (options.canManage ?? options.canEditColors) === true;
    const tracked = (person) => arr(person.track?.segments).some((segment) => segment.kind !== 'gap' && arr(segment.path).length);
    function dayRange(){
      let a = Infinity, b = -Infinity;
      for (const person of people()) for (const shift of arr(person.shifts)) {
        const s = ms(shift.clocked_in_at), e = ms(shift.clocked_out_at) ?? Math.min(Date.now(), s + 16 * 3600000);
        if (s != null) { a = Math.min(a, s); b = Math.max(b, e); }
      }
      return Number.isFinite(a) && b > a ? { a, b } : null;
    }

    // -- Loading --
    async function reload(){
      state.loading = true; state.error = '';
      root.classList.toggle('is-off', !state.day);
      drawState();
      const params = { ...(state.shiftId ? { shift_id:state.shiftId } : { date:state.date }), tz:browserZone() };
      try {
        const data = await load(params);
        if (state.destroyed) return;
        state.day = data || {};
        zone = clean(state.day.timezone);
        if (state.day.date) state.date = clean(state.day.date);
        if (state.shiftId) {
          const owner = arr(state.day.people).find((person) => arr(person.shifts).some((shift) => shift.focus === true || shift.id === state.shiftId));
          if (owner) { state.filters.person = owner.user_id; state.focus = owner.user_id; state.open = new Set([owner.user_id]); }
          state.shiftId = '';
        }
      } catch (error) {
        if (state.destroyed) return;
        state.day = null; state.error = clean(error?.message) || t('load_failed', 'The day could not be loaded.');
      }
      state.loading = false; state.time = null; stop(); state.card = null; state.expanded = '';
      drawAll({ fit:true });
    }

    // -- Toolbar --
    function drawToolbar(){
      const d = day();
      const option = (value, label, selected) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
      const select = (key, all, entries) => `<select class="jm-select${state.filters[key] ? ' is-set' : ''}" data-jm-filter="${key}" aria-label="${esc(all)}">${option('', all, !state.filters[key])}${entries.map(([value, label]) => option(value, label, state.filters[key] === value)).join('')}</select>`;
      const branches = arr(d.branches);
      const any = Object.values(state.filters).some(Boolean);
      $('[data-jm-toolbar]').innerHTML = `
        <div class="jm-date">
          <button type="button" data-jm-day="-1" aria-label="${esc(t('prev_day', 'Previous day'))}"><i class="fas fa-chevron-left"></i></button>
          <input type="date" data-jm-date value="${esc(state.date)}" aria-label="${esc(t('day', 'Day'))}">
          <button type="button" data-jm-day="1" aria-label="${esc(t('next_day', 'Next day'))}"><i class="fas fa-chevron-right"></i></button>
        </div>
        ${!off() ? `${select('person', t('all_people', 'Everyone'), arr(d.people).map((person) => [person.user_id, person.name]))}
        ${arr(d.groups).length ? select('group', t('all_groups', 'All {groups}', { groups:terms().groups.toLowerCase() }), arr(d.groups).filter((group) => !state.filters.branch || !arr(group.branch_ids).length || arr(group.branch_ids).includes(state.filters.branch)).map((group) => [group.id, group.name])) : ''}
        ${branches.length > 1 ? select('branch', t('all_branches', 'All branches'), branches.map((branch) => [branch.id, branch.name])) : ''}
        ${arr(d.projects).length ? select('project', t('all_projects', 'All projects'), arr(d.projects).map((project) => [project.id, project.title])) : ''}
        ${any ? `<button type="button" class="jm-clear" data-jm-clear>${esc(t('clear', 'Clear'))}</button>` : ''}` : ''}
        ${canManage() && state.day && !state.error ? `<button type="button" class="jm-gear" data-jm-settings-open aria-expanded="${!!state.settings}" aria-label="${esc(t('settings', 'Tracking settings'))}" title="${esc(t('settings', 'Tracking settings'))}"><i class="fas fa-gear"></i></button>` : ''}`;
    }

    // -- States --
    function drawState(){
      const el = $('[data-jm-state]');
      const card = (icon, title, text, retry = false) => `<div class="jm-state-card"><i class="fas ${icon}"></i><strong>${esc(title)}</strong>${text ? esc(text) : ''}${retry ? `<br><button type="button" data-jm-retry>${esc(t('retry', 'Try again'))}</button>` : ''}</div>`;
      el.classList.remove('is-note');
      let html = '';
      if (state.loading) html = card('fa-spinner fa-spin', t('loading', 'Loading the day…'), '');
      else if (state.error) html = card('fa-triangle-exclamation', t('load_failed', 'The day could not be loaded.'), state.error, true);
      else if (day().tracking && day().tracking.enabled === false) html = card('fa-location-crosshairs', t('disabled', 'Location tracking is off'), t('disabled_text', 'Your organization has not switched on location tracking for people on the clock. An administrator can turn it on in Settings.'));
      else if (!arr(day().people).length) html = card('fa-route', t('nobody', 'Nobody clocked in on {date}', { date:dateLabel(state.date) }), t('nobody_text', 'Pick another day.'));
      else if (!people().length) html = card('fa-filter', t('no_match', 'Nobody matches these filters'), '');
      else if (!people().some(tracked)) { html = card('fa-route', t('no_tracks', 'No tracks on {date}', { date:dateLabel(state.date) }), t('no_tracks_text', 'Nobody shown was tracked: the timeline says why for each person.')); el.classList.add('is-note'); }
      else if (state.mapsFailed) { html = card('fa-map', t('map_failed', 'The map could not be loaded.'), t('map_failed_text', 'The timeline still shows the day.')); el.classList.add('is-note'); }
      el.hidden = !html;
      el.innerHTML = html;
    }

    // Road matching: lines follow roads once a closed shift is matched; say so, or why it cannot be.
    function roadsNote(){
      const snapping = day().tracking?.road_snapping;
      const state = clean(typeof snapping === 'object' && snapping ? snapping.state : snapping);
      const snapped = people().some((person) => arr(person.track?.segments).some((segment) => segment.method === 'roads'));
      if (snapped) return t('roads_on', 'Lines of closed shifts follow the roads.');
      if (state === 'on') return t('roads_later', 'Lines follow the roads once a shift is closed.');
      if (state === 'refused' || state === 'no_key') return t('roads_off', 'Lines are not matched to roads: road matching is unavailable.');
      return '';
    }

    // -- Legend --
    function drawLegend(){
      const el = $('[data-jm-legend]');
      if (!state.day || day().tracking?.enabled === false) { el.hidden = true; return; }
      el.hidden = false;
      const groups = arr(day().groups);
      const members = (group) => arr(day().people).filter((person) => person.group_id === group.id);
      const ungrouped = arr(day().people).filter((person) => !groupById(person.group_id));
      const wasOpen = el.open || (!el.dataset.drawn && root.getBoundingClientRect().width >= 1100);
      el.dataset.drawn = '1';
      el.innerHTML = `<summary><i class="fas fa-layer-group"></i>${esc(t('legend', 'Legend'))}</summary><div class="jm-legend-body">
        ${groups.length || ungrouped.length ? `<h4>${esc(terms().groups)}</h4>` : ''}
        ${groups.map((group) => `<div class="jm-lg"><span class="jm-swatch${canEdit() ? ' is-edit' : ''}" style="--c:${safeColor(group.color)}"${canEdit() ? ` title="${esc(t('change_color', 'Change the {group} color', { group:terms().group.toLowerCase() }))}"` : ''}>${canEdit() ? `<input type="color" data-jm-group-color="${esc(group.id)}" value="${esc(safeColor(group.color))}" aria-label="${esc(t('color_of', 'Color of {name}', { name:group.name }))}">` : ''}</span><span>${esc(group.name)}</span><span class="jm-shades">${members(group).map((person) => `<i style="--c:${colorOf(person)}" title="${esc(person.name)}"></i>`).join('')}</span></div>`).join('')}
        ${ungrouped.length ? `<div class="jm-lg"><span class="jm-swatch" style="--c:${FALLBACK_COLOR}"></span><span>${esc(t('no_group', 'No {group}', { group:terms().group.toLowerCase() }))}</span><span class="jm-shades">${ungrouped.map((person) => `<i style="--c:${colorOf(person)}" title="${esc(person.name)}"></i>`).join('')}</span></div>` : ''}
        <h4>${esc(t('lines', 'Lines'))}</h4>
        <div class="jm-lg"><span class="jm-line"></span><span>${esc(t('line_solid', 'Route from the phone’s readings'))}</span></div>
        ${roadsNote() ? `<div class="jm-lg"><span class="jm-line" style="opacity:.0"></span><span class="jm-hint">${esc(roadsNote())}</span></div>` : ''}
        <div class="jm-lg"><span class="jm-line dashed"></span><span>${esc(t('line_dashed', 'Few readings: joined with a straight line'))}</span></div>
        <div class="jm-lg"><span class="jm-line dotted"></span><span>${esc(t('line_dotted', 'No location: phone off, no signal or permission'))}</span></div>
      </div>`;
      el.open = wasOpen;
    }

    function droppedNote(person){
      const accuracy = num(person.track?.dropped?.accuracy), speed = num(person.track?.dropped?.speed);
      if (!accuracy && !speed) return '';
      const parts = [accuracy ? t('dropped_accuracy', '{n} too inaccurate', { n:accuracy }) : '', speed ? t('dropped_speed', '{n} impossible jumps', { n:speed }) : ''].filter(Boolean).join(', ');
      return `<div class="jm-dropped"><i class="fas fa-filter"></i>${esc(t('dropped', 'Readings left out: {list}', { list:parts }))}</div>`;
    }

    // -- Panel --
    function drawPanel(){
      const list = people();
      $('[data-jm-panel-head]').innerHTML = state.day ? `<strong>${esc(dateLabel(state.date))}</strong><span>${esc(list.length === 1 ? t('people_one', '1 person') : t('people_count', '{n} people', { n:list.length }))}</span>` : '';
      root.classList.toggle('is-sheet-low', state.sheetLow);
      state.rows.clear();
      if (!state.day || day().tracking?.enabled === false) { $('[data-jm-people]').innerHTML = ''; return; }
      if (list.length === 1) state.open.add(list[0].user_id);
      $('[data-jm-people]').innerHTML = list.map((person) => {
        const color = colorOf(person);
        const permission = permissionOf(person.permission?.current);
        const group = groupById(person.group_id);
        const shifts = arr(person.shifts);
        const span = shifts.length ? `${timeLabel(shifts[0].clocked_in_at)}–${shifts[shifts.length - 1].clocked_out_at ? timeLabel(shifts[shifts.length - 1].clocked_out_at) : t('now', 'now')}` : '';
        const sub = [group?.name, span, tracked(person) ? distanceLabel(person.track.distance_m) : '', tracked(person) && person.track.moving_s ? t('moving', '{d} moving', { d:durationLabel(person.track.moving_s) }) : ''].filter(Boolean).join(' · ');
        const open = state.open.has(person.user_id);
        const rows = buildTimeline(person, day());
        rows.forEach((row, index) => state.rows.set(`${person.user_id}:${index}`, { ...row, person:person.user_id }));
        const states = arr(person.permission?.timeline);
        const permissionNote = person.permission?.current && person.permission.current !== 'ok' || states.some((entry) => entry.state !== 'ok')
          ? `<div class="jm-perm ${permission.tone}"><b><i class="fas ${permission.icon}"></i> ${esc(permission.label())}</b>${esc(permission.why())}${states.length > 1 ? `<ol>${states.map((entry) => `<li><time>${esc(timeLabel(entry.at))}</time><span>${esc(permissionOf(entry.state).label())}</span></li>`).join('')}</ol>` : ''}</div>` : '';
        return `<section class="jm-person${state.focus === person.user_id ? ' is-focus' : ''}" style="--c:${color}" data-jm-person-card="${esc(person.user_id)}">
          <button type="button" class="jm-person-head" data-jm-person="${esc(person.user_id)}" aria-expanded="${open}">
            <span class="jm-av">${esc(clean(person.initials) || clean(person.name).slice(0, 2).toUpperCase())}</span>
            <span class="jm-person-main"><span class="jm-person-name">${esc(person.name)}</span><span class="jm-person-sub">${esc(sub)}</span></span>
            <span class="jm-badge ${permission.tone}" title="${esc(`${permission.label()}: ${permission.why()}`)}"><i class="fas ${permission.icon}"></i>${esc(permission.short())}</span>
            <i class="fas fa-chevron-right jm-caret" aria-hidden="true"></i>
          </button>
          <div class="jm-person-body"${open ? '' : ' hidden'}>
            ${permissionNote}
            ${droppedNote(person)}
            ${rows.length ? `<ol class="jm-tl">${rows.map((row, index) => `<li class="jm-row ${esc(row.kind)} ${esc(row.tone || '')}" data-jm-row="${esc(person.user_id)}:${index}" tabindex="0">
              <time>${esc(timeLabel(row.at))}</time>
              <span class="jm-row-icon"><i class="fas ${esc(row.icon)}"></i></span>
              <span class="jm-row-text">${esc(row.text)}${row.duration ? `<span class="jm-row-side">${esc(durationLabel(row.duration))}</span>` : ''}${row.detail ? `<span class="jm-row-side">${esc(row.detail)}</span>` : ''}${linkHtml(row.link)}${row.note ? `<small>${esc(row.note)}</small>` : ''}</span>
            </li>`).join('')}</ol>` : `<div class="jm-empty-person">${esc(t('no_shift', 'No shift on this day.'))}</div>`}
          </div>
        </section>`;
      }).join('') || `<div class="jm-empty-person" style="padding:12px">${esc(t('no_match', 'Nobody matches these filters'))}</div>`;
    }

    // -- Scrubber --
    function drawScrub(){
      const el = $('[data-jm-scrub]');
      const range = dayRange();
      if (!range || !people().some(tracked)) { el.hidden = true; return; }
      el.hidden = false;
      const value = state.time == null ? Math.round((range.b - range.a) / MINUTE) : Math.round((state.time - range.a) / MINUTE);
      if (!el.firstChild) {
        el.innerHTML = `<button type="button" class="jm-play" data-jm-play></button>
          <input type="range" class="jm-range" data-jm-range min="0" step="1" aria-label="${esc(t('replay', 'Replay the day'))}">
          <span class="jm-now" data-jm-now></span>
          <button type="button" class="jm-speed" data-jm-speed></button>
          <button type="button" class="jm-whole" data-jm-whole>${esc(t('whole_day', 'Whole day'))}</button>`;
      }
      const input = el.querySelector('[data-jm-range]');
      input.max = String(Math.round((range.b - range.a) / MINUTE));
      if (document.activeElement !== input || state.playing) input.value = String(value);
      el.querySelector('[data-jm-play]').innerHTML = `<i class="fas ${state.playing ? 'fa-pause' : 'fa-play'}"></i>`;
      el.querySelector('[data-jm-play]').setAttribute('aria-label', state.playing ? t('pause', 'Pause') : t('play', 'Replay the day'));
      el.querySelector('[data-jm-now]').textContent = state.time == null ? t('all_day', 'All day') : timeLabel(state.time);
      el.querySelector('[data-jm-speed]').textContent = `${state.speed}×`;
      el.querySelector('[data-jm-whole]').hidden = state.time == null;
    }
    function stop(){ state.playing = false; if (state.raf) cancelAnimationFrame(state.raf); state.raf = 0; }
    function play(){
      const range = dayRange();
      if (!range) return;
      if (state.time == null || state.time >= range.b) state.time = range.a;
      state.playing = true; state.lastFrame = 0;
      const step = (now) => {
        if (!state.playing || state.destroyed) return;
        if (document.hidden) { stop(); drawScrub(); return; }
        const dt = state.lastFrame ? Math.min(100, now - state.lastFrame) : 16;
        state.lastFrame = now;
        // 1× replays about six minutes of the day each second.
        state.time = Math.min(range.b, state.time + dt * 6 * state.speed * MINUTE / 1000);
        if (state.time >= range.b) stop();
        drawTime();
        if (state.playing) state.raf = requestAnimationFrame(step);
      };
      state.raf = requestAnimationFrame(step);
      drawScrub();
    }
    function setTime(time){ state.time = time; drawTime(); }
    function drawTime(){ drawScrub(); drawTracks(); layout(); }

    // -- Map --
    async function ensureMap(){
      if (state.map || state.mapsFailed) return !!state.map;
      const ok = await ensureMaps(options.mapsTimeoutMs || 20000);
      if (state.destroyed) return false;
      if (!ok) { state.mapsFailed = true; drawState(); return false; }
      const g = window.google.maps;
      state.map = new g.Map($('[data-jm-canvas]'), { center:{ lat:39.8283, lng:-98.5795 }, zoom:4, minZoom:3, maxZoom:20, disableDefaultUI:true, zoomControl:true, clickableIcons:false, gestureHandling:'greedy', styles:MAP_STYLES, backgroundColor:'#e9edf1' });
      class JourneyLayer extends g.OverlayView {
        constructor(){
          super();
          this.div = document.createElement('div');
          this.div.className = 'jm-layer';
          // Ours first: the map's own hit blocking on this element stops clicks from reaching the root.
          this.div.addEventListener('pointerdown', () => { if (state.playing) { stop(); drawScrub(); } });
          this.div.addEventListener('click', (event) => { onClick(event); event.stopPropagation(); });
        }
        onAdd(){ this.getPanes().overlayMouseTarget.appendChild(this.div); g.OverlayView.preventMapHitsFrom?.(this.div); }
        onRemove(){ this.div.remove(); }
        draw(){ layout(); }
      }
      state.layer = new JourneyLayer();
      state.layer.setMap(state.map);
      state.map.addListener('click', () => { if (state.card || state.expanded) { state.card = null; state.expanded = ''; clearAccuracy(); layout(); } });
      // Side-by-side offsets are in pixels, so the paths are worked out again at each zoom.
      let pending = 0;
      state.map.addListener('zoom_changed', () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; drawTracks(); }); });
      return true;
    }
    const metersPerPixel = () => { const center = state.map?.getCenter?.(); const lat = center ? center.lat() : 40; return 156543.03392 * Math.cos(lat * Math.PI / 180) / 2 ** (state.map?.getZoom?.() || 12); };

    function clearOverlays(){
      for (const line of state.overlays.lines) line.poly.setMap(null);
      for (const circle of state.overlays.circles) circle.setMap(null);
      state.overlays.lines = []; state.overlays.circles = [];
      clearAccuracy();
    }
    function clearAccuracy(){ state.overlays.accuracy?.setMap(null); state.overlays.accuracy = null; }

    /* One polyline per segment (and a white casing under solid ones). Paths are offset per person and clipped to the replay time. */
    function buildTracks(){
      if (!state.map) return;
      clearOverlays();
      const g = window.google.maps;
      const list = people();
      for (const project of arr(day().projects)) {
        if (!finite(project.lat) || !finite(project.lng) || !num(project.geofence_m)) continue;
        if (state.filters.project && project.id !== state.filters.project) continue;
        state.overlays.circles.push(new g.Circle({ map:state.map, center:{ lat:Number(project.lat), lng:Number(project.lng) }, radius:num(project.geofence_m), strokeColor:'#101828', strokeOpacity:.35, strokeWeight:1.5, fillColor:'#101828', fillOpacity:.05, clickable:false, zIndex:1 }));
      }
      list.forEach((person, rank) => {
        const color = colorOf(person);
        for (const segment of arr(person.track?.segments)) {
          const path = arr(segment.path).filter(validPoint);
          if (path.length < 2 || segment.kind === 'still') continue;
          const gap = segment.kind === 'gap';
          const dashed = !gap && segment.method === 'straight';
          const solid = !gap && !dashed;
          const base = { map:state.map, clickable:!gap, geodesic:false };
          const entry = { person:person.user_id, rank, segment, path, gap, solid, dashed, color };
          if (solid) state.overlays.lines.push({ ...entry, role:'casing', poly:new g.Polyline({ ...base, clickable:false, strokeColor:'#ffffff', strokeOpacity:.85, strokeWeight:segment.kind === 'walk' ? 6 : 7.5, zIndex:10 + rank * 3 }) });
          const poly = new g.Polyline({ ...base, strokeColor:gap ? '#98a2b3' : color, strokeOpacity:solid ? .95 : 0, strokeWeight:segment.kind === 'walk' ? 3 : 4.5, zIndex:11 + rank * 3,
            icons:gap ? [{ icon:{ path:g.SymbolPath.CIRCLE, scale:1.6, strokeOpacity:0, fillColor:'#98a2b3', fillOpacity:.8 }, offset:'0', repeat:'9px' }]
              : dashed ? [{ icon:{ path:'M 0,-1 0,1', strokeColor:color, strokeOpacity:.95, strokeWeight:4, scale:3 }, offset:'0', repeat:'14px' }] : undefined });
          if (!gap) poly.addListener('click', (event) => openSegment(entry, event?.latLng));
          state.overlays.lines.push({ ...entry, role:'line', poly });
          if (!gap) state.overlays.lines.push({ ...entry, role:'ghost', poly:new g.Polyline({ ...base, clickable:false, visible:false, strokeColor:color, strokeOpacity:solid ? .22 : 0, strokeWeight:4, zIndex:5 + rank,
            icons:dashed ? [{ icon:{ path:'M 0,-1 0,1', strokeColor:color, strokeOpacity:.22, strokeWeight:4, scale:3 }, offset:'0', repeat:'14px' }] : undefined }) });
        }
      });
      drawTracks();
    }
    function drawTracks(){
      if (!state.map) return;
      const count = people().length;
      const mpp = metersPerPixel();
      const shown = people().map((person) => person.user_id);
      for (const line of state.overlays.lines) {
        // Side by side, about 4 px apart, so a group driving together shows every colour.
        const rank = shown.indexOf(line.person);
        const offset = count > 1 ? Math.max(-40, Math.min(40, (rank - (count - 1) / 2) * 4 * mpp)) : 0;
        const full = offsetPath(line.path, offset);
        const faded = state.focus && state.focus !== line.person;
        if (line.role === 'ghost') {
          line.poly.setOptions({ visible:state.time != null && !faded });
          if (state.time != null) line.poly.setPath(full.map(([lat, lng]) => ({ lat, lng })));
          continue;
        }
        const path = clipPath(full, state.time);
        line.poly.setPath(path.map(([lat, lng]) => ({ lat, lng })));
        const opacity = faded ? .2 : 1;
        if (line.role === 'casing') line.poly.setOptions({ strokeOpacity:.85 * opacity, visible:path.length > 1 });
        else if (line.solid) line.poly.setOptions({ strokeOpacity:.95 * opacity, visible:path.length > 1 });
        else {
          const icons = line.poly.get?.('icons');
          if (Array.isArray(icons) && icons[0]) { icons[0].icon = { ...icons[0].icon, ...(line.gap ? { fillOpacity:.8 * opacity } : { strokeOpacity:.95 * opacity }) }; line.poly.setOptions({ icons, visible:path.length > 1 }); }
          else line.poly.setOptions({ visible:path.length > 1 });
        }
      }
    }
    function fit(){
      if (!state.map) return;
      const g = window.google.maps;
      const bounds = new g.LatLngBounds();
      let any = false;
      const add = (lat, lng) => { if (finite(lat) && finite(lng)) { bounds.extend({ lat:Number(lat), lng:Number(lng) }); any = true; } };
      const list = people();
      for (const person of list) {
        if (state.focus && person.user_id !== state.focus) continue;
        for (const segment of arr(person.track?.segments)) for (const point of arr(segment.path).filter(validPoint)) add(point[0], point[1]);
        for (const event of arr(person.events)) add(event.lat, event.lng);
      }
      for (const project of arr(day().projects)) if (!state.focus && (!state.filters.project || project.id === state.filters.project) && projectVisible(project)) add(project.lat, project.lng);
      if (!any) return;
      const wide = root.getBoundingClientRect().width > 760;
      const stage = $('.jm-stage').getBoundingClientRect().height || 400;
      // Below the scrubber, and on a narrow container above the timeline sheet, which covers the bottom of the map.
      const covered = wide ? 70 : (state.sheetLow ? 52 : $('[data-jm-panel]').getBoundingClientRect().height) + 66;
      const ne = bounds.getNorthEast(), sw = bounds.getSouthWest();
      // One place (or a few metres): a street-level view, not the closest zoom.
      if (haversine([ne.lat(), ne.lng()], [sw.lat(), sw.lng()]) < 120) { state.map.setCenter(bounds.getCenter()); state.map.setZoom(16); if (!wide) state.map.panBy?.(0, Math.round(covered / 2)); return; }
      state.map.fitBounds(bounds, { top:wide ? 50 : 64, left:wide ? 60 : 30, right:wide ? 60 : 30, bottom:Math.min(Math.max(40, stage - 140), covered + 20) });
    }
    const projectVisible = (project) => {
      const ids = new Set(people().map((person) => person.user_id));
      return arr(project.assigned_user_ids).some((id) => ids.has(id)) || people().some((person) => arr(person.visits).some((visit) => visit.project_id === project.id));
    };

    // -- HTML markers: projects, stops, events, people during a replay; stacked when they overlap --
    function markerItems(){
      const items = [];
      const list = people();
      const ids = new Set(list.map((person) => person.user_id));
      for (const project of arr(day().projects)) {
        if (!finite(project.lat) || !finite(project.lng) || !projectVisible(project)) continue;
        if (state.filters.project && project.id !== state.filters.project) continue;
        const visitors = list.filter((person) => arr(person.visits).some((visit) => visit.project_id === project.id) || arr(person.stops).some((stop) => stop.place?.project_id === project.id));
        items.push({ id:`p:${project.id}`, group:'project', lat:Number(project.lat), lng:Number(project.lng), project, visitors, faded:state.focus && !visitors.some((person) => person.user_id === state.focus) && !arr(project.assigned_user_ids).includes(state.focus) });
      }
      // Zoomed out, what happened inside a project's circle is listed on the project's card instead of crowding its pin.
      const zoomedOut = (state.map?.getZoom?.() || 0) < 15;
      const atProject = (lat, lng) => zoomedOut && items.some((item) => item.group === 'project' && haversine([item.lat, item.lng], [lat, lng]) <= Math.max(60, num(item.project.geofence_m)) * 1.5);
      for (const person of list) {
        const faded = !!state.focus && state.focus !== person.user_id;
        for (const stop of arr(person.stops)) {
          if (stop.place?.kind === 'project' || !finite(stop.lat) || !finite(stop.lng) || atProject(Number(stop.lat), Number(stop.lng))) continue;
          if (state.time != null && ms(stop.arrived_at) > state.time) continue;
          items.push({ id:`s:${person.user_id}:${stop.id}`, group:'stop', lat:Number(stop.lat), lng:Number(stop.lng), person, stop, faded });
        }
        for (const event of arr(person.events)) {
          if (!finite(event.lat) || !finite(event.lng) || atProject(Number(event.lat), Number(event.lng))) continue;
          if (state.time != null && ms(event.at) > state.time) continue;
          items.push({ id:`e:${person.user_id}:${event.id}`, group:'event', lat:Number(event.lat), lng:Number(event.lng), person, event, faded });
        }
        for (const segment of arr(person.track?.segments)) {
          if (segment.kind !== 'gap' || ms(segment.end) - ms(segment.start) < 5 * MINUTE) continue;
          if (state.time != null && ms(segment.start) > state.time) continue;
          const path = arr(segment.path).filter(validPoint);
          if (!path.length) continue;
          const a = path[0], b = path[path.length - 1];
          // A gap that starts and ends in the same place draws no line, so it gets no label; the timeline says it.
          if (haversine(a, b) < 150) continue;
          items.push({ id:`g:${person.user_id}:${segment.start}`, group:'gap', lat:(a[0] + b[0]) / 2, lng:(a[1] + b[1]) / 2, person, segment, faded });
        }
        if (state.time != null && ids.has(person.user_id)) {
          const where = positionAt(person, state.time);
          if (where) items.push({ id:`w:${person.user_id}`, group:'who', lat:where.lat, lng:where.lng, person, where, faded });
        }
      }
      return items;
    }
    const STACK = { place:24, who:24 };
    function layout(){
      if (!state.layer?.getProjection?.() || !state.layer.div) return;
      const projection = state.layer.getProjection();
      const g = window.google.maps;
      const div = state.layer.div;
      const items = markerItems().map((item) => { const p = projection.fromLatLngToDivPixel(new g.LatLng(item.lat, item.lng)); return { ...item, x:p.x, y:p.y }; });
      const parts = [];
      for (const item of items.filter((entry) => entry.group === 'project' || entry.group === 'gap')) parts.push(markerHtml(item, item.x, item.y));
      // Stops and events stack together (one marker per place); people during a replay stack on their own.
      for (const group of ['place', 'who']) {
        for (const cluster of clusterPoints(items.filter((entry) => (group === 'who' ? entry.group === 'who' : entry.group === 'stop' || entry.group === 'event')), STACK[group])) {
          const key = `${group}:${cluster.items.map((item) => item.id).sort().join('|')}`;
          if (cluster.items.length === 1) { parts.push(markerHtml(cluster.items[0], cluster.items[0].x, cluster.items[0].y)); continue; }
          if (state.expanded === key) {
            const radius = Math.max(30, cluster.items.length * 9);
            parts.push(`<div class="jm-fan" style="left:${cluster.x}px;top:${cluster.y}px;--d:${radius * 2 + 30}px;--r-neg:${-(radius + 15)}px"></div>`);
            cluster.items.forEach((item, index) => { const angle = -Math.PI / 2 + (index / cluster.items.length) * Math.PI * 2; parts.push(markerHtml(item, cluster.x + Math.cos(angle) * radius, cluster.y + Math.sin(angle) * radius)); });
            continue;
          }
          const members = [...new Map(cluster.items.map((item) => [item.person.user_id, item.person])).values()];
          const faded = cluster.items.every((item) => item.faded);
          const label = group === 'who' ? t('stack_people', '{n} people here', { n:members.length }) : t('stack_items', '{n} here', { n:cluster.items.length });
          parts.push(`<div class="jm-mk jm-stack${group === 'place' ? ' is-small' : ''}${faded ? ' is-faded' : ''}" style="left:${cluster.x}px;top:${cluster.y}px"><button type="button" data-jm-stack="${esc(key)}" aria-label="${esc(label)}" title="${esc(label)}"><span class="jm-stack-dots">${members.slice(0, 3).map((person) => `<span style="--c:${colorOf(person)}">${group === 'place' ? '' : esc(person.initials || '')}</span>`).join('')}</span><b>${cluster.items.length}</b></button></div>`);
        }
      }
      if (state.card) {
        const p = projection.fromLatLngToDivPixel(new g.LatLng(state.card.lat, state.card.lng));
        parts.push(`<div class="jm-card" data-jm-card style="left:${p.x}px;top:${p.y}px;--c:${safeColor(state.card.color || '#101828')}"><div class="jm-card-stripe"></div><div class="jm-card-body"><button type="button" class="jm-card-x" data-jm-card-close aria-label="${esc(t('close', 'Close'))}"><i class="fas fa-xmark"></i></button>${state.card.html}</div></div>`);
      }
      div.innerHTML = parts.join('');
      const card = div.querySelector('[data-jm-card]');
      if (card) g.OverlayView.preventMapHitsAndGesturesFrom?.(card);
    }
    function markerHtml(item, x, y){
      const at = `left:${x}px;top:${y}px`;
      const faded = item.faded ? ' is-faded' : '';
      if (item.group === 'project') {
        const project = item.project;
        return `<div class="jm-mk jm-proj${faded}" style="${at}"><button type="button" data-jm-marker="${esc(item.id)}" aria-label="${esc(project.title)}"><span class="jm-proj-pin"><i class="fas fa-house-chimney"></i></span><span class="jm-proj-label"><span>${esc(project.title)}</span>${item.visitors.slice(0, 5).map((person) => `<i style="--c:${colorOf(person)}" title="${esc(person.name)}"></i>`).join('')}</span></button></div>`;
      }
      const color = colorOf(item.person);
      if (item.group === 'stop') {
        const kind = clean(item.stop.place?.kind) || 'unknown';
        const label = `${item.person.name}: ${clean(item.stop.place?.label) || t('stop', 'Stop')} ${timeLabel(item.stop.arrived_at)}–${timeLabel(item.stop.left_at)}`;
        return `<div class="jm-mk jm-stop${faded}" style="${at};--c:${color}"><button type="button" data-jm-marker="${esc(item.id)}" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas ${STOP_ICONS[kind] || STOP_ICONS.unknown}"></i></button></div>`;
      }
      if (item.group === 'event') {
        const kind = eventOf(item.event.kind);
        const label = `${item.person.name}: ${clean(item.event.label) || kind.label()} ${timeLabel(item.event.at)}`;
        return `<div class="jm-mk jm-ev is-located-${esc(item.event.located || 'device')}${faded}" style="${at};--c:${color}"><button type="button" data-jm-marker="${esc(item.id)}" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas ${kind.icon}"></i></button></div>`;
      }
      if (item.group === 'gap') {
        const seconds = (ms(item.segment.end) - ms(item.segment.start)) / 1000;
        return `<div class="jm-mk jm-gap${faded}" style="${at}"><div title="${esc(item.person.name)}">${esc(t('gap_label', 'No location {d}', { d:durationLabel(seconds) }))}</div></div>`;
      }
      const where = item.where;
      const label = where.state === 'lost' ? t('who_lost', '{name}: last seen {time}', { name:item.person.name, time:timeLabel(where.since) }) : `${item.person.name}, ${timeLabel(state.time)}`;
      return `<div class="jm-mk jm-who is-${esc(where.state)}${faded}" style="${at};--c:${color}"><button type="button" data-jm-marker="${esc(item.id)}" aria-label="${esc(label)}" title="${esc(label)}">${esc(item.person.initials || '')}</button></div>`;
    }

    // -- Cards --
    function openCard(lat, lng, html, color){
      state.card = { lat, lng, html, color };
      layout();
      // Move the map so the whole card shows, clear of the legend, the scrubber and (narrow) the timeline sheet.
      requestAnimationFrame(() => {
        const card = state.layer?.div?.querySelector('[data-jm-card]');
        if (!card || !state.map?.panBy) return;
        const box = card.getBoundingClientRect(), stage = $('.jm-stage').getBoundingClientRect();
        const legend = $('[data-jm-legend]').getBoundingClientRect();
        const wide = root.getBoundingClientRect().width > 760;
        const bottom = stage.bottom - 70 - (wide || state.sheetLow ? 0 : $('[data-jm-panel]').getBoundingClientRect().height);
        const top = stage.top + 12, left = Math.max(stage.left + 12, box.top < legend.bottom + 8 ? legend.right + 8 : 0), right = stage.right - 56;
        let dx = 0, dy = 0;
        if (box.top < top) dy = top - box.top; else if (box.bottom > bottom) dy = Math.max(top - box.top, bottom - box.bottom);
        if (box.left < left && box.width < right - left) dx = left - box.left; else if (box.right > right) dx = right - box.right;
        if (dx || dy) state.map.panBy(-dx, -dy);
      });
    }
    function personLine(person, right = ''){ return `<li><span class="jm-av" style="--c:${colorOf(person)}">${esc(person.initials || '')}</span><span><button type="button" data-jm-focus="${esc(person.user_id)}">${esc(person.name)}</button></span>${right ? `<em>${right}</em>` : ''}</li>`; }
    function openMarker(id){
      const item = markerItems().find((entry) => entry.id === id);
      if (!item) return;
      clearAccuracy();
      if (item.group === 'project') {
        const project = item.project;
        const assigned = arr(project.assigned_user_ids).map(personById).filter(Boolean);
        const everyone = [...new Map([...assigned, ...item.visitors].map((person) => [person.user_id, person])).values()].filter((person) => people().includes(person));
        const lines = everyone.map((person) => {
          const visits = arr(person.visits).filter((visit) => visit.project_id === project.id);
          const text = visits.length ? visits.map((visit) => `${timeLabel(visit.arrived_at)}–${visit.left_at ? timeLabel(visit.left_at) : t('now', 'now')}`).join(', ') : esc(t('not_seen', 'Not seen here'));
          return personLine(person, visits.length ? esc(text) : text);
        }).join('');
        const happened = people().flatMap((person) => arr(person.events).filter((event) => finite(event.lat) && finite(event.lng) && haversine([item.lat, item.lng], [Number(event.lat), Number(event.lng)]) <= Math.max(60, num(project.geofence_m)) * 1.5).map((event) => ({ person, event }))).sort((a, b) => ms(a.event.at) - ms(b.event.at));
        const events = happened.map(({ person, event }) => `<li><span class="jm-av" style="--c:${colorOf(person)}">${esc(person.initials || '')}</span><span>${esc(clean(event.label) || eventOf(event.kind).label())}</span><em>${esc(timeLabel(event.at))}</em></li>`).join('');
        openCard(item.lat, item.lng, `<h3>${esc(project.title)}</h3><p class="jm-meta">${esc(project.address || '')}${num(project.geofence_m) ? ` · ${esc(t('geofence', 'Arrival circle {m}', { m:distanceLabel(project.geofence_m, true) }))}` : ''}</p>${lines ? `<ul>${lines}</ul>` : ''}${events ? `<p class="jm-meta" style="margin-top:8px">${esc(t('happened_here', 'Here today'))}</p><ul>${events}</ul>` : ''}<p>${linkHtml(projectLink(project, t('open_project', 'Open project')))}</p>`, '#101828');
        return;
      }
      const person = item.person;
      if (item.group === 'stop') {
        const stop = item.stop;
        const receipts = arr(person.receipts).filter((receipt) => receipt.stop_id === stop.id);
        openCard(item.lat, item.lng, `<h3>${esc(clean(stop.place?.label) || t('stop', 'Stop'))}</h3><p class="jm-meta">${esc(person.name)} · ${esc(timeLabel(stop.arrived_at))}–${esc(timeLabel(stop.left_at))} · ${esc(durationLabel(stop.duration_s ?? (ms(stop.left_at) - ms(stop.arrived_at)) / 1000))}</p>${receipts.map((receipt) => `<p><i class="fas fa-receipt"></i> ${esc(t('tl_receipt', 'Bought materials at {vendor}, {time}, {total}', { vendor:clean(receipt.vendor) || t('supplier', 'a supplier'), time:timeLabel(receipt.at), total:money(receipt.total_cents) }))} ${linkHtml(receiptLink(receipt.id, receipt.project_id, receipt.url, t('open_receipt', 'Receipt')))}${receiptTimeNote(receipt) ? `<br><small class="jm-meta">${esc(receiptTimeNote(receipt))}</small>` : ''}</p>`).join('')}`, colorOf(person));
        return;
      }
      if (item.group === 'event') {
        const event = item.event;
        const kind = eventOf(event.kind);
        const project = arr(day().projects).find((entry) => entry.id === event.project_id);
        if (num(event.acc) && state.map) state.overlays.accuracy = new window.google.maps.Circle({ map:state.map, center:{ lat:item.lat, lng:item.lng }, radius:num(event.acc), strokeColor:colorOf(person), strokeOpacity:.7, strokeWeight:1.5, fillColor:colorOf(person), fillOpacity:.12, clickable:false, zIndex:50 });
        openCard(item.lat, item.lng, `<h3><i class="fas ${kind.icon}"></i> ${esc(clean(event.label) || kind.label())}</h3><p class="jm-meta">${esc(person.name)} · ${esc(timeLabel(event.at))}${project ? ` · ${esc(project.title)}` : ''}</p><p>${esc(locatedText(event))}</p>${event.ref?.type === 'receipt' ? `<p>${linkHtml(receiptLink(event.ref.id, event.project_id, event.ref.url, t('open_receipt', 'Receipt')))}</p>` : event.ref?.url ? `<p>${linkHtml({ url:event.ref.url, label:t('open', 'Open') })}</p>` : ''}`, colorOf(person));
        return;
      }
      if (item.group === 'who') {
        const where = item.where;
        openCard(item.lat, item.lng, `<h3>${esc(person.name)}</h3><p class="jm-meta">${esc(where.state === 'lost' ? t('who_lost', '{name}: last seen {time}', { name:person.name, time:timeLabel(where.since) }) : where.state === 'still' ? t('who_still', 'Stopped since {time}', { time:timeLabel(where.since) }) : t('who_moving', 'Moving at {time}', { time:timeLabel(state.time) }))}</p>`, colorOf(person));
      }
    }
    function openStack(key){
      state.expanded = state.expanded === key ? '' : key;
      state.card = null; clearAccuracy();
      layout();
    }
    function openSegment(entry, latLng){
      const person = personById(entry.person);
      if (!person) return;
      const s = entry.segment, seconds = (ms(s.end) - ms(s.start)) / 1000;
      const how = s.method === 'straight' ? t('method_straight', 'Few readings here, so this is a straight line between them, not the road taken.') : s.method === 'roads' ? t('method_roads', 'Readings matched to the roads.') : t('method_smoothed', 'Readings smoothed into a path.');
      const point = latLng ? { lat:latLng.lat(), lng:latLng.lng() } : { lat:entry.path[0][0], lng:entry.path[0][1] };
      state.focus = person.user_id;
      drawPanel(); drawTracks();
      openCard(point.lat, point.lng, `<h3>${esc(person.name)}</h3><p class="jm-meta">${esc(s.kind === 'walk' ? t('walked', 'Walked') : t('drove', 'Drove'))} ${esc(timeLabel(s.start))}–${esc(timeLabel(s.end))} · ${esc(durationLabel(seconds))} · ${esc(distanceLabel(pathMeters(entry.path)))}</p><p>${esc(how)}</p>`, colorOf(person));
    }

    function focusPerson(id, { toggle = false } = {}){
      if (toggle && state.focus === id) { state.focus = ''; state.open.delete(id); }
      else { state.focus = id; state.open.add(id); }
      state.card = null; state.expanded = ''; clearAccuracy();
      drawPanel(); drawTracks(); layout();
      if (state.focus) fit();
      if (state.focus) root.querySelector(`[data-jm-person-card="${CSS.escape(state.focus)}"]`)?.scrollIntoView?.({ block:'nearest', behavior:'smooth' });
    }
    function goToRow(key){
      const row = state.rows.get(key);
      if (!row) return;
      root.querySelectorAll('.jm-row.is-hot').forEach((el) => el.classList.remove('is-hot'));
      root.querySelector(`[data-jm-row="${CSS.escape(key)}"]`)?.classList.add('is-hot');
      if (state.focus !== row.person) { state.focus = row.person; root.querySelectorAll('.jm-person').forEach((el) => el.classList.toggle('is-focus', el.dataset.jmPersonCard === row.person)); drawTracks(); }
      if (state.time != null) { stop(); state.time = row.at; drawScrub(); drawTracks(); }
      if (!state.map) return;
      const g = window.google.maps;
      if (row.bounds && row.bounds.length > 1) {
        const bounds = new g.LatLngBounds();
        row.bounds.forEach((point) => bounds.extend({ lat:point[0], lng:point[1] }));
        state.map.fitBounds(bounds, 80);
      } else if (row.point) {
        state.map.panTo({ lat:row.point[0], lng:row.point[1] });
        if ((state.map.getZoom() || 0) < 15) state.map.setZoom(16);
      }
      const person = personById(row.person);
      if (row.event) { const id = `e:${row.person}:${row.event}`; if (markerItems().some((item) => item.id === id)) { openMarker(id); return; } }
      if (row.stop && row.place !== 'project') { const id = `s:${row.person}:${row.stop}`; if (markerItems().some((item) => item.id === id)) { openMarker(id); return; } }
      if (row.point && person) openCard(row.point[0], row.point[1], `<h3>${esc(row.text)}</h3><p class="jm-meta">${esc(person.name)} · ${esc(timeLabel(row.at))}${row.end ? `–${esc(timeLabel(row.end))}` : ''}</p>${row.note ? `<p>${esc(row.note)}</p>` : ''}`, colorOf(person));
      else layout();
    }

    // -- Drawing everything --
    const off = () => !state.day || !!state.error || day().tracking?.enabled === false;
    async function drawAll({ fit:refit = false } = {}){
      root.classList.toggle('is-off', off());
      drawToolbar(); drawState(); drawLegend(); drawPanel(); drawScrub();
      if (!state.day || state.error || day().tracking?.enabled === false) { if (state.map) { clearOverlays(); layout(); } return; }
      if (!(await ensureMap()) || state.destroyed) return;
      if (refit) fit();
      buildTracks();
      layout();
    }

    // -- Events --
    async function onClick(event){
      const target = event.target;
      if (event.currentTarget === root && state.layer?.div?.contains(target)) return;
      const link = target.closest('[data-jm-link]');
      if (link && typeof options.onOpen === 'function') { event.preventDefault(); options.onOpen({ type:'url', url:link.getAttribute('href') }); return; }
      if (link) return;
      const opener = target.closest('[data-jm-open]');
      if (opener) {
        const [type, id, projectId] = opener.dataset.jmOpen.split(':');
        const what = { type, id, project_id:projectId || '' };
        if (typeof options.onOpen === 'function' && options.onOpen(what) !== false) return;
        openTarget(what);
        return;
      }
      if (target.closest('[data-jm-settings-open]')) { toggleSettings(); return; }
      if (target.closest('[data-jm-settings-cancel]')) { toggleSettings(false); return; }
      const dayStep = target.closest('[data-jm-day]');
      if (dayStep) { state.date = shiftDay(state.date, Number(dayStep.dataset.jmDay)); reload(); return; }
      if (target.closest('[data-jm-clear]')) { state.filters = { person:'', group:'', branch:'', project:'' }; state.focus = ''; drawAll({ fit:true }); return; }
      if (target.closest('[data-jm-retry]')) { reload(); return; }
      if (target.closest('[data-jm-grip]')) { state.sheetLow = !state.sheetLow; root.classList.toggle('is-sheet-low', state.sheetLow); return; }
      if (target.closest('[data-jm-play]')) { if (state.playing) { stop(); drawScrub(); } else play(); return; }
      if (target.closest('[data-jm-speed]')) { state.speed = state.speed >= 4 ? 1 : state.speed * 2; drawScrub(); return; }
      if (target.closest('[data-jm-whole]')) { stop(); setTime(null); return; }
      if (target.closest('[data-jm-card-close]')) { state.card = null; clearAccuracy(); layout(); return; }
      const focus = target.closest('[data-jm-focus]');
      if (focus) { focusPerson(focus.dataset.jmFocus); return; }
      const head = target.closest('[data-jm-person]');
      if (head) {
        const id = head.dataset.jmPerson;
        if (state.open.has(id) && state.focus === id) { state.open.delete(id); state.focus = ''; drawPanel(); drawTracks(); layout(); return; }
        focusPerson(id); return;
      }
      const row = target.closest('[data-jm-row]');
      if (row) { goToRow(row.dataset.jmRow); return; }
      const stack = target.closest('[data-jm-stack]');
      if (stack) { event.stopPropagation(); openStack(stack.dataset.jmStack); return; }
      const marker = target.closest('[data-jm-marker]');
      if (marker) { event.stopPropagation(); const id = marker.dataset.jmMarker; if (id.startsWith('w:') || id.startsWith('s:') || id.startsWith('e:')) { const person = id.split(':')[1]; if (state.focus !== person) { state.focus = person; state.open.add(person); drawPanel(); drawTracks(); } } openMarker(id); }
    }
    // -- Settings: what is recorded, kept and left out (GET/PUT …/tracking/settings) --
    const toUnit = (m, short = true) => useMiles() ? Math.round(m * 3.28084) : Math.round(m);
    const fromUnit = (v) => useMiles() ? Math.round(num(v) / 3.28084) : Math.round(num(v));
    const unitName = () => useMiles() ? t('unit_ft', 'feet') : t('unit_m', 'meters');
    async function toggleSettings(open = !state.settings){
      const el = $('[data-jm-settings]');
      if (!open) { state.settings = null; el.hidden = true; el.innerHTML = ''; drawToolbar(); return; }
      state.settings = { loading:true, error:'' };
      drawToolbar(); drawSettings();
      try {
        const data = await settingsApi();
        if (state.destroyed || !state.settings) return;
        state.settings = { value:data.settings || {}, error:'' };
      } catch (error) { if (!state.settings) return; state.settings = { error:clean(error?.message) || t('settings_failed', 'The settings could not be loaded.') }; }
      drawSettings();
    }
    function drawSettings(){
      const el = $('[data-jm-settings]');
      const s = state.settings;
      if (!s) { el.hidden = true; return; }
      el.hidden = false;
      const head = `<h3>${esc(t('settings', 'Tracking settings'))}</h3>`;
      if (s.loading || !s.value) { el.innerHTML = `<form>${head}<p>${s.error ? `<span class="jm-error">${esc(s.error)}</span>` : esc(t('loading_settings', 'Loading…'))}</p><div class="jm-actions"><button type="button" data-jm-settings-cancel>${esc(t('close', 'Close'))}</button></div></form>`; return; }
      const v = s.value, sampling = v.sampling || {};
      const excluded = new Set(arr(v.excluded_user_ids));
      const everyone = arr(day().people);
      const others = [...excluded].filter((id) => !everyone.some((person) => person.user_id === id)).length;
      const field = (name, label, value, min, max, hint = '') => `<label>${esc(label)}<input type="number" name="${name}" value="${esc(value)}" min="${min}" max="${max}" step="1" required>${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
      el.innerHTML = `<form data-jm-settings-form novalidate>${head}
        ${field('retention_days', t('set_retention', 'Keep location history (days)'), v.retention_days, 7, 730, t('set_retention_hint', 'Older readings are deleted every night.'))}
        ${field('geofence_m', t('set_geofence', 'Arrival circle around a project ({unit})', { unit:unitName() }), toUnit(v.geofence_m), toUnit(30), toUnit(2000), t('set_geofence_hint', 'Inside it, someone counts as at the project.'))}
        <label class="jm-check"><input type="checkbox" name="record_breaks"${v.record_breaks ? ' checked' : ''}><span>${esc(t('set_breaks', 'Record location during breaks'))}</span></label>
        ${everyone.length || others ? `<fieldset><legend>${esc(t('set_excluded', 'Never record'))}</legend>
          ${everyone.map((person) => `<label class="jm-check"><input type="checkbox" name="excluded" value="${esc(person.user_id)}"${excluded.has(person.user_id) ? ' checked' : ''}><span>${esc(person.name)}</span></label>`).join('')}
          ${others ? `<span class="jm-hint">${esc(t('set_excluded_more', 'And {n} more not on this day.', { n:others }))}</span>` : ''}
          <span class="jm-hint">${esc(t('set_excluded_hint', 'Their phone records nothing, even while they are clocked in.'))}</span></fieldset>` : ''}
        <details><summary>${esc(t('set_phone', 'How often the phone reads its location'))}</summary>
          <div class="jm-two">
            ${field('moving_interval_s', t('set_moving', 'Moving: every (seconds)'), sampling.moving_interval_s, 5, 600)}
            ${field('still_interval_s', t('set_still', 'Still: every (seconds)'), sampling.still_interval_s, 30, 3600)}
            ${field('distance_filter_m', t('set_distance', 'Or after moving ({unit})', { unit:unitName() }), toUnit(sampling.distance_filter_m), toUnit(5), toUnit(500))}
            ${field('max_accuracy_m', t('set_accuracy', 'Ignore readings worse than ({unit})', { unit:unitName() }), toUnit(sampling.max_accuracy_m), toUnit(10), toUnit(1000))}
          </div>
          <span class="jm-hint">${esc(t('set_phone_hint', 'More often is more exact and uses more battery.'))}</span>
        </details>
        <span class="jm-error" data-jm-settings-error role="alert"></span>
        <div class="jm-actions"><button type="button" data-jm-settings-cancel>${esc(t('cancel', 'Cancel'))}</button><button type="submit"${s.saving ? ' disabled' : ''}>${esc(s.saving ? t('saving', 'Saving…') : t('save', 'Save'))}</button></div>
      </form>`;
    }
    function showError(){
      const s = state.settings, el = $('[data-jm-settings]');
      const error = el.querySelector('[data-jm-settings-error]'), submit = el.querySelector('button[type=submit]');
      if (error) error.textContent = s?.error || '';
      if (submit) { submit.disabled = !!s?.saving; submit.textContent = s?.saving ? t('saving', 'Saving…') : t('save', 'Save'); }
    }
    async function saveSettings(form){
      const s = state.settings;
      if (!s?.value || s.saving) return;
      const value = (name) => form.elements[name]?.value;
      const keep = arr(s.value.excluded_user_ids).filter((id) => !arr(day().people).some((person) => person.user_id === id));
      const body = {
        retention_days:Math.round(num(value('retention_days'))), geofence_m:fromUnit(value('geofence_m')), record_breaks:!!form.elements.record_breaks?.checked,
        excluded_user_ids:[...keep, ...[...form.querySelectorAll('input[name=excluded]:checked')].map((input) => input.value)],
        sampling:{ moving_interval_s:Math.round(num(value('moving_interval_s'))), still_interval_s:Math.round(num(value('still_interval_s'))), distance_filter_m:fromUnit(value('distance_filter_m')), max_accuracy_m:fromUnit(value('max_accuracy_m')) }
      };
      const bad = [...form.querySelectorAll('input[type=number]')].find((input) => { const n = num(input.value); return !input.value || n < num(input.min) || n > num(input.max); });
      if (bad) { s.error = t('set_invalid', '{field}: enter a number from {min} to {max}.', { field:clean(bad.closest('label')?.firstChild?.textContent), min:bad.min, max:bad.max }); showError(); return; }
      s.saving = true; s.error = ''; showError();
      try {
        await settingsApi(body);
        if (state.destroyed) return;
        toggleSettings(false);
        reload();
      } catch (error) {
        if (!state.settings) return;
        s.saving = false; s.error = clean(error?.message) || t('settings_save_failed', 'The settings were not saved.');
        showError();
      }
    }
    function onSubmit(event){ if (event.target.matches('[data-jm-settings-form]')) { event.preventDefault(); saveSettings(event.target); } }

    function onChange(event){
      const target = event.target;
      if (target.matches('[data-jm-date]')) { if (/^\d{4}-\d{2}-\d{2}$/.test(target.value)) { state.date = target.value; reload(); } return; }
      if (target.matches('[data-jm-filter]')) {
        state.filters[target.dataset.jmFilter] = target.value;
        if (target.dataset.jmFilter === 'person') state.focus = target.value;
        state.card = null; state.expanded = '';
        drawAll({ fit:true });
        return;
      }
      if (target.matches('[data-jm-group-color]')) saveColor(target.dataset.jmGroupColor, target.value);
    }
    function onInput(event){
      const target = event.target;
      if (target.matches('[data-jm-range]')) { const range = dayRange(); if (!range) return; stop(); setTime(range.a + Number(target.value) * MINUTE); }
    }
    function onKey(event){
      const row = event.target.closest?.('[data-jm-row]');
      if (row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); goToRow(row.dataset.jmRow); }
    }
    async function saveColor(groupId, color){
      if (!canEdit() || !/^#[0-9a-f]{6}$/i.test(color)) return;
      const group = groupById(groupId);
      const before = group?.color;
      if (group) group.color = color;
      drawLegend();
      try { await saveGroupColor(groupId, color.toLowerCase()); if (!state.destroyed) await reload(); }
      catch (error) {
        if (group) group.color = before;
        drawLegend();
        try { window.Portal?.ui?.showToast?.(t('color_failed', 'The color was not saved'), clean(error?.message), false); } catch (_) {}
      }
    }
    const onVisibility = () => { if (document.hidden && state.playing) { stop(); drawScrub(); } };
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onInput);
    root.addEventListener('keydown', onKey);
    root.addEventListener('submit', onSubmit);
    document.addEventListener('visibilitychange', onVisibility);

    reload();
    return {
      destroy(){
        state.destroyed = true; stop();
        clearOverlays();
        state.layer?.setMap?.(null);
        root.removeEventListener('click', onClick); root.removeEventListener('change', onChange); root.removeEventListener('input', onInput); root.removeEventListener('keydown', onKey); root.removeEventListener('submit', onSubmit);
        document.removeEventListener('visibilitychange', onVisibility);
        host.replaceChildren();
      },
      refresh:reload,
      setDate(date){ if (/^\d{4}-\d{2}-\d{2}$/.test(clean(date))) { state.date = clean(date); state.shiftId = ''; reload(); } },
      // For tests and the dev console: what is drawn.
      inspect(){ return { date:state.date, filters:{ ...state.filters }, focus:state.focus, time:state.time, people:people().map((person) => person.user_id), lines:state.overlays.lines.length, circles:state.overlays.circles.length, mapsFailed:state.mapsFailed }; }
    };
  }

  window.FirstMateJourneyMap = { mount, model:{ buildTimeline, positionAt, filterPeople, clusterPoints, offsetPath, clipPath, pathMeters } };

  // -- Timesheets: the Map view and each shift's map button, through Timesheets' extension hook (docs/architecture/
  // timesheets.md, "Extending"); payroll/app.js knows nothing of this file. Shown to Timesheets managers (`all`) when
  // the organization's Location Tracking switch is on with Payroll or the Timesheets app; the server checks the same.
  function trackingShown(all){
    const state = (window.Portal?.capabilities || window.PlatformAPI?.capabilities)?.current?.();
    const on = (key) => state?.effective_by_key?.[key] === true;
    return all === true && on('crew.location_tracking') && (on('apps.payroll') || on('apps.timesheets'));
  }
  const lastDay = (through) => { const today = todayKey(); const key = clean(through); return /^\d{4}-\d{2}-\d{2}$/.test(key) && key < today ? key : today; };
  // Before Timesheets can switch to a view from a row (ctx.showView), the shift's map opens in a sheet of its own.
  function openShiftSheet(shift, orgId){
    const sheet = document.createElement('div');
    sheet.className = 'jm-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.innerHTML = `<div class="jm-sheet-box"><button type="button" class="jm-sheet-close" aria-label="${esc(t('close', 'Close'))}"><i class="fas fa-times" aria-hidden="true"></i></button><div class="jm-sheet-host"></div></div>`;
    document.body.appendChild(sheet);
    const handle = mount(sheet.querySelector('.jm-sheet-host'), { orgId, shiftId:clean(shift?.id), canEditColors:true, canManage:true });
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
          let shiftId = clean(data.params?.shiftId);
          const open = (d) => mount(host, { orgId:clean(d.orgId), shiftId, date:lastDay(d.through), userId:clean(d.person), canEditColors:true, canManage:true });
          let handle = open(data);
          return {
            update(next = {}){
              const wanted = clean(next.params?.shiftId);
              if (wanted && wanted !== shiftId) { shiftId = wanted; handle.destroy(); handle = open(next); }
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

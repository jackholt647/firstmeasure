/* public/libraries/schedule-views/forecast.js
 * The forecast on a schedule: what the day will be like where the work is. Weather reads it and draws it
 * (libraries/platform-weather, docs/architecture/weather.md); this file only asks once for everything a view shows and
 * hands each view the day it draws. core.js loads it, and only for a company with the `weather.forecast` switch on: a view
 * asks its source's `sky`, which answers null or '' until there is something.
 *
 *   const sky = FirstMateScheduleViews.sky({ orgId:() => id, changed:() => redraw });
 *   sky.at(item, '2026-01-05')      -> that day where the item is, null when there is none (yet)
 *   sky.day(items, '2026-01-05')    -> one day for a column: where most of its work is, with what stops any of it
 *   sky.html(day, 'icon')           -> weather's own piece ('icon', 'chip', 'row'), '' without a day
 *   sky.stops(item)                 -> the item's days that reach a work limit: [{ key, day, reasons, says, icon }]
 *   sky.warning(item)               -> an amber mark when a day of the item reaches a work limit, with day and reason, else ''
 */
(function(){
  'use strict';
  const Views = window.FirstMateScheduleViews;
  if (!Views || Views.skyReader) return;
  const FILES = ['/libraries/platform-weather/weather.js', '/libraries/platform-weather/forecast.js'];
  const AHEAD = 14, MOST = 100, KEEP_MS = 30 * 60 * 1000, AGAIN_MS = [4000, 10000, 30000];
  const Weather = () => window.FirstMateWeather;
  let files = null;
  const ready = () => typeof Weather()?.day === 'function';
  const load = () => (files ||= window.FirstMateEmbeddableApps.ensureFiles(FILES).catch((error) => { files = null; throw error; }));

  /** Where to ask about: the project when there is one (its place is found once, on the server), else a point. */
  function placeOf(item){
    if (item?.project_id) return { id:`p:${item.project_id}`, project_id:item.project_id };
    const point = item?.place;
    return point ? { id:`${point.lat.toFixed(2)},${point.lng.toFixed(2)}`, lat:point.lat, lng:point.lng } : null;
  }
  const drawn = new WeakMap();
  function html(day, density = 'icon', options = {}){
    if (!day || !ready()) return '';
    let kept = drawn.get(day);
    if (!kept) drawn.set(day, kept = {});
    const key = `${density}|${options.label || ''}`;
    if (kept[key] === undefined) {
      const box = document.createElement('div');
      Weather().day(box, day, { ...options, density });
      kept[key] = box.innerHTML;
    }
    return kept[key];
  }
  const reasons = (day) => (day?.limits || []).map((limit) => Weather()?.limitReason?.(limit, day) || limit.reason).filter(Boolean);

  /** What stops the work, as an icon: the first reason speaks. */
  const STOPS = { rain:'fa-cloud-rain', wind:'fa-wind', cold:'fa-snowflake', heat:'fa-temperature-high' };

  Views.skyReader = function({ orgId, changed }){
    const known = new Map(); // place id → { place, at, days: Map(date → day), asked, tries }
    let timer = 0, version = 0, columns = new Map(), org = '';
    const waiting = new Set();
    /* What a view asks for while it draws goes out together, once it has drawn. */
    function want(entry){ waiting.add(entry); if (!timer) timer = setTimeout(ask, 40); }
    async function ask(){
      timer = 0;
      const entries = [...waiting], id = orgId();
      waiting.clear();
      if (!entries.length || !id) return;
      entries.forEach((entry) => { entry.asked = true; });
      try { await load(); } catch { entries.forEach((entry) => { entry.asked = false; entry.at = Date.now(); }); return; }
      const { days } = Views, from = days.dayKey(), until = days.dayKey(days.addDays(undefined, AHEAD - 1));
      const lots = [];
      for (let start = 0; start < entries.length; start += MOST) lots.push(entries.slice(start, start + MOST));
      await Promise.all(lots.map(async (lot) => {
        let answer = null;
        try { answer = await Weather().forecast(id, { places:lot.map((entry) => entry.place), from, until }); } catch { /* no forecast is drawn as none */ }
        if (id !== orgId()) return;
        const byId = new Map((answer?.places || []).map((place) => [String(place.id), place]));
        let news = false;
        lot.forEach((entry) => {
          entry.asked = false;
          entry.at = Date.now();
          const found = byId.get(entry.place.id), next = JSON.stringify(found?.days || []);
          if (found && next !== entry.said && (found.days?.length || !answer.partial)) {
            entry.said = next;
            entry.days = new Map(found.days.map((day) => [day.date, answer.attribution ? { ...day, attribution:answer.attribution } : day]));
            news = true;
          }
          if (answer?.partial && !found?.days?.length && entry.tries < AGAIN_MS.length) setTimeout(() => { if (known.get(entry.place.id) === entry) want(entry); }, AGAIN_MS[entry.tries++]);
        });
        if (news) { columns = new Map(); version += 1; changed?.(); }
      }));
    }
    const forget = () => known.forEach((entry) => { entry.at = 0; });
    const onLimits = () => { Weather()?.forget?.(); forget(); changed?.(); };
    window.addEventListener('fm:weather-limits', onLimits);

    function at(item, day){
      if (org !== orgId()) { org = orgId(); known.clear(); columns = new Map(); }
      const { days } = Views, today = days.dayKey();
      if (day < today || day > days.dayKey(days.addDays(undefined, AHEAD - 1))) return null;
      const place = placeOf(item);
      if (!place) return null;
      let entry = known.get(place.id);
      if (!entry) known.set(place.id, entry = { place, at:0, days:new Map(), said:'', asked:false, tries:0 });
      if (!entry.asked && Date.now() - entry.at > KEEP_MS) want(entry);
      return entry.days.get(day) || null;
    }
    /** The middle one of the places, so that one far job does not speak for a day. */
    function middle(items){
      const placed = items.filter((item) => item.place);
      if (!placed.length) return items[0] || null;
      const mid = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
      const lat = mid(placed.map((item) => item.place.lat)), lng = mid(placed.map((item) => item.place.lng));
      const far = (item) => Math.abs(item.place.lat - lat) + Math.abs(item.place.lng - lng) * Math.cos(lat * Math.PI / 180);
      return placed.reduce((best, item) => (far(item) < far(best) ? item : best));
    }
    /** `items` is all a view shows; the column is the work on that day, or, on an empty day, where the rest of it is. */
    function day(items, key){
      const { days } = Views, own = items.filter((item) => item.start && days.dayKey(item.start) <= key && days.dayKey(item.end && item.end > item.start ? new Date(+item.end - 1) : item.start) >= key);
      const found = own.map((item) => [item, at(item, key)]).filter(([, one]) => one), base = at(middle(own.length ? own : items), key) || found[0]?.[1] || null;
      if (!base) return null;
      const stopped = found.filter(([, one]) => one !== base && one.limits?.length).filter(([item]) => item.kind !== 'visit');
      if (!stopped.length || base.limits?.length) return base;
      // Work elsewhere that this weather stops, by name.
      const id = `${key}|${stopped.map(([item]) => item.id).join()}`, kept = columns.get(id);
      if (kept?.base === base) return kept.day;
      const names = [...new Map(stopped.map(([item, one]) => [item.project_id || item.id, `${item.project_title || item.title}: ${reasons(one).join(', ')}`])).values()];
      const made = { ...base, limits:names.slice(0, 4).map((reason, index) => ({ id:`at-${index}`, reason, metric:'' })) };
      columns.set(id, { base, day:made });
      return made;
    }
    /** The item's own days from today on, and only while it is not finished. A work limit is about work: a visit has none. */
    function stops(item){
      if (!item?.start || item.done || item.kind === 'visit') return [];
      const { days } = Views, first = days.startOfDay(Math.max(+item.start, +days.startOfDay())), end = item.end && item.end > item.start ? item.end : null, found = [];
      for (let day = first, count = 0; count < AHEAD && (end ? day < end : count < 1); day = days.addDays(day, 1), count += 1) {
        const key = days.dayKey(day), one = at(item, key), why = reasons(one);
        if (why.length) found.push({ key, day, reasons:why, icon:STOPS[one.limits[0].id] || 'fa-cloud' });
      }
      return found;
    }
    const words = ({ day, reasons:why }) => `${Views.days.format(day, { weekday:'short', day:'numeric' })}: ${why.join(', ')}`;
    function warning(item){
      const found = stops(item), said = found.map(words);
      return said.length ? `<i class="fsv-sky-stop fas ${found[0].icon}" role="img" aria-label="${Views.esc(said.join('; '))}" title="${Views.esc(said.join('\n'))}"></i>` : '';
    }
    const said = (value, density, options) => html(value, density, { ...options, ...(value?.attribution ? { attribution:value.attribution } : {}) });
    return { get version(){ return version; }, at, day, html:said, stops:(item) => stops(item).map((stop) => ({ ...stop, says:words(stop) })), warning, destroy(){ clearTimeout(timer); window.removeEventListener('fm:weather-limits', onLimits); known.clear(); } };
  };
})();

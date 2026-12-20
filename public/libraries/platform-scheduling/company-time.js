/* libraries/platform-scheduling/company-time.js
 * The company's time zone for screens that show scheduled work.
 *
 * A 7 AM job reads 7 AM to everyone in the company, wherever their computer is. Screens that show or place scheduled
 * work take their Date (and Intl) from here:
 *
 *   const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
 *
 * It is the browser's Date with "local" meaning the company's zone, so every getter, setter, local string and
 * `new Date(y, m, d)` follows it, and an instant stays the same instant. With no company zone, or the device already
 * in it, nothing differs from the browser's Date. The zone is the server's answer (`/me` time_zone); the last one is
 * kept per organization so a page starts with it.
 */
(function(){
  const NativeDate = window.Date;
  const NativeIntl = window.Intl;
  const STORE_KEY = 'fm_company_time_zone_v1';
  const deviceZone = (() => { try { return NativeIntl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { return ''; } })();
  let companyZone = '';
  let zone = ''; // The company's zone while it differs from the device's, else ''.
  let formatter = null;
  let offsets = new Map();

  /** How far the zone's clock is ahead of UTC at an instant, in ms. Asked of Intl once per day, and by the quarter hour
   * only on a day the clocks change. */
  function offsetAt(ms){
    const day = Math.floor(ms / 86400000);
    const start = askOffset(day * 86400000);
    return start === askOffset((day + 1) * 86400000) ? start : askOffset(Math.floor(ms / 900000) * 900000);
  }
  function askOffset(ms){
    let offset = offsets.get(ms);
    if (offset === undefined) {
      const p = {};
      formatter.formatToParts(new NativeDate(ms)).forEach((part) => { p[part.type] = Number(part.value); });
      offset = NativeDate.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
      if (offsets.size > 20000) offsets = new Map();
      offsets.set(ms, offset);
    }
    return offset;
  }
  /** The instant a wall clock reads this (given as if it were UTC). Like the browser's Date: a time skipped by daylight
   * saving moves forward, one that happens twice is the first. */
  function instantOf(wall){
    if (!Number.isFinite(wall)) return NaN;
    const before = offsetAt(wall - 86400000), after = offsetAt(wall + 86400000);
    if (offsetAt(wall - before) === before || before === after) return wall - before;
    return offsetAt(wall - after) === after ? wall - after : wall - before;
  }
  const wallOf = (ms) => ms + offsetAt(ms);
  // "2026-12-17T07:00", with no zone of its own, is local time.
  const LOCAL_TEXT = /^\s*[+-]?\d{4,6}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*$/;
  function wallFromFields(args){
    const wall = new NativeDate(NativeDate.UTC(2000, 0, 1));
    const year = Number(args[0]);
    wall.setUTCFullYear(year >= 0 && year <= 99 ? 1900 + Math.trunc(year) : year, args[1], args[2] ?? 1);
    wall.setUTCHours(args[3] ?? 0, args[4] ?? 0, args[5] ?? 0, args[6] ?? 0);
    return wall.getTime();
  }
  function timeOf(args){
    if (args.length > 1) return instantOf(wallFromFields(args));
    if (typeof args[0] === 'string' && LOCAL_TEXT.test(args[0])) return instantOf(NativeDate.parse(`${args[0].trim().replace(' ', 'T')}Z`));
    return null;
  }

  class CompanyDate extends NativeDate {
    constructor(...args){
      const time = zone ? timeOf(args) : null;
      if (time === null) super(...args); else super(time);
    }
    static parse(value){ return new CompanyDate(String(value)).getTime(); }
    getTimezoneOffset(){ return zone && Number.isFinite(this.getTime()) ? -offsetAt(this.getTime()) / 60000 : super.getTimezoneOffset(); }
    toDateString(){ return zone ? zoned(this, (d) => d.toUTCString().replace(/^(\w+), (\d+) (\w+) (\S+).*$/, '$1 $3 $2 $4'), () => super.toDateString()) : super.toDateString(); }
  }
  /** Something read from the wall clock as a UTC date; an invalid date answers as the browser does. */
  function zoned(date, read, otherwise){ const ms = date.getTime(); return Number.isFinite(ms) ? read(new NativeDate(wallOf(ms))) : otherwise(); }
  for (const field of ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
    const nativeGet = NativeDate.prototype[`get${field}`];
    define(`get${field}`, function(){ return zone ? zoned(this, (d) => d[`getUTC${field}`](), () => NaN) : nativeGet.call(this); });
    if (field === 'Day') continue;
    const nativeSet = NativeDate.prototype[`set${field}`];
    define(`set${field}`, function(...args){
      if (!zone || !Number.isFinite(this.getTime())) return nativeSet.apply(this, args);
      const wall = new NativeDate(wallOf(this.getTime()));
      wall[`setUTC${field}`](...args);
      return this.setTime(instantOf(wall.getTime()));
    });
  }
  // Formatters are kept: making one takes about a millisecond, and a calendar writes hundreds of labels.
  let formats = new Map();
  const DATE_FIELDS = ['weekday', 'year', 'month', 'day'], TIME_FIELDS = ['dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits'];
  const DATE_DEFAULTS = { year:'numeric', month:'numeric', day:'numeric' }, TIME_DEFAULTS = { hour:'numeric', minute:'numeric', second:'numeric' };
  for (const [name, fields, defaults] of [
    ['toLocaleString', [...DATE_FIELDS, ...TIME_FIELDS], { ...DATE_DEFAULTS, ...TIME_DEFAULTS }],
    ['toLocaleDateString', DATE_FIELDS, DATE_DEFAULTS],
    ['toLocaleTimeString', TIME_FIELDS, TIME_DEFAULTS]
  ]) {
    const native = NativeDate.prototype[name];
    define(name, function(locales, options){
      if (!zone || options?.timeZone || options?.dateStyle || options?.timeStyle || !Number.isFinite(this.getTime())) return native.call(this, locales, zone && !options?.timeZone ? { ...options, timeZone:zone } : options);
      const key = `${name}|${locales ?? ''}|${JSON.stringify(options || {})}`;
      let format = formats.get(key);
      if (!format) {
        const asked = fields.some((field) => options?.[field] !== undefined);
        format = new NativeIntl.DateTimeFormat(locales, { ...(asked ? {} : defaults), ...options, timeZone:zone });
        if (formats.size > 500) formats = new Map();
        formats.set(key, format);
      }
      return format.format(this);
    });
  }
  function define(name, value){ Object.defineProperty(CompanyDate.prototype, name, { value, writable:true, configurable:true }); }

  // Intl with the company's zone where none is asked for.
  const CompanyIntl = Object.create(NativeIntl, { DateTimeFormat:{ value:function(locales, options){
    return new NativeIntl.DateTimeFormat(locales, zone && !options?.timeZone ? { ...options, timeZone:zone } : options);
  } } });

  function apply(value){
    const next = String(value || '').trim();
    if (next === companyZone) return false;
    let made = null;
    try { if (next) made = new NativeIntl.DateTimeFormat('en-US', { timeZone:next, hourCycle:'h23', year:'numeric', month:'numeric', day:'numeric', hour:'numeric', minute:'numeric', second:'numeric' }); } catch (_) { return false; }
    companyZone = next;
    zone = next && next !== deviceZone ? next : '';
    formatter = made;
    offsets = new Map();
    formats = new Map();
    return true;
  }
  const currentOrg = () => String(window.__APP?.userOrgId || '').trim();
  function stored(){ try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null') || {}; } catch (_) { return {}; } }
  {
    const last = stored();
    if (last.org && last.org === currentOrg()) apply(last.zone);
  }

  let reading = null;
  /** Settles once the server has said which zone the company is in. Offline, the last answer stands. */
  function ready(){
    if (!window.PlatformAPI?.request || !currentOrg()) return Promise.resolve();
    return reading ||= window.PlatformAPI.request('/me').then((me) => {
      const org = String(me?.membership?.organization_id || me?.organization?.id || '');
      if (!me?.authenticated || typeof me.time_zone !== 'string' || (org && org !== currentOrg())) return;
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ org:currentOrg(), zone:me.time_zone })); } catch (_) {}
      if (apply(me.time_zone)) window.dispatchEvent(new CustomEvent('fm:company-time:updated', { detail:{ zone:companyZone } }));
    }).catch(() => { reading = null; });
  }

  window.FirstMateCompanyTime = {
    Date: CompanyDate,
    Intl: CompanyIntl,
    ready,
    /** The company's zone, '' when it has none. */
    zone: () => companyZone,
    /** "EST" while the times shown are not the device's own, else ''. */
    label(date = new NativeDate()){
      if (!zone) return '';
      const part = new NativeIntl.DateTimeFormat('en-US', { timeZone:zone, timeZoneName:'short' }).formatToParts(date).find((entry) => entry.type === 'timeZoneName');
      return part?.value || '';
    },
    setZoneForTests: apply
  };
})();

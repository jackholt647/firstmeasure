/* libraries/platform-weather/weather.js
 * Weather in the browser (docs/architecture/weather.md, "In the browser"): reading it, and the words and colours of it.
 *
 * window.FirstMateWeather is what every weather piece hangs on. The pieces are files beside this one (storm-layer.js,
 * storm-strip.js, house-storms.js, forecast.js); a host mounts a piece and never draws its own. Nothing here runs or asks
 * the server for anything until a host does, and with the company's switch off `on()` is false and no host asks.
 *
 * Reads: the same question asked twice is one request; answers about finished storms are kept, and the storm that is
 * going on is asked about again after five minutes.
 */
(function(){
  const root = window;
  const NS = root.FirstMateWeather = root.FirstMateWeather || {};
  const STYLE_REV = '20261231-1';
  const SCRIPT_SRC = document.currentScript?.src || '';
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (match, name) => values && values[name] != null ? String(values[name]) : match);
  /** Copy in the weather namespace with its English fallback; {name} values filled either way. */
  const t = (key, fallback, values) => {
    const text = values ? root.PlatformLanguage?.text?.('weather', key, fallback, values) : root.PlatformLanguage?.text?.('weather', key, fallback);
    return text == null ? fill(fallback, values) : fill(text, values);
  };
  const reducedMotion = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

  /** Whether the company has it: 'storms' or 'forecast'. Unknown is off: nothing of weather shows before the switches are read. */
  function on(feature){
    const has = root.Portal?.appFlags?.has || root.PlatformAPI?.appFlags?.has;
    return typeof has === 'function' ? has('weather', feature) === true : false;
  }

  function ensureStyles(){
    const existing = document.getElementById('platform-weather-styles');
    if (existing) return;
    const link = document.createElement('link');
    link.id = 'platform-weather-styles';
    link.rel = 'stylesheet';
    const script = SCRIPT_SRC || [...document.scripts].map((s) => s.src).find((s) => /\/platform-weather\/weather\.js/.test(s)) || '';
    const href = script ? script.replace(/weather\.js(\?.*)?$/, 'weather.css$1') : '/libraries/platform-weather/weather.css';
    link.href = `${href}${href.includes('?') ? '&' : '?'}s=${STYLE_REV}`;
    document.head.appendChild(link);
  }

  /* ---------- Reading ---------- */
  const LIVE_MS = 5 * 60 * 1000, KEEP = 160;
  const kept = new Map();
  function cookie(name){
    const target = `${encodeURIComponent(name)}=`;
    return document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(target))?.slice(target.length) || '';
  }
  function csrf(){
    const session = clean(root.__APP?.platformSessionCookieName || 'fm_platform_session');
    try { return /^[A-Za-z0-9_-]{1,80}$/.test(session) ? decodeURIComponent(cookie(`${session}_csrf`) || '') : ''; } catch { return ''; }
  }
  async function send(orgId, path, { query, body, signal } = {}){
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) if (value != null && value !== '') search.set(key, String(value));
    const base = clean(NS.apiBase || `${location.origin}/v1/weather`).replace(/\/+$/, '');
    const doFetch = root.PlatformAPI?.fetch || root.fetch.bind(root);
    const token = body ? csrf() : '';
    const response = await doFetch(`${base}/organizations/${encodeURIComponent(orgId)}${path}${search.size ? `?${search}` : ''}`, {
      method: body ? 'POST' : 'GET', credentials: 'include', signal,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Platform-CSRF': token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok === false) throw Object.assign(new Error(clean(data?.message) || t('read_failed', 'Weather could not be read.')), { status: response.status, code: clean(data?.error) });
    return data;
  }
  function read(key, keepMs, ask){
    const hit = kept.get(key);
    if (hit && Date.now() - hit.at < keepMs) return hit.answer;
    const answer = ask();
    kept.delete(key);
    kept.set(key, { at: Date.now(), answer });
    answer.catch(() => { if (kept.get(key)?.answer === answer) kept.delete(key); });
    while (kept.size > KEEP) kept.delete(kept.keys().next().value);
    return answer;
  }
  const boxText = (box) => [box.west, box.south, box.east, box.north].map((value) => Math.round(value * 1e4) / 1e4).join(',');
  const get = (orgId, path, query, keepMs = LIVE_MS) => read(JSON.stringify([orgId, path, query]), keepMs, () => send(orgId, path, { query })).then((data) => { if (data.hail) useBands(data.hail); return data; });

  /** box: { west, south, east, north }. Every read resolves with the route's answer (docs, "Routes"). */
  const storms = (orgId, { box, ...query }) => get(orgId, '/storms', { bbox: boxText(box), ...query });
  const tiles = (orgId, { box, day, version, ...query }) => get(orgId, '/storms/tiles', { bbox: boxText(box), day, v: version, ...query });
  const outline = (orgId, { box, day, minimum, ...query }) => get(orgId, '/storms/outline', { bbox: boxText(box), day, min_in: minimum, ...query });
  const reports = (orgId, { box, day, kinds }) => get(orgId, '/storms/reports', { bbox: boxText(box), day, kinds });
  /** points: [{ id, lat, lng }]. Resolves with Map(id → { storms, worst }), however many are asked for. */
  async function history(orgId, points, options = {}){
    const answers = new Map(), list = [...points];
    for (let start = 0; start < list.length; start += 1000) {
      const body = { points: list.slice(start, start + 1000).map(({ id, lat, lng }) => ({ id: String(id), lat: Number(lat), lng: Number(lng) })), ...options };
      const data = await read(JSON.stringify([orgId, 'history', body]), LIVE_MS, () => send(orgId, '/storms/history', { body }));
      useBands(data.hail);
      for (const place of data.places) answers.set(place.id, place);
    }
    return answers;
  }
  /** An answer that is still being read for some places (`partial`) is not kept: asked again, it is whole. */
  function forecast(orgId, body){
    const key = JSON.stringify([orgId, 'forecast', body]), answer = read(key, LIVE_MS, () => send(orgId, '/forecast', { body }));
    answer.then((data) => { if (data.partial && kept.get(key)?.answer === answer) kept.delete(key); }, () => {});
    return answer;
  }

  /* ---------- Sizes, colours and words ---------- */
  let hail = { bands: [], show_from_in: 0.75, damage_from_in: 1, near_miles: 1.5 };
  function useBands(next){ if (Array.isArray(next?.bands) && next.bands.length) hail = next; }
  /** The band a size falls in, or null below the smallest. */
  function band(inches){
    let found = null;
    for (const item of hail.bands) if (Number(inches) >= item.from_in - 0.004) found = item;
    return found;
  }
  const locale = () => root.PlatformLanguage?.context?.()?.locale || undefined;
  const metric = () => root.PlatformLanguage?.context?.()?.measurement_system === 'metric';
  // Making a formatter is slow and a strip formats a number a storm, so each is made once.
  const formats = new Map();
  function formatOf(digits){
    const key = `${locale() || ''}|${digits}`;
    if (!formats.has(key)) formats.set(key, new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }));
    return formats.get(key);
  }
  const decimal = (value, digits) => { try { return formatOf(digits).format(value); } catch { return String(Math.round(value * 10 ** digits) / 10 ** digits); } };
  /** "1.4 in", or "3.6 cm" for a person who uses metric. */
  /** Cut, not rounded: 1.46 is under the 1.5 band, so it never reads 1.5. A size people report comes in quarters and is said whole. */
  const cut = (value) => Math.floor(value * 10 + 1e-6) / 10, quarter = (inches) => Math.abs(inches * 4 - Math.round(inches * 4)) < 1e-6;
  const told = (inches) => metric() ? decimal(cut(inches * 2.54), 1) : quarter(inches) ? decimal(inches, 2) : decimal(cut(inches), 1);
  const size = (inches) => metric() ? t('size_cm', '{size} cm', { size: told(inches) }) : t('size_in', '{size} in', { size: told(inches) });
  /** For a pin or a legend, where there is room for the number only: 1.4″ or 3.6. */
  const FRACTIONS = { 0.25: '¼', 0.5: '½', 0.75: '¾' };
  function shortSize(inches, exact = true){
    if (metric()) return told(inches);
    if (exact) return `${decimal(cut(inches), 1)}″`;
    const whole = Math.floor(inches), part = FRACTIONS[Math.round((inches - whole) * 100) / 100] || '';
    return `${whole || !part ? whole : ''}${part}`;
  }
  const distance = (miles) => metric() ? t('distance_km', '{distance} km', { distance: decimal(miles * 1.609344, 1) }) : t('distance_mi', '{distance} mi', { distance: decimal(miles, 1) });
  /** A storm day is a date, not a moment: read at noon so no time zone moves it. */
  const dateOf = (day) => new Date(`${day}T12:00:00`);
  function dayLabel(day, { year = 'auto', weekday = false } = {}){
    const date = dateOf(day);
    const showYear = year === 'auto' ? Math.abs(Date.now() - date) > 300 * 86400000 : !!year;
    return date.toLocaleDateString(locale(), { month: 'short', day: 'numeric', ...(showYear ? { year: 'numeric' } : {}), ...(weekday ? { weekday: 'short' } : {}) });
  }
  /** Dark text on the light bands, white on the dark ones. */
  function inkOn(color){
    const value = parseInt(String(color).slice(1), 16), part = (shift) => { const c = ((value >> shift) & 255) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * part(16) + 0.7152 * part(8) + 0.0722 * part(0) > 0.36 ? '#500724' : '#ffffff';
  }

  Object.assign(NS, {
    on, ensureStyles, storms, tiles, outline, reports, history, forecast,
    band, bands: () => hail.bands, hail: () => hail, useBands, size, shortSize, distance, dayLabel, dateOf, inkOn,
    forget: () => kept.clear(), kit: { esc, t, reducedMotion, clean, decimal, metric, locale }
  });
})();

/* libraries/platform-weather/forecast.js
 * A forecast, drawn (docs/architecture/weather.md, "Forecast pieces"): a day at four sizes, the days across a calendar's
 * header, and the days as a list. A host mounts a piece, hands it days from FirstMateWeather.forecast(), and draws none itself.
 *
 *   const view = FirstMateWeather.day(host, day, { density: 'icon' | 'chip' | 'row' | 'full', label, attribution, timeZone });
 *   const view = FirstMateWeather.week(host, days, { dates });
 *   const view = FirstMateWeather.days(host, days, { open });
 *   view.update(dayOrDays, options); view.destroy();
 *
 * Without a day (no forecast that far, or none read yet) a piece draws nothing. A limit the day reaches is one amber mark
 * with its reason: it says so and stops nothing.
 */
(function(){
  const root = window;
  const NS = root.FirstMateWeather = root.FirstMateWeather || {};
  const STYLE_REV = '20261230-1';
  const SCRIPT_SRC = document.currentScript?.src || '';
  /** Below these a value says nothing worth a glance; the tooltip still has it. */
  const RAIN_FROM = 10, NIGHT_FROM = 30, GUSTS_FROM = 20;

  function ensureStyles(){
    NS.ensureStyles?.();
    if (document.getElementById('platform-weather-forecast-styles')) return;
    const link = document.createElement('link');
    link.id = 'platform-weather-forecast-styles';
    link.rel = 'stylesheet';
    const href = SCRIPT_SRC ? SCRIPT_SRC.replace(/forecast\.js(\?.*)?$/, 'forecast.css$1') : '/libraries/platform-weather/forecast.css';
    link.href = `${href}${href.includes('?') ? '&' : '?'}s=${STYLE_REV}`;
    document.head.appendChild(link);
  }
  const t = (...args) => NS.kit.t(...args), esc = (value) => NS.kit.esc(value);
  const known = (value) => typeof value === 'number' && Number.isFinite(value);
  const fa = (name) => `<i class="fa-solid ${name}" aria-hidden="true"></i>`;

  /* ---------- Units and words ---------- */
  const degrees = (f) => NS.kit.metric() ? (f - 32) * 5 / 9 : f;
  const temperature = (f) => `${NS.kit.decimal(Math.round(degrees(f)) || 0, 0)}°`;
  const speed = (mph) => NS.kit.metric() ? t('speed_kmh', '{speed} km/h', { speed: NS.kit.decimal(mph * 1.609344, 0) }) : t('speed_mph', '{speed} mph', { speed: NS.kit.decimal(mph, 0) });
  const amount = (inches) => NS.kit.metric() ? t('amount_mm', '{amount} mm', { amount: NS.kit.decimal(inches * 25.4, inches < 0.4 ? 1 : 0) }) : t('amount_in', '{amount} in', { amount: NS.kit.decimal(inches, 2) });
  const percent = (value) => { try { return new Intl.NumberFormat(NS.kit.locale(), { style: 'percent', maximumFractionDigits: 0 }).format(value / 100); } catch { return `${Math.round(value)}%`; } };
  const WORDS = {
    clear: () => t('sky_clear', 'Clear'), partly_cloudy: () => t('sky_partly_cloudy', 'Partly cloudy'), cloudy: () => t('sky_cloudy', 'Cloudy'), fog: () => t('sky_fog', 'Fog'),
    rain: () => t('sky_rain', 'Rain'), storms: () => t('sky_storms', 'Thunderstorms'), snow: () => t('sky_snow', 'Snow'), ice: () => t('sky_ice', 'Ice'), wind: () => t('sky_wind', 'Windy')
  };
  const conditionWord = (condition) => WORDS[condition]?.() || '';
  /** What falls that day, for "Rain 57%". */
  const falls = (day) => day.condition === 'snow' ? t('sky_snow', 'Snow') : day.condition === 'ice' ? t('sky_ice', 'Ice') : t('sky_rain', 'Rain');
  /** Why a day reaches a limit, in the person's units and language: "Gusts 38 mph". */
  function limitReason(limit, day = {}){
    const value = limit.value;
    if (known(value)) {
      if (limit.metric === 'rain_chance') return t('reason_falls', '{what} {value}', { what: falls(day), value: percent(value) });
      if (limit.metric === 'rain_in') return t('reason_falls', '{what} {value}', { what: falls(day), value: amount(value) });
      if (limit.metric === 'gust_mph') return t('reason_gusts', 'Gusts {speed}', { speed: speed(value) });
      if (limit.metric === 'wind_mph') return t('reason_wind', 'Wind {speed}', { speed: speed(value) });
      if (limit.metric === 'high_f') return t('reason_high', 'High {temperature}', { temperature: temperature(value) });
      if (limit.metric === 'low_f') return t('reason_low', 'Low {temperature}', { temperature: temperature(value) });
    }
    return String(limit.reason || '');
  }
  const list = (value) => Array.isArray(value) ? value : [];
  const grave = (alert) => /^(severe|extreme)$/i.test(alert.severity || '');
  /** Everything about a day a person should not miss, limits first. */
  const notes = (day) => [...list(day.limits).map((limit) => limitReason(limit, day)), ...list(day.alerts).filter(grave).map((alert) => String(alert.event || ''))].filter(Boolean);
  /** "Wed 30", the name of a calendar's column. */
  const shortDay = (date) => `${NS.dateOf(date).toLocaleDateString(NS.kit.locale(), { weekday: 'short' })} ${NS.dateOf(date).getDate()}`;
  const hourName = (hour) => new Intl.DateTimeFormat(NS.kit.locale(), { hour: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1, hour)));
  function untilText(alert, options){
    const ends = new Date(alert.ends_at || '');
    if (Number.isNaN(ends.getTime())) return '';
    let when;
    try { when = new Intl.DateTimeFormat(NS.kit.locale(), { weekday: 'short', hour: 'numeric', timeZone: options.timeZone || undefined }).format(ends); }
    catch { when = new Intl.DateTimeFormat(NS.kit.locale(), { weekday: 'short', hour: 'numeric' }).format(ends); }
    return t('alert_until', 'until {when}', { when });
  }
  const rainShown = (day) => known(day.rain_chance) ? day.rain_chance >= RAIN_FROM : known(day.rain_in) && day.rain_in >= 0.01;
  const rainText = (day) => known(day.rain_chance) ? percent(day.rain_chance) : amount(day.rain_in);
  const nightShown = (day) => known(day.night?.rain_chance) && day.night.rain_chance >= NIGHT_FROM && day.night.rain_chance > (day.rain_chance || 0);
  const limited = (day, ...metrics) => list(day.limits).some((limit) => metrics.includes(limit.metric));

  /** The whole day in a few short lines: the tooltip of the small sizes, and what a screen reader hears. */
  function summary(day, options = {}){
    const high = known(day.high_f) ? t('reason_high', 'High {temperature}', { temperature: temperature(day.high_f) }) : '', low = known(day.low_f) ? t('reason_low', 'Low {temperature}', { temperature: temperature(day.low_f) }) : '';
    const rain = [known(day.rain_chance) && percent(day.rain_chance), known(day.rain_in) && day.rain_in >= 0.01 && amount(day.rain_in)].filter(Boolean).join(', ');
    return [
      [NS.dayLabel(day.date, { weekday: true, year: false }), conditionWord(day.condition)].filter(Boolean).join(' · '),
      [high, low].filter(Boolean).join(' · '),
      rain && t('reason_falls', '{what} {value}', { what: falls(day), value: rain }),
      known(day.gust_mph) && t('reason_gusts', 'Gusts {speed}', { speed: speed(day.gust_mph) }),
      known(day.night?.rain_chance) && day.night.rain_chance >= RAIN_FROM && t('night_rain', 'Night {value}', { value: percent(day.night.rain_chance) }),
      ...list(day.limits).map((limit) => `⚠ ${limitReason(limit, day)}`),
      ...list(day.alerts).map((alert) => `⚠ ${[alert.event, untilText(alert, options)].filter(Boolean).join(' ')}`),
      options.attribution
    ].filter(Boolean).join('\n');
  }

  /* ---------- Glyphs: 24 by 24, one line weight, moving only under the pointer ---------- */
  const CLOUD = '<path class="fmf-cloud" d="M7 19h9.7a4.1 4.1 0 0 0 .5-8.17 5.8 5.8 0 0 0-11.25-1.2A4.75 4.75 0 0 0 7 19z"/>';
  const CLOUD_UP = '<path class="fmf-cloud" d="M7 15.5h9.7a4.1 4.1 0 0 0 .5-8.17 5.8 5.8 0 0 0-11.25-1.2A4.75 4.75 0 0 0 7 15.5z"/>';
  const CLOUD_LOW = '<path class="fmf-cloud" d="M6.4 20h8a3.6 3.6 0 0 0 .5-7.17 5 5 0 0 0-9.7-1.1A4.2 4.2 0 0 0 6.4 20z"/>';
  const ray = (cx, cy, from, to, angle) => { const x = Math.cos(angle * Math.PI / 180), y = Math.sin(angle * Math.PI / 180), at = (r, a, c) => Math.round((c + r * a) * 100) / 100; return `M${at(from, x, cx)} ${at(from, y, cy)}L${at(to, x, cx)} ${at(to, y, cy)}`; };
  const GLYPHS = {
    clear: `<circle class="fmf-sun" cx="12" cy="12" r="4.3"/><path class="fmf-sun fmf-rays" d="${[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => ray(12, 12, 7.4, 9.7, angle)).join('')}"/>`,
    clear_night: '<path class="fmf-moon" d="M19.8 14.6A8.2 8.2 0 1 1 9.4 4.2a6.6 6.6 0 0 0 10.4 10.4z"/>',
    partly_cloudy: `<path class="fmf-sun" d="M12.25 7.17A3.7 3.7 0 1 1 16.63 11.81"/><path class="fmf-sun fmf-rays-few" d="${[-125, -80, -35, 10].map((angle) => ray(15.8, 8.2, 5.9, 7.6, angle)).join('')}"/>${CLOUD_LOW}`,
    partly_cloudy_night: `<path class="fmf-moon" d="M13.4 5.6A4.6 4.6 0 0 1 17 3.2a3.7 3.7 0 0 0 4.4 5.6 4.6 4.6 0 0 1-2.6 3"/>${CLOUD_LOW}`,
    cloudy: CLOUD,
    fog: '<g class="fmf-cloud fmf-drift"><path d="M4 8h12"/><path d="M8 12h12"/><path d="M4 16h11"/></g>',
    rain: `${CLOUD_UP}<g class="fmf-wet fmf-fall"><path d="M8.4 18.4l-.9 2.6"/><path d="M12.4 18.4l-.9 2.6"/><path d="M16.4 18.4l-.9 2.6"/></g>`,
    storms: `${CLOUD_UP}<path class="fmf-sun fmf-bolt" d="M12.9 12l-2.7 4.3h3.4L11 21"/><g class="fmf-wet fmf-fall"><path d="M7.4 18.4l-.9 2.6"/><path d="M17 18.4l-.9 2.6"/></g>`,
    snow: `${CLOUD_UP}<g class="fmf-wet fmf-fall fmf-soft"><path d="M8 19.4v.01"/><path d="M12 21.4v.01"/><path d="M16 19.4v.01"/></g>`,
    ice: `${CLOUD_UP}<g class="fmf-wet fmf-fall"><path d="M8 18.3l1.3 1.6L8 21.5l-1.3-1.6z"/><path d="M15.4 18.3l1.3 1.6-1.3 1.6-1.3-1.6z"/></g>`,
    wind: '<g class="fmf-cloud fmf-drift"><path d="M3.5 9h9.7a2.6 2.6 0 1 0-2.4-3.5"/><path d="M3.5 13h14.2a2.8 2.8 0 1 1-2.6 3.8"/><path d="M3.5 17h6.6a2.1 2.1 0 1 1-2 2.8"/></g>'
  };
  function glyph(condition, night = false){
    const name = night && GLYPHS[`${condition}_night`] ? `${condition}_night` : condition;
    return GLYPHS[name] ? `<svg class="fmf-glyph" data-sky="${name}" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">${GLYPHS[name]}</svg>` : '<span class="fmf-glyph"></span>';
  }

  /* ---------- Drawing: a piece is a few named parts, and only a part that changed is drawn again ---------- */
  function patch(element, parts){
    const names = new Set(parts.map(([name]) => name)), first = !element.childElementCount;
    for (const child of [...element.children]) if (!names.has(child.dataset.part)) child.remove();
    let after = null;
    for (const [name, html] of parts) {
      let part = [...element.children].find((child) => child.dataset.part === name);
      if (!part) { part = document.createElement('span'); part.dataset.part = name; part.className = `fmf-${name}`; }
      if (part.__html !== html) {
        const swap = part.__html !== undefined || !first;
        part.innerHTML = part.__html = html;
        if (swap) { part.classList.remove('is-in'); void part.offsetWidth; part.classList.add('is-in'); }
      }
      if ((after ? after.nextSibling : element.firstChild) !== part) element.insertBefore(part, after ? after.nextSibling : element.firstChild);
      after = part;
    }
  }
  const fact = (icon, text, kind = '') => `<span class="fmf-fact${kind ? ` is-${kind}` : ''}">${fa(icon)}${esc(text)}</span>`;
  const mark = (day) => { const said = notes(day); return said.length ? `${fa('fa-triangle-exclamation')}<span>${esc(said.join(' · '))}</span>` : ''; };
  const dot = (day) => notes(day).length ? '<i class="fmf-dot"></i>' : '';
  const highLow = (day) => `${known(day.high_f) ? `<b>${esc(temperature(day.high_f))}</b>` : ''}${known(day.low_f) ? `<small>${esc(temperature(day.low_f))}</small>` : ''}`;
  /** The chance, with the amount where there is room for both; what the amber mark already says is left out. */
  function rainFact(day, all){
    const chance = rainShown(day) && !limited(day, 'rain_chance', 'rain_in') && rainText(day);
    const much = all && known(day.rain_chance) && known(day.rain_in) && day.rain_in >= 0.01 && !limited(day, 'rain_in') && amount(day.rain_in);
    return (chance || much) && fact('fa-droplet', [chance, much].filter(Boolean).join(' · '), 'wet');
  }
  const facts = (day, all) => [
    rainFact(day, all),
    nightShown(day) && fact('fa-moon', percent(day.night.rain_chance), 'wet'),
    known(day.gust_mph) && (all || day.gust_mph >= GUSTS_FROM) && !limited(day, 'gust_mph', 'wind_mph') && fact('fa-wind', speed(day.gust_mph))
  ].filter(Boolean).join('');
  const PARTS = {
    icon: (day) => [['sky', glyph(day.condition) + dot(day)]],
    chip: (day) => [['sky', glyph(day.condition) + dot(day)], known(day.high_f) && ['high', esc(temperature(day.high_f))], rainShown(day) && ['rain', fact('fa-droplet', rainText(day), 'wet')]],
    row: (day, options) => [options.label && ['label', esc(options.label)], ['sky', glyph(day.condition) + dot(day)], ['temps', highLow(day)], mark(day) && ['mark', mark(day)], ['facts', facts(day)], options.more && ['more', fa('fa-chevron-down')]],
    full: (day, options) => [...(options.head === false ? [] : [['head', headHtml(day, options)]]), ...detailParts(day, options)]
  };
  function headHtml(day, options){
    return `${glyph(day.condition)}<span class="fmf-temps">${highLow(day)}</span><span class="fmf-word"><span>${esc(conditionWord(day.condition))}</span><small>${esc(options.label ?? NS.dayLabel(day.date, { weekday: true, year: false }))}</small></span><span class="fmf-facts">${facts(day, true)}</span>`;
  }
  function detailParts(day, options){
    const reasons = list(day.limits).map((limit) => limitReason(limit, day)).filter(Boolean);
    return [
      // Under its own row a single reason has just been read.
      reasons.length > (options.head === false ? 1 : 0) && ['mark', `${fa('fa-triangle-exclamation')}<span>${esc(reasons.join(' · '))}</span>`],
      ...list(day.alerts).map((alert, index) => [`alert-${index}`, `${fa('fa-tower-broadcast')}<span><b>${esc(alert.event)}</b> ${esc(untilText(alert, options))}</span>`]),
      list(day.hours).filter((one) => known(one.temp_f) || known(one.rain_chance)).length > 2 && ['hours', chartHtml(day)],
      options.attribution && ['credit', esc(options.attribution)]
    ];
  }

  /* ---------- The hours: temperature over the chance of rain, two plots on one line of time, never two scales in one ---------- */
  const chartHours = (day) => list(day.hours).map((one) => ({ ...one, hour: Number.isInteger(one.hour) ? one.hour : new Date(one.at).getHours() }));
  function chartHtml(day){
    const hours = chartHours(day), count = hours.length, x = (index) => Math.round((index + 0.5) / count * 10000) / 100;
    const temps = hours.map((one, index) => ({ index, value: one.temp_f })).filter((one) => known(one.value));
    const top = temps.reduce((a, b) => b.value > a.value ? b : a, temps[0]), bottom = temps.reduce((a, b) => b.value < a.value ? b : a, temps[0]);
    // A flat day is drawn flat: at least fifteen degrees fill the plot.
    const middle = temps.length ? (top.value + bottom.value) / 2 : 0, span = temps.length ? Math.max(15, top.value - bottom.value) : 1;
    const y = (value) => Math.round((50 - (value - middle) / span * 100) * 100) / 100;
    const line = temps.map((one, at) => `${at ? 'L' : 'M'}${x(one.index)} ${y(one.value)}`).join('');
    const label = (one, side) => `<b class="fmf-peak is-${side}" style="left:clamp(12px,${x(one.index)}%,100% - 12px);top:${y(one.value)}%">${esc(temperature(one.value))}</b>`;
    const past = hours.filter((one) => Date.parse(one.at) + 3600000 <= Date.now()).length, wet = hours.some((one) => (one.rain_chance || 0) >= RAIN_FROM);
    return `<div class="fmf-chart${wet ? '' : ' is-dry'}" tabindex="0" role="img" aria-label="${esc(t('hours_label', 'Hour by hour'))}" style="--n:${count};--past:${past / count * 100}%">
      ${temps.length ? `<div class="fmf-plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="fmf-area" d="${line}L${x(temps.at(-1).index)} 130L${x(temps[0].index)} 130Z"/><path class="fmf-line" d="${line}" pathLength="1"/></svg>${label(top, 'top')}${top.value !== bottom.value ? label(bottom, 'bottom') : ''}</div>` : ''}
      ${wet ? `<div class="fmf-rains">${hours.map((one) => `<i style="--h:${Math.round(one.rain_chance || 0)}%"></i>`).join('')}</div>` : ''}
      <div class="fmf-axis">${hours.map((one, index) => one.hour % 6 === 0 && index && index < count - 1 ? `<s style="left:${x(index)}%">${esc(hourName(one.hour))}</s>` : '').join('')}</div>
      <span class="fmf-hair" hidden></span><span class="fmf-read" hidden></span></div>`;
  }
  function readChart(element, day, index){
    const chart = element.querySelector('.fmf-chart');
    if (!chart) return;
    const hair = chart.querySelector('.fmf-hair'), read = chart.querySelector('.fmf-read'), hours = chartHours(day), one = hours[index];
    hair.hidden = read.hidden = !one;
    chart.querySelectorAll('.fmf-rains i').forEach((bar, at) => bar.classList.toggle('is-hot', at === index));
    if (!one) { chart.__at = undefined; return; }
    chart.__at = index;
    const left = (index + 0.5) / hours.length * 100;
    hair.style.left = `${left}%`;
    read.innerHTML = `<b>${esc(hourName(one.hour))}</b>${glyph(one.condition, one.hour < 6 || one.hour >= 18)}${known(one.temp_f) ? `<span>${esc(temperature(one.temp_f))}</span>` : ''}${known(one.rain_chance) ? fact('fa-droplet', percent(one.rain_chance), 'wet') : ''}${known(one.gust_mph) ? fact('fa-wind', speed(one.gust_mph)) : ''}`;
    const half = read.offsetWidth / 2, width = chart.clientWidth;
    read.style.left = `${Math.max(half, Math.min(width - half, left / 100 * width))}px`;
  }
  function followChart(element, dayOf){
    const at = (event) => { const box = event.target.closest?.('.fmf-chart')?.getBoundingClientRect(); return box && box.width ? Math.max(0, Math.min(chartHours(dayOf()).length - 1, Math.floor((event.clientX - box.left) / box.width * chartHours(dayOf()).length))) : undefined; };
    const move = (event) => { const index = at(event); if (index !== undefined && index !== element.querySelector('.fmf-chart')?.__at) readChart(element, dayOf(), index); };
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerdown', move);
    element.addEventListener('pointerleave', () => readChart(element, dayOf(), -1));
    element.addEventListener('focusout', () => readChart(element, dayOf(), -1));
    element.addEventListener('keydown', (event) => {
      const chart = event.target.closest?.('.fmf-chart'), step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!chart || !step) return;
      event.preventDefault();
      event.stopPropagation();
      const count = chartHours(dayOf()).length;
      readChart(element, dayOf(), Math.max(0, Math.min(count - 1, chart.__at === undefined ? (step > 0 ? 0 : count - 1) : chart.__at + step)));
    });
  }

  /* ---------- The pieces ---------- */
  function day(host, value, options = {}){
    ensureStyles();
    const state = { day: value || null, options: { ...options } };
    const element = document.createElement('div');
    host.appendChild(element);
    const draw = () => {
      const density = PARTS[state.options.density] ? state.options.density : 'row', now = state.day;
      const name = `fmf fmf-day is-${density}`;
      if (element.className !== name) element.className = name;
      element.hidden = !now;
      if (!now) { element.replaceChildren(); element.removeAttribute('data-fm-tooltip'); element.removeAttribute('aria-label'); return; }
      patch(element, PARTS[density](now, state.options).filter(Boolean));
      if (density === 'full') { element.removeAttribute('data-fm-tooltip'); element.removeAttribute('aria-label'); element.removeAttribute('role'); return; }
      const text = summary(now, state.options);
      if (state.options.tooltip === false) element.removeAttribute('data-fm-tooltip'); else element.setAttribute('data-fm-tooltip', text);
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', text.replaceAll('⚠ ', '').replaceAll('\n', ', '));
    };
    followChart(element, () => state.day);
    draw();
    return {
      element,
      update(next, more){ state.day = next || null; if (more) Object.assign(state.options, more); draw(); },
      destroy(){ element.remove(); }
    };
  }

  /** One column a date. `dates` lines them up with the calendar's own columns; a date without a forecast stays empty. */
  function week(host, value, options = {}){
    ensureStyles();
    const state = { days: list(value), options: { ...options } }, cells = new Map();
    const element = document.createElement('div');
    element.className = 'fmf fmf-week';
    host.appendChild(element);
    const draw = () => {
      const byDate = new Map(state.days.filter(Boolean).map((one) => [one.date, one])), dates = list(state.options.dates).length ? state.options.dates : [...byDate.keys()].sort();
      element.hidden = !dates.some((date) => byDate.has(date));
      for (const [date, cell] of cells) if (!dates.includes(date)) { cell.slot.remove(); cells.delete(date); }
      for (const date of dates) {
        let cell = cells.get(date);
        if (!cell) {
          const slot = document.createElement('span');
          slot.className = 'fmf-cell';
          slot.dataset.date = date;
          cells.set(date, cell = { slot, view: day(slot, null, { ...state.options, dates: undefined, density: 'chip' }) });
        }
        element.appendChild(cell.slot);
        cell.view.update(byDate.get(date), { attribution: state.options.attribution, timeZone: state.options.timeZone });
      }
    };
    draw();
    return { element, update(next, more){ state.days = list(next); if (more) Object.assign(state.options, more); draw(); }, destroy(){ element.remove(); cells.clear(); } };
  }

  /** The days under each other. One that has its hours, or an alert, opens into them. */
  function days(host, value, options = {}){
    ensureStyles();
    const state = { days: list(value), options: { ...options }, open: options.open || '' }, rows = new Map();
    const element = document.createElement('div');
    element.className = 'fmf fmf-days';
    host.appendChild(element);
    const opens = (one) => list(one.hours).length > 2 || list(one.alerts).length > 0;
    const draw = () => {
      const shown = state.days.filter(Boolean), { attribution, timeZone } = state.options;
      element.hidden = !shown.length;
      for (const [date, row] of rows) if (!shown.some((one) => one.date === date)) { row.item.remove(); rows.delete(date); }
      for (const one of shown) {
        let row = rows.get(one.date);
        if (!row) {
          const item = document.createElement('div');
          item.className = 'fmf-item';
          item.innerHTML = `<button type="button" class="fmf-press" data-day="${esc(one.date)}"></button><div class="fmf-fold"><div></div></div>`;
          rows.set(one.date, row = { item, press: item.firstChild, fold: item.lastChild, line: day(item.firstChild, null, { density: 'row' }), body: null });
        }
        element.appendChild(row.item);
        const can = opens(one), open = can && state.open === one.date;
        const label = shortDay(one.date);
        row.press.disabled = !can;
        if (can) row.press.setAttribute('aria-expanded', String(open)); else row.press.removeAttribute('aria-expanded');
        row.line.update(one, { label, attribution, timeZone, more: can, tooltip: !open });
        if (open && !row.body) row.body = day(row.fold.firstChild, null, { density: 'full', head: false });
        row.body?.update(one, { timeZone });
        // From closed: the fold is laid out shut first, so that opening is seen.
        if (open && !row.fold.classList.contains('is-open')) void row.fold.offsetHeight;
        row.fold.classList.toggle('is-open', open);
      }
      let credit = element.querySelector(':scope > .fmf-credit');
      if (!attribution || !shown.length) credit?.remove();
      else { if (!credit) { credit = document.createElement('span'); credit.className = 'fmf-credit'; } credit.textContent = attribution; element.appendChild(credit); }
    };
    element.addEventListener('click', (event) => {
      const press = event.target.closest('.fmf-press');
      if (!press || press.disabled) return;
      state.open = state.open === press.dataset.day ? '' : press.dataset.day;
      draw();
    });
    draw();
    return { element, opened: () => state.open, update(next, more){ state.days = list(next); if (more) { Object.assign(state.options, more); if (more.open !== undefined) state.open = more.open || ''; } draw(); }, destroy(){ element.remove(); rows.clear(); } };
  }

  Object.assign(NS, { day, week, days, forecastGlyph: glyph, forecastSummary: summary, limitReason, conditionWord, temperature, windSpeed: speed, rainAmount: amount });
})();

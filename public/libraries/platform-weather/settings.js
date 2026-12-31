/* libraries/platform-weather/settings.js
 * The settings page "Weather" (docs/architecture/weather.md, "Work limits"): the weather a company stops work for. A page
 * of the settings kit, for the settings of the app that plans the work:
 *
 *   FirstMateWeather.settingsPage(S);   // S is FirstMateSettingsKit.create({ ... })
 *
 * One row a limit: its number in place and its switch. It saves itself through the published action
 * `weather.work_limits.save`, which the assistant has too, and names only what was changed. Not there for a company
 * without the forecast, nor for a person who may not change the company's settings.
 */
(function(){
  const root = window;
  const NS = root.FirstMateWeather = root.FirstMateWeather || {};
  const PROVIDER = 'weather', ACTION = 'weather.work_limits.save';

  function settingsPage(S){
    const K = root.FirstMateSettingsKit;
    if (!K || !S?.define || !NS.kit) return;
    const { t, metric, decimal } = NS.kit, { esc, object, array, clean } = K;
    /** What a person reads and types, and back to what is stored (F, inches, mph). */
    const UNITS = {
      rain_chance: { unit: () => '%', show: (value) => value, store: (value) => value },
      rain_in: { digits: 2, unit: () => metric() ? t('unit_mm', 'mm') : t('unit_in', 'in'), show: (value) => metric() ? value * 25.4 : value, store: (value) => metric() ? value / 25.4 : value },
      gust_mph: { unit: () => metric() ? t('unit_kmh', 'km/h') : t('unit_mph', 'mph'), show: (value) => metric() ? value * 1.609344 : value, store: (value) => metric() ? value / 1.609344 : value },
      high_f: { unit: () => metric() ? '°C' : '°F', show: (value) => metric() ? (value - 32) * 5 / 9 : value, store: (value) => metric() ? value * 9 / 5 + 32 : value }
    };
    UNITS.wind_mph = UNITS.gust_mph;
    UNITS.low_f = UNITS.high_f;
    const ABOUT = {
      rain_chance: () => t('limit_about_rain_chance', 'The chance of rain in the working day'), rain_in: () => t('limit_about_rain_in', 'The rain that falls that day'),
      gust_mph: () => t('limit_about_gust', 'The strongest gust in the working day'), wind_mph: () => t('limit_about_wind', 'The strongest wind in the working day'),
      high_f: () => t('limit_about_high', 'The warmest the working day gets'), low_f: () => t('limit_about_low', 'The coldest the working day gets')
    };
    const LABELS = { rain: () => t('limit_rain', 'Rain'), wind: () => t('limit_wind', 'Wind gusts'), cold: () => t('limit_cold', 'Cold'), heat: () => t('limit_heat', 'Heat') };
    const shown = (limit, value) => { const { show, digits = 0 } = UNITS[limit.metric], scale = 10 ** (metric() && limit.metric === 'rain_in' ? 1 : digits); return Math.round(show(value) * scale) / scale; };
    const target = (ctx) => ({ scope: 'organization', organizationId: ctx.org });
    const limits = (ctx) => array(object(ctx.data.weather).limits);
    const flat = (list) => Object.fromEntries(list.map((limit) => [limit.id, { on: limit.on, value: shown(limit, limit.value) }]));
    const outside = (limit, value) => !Number.isFinite(value) || UNITS[limit.metric].store(value) < limit.min - 0.01 || UNITS[limit.metric].store(value) > limit.max + 0.01;
    async function save(ctx, input){
      const answer = await root.PlatformAPI.publication.invoke(ctx.org, ACTION, target(ctx), input, { idempotencyKey:`${ACTION}:${root.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}` });
      const next = object(answer?.value ?? answer?.result ?? answer);
      if (array(next.limits).length) ctx.data.weather = next;
      // A day already read was held against the limits as they were.
      NS.forget?.();
      root.dispatchEvent(new CustomEvent('fm:weather-limits', { detail: { organizationId: ctx.org } }));
      return next;
    }
    const record = (ctx) => ctx.doc('weather', () => ({
      value: flat(limits(ctx)),
      valid(next){
        const wrong = limits(ctx).find((limit) => outside(limit, next[limit.id]?.value));
        return wrong ? t('limit_between', '{limit} is from {min} to {max}.', { limit: LABELS[wrong.id]?.() || wrong.label, min: decimal(shown(wrong, wrong.min), 2), max: decimal(shown(wrong, wrong.max), 2) }) : '';
      },
      async write(next){
        const input = {};
        for (const limit of limits(ctx)) {
          const change = {}, now = next[limit.id];
          if (now.on !== limit.on) change.on = now.on;
          // The number that was shown is not a change, though its own unit rounded it.
          if (now.value !== shown(limit, limit.value)) change.value = now.value === shown(limit, limit.default.value) ? limit.default.value : Math.round(UNITS[limit.metric].store(now.value) * 1000) / 1000;
          if (Object.keys(change).length) input[limit.id] = change;
        }
        if (!Object.keys(input).length) return next;
        const saved = await save(ctx, { limits: input });
        back(ctx);
        return flat(array(saved.limits));
      }
    }));
    /** The way back to FirstMate's is there only while something is the company's own. */
    const back = (ctx) => { const button = ctx.host.querySelector('[data-act="weather-reset"]'); if (button) button.hidden = !limits(ctx).some((limit) => limit.changed); };

    S.define({
      id: 'weather', icon: 'fa-cloud-sun-rain', title: () => t('settings_title', 'Weather'), find: 'rain wind gusts cold heat temperature forecast work limits stop',
      allowed: () => NS.on('forecast') && root.Portal?.util?.mayUse?.('manage_company_settings') !== false,
      load: (ctx) => ctx.read('weather', async () => {
        const answer = await root.PlatformAPI.publication.read(ctx.org, { provider: PROVIDER, export: 'work_limits', target: target(ctx) }), result = answer?.result ?? answer;
        if (result?.status && result.status !== 'ready') throw new Error(clean(result.message) || t('settings_failed', 'These settings could not be loaded.'));
        ctx.data.weather = object(result?.value ?? result);
        return true;
      }),
      draw(ctx){
        record(ctx);
        const row = (limit) => {
          const label = LABELS[limit.id]?.() || limit.label, unit = UNITS[limit.metric].unit(), low = Math.ceil(shown(limit, limit.min)), high = Math.floor(shown(limit, limit.max));
          const number = K.input(`${limit.id}.value`, { type: 'number', label, after: unit, width: '104px', attrs: limit.metric === 'rain_in' ? 'step="any" min="0"' : `step="1" min="${low}" max="${high}"` });
          return K.row({ icon: limit.icon, label, attrs: `data-limit="${esc(limit.id)}" title="${esc(ABOUT[limit.metric]?.() || '')}"`, control: `<span style="flex:none;display:flex;align-items:center;gap:10px"><span class="fmst-fold" data-when="${esc(limit.id)}.on"><div>${number}</div></span>${K.sw(`${limit.id}.on`, label)}</span>` });
        };
        const own = limits(ctx).some((limit) => limit.changed);
        return {
          tools: `<button type="button" class="fmst-btn quiet" data-act="weather-reset"${own ? '' : ' hidden'}>${esc(t('limits_reset', 'Use FirstMate’s'))}</button>`,
          html: `<div data-doc="weather">${K.group(t('limits_title', 'Mark a day that reaches'), limits(ctx).map(row).join(''))}</div>`
        };
      },
      async act(ctx, name, hit){
        if (name !== 'weather-reset') return;
        hit.disabled = true;
        ctx.say('saving');
        try { await save(ctx, { reset: true }); ctx.forget('weather'); await ctx.refresh(); ctx.say('saved'); }
        catch (error) { hit.disabled = false; ctx.say('failed', clean(error?.message)); }
      }
    });
  }

  NS.settingsPage = settingsPage;
})();

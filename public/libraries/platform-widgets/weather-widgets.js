/* The forecast as a platform widget (docs/architecture/weather.md, "Forecast pieces"): the coming days at a project or a
 * place, drawn by the very piece Scheduling uses (libraries/platform-weather/forecast.js), whose files come when the first
 * one is shown. A company without the forecast sees nothing of it. */
(function(global){
  'use strict';
  const text = (value) => String(value ?? '').trim();
  const FILES = ['/libraries/platform-weather/weather.js', '/libraries/platform-weather/forecast.js'];
  let loading = null;
  const pieces = () => global.FirstMateWeather?.days ? Promise.resolve(global.FirstMateWeather) : (loading ||= (async () => {
    if (global.FirstMateEmbeddableApps?.ensureFiles) await global.FirstMateEmbeddableApps.ensureFiles(FILES);
    else for (const src of FILES) await new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = src; script.onload = resolve; script.onerror = () => reject(Error('Weather is unavailable.')); document.head.append(script); });
    return global.FirstMateWeather;
  })().catch((error) => { loading = null; throw error; }));
  /** Today, by the page's calendar; the places decide which of the days they still have. */
  const dateIn = (days) => { const day = new Date(); day.setDate(day.getDate() + days); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`; };

  global.FirstMateWidgets.attachRenderer('weather.forecast', '1', async (root, { config, reference, state }) => {
    const weather = await pieces();
    let view = null, gone = false, turn = 0;
    const label = document.createElement('div');
    label.style.cssText = 'padding-bottom:4px;color:var(--fm-text-3,#667085);font-size:12px;font-weight:600';
    async function read(){
      const mine = ++turn, target = reference.target || {}, project = text(config.project_id) || (Number.isFinite(config.lat) ? '' : text(target.projectId));
      label.textContent = text(config.label);
      if (label.textContent) root.prepend(label); else label.remove();
      if (!weather.on('forecast') || (!project && !Number.isFinite(config.lat))) { view?.update([]); label.remove(); return; }
      const place = project ? { id: 'place', project_id: project } : { id: 'place', lat: config.lat, lng: config.lng };
      const answer = await weather.forecast(text(target.organizationId), { places: [place], from: dateIn(-1), until: dateIn((config.days || 7) - 1) });
      if (gone || mine !== turn) return;
      const found = answer.places?.[0] || {}, more = { attribution: text(answer.attribution), timeZone: found.time_zone };
      if (view) view.update(found.days || [], more); else view = weather.days(root, found.days || [], { ...more, open: text(state.open) });
    }
    await read();
    return { refresh: () => read().catch(() => {}), setVisible(){}, serialize: () => ({ open: view?.opened() || '' }), destroy(){ gone = true; view?.destroy(); label.remove(); } };
  });
})(window);

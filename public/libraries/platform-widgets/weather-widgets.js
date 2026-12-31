/* Weather as platform widgets (docs/architecture/weather.md, "Widgets"): the forecast at a project or a place, storms on a
 * map, and what fell on a house. Each is the very piece Scheduling and Canvassing use (libraries/platform-weather), whose
 * files come when the first one is shown. A company without the feature sees nothing of it. */
(function(global){
  'use strict';
  const text = (value) => String(value ?? '').trim();
  const file = (name) => `/libraries/platform-weather/${name}.js?v=20261231-3`;
  const FORECAST = ['weather', 'forecast'].map(file), STORMS = ['weather', 'storm-layer', 'storm-marks', 'storm-strip', 'house-storms', 'storm-map'].map(file);
  const loading = new Map();
  /** The pieces of a set of files; `piece` is the last one's, there once all of them are. */
  const pieces = (files = FORECAST, piece = 'days') => global.FirstMateWeather?.[piece] ? Promise.resolve(global.FirstMateWeather) : loading.get(piece) || loading.set(piece, (async () => {
    if (global.FirstMateEmbeddableApps?.ensureFiles) await global.FirstMateEmbeddableApps.ensureFiles(files);
    else for (const src of files) await new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = src; script.onload = resolve; script.onerror = () => reject(Error('Weather is unavailable.')); document.head.append(script); });
    return global.FirstMateWeather;
  })().catch((error) => { loading.delete(piece); throw error; })).get(piece);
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

  const orgOf = (reference) => text(reference.target?.organizationId);
  /** Published data as the person: null when there is none for them (no place known, not theirs to see). */
  async function published(context, reference, name, args){
    const target = { scope: 'organization', organizationId: orgOf(reference) }, source = { provider: 'weather', export: name, args };
    const answer = await (context?.read || ((from, to) => global.PlatformAPI.publication.read(to.organizationId, { ...from, target: to })))(source, target);
    return answer?.status === 'ready' ? answer.value : null;
  }
  const placeArgs = (config, reference) => {
    const project = text(config.project_id) || (config.territory_id || Number.isFinite(config.lat) || config.address || config.contact_id ? '' : text(reference.target?.projectId));
    return project ? { project_id: project } : Object.fromEntries(['territory_id', 'contact_id', 'address', 'lat', 'lng'].filter((key) => config[key] !== undefined && config[key] !== '').map((key) => [key, config[key]]));
  };

  // Storms on a map: over a project, a territory or a place, else where the company's own places were last hit.
  global.FirstMateWidgets.attachRenderer('weather.storm_map', '1', async (root, { config, context, reference, state, notifySelection }) => {
    const weather = await pieces(STORMS, 'stormMap');
    let view = null, gone = false, turn = 0;
    const canvassing = () => global.Portal?.tabs?.list?.().some?.((tab) => text(tab?.id || tab) === 'canvassing') === true;
    const link = document.createElement('a');
    link.className = 'fmw-open';
    link.setAttribute('aria-label', weather.kit.t('map_open', 'Open in Canvassing'));
    link.setAttribute('data-fm-tooltip', weather.kit.t('map_open', 'Open in Canvassing'));
    link.innerHTML = '<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>';
    async function read(){
      const mine = ++turn;
      if (!weather.on('storms')) { view?.destroy(); view = null; return; }
      const place = placeArgs(config, reference), named = Object.keys(place).length > 0, isHouse = !!place.project_id || Number.isFinite(place.lat);
      const answer = await published(context, reference, 'storms', { ...place, ...(named && config.miles ? { miles: config.miles } : {}) }).catch(() => null);
      if (gone || mine !== turn) return;
      const storms = answer?.storms || [], day = text(config.day) || text(state.day) || (named ? 'all' : storms[0]?.day || 'all');
      const box = answer?.area || (storms.find((storm) => storm.day === day) || storms[0])?.area || null, room = box && !answer?.area ? 0.06 : 0;
      const next = {
        box: box && { south: box.south - room, north: box.north + room, west: box.west - room, east: box.east + room },
        house: isHouse && box ? { lat: (box.south + box.north) / 2, lng: (box.west + box.east) / 2, label: text(config.label) } : null
      };
      if (view) { view.update({ ...next, ...(config.day ? { day } : {}) }); return; }
      view = weather.stormMap(root, {
        ...next, orgId: orgOf(reference), day, minimum: Number(config.min_in) || 0,
        onSelect: (picked) => notifySelection?.(picked === 'all' ? null : { day: picked }),
        action: (picked) => { if (!canvassing()) return null; link.href = `/portal/?tab=canvassing${picked === 'all' ? '' : `&storm=${picked}`}`; return link; }
      });
    }
    await read();
    return { refresh: () => read().then(() => view?.refresh()).catch(() => {}), setVisible(){}, serialize: () => ({ day: view?.day() || '' }), destroy(){ gone = true; view?.destroy(); } };
  });

  // What fell on a house (or each house of a contact): one line that opens into its storms.
  global.FirstMateWidgets.attachRenderer('weather.house_storms', '1', async (root, { config, context, reference }) => {
    const weather = await pieces(STORMS, 'stormMap'), views = new Map();
    let gone = false, turn = 0;
    async function read(){
      const mine = ++turn, args = placeArgs(config, reference);
      if (!weather.on('storms') || !Object.keys(args).length) { for (const { element, view } of views.values()) { view.destroy(); element.remove(); } views.clear(); return; }
      const answer = await published(context, reference, 'house_history', args);
      if (gone || mine !== turn) return;
      const places = answer?.places || [];
      // The answer says which houses; what fell on them comes with the sizes' names and colours from the weather's own read.
      const read = places.length ? await weather.history(orgOf(reference), places) : new Map();
      if (gone || mine !== turn) return;
      const keep = new Set(places.map((place) => place.id));
      for (const [id, { element, view }] of views) if (!keep.has(id)) { view.destroy(); element.remove(); views.delete(id); }
      for (const place of places) {
        const history = read.get(place.id) || { storms: [], worst: null }, had = views.get(place.id);
        if (had) { had.view.update({ history }); continue; }
        const element = document.createElement('div'), label = places.length > 1 || config.address ? place.address : text(config.label);
        if (label) { const name = document.createElement('div'); name.className = 'fmw-house-name'; name.textContent = label; element.append(name); }
        root.append(element);
        views.set(place.id, { element, view: weather.houseStorms(element, { orgId: orgOf(reference), history, open: places.length === 1 && history.storms.length > 1 && history.storms.length <= 6 }) });
      }
    }
    await read();
    return { refresh: () => read().catch(() => {}), setVisible(){}, destroy(){ gone = true; for (const { view } of views.values()) view.destroy(); } };
  });
})(window);

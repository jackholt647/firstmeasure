/* libraries/platform-weather/storm-marks.js
 * What people saw and what was warned of in one storm, on a map (docs/architecture/weather.md, "In the browser").
 *
 *   const marks = FirstMateWeather.stormMarks({ map, orgId }); marks.show(day | null); marks.setQuiet(on); marks.destroy();
 *
 * The hail layer mounts it (stormLayer({ marks: true })), so every map with the layer has it. Reports are points: hail with
 * its size, wind, tornado. A warned area is an outline with one mark at its top that says which warning and until when. The
 * radar's hail stays the picture; these are small, and only there for a picked storm. Zoomed out, a mark is a dot.
 */
(function(){
  const NS = window.FirstMateWeather = window.FirstMateWeather || {};
  const MARGIN = 0.35, MOST_DEGREES = 8, DOTS_BELOW = 11.6, MOST = 400;
  const COLOR = { wind: '#0e7490', tornado: '#7f1d1d', severe: '#b45309' };

  function stormMarks({ map, orgId }){
    const g = window.google.maps, { esc, t } = NS.kit;
    const state = { day: null, box: null, items: [], shapes: [], turn: 0, dead: false, quiet: false, timer: 0 };

    class Layer extends g.OverlayView {
      onAdd(){ this.root = document.createElement('div'); this.root.className = 'fmw-marks'; this.getPanes().overlayMouseTarget.prepend(this.root); draw(); }
      onRemove(){ this.root?.remove(); this.root = null; }
      draw(){ place(); }
    }
    const overlay = new Layer();
    overlay.setMap(map);

    const clock = (value) => { const at = new Date(value); return Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString(NS.kit.locale(), { hour: 'numeric', minute: '2-digit' }); };
    const speed = (mph) => NS.windSpeed ? NS.windSpeed(mph) : NS.kit.metric() ? t('speed_kmh', '{speed} km/h', { speed: NS.kit.decimal(mph * 1.609344, 0) }) : t('speed_mph', '{speed} mph', { speed: NS.kit.decimal(mph, 0) });
    function reportItem(report){
      const at = clock(report.at), size = Number(report.magnitude) || 0;
      const what = report.kind === 'hail' ? (size ? t('mark_hail', '{size} hail reported', { size: NS.size(size) }) : t('mark_hail_any', 'Hail reported'))
        : report.kind === 'wind' ? (size ? t('mark_wind', '{speed} wind reported', { speed: speed(size) }) : t('mark_wind_damage', 'Wind damage reported'))
        : t('mark_tornado', 'Tornado reported');
      const band = report.kind === 'hail' ? NS.band(size) : null;
      return { id: `r:${report.id}`, kind: report.kind, lat: report.lat, lng: report.lng, rank: report.kind === 'tornado' ? 3 : report.kind === 'hail' ? 2 : 1,
        color: report.kind === 'hail' ? band?.color || '#98a2b3' : COLOR[report.kind], ink: band ? NS.inkOn(band.color) : '#fff',
        inside: report.kind === 'hail' ? (size ? esc(NS.shortSize(size, false)) : '<i class="fas fa-circle" aria-hidden="true"></i>') : `<i class="fas ${report.kind === 'wind' ? 'fa-wind' : 'fa-tornado'}" aria-hidden="true"></i>`,
        label: [what, at].filter(Boolean).join(', ') };
    }
    function warningItem(warning){
      const points = warning.polygons.flat(), top = points.reduce((best, point) => !best || point.lat > best.lat ? point : best, null);
      if (!top) return null;
      const name = warning.kind === 'tornado' ? t('mark_warning_tornado', 'Tornado warning') : t('mark_warning_severe', 'Severe thunderstorm warning');
      const more = [`${clock(warning.issued_at)}–${clock(warning.expires_at)}`, warning.hail_in ? NS.size(warning.hail_in) : '', warning.wind_mph ? speed(warning.wind_mph) : ''].filter(Boolean);
      return { id: `w:${warning.id}`, kind: 'warning', lat: top.lat, lng: top.lng, rank: 4, color: COLOR[warning.kind], ink: '#fff', inside: '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>', label: `${name}, ${more.join(', ')}` };
    }

    function place(){
      const projection = overlay.getProjection?.();
      if (!projection || !overlay.root) return;
      overlay.root.classList.toggle('is-far', (map.getZoom?.() ?? 12) < DOTS_BELOW);
      for (const node of overlay.root.children) { const at = projection.fromLatLngToDivPixel(node.__at); node.style.transform = `translate(${Math.round(at.x)}px,${Math.round(at.y)}px)`; }
    }
    /** Kept by id, so the marks of a storm that is still there are not drawn again when the map moves. */
    function draw(){
      if (!overlay.root) return;
      const had = new Map([...overlay.root.children].filter((node) => !node.classList.contains('is-gone')).map((node) => [node.dataset.id, node]));
      for (const item of state.items) {
        if (had.delete(item.id)) continue;
        const node = document.createElement('div');
        node.className = 'fmw-mark is-new';
        node.dataset.id = item.id; node.dataset.kind = item.kind;
        node.__at = new g.LatLng(item.lat, item.lng);
        node.style.zIndex = String(item.rank);
        node.innerHTML = `<span role="img" aria-label="${esc(item.label)}" data-fm-tooltip="${esc(item.label)}" style="--c:${item.color};--ink:${item.ink}">${item.inside}</span>`;
        overlay.root.appendChild(node);
      }
      for (const node of had.values()) { node.classList.add('is-gone'); setTimeout(() => node.remove(), NS.kit.reducedMotion() ? 0 : 220); }
      place();
      requestAnimationFrame(() => requestAnimationFrame(() => { for (const node of overlay.root?.querySelectorAll('.is-new') || []) node.classList.remove('is-new'); }));
    }
    function outlines(warnings){
      for (const shape of state.shapes) shape.setMap(null);
      state.shapes = warnings.flatMap((warning) => warning.polygons.map((points) => new g.Polyline({
        map, path: [...points, points[0]].filter(Boolean), clickable: false, zIndex: 2, strokeOpacity: 0,
        icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.75, strokeColor: COLOR[warning.kind], scale: 1.6 }, offset: '0', repeat: '8px' }]
      })));
    }
    function clear(){ state.items = []; state.box = null; outlines([]); draw(); }

    async function read(){
      const day = state.day, bounds = map.getBounds?.();
      if (!day || state.quiet || !bounds) { clear(); return; }
      const ne = bounds.getNorthEast(), sw = bounds.getSouthWest(), view = { west: sw.lng(), east: ne.lng(), south: sw.lat(), north: ne.lat() };
      if (view.east < view.west || view.east - view.west > MOST_DEGREES) { clear(); return; }
      const { box } = state;
      if (box && box.day === day && box.west <= view.west && box.east >= view.east && box.south <= view.south && box.north >= view.north) return;
      const dx = (view.east - view.west) * MARGIN, dy = (view.north - view.south) * MARGIN, turn = ++state.turn;
      const next = { day, west: Math.max(-180, view.west - dx), east: Math.min(180, view.east + dx), south: Math.max(-85, view.south - dy), north: Math.min(85, view.north + dy) };
      let answer = null;
      // The storm's hail is already there: what people reported is an extra, and says nothing when it cannot be read.
      try { answer = await NS.reports(orgId, { box: next, day }); } catch { return; }
      if (state.dead || turn !== state.turn || state.day !== day) return;
      state.box = next;
      state.items = [...answer.warnings.map(warningItem).filter(Boolean), ...answer.reports.map(reportItem).sort((a, b) => b.rank - a.rank)].slice(0, MOST);
      outlines(answer.warnings);
      draw();
    }
    const soon = () => { clearTimeout(state.timer); state.timer = setTimeout(() => { if (!state.dead) read(); }, 220); };
    const listener = map.addListener('idle', soon);
    return {
      show(day){ const next = day && day !== 'all' ? day : null; if (next === state.day) return; state.day = next; state.turn += 1; clear(); if (next) soon(); },
      setQuiet(on){ if (state.quiet === !!on) return; state.quiet = !!on; state.turn += 1; clear(); if (!on) soon(); },
      destroy(){ state.dead = true; clearTimeout(state.timer); listener?.remove?.(); for (const shape of state.shapes) shape.setMap(null); overlay.setMap(null); }
    };
  }

  NS.stormMarks = stormMarks;
})();

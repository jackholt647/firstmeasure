/* libraries/apps/canvassing/map-layer.js
 * The Canvassing map: Google Maps (the Maps JavaScript API the portal already loads), doors as pins on one
 * OverlayView layer with clustering when zoomed out (the project map's pattern, projects/map-view.js), territories as
 * outlined polygons, the person's location dot and the outline being drawn. It holds no data of its own: the app
 * hands it doors and territories and it patches what changed (docs/architecture/incremental-refresh.md).
 */
(function(){
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};

  const DEFAULT_CENTER = { lat: 39.5, lng: -98.35 };
  const CLUSTER_MAX_ZOOM = 16;   // at 17 and closer every door is its own pin
  const CLUSTER_CELL_PX = 52;
  const FALLBACK_COLOR = '#2563eb';
  const MAP_STYLES = [
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit', stylers: [{ visibility: 'off' }] },
    { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] }
  ];

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeColor = (value) => /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : FALLBACK_COLOR;
  const safeIcon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(String(value || '')) ? String(value) : 'fa-circle';

  function mapsReady(){ return !!(window.google?.maps?.Map && window.google?.maps?.OverlayView && window.google?.maps?.LatLngBounds); }
  let mapsPromise = null;
  function ensureMaps(){
    if (mapsReady()) return Promise.resolve(true);
    if (mapsPromise) return mapsPromise;
    mapsPromise = (async () => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        if (mapsReady()) return true;
        if (typeof window.google?.maps?.importLibrary === 'function') {
          try {
            await window.google.maps.importLibrary('maps');
            await window.google.maps.importLibrary('geocoding').catch(() => null);
            await window.google.maps.importLibrary('places').catch(() => null);
            if (mapsReady()) return true;
          } catch {}
        }
        await wait(250);
      }
      return mapsReady();
    })().finally(() => { mapsPromise = null; });
    return mapsPromise;
  }

  /** create(host, hooks) → controller. hooks: onIdle(bbox), onTapMap(point), onTapDoor(id), onTapTerritory(id). */
  function create(host, hooks = {}){
    const state = {
      map: null, layer: null, markers: new Map(), clusters: new Map(), outcomes: new Map(),
      territories: new Map(), selectedId: '', location: null, locationEl: null, drawing: null, listMarks: new Map(),
      mapType: 'roadmap', destroyed: false, listeners: []
    };
    const canvas = document.createElement('div');
    canvas.className = 'cv-map-canvas';
    host.appendChild(canvas);

    function LayerClass(){
      return class DoorLayer extends window.google.maps.OverlayView {
        constructor(){ super(); this.div = document.createElement('div'); this.div.className = 'cv-layer'; }
        onAdd(){
          this.getPanes().overlayMouseTarget.appendChild(this.div);
          // Pins keep their taps off the map; drags and the wheel over them still move it.
          window.google.maps.OverlayView.preventMapHitsFrom?.(this.div);
          let down = null;
          this.div.addEventListener('pointerdown', (event) => { down = { x: event.clientX, y: event.clientY }; }, true);
          this.div.addEventListener('click', (event) => {
            const moved = down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8;
            down = null;
            if (moved) { event.stopPropagation(); event.preventDefault(); return; }
            const cluster = event.target.closest?.('[data-cv-cluster]');
            if (cluster) { event.stopPropagation(); zoomToCluster(cluster.dataset.cvCluster); return; }
            const pin = event.target.closest?.('[data-door-id]');
            if (pin) { event.stopPropagation(); hooks.onTapDoor?.(pin.dataset.doorId); }
          }, true);
        }
        onRemove(){ this.div.remove(); }
        draw(){ layout(); }
      };
    }

    const ready = ensureMaps().then((ok) => {
      if (!ok || state.destroyed) return false;
      const g = window.google.maps;
      state.map = new g.Map(canvas, {
        center: DEFAULT_CENTER, zoom: 4, minZoom: 3, maxZoom: 21,
        mapTypeId: state.mapType, disableDefaultUI: true, clickableIcons: false,
        gestureHandling: 'greedy', keyboardShortcuts: true, styles: MAP_STYLES, backgroundColor: '#e9edf1',
        zoomControl: !window.matchMedia?.('(max-width: 820px)')?.matches,
        zoomControlOptions: { position: g.ControlPosition?.RIGHT_BOTTOM }
      });
      const Layer = LayerClass();
      state.layer = new Layer();
      state.layer.setMap(state.map);
      state.listeners.push(state.map.addListener('idle', () => hooks.onIdle?.(bbox())));
      state.listeners.push(state.map.addListener('click', (event) => {
        const point = { lat: event.latLng.lat(), lng: event.latLng.lng() };
        if (state.drawing) { addDrawPoint(point); return; }
        hooks.onTapMap?.(point);
      }));
      return true;
    });

    function bbox(){
      const bounds = state.map?.getBounds?.();
      if (!bounds) return null;
      const ne = bounds.getNorthEast(), sw = bounds.getSouthWest();
      return [sw.lat(), sw.lng(), ne.lat(), ne.lng()];
    }

    /* ---------- Doors ---------- */
    function outcomeOf(door){ return state.outcomes.get(String(door?.outcome_id || '')) || null; }
    function setOutcomes(list){
      state.outcomes = new Map((list || []).map((outcome) => [String(outcome.id), outcome]));
      for (const entry of state.markers.values()) paintMarker(entry, true);
    }

    function paintMarker(entry, force){
      const door = entry.door;
      const outcome = outcomeOf(door);
      const mark = state.listMarks.get(String(door.id)) || null;
      const look = `${door.outcome_id || ''}|${door.do_not_knock ? 1 : 0}|${outcome?.color || ''}|${outcome?.icon || ''}|${door.project_id ? 1 : 0}|${mark ? `${mark.state}:${mark.n}` : ''}`;
      if (!force && entry.look === look) return;
      entry.look = look;
      entry.el.style.setProperty('--pin-color', door.do_not_knock ? '#991b1b' : outcome ? safeColor(outcome.color) : '#94a3b8');
      const icon = door.do_not_knock ? 'fa-ban' : outcome ? safeIcon(outcome.icon) : 'fa-house';
      entry.el.querySelector('i').className = `fas ${icon}`;
      entry.el.classList.toggle('is-lead', !!door.project_id);
      // A door on the open door-knocking list: its place in the walking order, a tick once knocked, grey when skipped.
      entry.el.classList.toggle('is-listed', !!mark);
      for (const name of ['pending', 'knocked', 'skipped']) entry.el.classList.toggle(`is-list-${name}`, mark?.state === name);
      let badge = entry.el.querySelector('.cv-pin-n');
      const badgeText = mark ? (mark.state === 'knocked' ? '\u2713' : String(mark.n || '')) : '';
      if (badgeText && !badge) { badge = document.createElement('b'); badge.className = 'cv-pin-n'; badge.setAttribute('aria-hidden', 'true'); entry.el.appendChild(badge); }
      if (badge && !badgeText) badge.remove();
      else if (badge && badge.textContent !== badgeText) badge.textContent = badgeText;
      entry.el.setAttribute('aria-label', [door.address, outcome?.label, mark?.label].filter(Boolean).join(', '));
    }

    /**
     * Marks the doors of the open door-knocking list: Map(door id → { state: pending|knocked|skipped, n, label }), or
     * null to clear. Only pins whose mark changed are touched.
     */
    function setListMarks(marks){
      state.listMarks = marks instanceof Map ? marks : new Map();
      for (const entry of state.markers.values()) paintMarker(entry);
    }

    /** Add or patch doors (by id + revision). Doors not given are left alone. */
    function upsertDoors(doors){
      if (!state.layer?.div) return;
      let changed = false;
      for (const door of doors || []) {
        const id = String(door?.id || '');
        if (!id) continue;
        const lat = Number(door.lat), lng = Number(door.lng);
        if (door.archived_at || !Number.isFinite(lat) || !Number.isFinite(lng)) { changed = removeDoor(id) || changed; continue; }
        let entry = state.markers.get(id);
        if (entry && entry.door.revision != null && door.revision != null && Number(entry.door.revision) === Number(door.revision) && entry.door.outcome_id === door.outcome_id) continue;
        if (!entry) {
          const el = document.createElement('button');
          el.type = 'button';
          el.className = 'cv-pin';
          el.dataset.doorId = id;
          el.innerHTML = '<i class="fas fa-house" aria-hidden="true"></i>';
          state.layer.div.appendChild(el);
          entry = { el, door, look: '', x: null, y: null };
          state.markers.set(id, entry);
        }
        const moved = entry.door.lat !== door.lat || entry.door.lng !== door.lng;
        entry.door = door;
        if (moved) entry.x = entry.y = null;
        entry.el.classList.toggle('is-selected', id === state.selectedId);
        paintMarker(entry);
        changed = true;
      }
      if (changed) layout();
    }

    function removeDoor(id){
      const entry = state.markers.get(String(id));
      if (!entry) return false;
      entry.el.remove();
      state.markers.delete(String(id));
      return true;
    }

    /** Keep only these ids (a filter or the area changed); returns how many were removed. */
    function retainDoors(ids){
      const keep = new Set([...ids].map(String));
      let removed = 0;
      for (const id of [...state.markers.keys()]) if (!keep.has(id)) { removeDoor(id); removed += 1; }
      if (removed) layout();
      return removed;
    }

    function select(id){
      state.selectedId = String(id || '');
      for (const [doorId, entry] of state.markers) entry.el.classList.toggle('is-selected', doorId === state.selectedId);
    }

    function layout(){
      const projection = state.layer?.getProjection?.();
      const mapProjection = state.map?.getProjection?.();
      if (!projection || !state.map) return;
      const g = window.google.maps;
      const zoom = Math.round(state.map.getZoom() || 4);
      const scale = Math.pow(2, zoom);
      const cells = new Map();
      const positions = new Map();
      for (const [id, entry] of state.markers) {
        const latLng = new g.LatLng(Number(entry.door.lat), Number(entry.door.lng));
        const px = projection.fromLatLngToDivPixel(latLng);
        if (!px) continue;
        positions.set(id, px);
        const x = Math.round(px.x), y = Math.round(px.y);
        if (x !== entry.x || y !== entry.y) { entry.x = x; entry.y = y; entry.el.style.transform = `translate(${x}px, ${y}px)`; }
        if (zoom > CLUSTER_MAX_ZOOM || !mapProjection) continue;
        const world = mapProjection.fromLatLngToPoint(latLng);
        const key = `${Math.floor(world.x * scale / CLUSTER_CELL_PX)}:${Math.floor(world.y * scale / CLUSTER_CELL_PX)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(id);
      }
      const clustered = new Set();
      const next = new Map();
      for (const [key, ids] of cells) {
        if (ids.length < 3) continue;
        ids.forEach((id) => clustered.add(id));
        next.set(`${zoom}:${key}`, ids);
      }
      for (const [id, entry] of state.markers) {
        const hidden = clustered.has(id);
        if (entry.clustered !== hidden) { entry.clustered = hidden; entry.el.classList.toggle('is-clustered', hidden); }
      }
      for (const [key, cluster] of state.clusters) if (!next.has(key)) { cluster.el.remove(); state.clusters.delete(key); }
      for (const [key, ids] of next) {
        let cluster = state.clusters.get(key);
        if (!cluster) {
          const el = document.createElement('button');
          el.type = 'button';
          el.className = 'cv-cluster';
          el.dataset.cvCluster = key;
          el.innerHTML = '<span></span>';
          state.layer.div.appendChild(el);
          cluster = { el, ids: [], sig: '' };
          state.clusters.set(key, cluster);
        }
        cluster.ids = ids;
        let x = 0, y = 0;
        const colors = new Map();
        for (const id of ids) {
          const px = positions.get(id); x += px.x; y += px.y;
          const color = state.markers.get(id).el.style.getPropertyValue('--pin-color') || FALLBACK_COLOR;
          colors.set(color, (colors.get(color) || 0) + 1);
        }
        x = Math.round(x / ids.length); y = Math.round(y / ids.length);
        let angle = 0;
        const stops = [...colors].map(([color, count]) => { const from = angle; angle += count / ids.length * 360; return `${color} ${from}deg ${angle}deg`; });
        const size = Math.round(Math.min(56, 32 + Math.log2(ids.length) * 4));
        const sig = `${x}|${y}|${size}|${stops.join(',')}|${ids.length}`;
        if (sig === cluster.sig) continue;
        cluster.sig = sig;
        cluster.el.style.transform = `translate(${x}px, ${y}px)`;
        cluster.el.style.setProperty('--size', `${size}px`);
        cluster.el.style.setProperty('--ring', `conic-gradient(${stops.join(',')})`);
        cluster.el.querySelector('span').textContent = String(ids.length);
        cluster.el.setAttribute('aria-label', String(ids.length));
      }
      positionLocation();
    }

    function zoomToCluster(key){
      const cluster = state.clusters.get(key);
      if (!cluster || !state.map) return;
      const bounds = new window.google.maps.LatLngBounds();
      for (const id of cluster.ids) { const door = state.markers.get(id)?.door; if (door) bounds.extend({ lat: Number(door.lat), lng: Number(door.lng) }); }
      state.map.fitBounds(bounds, 60);
      if ((state.map.getZoom() || 0) <= CLUSTER_MAX_ZOOM) state.map.setZoom(CLUSTER_MAX_ZOOM + 1);
    }

    /* ---------- Territories ---------- */
    function setTerritories(list){
      if (!state.map) return;
      const g = window.google.maps;
      const seen = new Set();
      for (const territory of list || []) {
        const id = String(territory?.id || '');
        const path = (territory.polygon || []).map((pair) => ({ lat: Number(pair[0]), lng: Number(pair[1]) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
        if (!id || path.length < 3 || (territory.status && territory.status !== 'active')) continue;
        seen.add(id);
        const sig = `${territory.revision ?? ''}|${territory.color}|${territory.kind}|${JSON.stringify(path)}`;
        const existing = state.territories.get(id);
        if (existing?.sig === sig) { existing.territory = territory; continue; }
        const color = safeColor(territory.color);
        const noKnock = territory.kind === 'no_knock';
        const options = {
          paths: path, strokeColor: noKnock ? '#991b1b' : color, strokeOpacity: .9, strokeWeight: 2,
          fillColor: noKnock ? '#991b1b' : color, fillOpacity: noKnock ? .14 : .06, clickable: true, zIndex: 1
        };
        if (existing) existing.polygon.setOptions(options);
        const polygon = existing?.polygon || new g.Polygon({ ...options, map: state.map });
        if (!existing) polygon.addListener('click', (event) => {
          if (state.drawing) { addDrawPoint({ lat: event.latLng.lat(), lng: event.latLng.lng() }); return; }
          if (hooks.onTapTerritory?.(id, { lat: event.latLng.lat(), lng: event.latLng.lng() }) === false) return;
          hooks.onTapMap?.({ lat: event.latLng.lat(), lng: event.latLng.lng() });
        });
        state.territories.set(id, { polygon, sig, territory });
      }
      for (const [id, entry] of state.territories) if (!seen.has(id)) { entry.polygon.setMap(null); state.territories.delete(id); }
    }

    /* ---------- Drawing a territory outline ---------- */
    function startDrawing(points, onChange){
      stopDrawing();
      const g = window.google.maps;
      state.drawing = { points: (points || []).slice(), onChange, line: new g.Polygon({ map: state.map, paths: [], strokeColor: '#111827', strokeWeight: 2, strokeOpacity: .95, fillColor: '#111827', fillOpacity: .08, clickable: false, zIndex: 5 }), dots: [] };
      redrawOutline();
      state.map.setOptions({ draggableCursor: 'crosshair' });
    }
    function addDrawPoint(point){ if (!state.drawing) return; state.drawing.points.push(point); redrawOutline(); }
    function undoDrawPoint(){ if (!state.drawing) return; state.drawing.points.pop(); redrawOutline(); }
    function redrawOutline(){
      const drawing = state.drawing;
      if (!drawing) return;
      drawing.line.setPaths(drawing.points);
      const g = window.google.maps;
      while (drawing.dots.length > drawing.points.length) drawing.dots.pop().setMap(null);
      drawing.points.forEach((point, index) => {
        if (drawing.dots[index]) { drawing.dots[index].setCenter(point); return; }
        drawing.dots[index] = new g.Circle({ map: state.map, center: point, radius: 2.5, strokeColor: '#111827', strokeWeight: 2, fillColor: '#fff', fillOpacity: 1, clickable: false, zIndex: 6 });
      });
      drawing.onChange?.(drawing.points.slice());
    }
    function stopDrawing(){
      const drawing = state.drawing;
      if (!drawing) return [];
      drawing.line.setMap(null);
      drawing.dots.forEach((dot) => dot.setMap(null));
      state.drawing = null;
      state.map?.setOptions({ draggableCursor: null });
      return drawing.points;
    }

    /* ---------- The person's location ---------- */
    function setLocation(position){
      state.location = position && Number.isFinite(position.lat) ? position : null;
      if (!state.layer?.div) return;
      if (!state.location) { state.locationEl?.remove(); state.locationEl = null; return; }
      if (!state.locationEl) {
        state.locationEl = document.createElement('div');
        state.locationEl.className = 'cv-me';
        state.locationEl.innerHTML = '<span class="cv-me-halo"></span><span class="cv-me-dot"></span>';
        state.layer.div.appendChild(state.locationEl);
      }
      positionLocation();
    }
    function positionLocation(){
      const projection = state.layer?.getProjection?.();
      if (!projection || !state.locationEl || !state.location) return;
      const px = projection.fromLatLngToDivPixel(new window.google.maps.LatLng(state.location.lat, state.location.lng));
      if (!px) return;
      state.locationEl.style.transform = `translate(${Math.round(px.x)}px, ${Math.round(px.y)}px)`;
      // The halo shows how sure the position is: its accuracy in metres at this zoom.
      const metresPerPx = 156543.03392 * Math.cos(state.location.lat * Math.PI / 180) / Math.pow(2, state.map.getZoom() || 0);
      const halo = Math.max(18, Math.min(240, 2 * (Number(state.location.accuracy) || 0) / metresPerPx));
      state.locationEl.style.setProperty('--halo', `${Math.round(halo)}px`);
    }

    /* ---------- Camera ---------- */
    function panTo(point, zoom){
      if (!state.map || !point) return;
      if (zoom && (state.map.getZoom() || 0) < zoom) state.map.setZoom(zoom);
      state.map.panTo({ lat: Number(point.lat), lng: Number(point.lng) });
    }
    function fitPoints(points){
      if (!state.map || !points?.length) return;
      const bounds = new window.google.maps.LatLngBounds();
      points.forEach((p) => bounds.extend({ lat: Number(p.lat), lng: Number(p.lng) }));
      state.map.fitBounds(bounds, 48);
    }
    function setMapType(type){
      state.mapType = type === 'hybrid' ? 'hybrid' : 'roadmap';
      state.map?.setMapTypeId(state.mapType);
      return state.mapType;
    }

    function destroy(){
      state.destroyed = true;
      stopDrawing();
      state.listeners.forEach((listener) => listener?.remove?.());
      for (const entry of state.territories.values()) entry.polygon.setMap(null);
      state.layer?.setMap(null);
      canvas.remove();
    }

    return {
      ready, bbox, setOutcomes, upsertDoors, removeDoor, retainDoors, select, setTerritories, setListMarks,
      startDrawing, undoDrawPoint, stopDrawing, isDrawing: () => !!state.drawing, setLocation, panTo, fitPoints, setMapType,
      mapType: () => state.mapType, map: () => state.map, markerCount: () => state.markers.size,
      markerFor: (id) => state.markers.get(String(id))?.el || null, destroy
    };
  }

  /** Is the point inside the polygon [[lat,lng],...]? (ray casting; fine at street scale) */
  function pointInPolygon(point, polygon){
    let inside = false;
    const x = Number(point.lng), y = Number(point.lat);
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = Number(polygon[i][1]), yi = Number(polygon[i][0]), xj = Number(polygon[j][1]), yj = Number(polygon[j][0]);
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
    }
    return inside;
  }

  NS.MapLayer = { create, ensureMaps, mapsReady, pointInPolygon, esc, safeColor, safeIcon };
})();

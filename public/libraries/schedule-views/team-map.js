/* public/libraries/schedule-views/team-map.js — the map beside Team's rows (docs/architecture/schedule-views.md).
 * FirstMateTeamMap.create(element, { hover(id, lane), tap(id, lane) }) → { update(routes, { fit }), hot(id, lane), size(), destroy() }
 * routes: [{ key, color, name, line, stops:[{ id, label, icon, title, place, address, ghost }] }]. It draws what it is given:
 * a pin per stop with its number, and a line through them in the order given (`line` false: pins only). The page's own
 * Google Maps is used; an address without a point is looked up through the cache the project maps share. */
(function(){
  'use strict';
  if (window.FirstMateTeamMap) return;
  const Views = window.FirstMateScheduleViews;
  const { esc, T, motion } = Views;
  const CACHE = 'fm_projects_map_geocode_v1', RETRY = 7 * 86400000;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ready = () => !!(window.google?.maps?.Map && window.google.maps.OverlayView && window.google.maps.LatLngBounds);
  let loading = null;
  function maps(){
    if (ready()) return Promise.resolve(true);
    loading ||= (async () => {
      for (const until = Date.now() + 15000; Date.now() < until; await wait(200)) {
        if (typeof window.google?.maps?.importLibrary === 'function') await Promise.all([window.google.maps.importLibrary('maps'), window.google.maps.importLibrary('geocoding').catch(() => null)]).catch(() => null);
        if (ready()) return true;
      }
      return false;
    })().finally(() => { loading = null; });
    return loading;
  }
  const hide = [{ visibility:'off' }];
  const LIGHT = [
    { featureType:'poi', stylers:hide }, { featureType:'transit', stylers:hide }, { featureType:'road', elementType:'labels.icon', stylers:hide },
    { featureType:'landscape', stylers:[{ saturation:-60 }, { lightness:12 }] }, { featureType:'road', stylers:[{ saturation:-80 }] },
    { featureType:'road.highway', elementType:'geometry', stylers:[{ lightness:28 }] }, { featureType:'water', stylers:[{ saturation:-35 }, { lightness:8 }] },
    { featureType:'administrative', elementType:'labels.text.fill', stylers:[{ color:'#5b6573' }] }
  ];
  const DARK = [
    { elementType:'geometry', stylers:[{ color:'#1d2330' }] }, { elementType:'labels.text.fill', stylers:[{ color:'#8e99aa' }] }, { elementType:'labels.text.stroke', stylers:[{ color:'#171c25' }] },
    { featureType:'poi', stylers:hide }, { featureType:'transit', stylers:hide }, { featureType:'road', elementType:'labels.icon', stylers:hide },
    { featureType:'road', elementType:'geometry', stylers:[{ color:'#2c3546' }] }, { featureType:'road.highway', elementType:'geometry', stylers:[{ color:'#3a4559' }] }, { featureType:'water', elementType:'geometry', stylers:[{ color:'#101a29' }] }
  ];
  const isDark = () => document.documentElement.dataset.fmTheme === 'dark';

  /* ---- Points for addresses that have none, a few at a time ---- */
  const keyOf = (address) => String(address || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const stored = () => { try { const value = JSON.parse(localStorage.getItem(CACHE)); return value && !Array.isArray(value) && typeof value === 'object' ? value : {}; } catch (_) { return {}; } };
  let cache = null;
  const asked = new Set();
  function pointOf(address){
    cache ||= stored();
    const found = cache[keyOf(address)];
    return Array.isArray(found) ? { lat:Number(found[0]), lng:Number(found[1]) } : null;
  }
  async function locate(addresses, landed){
    cache ||= stored();
    const wanted = [...new Set(addresses.map(keyOf))].filter((key) => key && !asked.has(key) && !Array.isArray(cache[key]) && !(Number(cache[key]?.failed_at) > Date.now() - RETRY)).slice(0, 40);
    if (!wanted.length || !window.google?.maps?.Geocoder) return;
    const geocoder = new window.google.maps.Geocoder();
    let any = false;
    const lane = async () => {
      for (let key = wanted.shift(); key; key = wanted.shift()) {
        asked.add(key);
        try {
          const point = (await geocoder.geocode({ address:key })).results?.[0]?.geometry?.location;
          if (point) { cache[key] = [Number(point.lat().toFixed(6)), Number(point.lng().toFixed(6))]; any = true; }
        } catch (error) { if (String(error?.code || error).includes('ZERO_RESULTS')) cache[key] = { failed_at:Date.now() }; }
      }
    };
    await Promise.all([lane(), lane(), lane()]);
    try { localStorage.setItem(CACHE, JSON.stringify({ ...stored(), ...cache })); } catch (_) {}
    if (any) landed();
  }

  function create(el, on = {}){
    el.innerHTML = '<div class="fst-map-canvas" data-patch-opaque></div>';
    const canvas = el.firstElementChild;
    let map = null, layer = null, alive = true, routes = [], hot = { id:'', lane:'' }, moved = false, own = 0, fitted = '', size = 0, near = [], framed = false;
    const pins = new Map(), lines = new Map();

    const placeOf = (stop) => stop.place || pointOf(stop.address);
    function bounds(){
      const box = new window.google.maps.LatLngBounds();
      routes.forEach((route) => route.stops.forEach((stop) => { const at = placeOf(stop); if (at) box.extend(at); }));
      return box;
    }
    function fit(){
      if (!map || !canvas.clientWidth) return;
      const box = bounds();
      // Nothing to show: the map stays where it was, or opens on where the company works.
      if (box.isEmpty()) { if (framed || !near.length) return; near.forEach((at) => box.extend(at)); }
      framed = true;
      own += 1;
      const pad = Math.min(48, canvas.clientWidth / 7, canvas.clientHeight / 5);
      map.fitBounds(box, pad);
      window.google.maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 15) map.setZoom(15); setTimeout(() => { own = Math.max(0, own - 1); }, 60); });
      moved = false;
    }
    /* Pins on one spot stand side by side. */
    function place(){
      const projection = layer?.getProjection();
      if (!projection) return;
      const taken = new Map();
      pins.forEach((pin) => {
        const point = projection.fromLatLngToDivPixel(new window.google.maps.LatLng(pin.at.lat, pin.at.lng));
        if (!point) return;
        const spot = `${Math.round(point.x / 6)}:${Math.round(point.y / 6)}`, count = taken.get(spot) || 0;
        taken.set(spot, count + 1);
        pin.node.style.translate = `${Math.round(point.x + count * 17)}px ${Math.round(point.y)}px`;
      });
    }
    function draw(){
      if (!map || !alive) return;
      const seen = new Set(), wantedLines = new Set(), missing = [];
      routes.forEach((route) => {
        const path = [];
        route.stops.forEach((stop) => {
          const at = placeOf(stop);
          if (!at) { if (stop.address) missing.push(stop.address); return; }
          path.push(at);
          const key = `${route.key}|${stop.id}`;
          seen.add(key);
          let pin = pins.get(key);
          if (!pin) {
            const node = document.createElement('button');
            node.type = 'button';
            node.className = 'fst-pin';
            node.dataset.pin = stop.id;
            node.dataset.pinLane = route.key;
            layer.box.append(node);
            pins.set(key, pin = { node, leaving:false });
            motion.run(node, [{ opacity:0, scale:.4 }, { opacity:1, scale:1 }], { duration:220 });
          }
          pin.at = at;
          const label = stop.icon ? `<i class="fas ${esc(stop.icon)}" aria-hidden="true"></i>` : esc(stop.label);
          if (pin.label !== label) { pin.node.innerHTML = label; pin.label = label; }
          pin.node.style.setProperty('--c', route.color);
          pin.node.classList.toggle('ghost', !!stop.ghost);
          const title = [stop.title, route.name].filter(Boolean).join('\n');
          if (pin.title !== title) { pin.node.removeAttribute('data-fm-tooltip'); pin.node.title = title; pin.node.setAttribute('aria-label', title.replace('\n', ', ')); pin.title = title; }
        });
        if (route.line === false || path.length < 2) return;
        wantedLines.add(route.key);
        let line = lines.get(route.key);
        const shape = JSON.stringify([route.color, path]);
        if (line?.shape === shape) return;
        if (!line) lines.set(route.key, line = { halo:new window.google.maps.Polyline({ map, clickable:false, zIndex:1 }), line:new window.google.maps.Polyline({ map, clickable:false, zIndex:2 }) });
        line.shape = shape;
        line.halo.setOptions({ path, strokeColor:isDark() ? '#171c25' : '#ffffff', strokeWeight:6, strokeOpacity:.85 });
        line.line.setOptions({ path, strokeColor:route.color, strokeWeight:3, strokeOpacity:.95 });
      });
      pins.forEach((pin, key) => { if (!seen.has(key)) { pins.delete(key); motion.leave(pin.node, 'chip'); } });
      lines.forEach((line, key) => { if (!wantedLines.has(key)) { line.line.setMap(null); line.halo.setMap(null); lines.delete(key); } });
      place();
      heat();
      if (missing.length) locate(missing, () => { draw(); if (!moved) fit(); });
    }
    function heat(){
      // Somebody with nothing on the map dims nobody else.
      const any = [...pins.values()].some(({ node }) => (hot.id && node.dataset.pin === hot.id) || (hot.lane && node.dataset.pinLane === hot.lane));
      pins.forEach(({ node }) => {
        const lane = node.dataset.pinLane, on = hot.id ? node.dataset.pin === hot.id && (!hot.lane || lane === hot.lane) : lane === hot.lane;
        node.classList.toggle('hot', any && on);
        node.classList.toggle('dim', any && lane !== hot.lane && !on);
      });
      lines.forEach(({ line, halo }, key) => { const dim = any && key !== hot.lane; line.setOptions({ strokeOpacity:dim ? .16 : .95 }); halo.setOptions({ strokeOpacity:dim ? .1 : .85 }); });
    }

    maps().then((ok) => {
      if (!alive) return;
      if (!ok) { el.insertAdjacentHTML('beforeend', `<div class="fst-map-none"><i class="fas fa-map" aria-hidden="true"></i>${esc(T('team_map_none', 'The map did not load'))}</div>`); return; }
      map = new window.google.maps.Map(canvas, {
        center:{ lat:39.8283, lng:-98.5795 }, zoom:4, minZoom:3, maxZoom:20, disableDefaultUI:true, zoomControl:true, clickableIcons:false, gestureHandling:'greedy', isFractionalZoomEnabled:true,
        zoomControlOptions:{ position:window.google.maps.ControlPosition?.RIGHT_BOTTOM }, styles:isDark() ? DARK : LIGHT, backgroundColor:isDark() ? '#1d2330' : '#e9edf1'
      });
      const Layer = class extends window.google.maps.OverlayView {
        constructor(){ super(); this.box = document.createElement('div'); this.box.className = 'fst-pins'; }
        onAdd(){ this.getPanes().overlayMouseTarget.append(this.box); window.google.maps.OverlayView.preventMapHitsFrom?.(this.box); }
        onRemove(){ this.box.remove(); }
        draw(){ place(); }
      };
      layer = new Layer();
      layer.setMap(map);
      const byHand = () => { if (!own) moved = true; };
      map.addListener('dragstart', byHand);
      map.addListener('zoom_changed', byHand);
      const pinOf = (event) => event.target.closest?.('[data-pin]');
      layer.box.addEventListener('pointerover', (event) => { const pin = pinOf(event); if (pin && event.pointerType === 'mouse') on.hover?.(pin.dataset.pin, pin.dataset.pinLane); });
      layer.box.addEventListener('pointerout', (event) => { if (pinOf(event) && event.pointerType === 'mouse') on.hover?.('', ''); });
      layer.box.addEventListener('click', (event) => { const pin = pinOf(event); if (pin) { event.stopPropagation(); on.tap?.(pin.dataset.pin, pin.dataset.pinLane, pin); } });
      draw();
      fit();
    });
    const theme = new MutationObserver(() => { map?.setOptions({ styles:isDark() ? DARK : LIGHT, backgroundColor:isDark() ? '#1d2330' : '#e9edf1' }); lines.forEach((line) => { line.shape = ''; }); draw(); });
    theme.observe(document.documentElement, { attributes:true, attributeFilter:['data-fm-theme'] });

    return {
      /** `scope` names what is shown (the day): another scope frames the map again, and so does a new place while nobody moved it. */
      update(next, { scope = '', around = [] } = {}){
        routes = next;
        near = around;
        draw();
        const places = `${scope}|${[...new Set(next.flatMap((route) => route.stops.map((stop) => { const at = placeOf(stop); return at ? `${at.lat},${at.lng}` : ''; })))].sort().join()}`;
        const other = places.split('|')[0] !== fitted.split('|')[0];
        if (places !== fitted && (other || !moved)) fit();
        fitted = places;
      },
      hot(id = '', lane = ''){ if (hot.id === id && hot.lane === lane) return; hot = { id, lane }; if (map) heat(); },
      size(){ const now = canvas.clientWidth * 10000 + canvas.clientHeight; if (now === size) return; size = now; if (!moved) fit(); },
      frame(){ moved = false; fit(); },
      destroy(){ alive = false; theme.disconnect(); lines.forEach((line) => { line.line.setMap(null); line.halo.setMap(null); }); layer?.setMap(null); el.replaceChildren(); }
    };
  }
  window.FirstMateTeamMap = { create };
})();

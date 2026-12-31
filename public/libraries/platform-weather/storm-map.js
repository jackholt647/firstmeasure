/* libraries/platform-weather/storm-map.js
 * A small map of storms with its strip (docs/architecture/weather.md, "In the browser"): the hail layer, the marks and the
 * strip of Canvassing on a map of its own, for a dashboard, a project and the assistant.
 *
 *   const view = FirstMateWeather.stormMap(host, { orgId, box, day: 'all' | day, minimum, house: { lat, lng, label }, action });
 *   view.update({ box, day, house }); view.day(); view.destroy();
 *
 * It fills its host. `action(day)` may answer the host's own button for the strip.
 */
(function(){
  const NS = window.FirstMateWeather = window.FirstMateWeather || {};
  const STYLES = [
    { featureType: 'poi', stylers: [{ visibility: 'off' }] }, { featureType: 'transit', stylers: [{ visibility: 'off' }] },
    { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] }, { featureType: 'landscape', stylers: [{ saturation: -60 }, { lightness: 12 }] },
    { featureType: 'road', stylers: [{ saturation: -80 }] }, { featureType: 'water', stylers: [{ saturation: -35 }, { lightness: 8 }] }
  ];
  const COUNTRY = { south: 25.5, north: 48.5, west: -122, east: -70 };

  let asking = null;
  const ready = () => !!(window.google?.maps?.Map && window.google.maps.OverlayView && window.google.maps.LatLngBounds);
  /** The page's own Google map code, which the portal loads by itself. */
  function mapCode(){
    if (ready()) return Promise.resolve();
    asking ||= (async () => {
      for (const until = Date.now() + 20000; Date.now() < until;) {
        await window.google?.maps?.importLibrary?.('maps').catch(() => null);
        if (ready()) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error('maps_unavailable');
    })().catch((error) => { asking = null; throw error; });
    return asking;
  }

  function stormMap(host, options = {}){
    NS.ensureStyles?.();
    const { esc, t } = NS.kit;
    const state = { box: null, minimum: 0, house: null, ...options, day: options.day || 'all', dead: false };
    const root = document.createElement('div');
    root.className = 'fmw-map';
    root.innerHTML = '<div class="fmw-map-canvas"></div><div class="fmw-map-strip"></div>';
    host.appendChild(root);
    const strip = NS.stormStrip(root.querySelector('.fmw-map-strip'), {
      onSelect: (day) => select(day),
      onMinimum: (inches) => { state.minimum = inches; layer?.setMinimum(inches); strip.update({ minimum: inches }); }
    });
    strip.update({ selected: state.day, minimum: state.minimum, loading: true });
    const canvas = root.querySelector('.fmw-map-canvas');
    let map = null, layer = null, pin = null, begin = null, moved = false, fitted = '';

    /** Frames the box again whenever the tile gets another size, until the person has moved the map. A map drawn while its
     *  tile is closed has no size to frame anything in, so nothing starts before there is one. */
    const sizes = new ResizeObserver(() => {
      const size = `${Math.round(canvas.clientWidth)}x${Math.round(canvas.clientHeight)}`;
      if (state.dead || !map || canvas.clientWidth < 40 || canvas.clientHeight < 40 || size === fitted) return;
      fitted = size;
      // Google measures the same change; its map has the new size a frame later.
      requestAnimationFrame(() => { if (state.dead) return; if (!moved) fit(); begin?.(); });
    });
    canvas.addEventListener('pointerdown', () => { moved = true; });
    canvas.addEventListener('wheel', (event) => { if (event.ctrlKey || event.metaKey) moved = true; }, { passive: true });

    function fit(){
      moved = false;
      const box = state.box || COUNTRY, g = window.google.maps;
      map.fitBounds(new g.LatLngBounds({ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east }), 12);
    }
    function house(){
      const g = window.google.maps, at = state.house;
      if (!at) { pin?.setMap(null); pin = null; return; }
      if (!pin) {
        class House extends g.OverlayView {
          onAdd(){ this.node = document.createElement('div'); this.node.className = 'fmw-home'; this.node.innerHTML = '<span role="img"><i class="fas fa-house" aria-hidden="true"></i></span>'; this.getPanes().overlayMouseTarget.appendChild(this.node); this.draw(); }
          onRemove(){ this.node?.remove(); this.node = null; }
          draw(){
            const point = this.node && state.house && this.getProjection()?.fromLatLngToDivPixel(new g.LatLng(state.house.lat, state.house.lng));
            if (!point) return;
            this.node.style.transform = `translate(${Math.round(point.x)}px,${Math.round(point.y)}px)`;
            const label = state.house.label || t('map_house', 'The house'), mark = this.node.firstElementChild;
            if (mark.getAttribute('aria-label') !== label) { mark.setAttribute('aria-label', label); mark.setAttribute('data-fm-tooltip', label); }
          }
        }
        pin = new House();
        pin.setMap(map);
      } else pin.draw();
    }
    function select(day){
      state.day = day || 'all';
      strip.update({ selected: state.day });
      layer?.show(state.day);
      strip.actions(state.action?.(state.day) || null);
      state.onSelect?.(state.day);
    }

    (async () => {
      try { await mapCode(); } catch { if (!state.dead) { strip.update({ loading: false }); canvas.innerHTML = `<p class="fmw-map-note">${esc(t('map_failed', 'The map could not load'))}</p>`; } return; }
      if (state.dead) return;
      const g = window.google.maps;
      map = new g.Map(canvas, {
        center: { lat: 39.5, lng: -96 }, zoom: 4, minZoom: 4, maxZoom: 19, disableDefaultUI: true, clickableIcons: false, styles: STYLES, isFractionalZoomEnabled: true,
        // On a page that scrolls the map must not take the scroll: Google asks for two fingers or Ctrl.
        gestureHandling: 'cooperative', zoomControl: root.clientWidth >= 420 && window.matchMedia?.('(hover: hover)')?.matches === true, zoomControlOptions: { position: g.ControlPosition?.RIGHT_TOP }, backgroundColor: '#e9edf1'
      });
      begin = () => {
        begin = null;
        layer = NS.stormLayer({
          map, orgId: state.orgId, readout: true, marks: true,
          onStorms: (answer) => strip.update({ storms: answer.storms, coverage: answer.coverage, tooFar: !!answer.tooFar, error: answer.error || null }),
          onLoading: (loading) => strip.update({ loading })
        });
        layer.setMinimum(state.minimum);
        house();
        select(state.day);
      };
      sizes.observe(canvas);
    })();

    return {
      element: root, day: () => state.day, minimum: () => state.minimum,
      update(next = {}){
        const elsewhere = next.box && JSON.stringify(next.box) !== JSON.stringify(state.box), day = next.day;
        delete next.day;
        Object.assign(state, next);
        if (map) { if (elsewhere) fit(); if (!begin) house(); }
        if (day && day !== state.day) select(day);
      },
      refresh: () => layer?.refresh(),
      destroy(){ state.dead = true; sizes.disconnect(); layer?.destroy(); strip.destroy(); pin?.setMap(null); root.remove(); }
    };
  }

  NS.stormMap = stormMap;
})();

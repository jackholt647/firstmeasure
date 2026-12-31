/* libraries/platform-weather/storm-layer.js
 * Hail on a Google map (docs/architecture/weather.md, "In the browser").
 *
 *   const layer = FirstMateWeather.stormLayer({ map, orgId, from, onStorms, onLoading, onPaint, readout, marks });
 *   layer.show('2026-04-25' | 'all' | null); layer.setMinimum(1.5); layer.setFrom('2025-01-01');
 *   layer.hailAt(latLng); layer.destroy();
 *
 * One painted picture under the pins, larger than the view so a drag never uncovers its edge. It is drawn from the tiles
 * (public/v1/weather/grid.ts: 0.01 degree cells, read between cells the way the server reads a house), and drawn again
 * when the map settles; while the map moves it is only moved and stretched. A new storm fades in as the old one fades out.
 * `onStorms({ storms, coverage, hail })` answers the storms in view whenever that changes; `onPaint(day)` says a picture
 * is up, from when `hailAt` answers what the server answers for a house (null outside it, or when the view is so wide that
 * only summaries were drawn). `readout` shows the size under a mouse; `marks` adds what
 * people reported and the warned areas of the picked storm (storm-marks.js).
 */
(function(){
  const NS = window.FirstMateWeather = window.FirstMateWeather || {};
  const FINE = { inner: 100, size: 102, apron: 1 }, COARSE = { inner: 10, size: 10, apron: 0 };
  // The server's own limits (storms.ts FINE_TILES, ALL_FINE_TILES): above them it answers with summaries.
  const FINE_TILES = 36, ALL_FINE_TILES = 12, MOST_TILES = 2600;
  const FADE_MS = 320, SETTLE_MS = 180, OVERSCAN = 0.3, PIXEL = 2;
  const decoded = new Map();

  async function unzip(text){
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /** Step (0..255) times four to a colour: bands with a short blend between them, and a soft outer edge. */
  function palette(hail, minimum){
    const table = new Uint32Array(1024), bands = hail.bands.map((band) => ({ from: band.from_in, rgb: [1, 3, 5].map((at) => parseInt(band.color.slice(at, at + 2), 16)) }));
    const from = Math.max(hail.show_from_in, minimum || 0), soft = 0.05;
    for (let index = 0; index < table.length; index += 1) {
      const inches = index / 4 * 0.02, alpha = Math.max(0, Math.min(1, (inches - from) / (soft * 2) + 0.5));
      if (!alpha || !bands.length) continue;
      let at = 0;
      while (at + 1 < bands.length && inches >= bands[at + 1].from) at += 1;
      let rgb = bands[at].rgb;
      const next = bands[at + 1], mix = next ? Math.max(0, (inches - next.from + soft) / (soft * 2)) : 0, back = at ? Math.max(0, (bands[at].from + soft - inches) / (soft * 2)) : 0;
      if (mix > 0) rgb = rgb.map((value, k) => value + (next.rgb[k] - value) * Math.min(0.5, mix));
      else if (back > 0) rgb = rgb.map((value, k) => value + (bands[at - 1].rgb[k] - value) * Math.min(0.5, back));
      table[index] = (Math.round(alpha * 255) << 24 | Math.round(rgb[2]) << 16 | Math.round(rgb[1]) << 8 | Math.round(rgb[0])) >>> 0;
    }
    return table;
  }

  const mercator = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const unmercator = (value) => (Math.atan(Math.exp(value)) - Math.PI / 4) * 360 / Math.PI;

  /** One strip of cells covering a box, copied out of the tiles, so reading a point is one lookup. */
  function mosaic(box, grid, tileAt){
    const { inner, size, apron } = grid;
    const x0 = Math.floor((box.west + 180) * inner) - 1, x1 = Math.ceil((box.east + 180) * inner) + 1;
    const y0 = Math.floor((90 - box.north) * inner) - 1, y1 = Math.ceil((90 - box.south) * inner) + 1;
    const width = x1 - x0 + 1, height = y1 - y0 + 1, cells = new Uint8Array(width * height);
    for (let ty = Math.floor(y0 / inner); ty <= Math.floor(y1 / inner); ty += 1) for (let tx = Math.floor(x0 / inner); tx <= Math.floor(x1 / inner); tx += 1) {
      const tile = tileAt(89 - ty, tx - 180);
      if (!tile) continue;
      const fromX = Math.max(x0, tx * inner), toX = Math.min(x1, tx * inner + inner - 1);
      for (let y = Math.max(y0, ty * inner); y <= Math.min(y1, ty * inner + inner - 1); y += 1) {
        const row = (y - ty * inner + apron) * size + apron - tx * inner;
        cells.set(tile.subarray(row + fromX, row + toX + 1), (y - y0) * width + fromX - x0);
      }
    }
    return { cells, width, height, x0, y0, inner };
  }
  /** Where a value sits among the cell centres: the cell before it and how far past. */
  const sampleX = (field, lng) => (lng + 180) * field.inner - 0.5 - field.x0;
  const sampleY = (field, lat) => (90 - lat) * field.inner - 0.5 - field.y0;

  function paint(canvas, field, box, table){
    const { width, height } = canvas, context = canvas.getContext('2d'), image = context.createImageData(width, height), out = new Uint32Array(image.data.buffer);
    const columns = new Int32Array(width), partX = new Float32Array(width);
    for (let x = 0; x < width; x += 1) { const at = sampleX(field, box.west + (box.east - box.west) * (x + 0.5) / width); columns[x] = Math.floor(at); partX[x] = at - columns[x]; }
    const top = mercator(box.north), bottom = mercator(box.south), cells = field.cells;
    for (let y = 0; y < height; y += 1) {
      const at = sampleY(field, unmercator(top + (bottom - top) * (y + 0.5) / height)), row = Math.floor(at), part = at - row;
      if (row < 0 || row + 1 >= field.height) continue;
      const above = row * field.width, below = above + field.width;
      for (let x = 0; x < width; x += 1) {
        const column = columns[x], a = cells[above + column], b = cells[above + column + 1], c = cells[below + column], d = cells[below + column + 1];
        if (!(a | b | c | d)) continue;
        const fx = partX[x], value = (a + (b - a) * fx) * (1 - part) + (c + (d - c) * fx) * part;
        const color = table[(value * 4) | 0];
        if (color) out[y * width + x] = color;
      }
    }
    context.putImageData(image, 0, 0);
  }

  function stormLayer({ map, orgId, onStorms, onLoading, onPaint, readout = false, marks: withMarks = false, until, from } = {}){
    NS.ensureStyles?.();
    const g = window.google.maps;
    const state = { day: null, minimum: 0, storms: [], coverage: null, answer: null, painted: null, field: null, turn: 0, timer: 0, loading: 0, misses: 0, dead: false, asked: '' };

    class Layer extends g.OverlayView {
      onAdd(){ this.root = document.createElement('div'); this.root.className = 'fmw-layer'; this.getPanes().overlayLayer.appendChild(this.root); settle(0); }
      onRemove(){ this.root?.remove(); this.root = null; tip.remove(); }
      draw(){ place(); }
    }
    /** The size under the pointer: a small tag that follows a mouse over the hail. */
    const tip = document.createElement('div');
    tip.className = 'fmw-at';
    const pointer = readout && window.matchMedia?.('(hover: hover)')?.matches ? [
      map.addListener('mousemove', (event) => {
        const inches = state.day && !state.quiet ? valueAt(event.latLng) : null, band = inches == null ? null : NS.band(inches);
        const at = band && inches >= state.minimum - 0.004 ? overlay.getProjection?.()?.fromLatLngToDivPixel(event.latLng) : null;
        tip.classList.toggle('is-on', !!at);
        if (!at) return;
        if (tip.parentNode !== overlay.getPanes().floatPane) overlay.getPanes().floatPane.appendChild(tip);
        const text = NS.size(inches);
        if (tip.textContent !== text) tip.textContent = text;
        tip.style.setProperty('--c', band.color);
        tip.style.transform = `translate(${Math.round(at.x) + 14}px,${Math.round(at.y) + 14}px)`;
      }),
      map.addListener('mouseout', () => tip.classList.remove('is-on'))
    ] : [];
    const overlay = new Layer();
    overlay.setMap(map);
    const marks = withMarks ? NS.stormMarks?.({ map, orgId }) : null;

    const versionOf = (day) => state.storms.find((storm) => storm.day === day)?.version || '';
    const window_ = () => ({ ...(from ? { from } : {}), ...(until ? { until } : {}) });

    function view(margin = 0){
      const bounds = map.getBounds?.();
      if (!bounds) return null;
      const ne = bounds.getNorthEast(), sw = bounds.getSouthWest(), west = sw.lng(), east = ne.lng() < west ? 180 : ne.lng();
      const dx = (east - west) * margin, dy = (ne.lat() - sw.lat()) * margin;
      return { west: Math.max(-180, west - dx), east: Math.min(180, east + dx), south: Math.max(-84, sw.lat() - dy), north: Math.min(84, ne.lat() + dy) };
    }
    const countTiles = (box) => (Math.ceil(box.north) - Math.floor(box.south)) * (Math.ceil(box.east) - Math.floor(box.west));

    /** Puts the painted picture where the map now has its corners. */
    function place(){
      const projection = overlay.getProjection?.(), painted = state.painted;
      if (!projection || !overlay.root) return;
      const zoom = map.getZoom?.() ?? 12;
      // Strong over a city, faint over a street, where the houses are what is being looked at.
      overlay.root.style.setProperty('--fmw-strength', String(Math.round(Math.max(0.2, Math.min(0.62, 0.62 - (zoom - 11.5) * 0.095)) * 100) / 100));
      for (const node of overlay.root.children) {
        const box = node.__box;
        if (!box) continue;
        const a = projection.fromLatLngToDivPixel(new g.LatLng(box.north, box.west)), b = projection.fromLatLngToDivPixel(new g.LatLng(box.south, box.east));
        node.style.transform = `translate(${a.x}px,${a.y}px) scale(${(b.x - a.x) / node.width},${(b.y - a.y) / node.height})`;
      }
      if (painted && !overlay.root.contains(painted)) state.painted = null;
    }

    function retire(node){
      if (!node) return;
      node.classList.remove('is-on');
      setTimeout(() => node.remove(), NS.kit.reducedMotion() ? 0 : FADE_MS);
    }

    /** `fade`: another storm or size came in. Otherwise the same picture at another zoom takes the old one's place at once. */
    function repaint(fade){
      if (state.dead || !overlay.root) return;
      const previous = state.painted, box = state.field?.box;
      if (!box || !state.day) { state.painted = null; retire(previous); tip.classList.remove('is-on'); onPaint?.(state.day); return; }
      const projection = overlay.getProjection?.();
      if (!projection) return;
      const a = projection.fromLatLngToDivPixel(new g.LatLng(box.north, box.west)), b = projection.fromLatLngToDivPixel(new g.LatLng(box.south, box.east));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.min(1600, Math.round((b.x - a.x) / PIXEL)));
      canvas.height = Math.max(1, Math.min(1600, Math.round((b.y - a.y) / PIXEL)));
      canvas.className = 'fmw-hail';
      canvas.__box = box;
      paint(canvas, state.field, box, palette(NS.hail(), state.minimum));
      overlay.root.appendChild(canvas);
      state.painted = canvas;
      place();
      onPaint?.(state.field.day);
      if (!fade && previous) { canvas.classList.add('is-on', 'is-still'); previous.remove(); return; }
      void canvas.offsetWidth;
      canvas.classList.add('is-on');
      retire(previous);
    }

    function busy(by){
      state.loading += by;
      onLoading?.(state.loading > 0);
    }

    /** The tiles of a box, from what is here already and one request for the rest. */
    async function tilesFor(day, version, box){
      const count = countTiles(box), fine = count <= (day === 'all' ? ALL_FINE_TILES : FINE_TILES), key = (lat, lng) => `${orgId}|${day}|${version}|${from || ''}|${until || ''}|${fine ? 'f' : 'c'}|${lat},${lng}`;
      const missing = { west: 999, south: 999, east: -999, north: -999 };
      for (let lat = Math.floor(box.south); lat < Math.ceil(box.north); lat += 1) for (let lng = Math.floor(box.west); lng < Math.ceil(box.east); lng += 1) {
        if (decoded.has(key(lat, lng))) continue;
        missing.west = Math.min(missing.west, lng); missing.south = Math.min(missing.south, lat); missing.east = Math.max(missing.east, lng + 1); missing.north = Math.max(missing.north, lat + 1);
      }
      if (missing.west < missing.east) {
        // A summary is asked for with a box that is large enough for the server to answer with one.
        const ask = fine ? missing : { west: Math.floor(box.west), south: Math.floor(box.south), east: Math.ceil(box.east), north: Math.ceil(box.north) };
        const answer = await NS.tiles(orgId, { box: ask, day, version: day === 'all' ? '' : version, ...window_() });
        const cells = await Promise.all(answer.tiles.map((tile) => unzip(tile.cells)));
        for (let lat = ask.south; lat < ask.north; lat += 1) for (let lng = ask.west; lng < ask.east; lng += 1) if (!decoded.has(key(lat, lng))) decoded.set(key(lat, lng), null);
        answer.tiles.forEach((tile, index) => decoded.set(key(tile.lat, tile.lng), cells[index]));
        while (decoded.size > 6000) decoded.delete(decoded.keys().next().value);
      }
      return { fine, grid: fine ? FINE : COARSE, tileAt: (lat, lng) => decoded.get(key(lat, lng)) || null };
    }

    /** A read that failed on the way (a release, a lost signal) is tried again a few times, then waits for the map to move. */
    function again(error, read){
      if (state.dead || (error?.status >= 400 && error.status < 500) || state.misses >= 4) return;
      state.misses += 1;
      setTimeout(() => { if (!state.dead) read(); }, 900 * 2 ** state.misses);
    }

    async function draw(fade){
      const turn = ++state.turn, day = state.day;
      if (!day) { state.field = null; repaint(true); return; }
      const box = view(OVERSCAN);
      if (!box || countTiles(box) > MOST_TILES) { state.field = null; repaint(true); return; }
      busy(1);
      try {
        const { fine, grid, tileAt } = await tilesFor(day, versionOf(day), box);
        if (turn !== state.turn || state.dead) return;
        state.field = Object.assign(mosaic(box, grid, tileAt), { box, day, fine });
        state.misses = 0;
        repaint(fade);
      } catch (error) {
        if (turn === state.turn) again(error, () => draw(fade));
      } finally { busy(-1); }
    }

    async function readStorms(){
      const box = view();
      if (!box) return;
      const key = JSON.stringify(box);
      if (key === state.asked) return;
      state.asked = key;
      if (countTiles(box) > MOST_TILES) { state.answer = { storms: [], coverage: state.coverage, tooFar: true }; state.storms = []; onStorms?.(state.answer); return; }
      busy(1);
      try {
        const answer = await NS.storms(orgId, { box, ...window_() });
        if (state.asked !== key || state.dead) return;
        const versions = JSON.stringify(state.storms.map((storm) => [storm.day, storm.version]));
        state.storms = answer.storms;
        state.coverage = answer.coverage;
        state.answer = answer;
        onStorms?.(answer);
        marks?.show(state.day);
        if (state.day && state.day !== 'all' && versions !== '[]' && !versions.includes(JSON.stringify([state.day, versionOf(state.day)])) && versionOf(state.day)) draw(false);
      } catch (error) {
        if (state.asked === key) { state.asked = ''; onStorms?.({ storms: state.storms, coverage: state.coverage, error }); again(error, readStorms); }
      } finally { busy(-1); }
    }

    function settle(wait = SETTLE_MS){
      clearTimeout(state.timer);
      state.timer = setTimeout(async () => {
        if (state.dead) return;
        // The bands and versions come with the storms: the first picture waits for them, later ones do not.
        if (!state.answer) await readStorms(); else readStorms();
        if (state.dead) return;
        if (state.answer) marks?.show(state.day);
        draw(state.field?.day !== state.day);
      }, wait);
    }
    /** The painted value at a point; null where nothing is painted. */
    function valueAt(point){
      const field = state.field;
      if (!field || !point || field.day !== state.day) return null;
      const lat = typeof point.lat === 'function' ? point.lat() : Number(point.lat), lng = typeof point.lng === 'function' ? point.lng() : Number(point.lng);
      const x = sampleX(field, lng), y = sampleY(field, lat), column = Math.floor(x), row = Math.floor(y);
      if (column < 0 || row < 0 || column + 1 >= field.width || row + 1 >= field.height) return null;
      const at = row * field.width + column, fx = x - column, fy = y - row, c = field.cells;
      const step = (c[at] * (1 - fx) + c[at + 1] * fx) * (1 - fy) + (c[at + field.width] * (1 - fx) + c[at + field.width + 1] * fx) * fy;
      return Math.round(step * 2) / 100;
    }
    const listener = map.addListener('idle', () => settle());

    return {
      show(day){ if (day === state.day) return; state.day = day || null; if (state.answer) marks?.show(state.day); if (overlay.root && state.answer) draw(true); else settle(0); },
      shown: () => state.day,
      setMinimum(inches){ const next = Number(inches) || 0; if (next === state.minimum) return; state.minimum = next; repaint(true); },
      storms: () => state.storms,
      /** How far back "all" goes and storms are listed. */
      setFrom(day){ if ((day || '') === (from || '')) return; from = day || ''; state.asked = ''; readStorms(); if (state.day === 'all') draw(true); },
      /** No size under the pointer while something else is being done on the map. */
      setQuiet(on){ state.quiet = !!on; marks?.setQuiet(on); if (on) tip.classList.remove('is-on'); },
      /** The hail at a point, in inches, as the server reads it for a house; null where the picture cannot say. */
      hailAt: (point) => state.field?.fine ? valueAt(point) : null,
      refresh(){ state.asked = ''; NS.forget(); settle(0); },
      destroy(){ state.dead = true; clearTimeout(state.timer); listener?.remove?.(); for (const each of pointer) each?.remove?.(); overlay.setMap(null); marks?.destroy(); }
    };
  }

  NS.stormLayer = stormLayer;
  NS.layerParts = { palette, mosaic, sampleX, sampleY };
})();

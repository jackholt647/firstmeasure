/* libraries/apps/canvassing/storms.js
 * Storms on the canvassing map (docs/architecture/canvassing.md, "Storms"): the Storm button, the hail under the pins, the
 * strip of storms, which doors a storm hit, and a territory from a storm. The hail, the strip and a house's history are the
 * shared weather pieces (libraries/platform-weather); this file only joins them to the doors.
 *
 *   const storms = NS.Storms.create(ctx);   null-safe: with the company's storms off, NS.Storms.available() is false
 *   storms.toggle(); storms.open(day, { fit }); storms.picking(); storms.isHit(door); storms.tagHtml(door); storms.destroy();
 *
 * A door's hail is read from the painted picture, which holds the server's own cells, so running along the strip marks the
 * doors with no request per storm; a view too wide for that asks the server (hailHistory). A door nobody may knock is never
 * marked: hail is a reason to knock.
 */
(function(){
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const REV = '20261231-6';
  const FILES = ['weather', 'storm-layer', 'storm-marks', 'storm-strip', 'house-storms'].map((name) => `/libraries/platform-weather/${name}.js?v=${REV}`);
  const STORE_KEY = 'fm_canvassing_storms_v1';
  const TERRITORY_COLOR = '#db2777';
  const available = () => window.Portal?.appFlags?.has?.('weather', 'storms') === true;
  const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (match, name) => values && values[name] != null ? String(values[name]) : match);
  const L = (key, fallback, values) => (values ? window.PlatformLanguage?.text?.('canvassing', key, fallback, values) : window.PlatformLanguage?.text?.('canvassing', key, fallback)) ?? fill(fallback, values);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let loading = null;
  /** The weather pieces, fetched the first time a storm or a house's history is shown, and never for a company without them. */
  function weather(){
    if (window.FirstMateWeather?.stormStrip && window.FirstMateWeather.houseStorms) return Promise.resolve(window.FirstMateWeather);
    loading ||= Promise.resolve(window.FirstMateEmbeddableApps?.ensureFiles?.(FILES)).then(() => window.FirstMateWeather).catch((error) => { loading = null; throw error; });
    return loading;
  }

  /**
   * ctx: { root, bar, button, orgId, map(), doors() → iterable, onChange() (the doors hit changed), onLayout() (the bar came,
   *        went or changed height), canManage(), openTerritory(territory), route(day | ''), toast(title, body, ok), readStore, writeStore }
   */
  function create(ctx){
    const key = `${STORE_KEY}:${ctx.orgId}`, kept = ctx.readStore(key, null) || {};
    const S = { on: false, day: 'all', minimum: Number(kept.minimum) || 0, layer: null, strip: null, hail: new Map(), pictured: '', outlines: null, sign: '', turn: 0, asking: 0, dead: false, make: null, making: false, gone: 0, quiet: false };
    const keep = () => ctx.writeStore(key, { on: S.on, minimum: S.minimum });
    const W = () => window.FirstMateWeather;
    const smallest = () => W()?.hail?.().show_from_in || 0.75;
    const from = () => Math.max(smallest(), S.minimum);

    /* ---------- The doors ---------- */
    const hailOf = (door) => S.on && door && !door.do_not_knock ? S.hail.get(String(door.id)) || 0 : 0;
    const isHit = (door) => hailOf(door) >= from() - 0.004;
    /** Whether the doors that were not hit step back: a storm or a size is picked. */
    const picking = () => S.on && !!S.pictured && (S.day !== 'all' || S.minimum > smallest());

    /** Reads the hail of doors not read yet (all of them after a new picture). Answers whether anything changed. */
    function readDoors(all){
      if (!S.on || !S.layer || !S.pictured) return false;
      let changed = false;
      const wide = [], ids = new Set();
      for (const door of ctx.doors()) {
        const id = String(door.id);
        ids.add(id);
        if (!all && S.hail.has(id)) continue;
        const inches = S.layer.hailAt({ lat: Number(door.lat), lng: Number(door.lng) });
        if (inches == null) { wide.push(door); continue; }
        if (S.hail.get(id) !== inches) { S.hail.set(id, inches); changed = true; }
      }
      for (const id of S.hail.keys()) if (!ids.has(id)) S.hail.delete(id);
      if (wide.length) askServer(wide);
      return changed;
    }
    /** The view is too wide for the picture to say what fell on one house. */
    async function askServer(doors){
      const turn = ++S.asking, day = S.day;
      try {
        const answers = await W().history(ctx.orgId, doors.map((door) => ({ id: door.id, lat: door.lat, lng: door.lng })), day === 'all' ? {} : { from: day, until: day });
        if (S.dead || turn !== S.asking || day !== S.day || !S.on) return;
        for (const [id, place] of answers) S.hail.set(id, place.worst?.hail_in || 0);
        apply();
      } catch {}
    }
    /** Marks the pins, then tells the app its list may have changed. */
    function apply(){
      const map = ctx.map();
      if (!map) return;
      const marks = new Map();
      if (S.on) for (const door of ctx.doors()) if (isHit(door)) {
        const inches = hailOf(door), band = W().band(inches);
        if (band) marks.set(String(door.id), { text: W().shortSize(inches), color: band.color, ink: W().inkOn(band.color), label: L('storm_pin', '{size} hail', { size: W().size(inches) }) });
      }
      // The doors are read again with every move of the map: nothing is drawn when they are hit as they were.
      const sign = S.on ? `${picking()}|${S.pictured}|${[...marks].map(([id, mark]) => `${id}:${mark.text}`).join()}` : '';
      if (sign === S.sign) return;
      S.sign = sign;
      map.setHail?.(S.on ? marks : null, { stepBack: picking() });
      S.strip?.update({ count: S.pictured ? marks.size : null, countLabel: marks.size === 1 ? L('storm_door_hit', '1 door hit') : L('storm_doors_hit', '{count} doors hit', { count: marks.size }) });
      ctx.onChange();
    }
    /** The app's doors changed (panned, knocked, a list opened). */
    function doorsChanged(){ if (S.on && S.pictured) { readDoors(false); apply(); } }

    function tagHtml(door){
      const inches = hailOf(door), band = inches >= from() - 0.004 ? W()?.band(inches) : null;
      return band ? `<span class="cv-hail" style="--c:${band.color};--ink:${W().inkOn(band.color)}">${esc(W().shortSize(inches))}</span>` : '';
    }
    /** The doors hit, in the bands of the legend, largest first: what the side list shows while a storm is picked. */
    function groups(doors){
      const byBand = new Map();
      for (const door of doors.filter(isHit).sort((a, b) => hailOf(b) - hailOf(a))) {
        const band = W().band(hailOf(door));
        if (!band) continue;
        if (!byBand.has(band.from_in)) byBand.set(band.from_in, { key: `hail:${band.from_in}`, label: band.name, note: L('storm_size_up', '{size}+', { size: W().size(band.from_in) }), color: band.color, doors: [] });
        byBand.get(band.from_in).doors.push(door);
      }
      return [...byBand.values()];
    }

    /* ---------- On and off ---------- */
    function button(){
      if (!ctx.button) return;
      ctx.button.classList.toggle('is-on', S.on);
      ctx.button.setAttribute('aria-pressed', String(S.on));
    }
    async function turn(on, { day } = {}){
      if (S.dead || !available()) return false;
      if (day) S.day = day;
      if (on === S.on) { if (on && day) select(day, { fromHost: true }); return S.on; }
      S.on = on;
      keep();
      button();
      const mine = ++S.turn;
      if (!on) {
        clearTimeout(S.gone);
        S.layer?.show(null);
        S.pictured = '';
        S.hail.clear();
        S.day = 'all';
        clearOutlines();
        ctx.root.classList.remove('is-storms');
        ctx.route('');
        apply();
        ctx.onLayout();
        // The bar slides away with what it showed, then goes.
        S.gone = setTimeout(() => { if (S.on) return; dispose(); ctx.bar.hidden = true; }, window.FirstMateWeather?.kit?.reducedMotion() ? 0 : 420);
        return false;
      }
      try { await weather(); }
      catch { if (mine === S.turn) { S.on = false; keep(); button(); ctx.toast(L('storm_load_failed', 'Storms could not load'), '', false); } return false; }
      if (S.dead || mine !== S.turn || !ctx.map()?.map()) return S.on;
      clearTimeout(S.gone);
      ctx.bar.hidden = false;
      build();
      void ctx.bar.offsetWidth;
      ctx.root.classList.add('is-storms');
      ctx.onLayout();
      return true;
    }
    function build(){
      if (!S.strip) {
        S.strip = W().stormStrip(ctx.bar, { onSelect: (next) => select(next), onMinimum: (inches) => { S.minimum = inches; keep(); S.layer?.setMinimum(inches); apply(); } });
        S.strip.update({ selected: S.day, minimum: S.minimum });
      }
      if (!S.layer) {
        S.layer = W().stormLayer({
          map: ctx.map().map(), orgId: ctx.orgId, readout: true, marks: true,
          onStorms: (answer) => S.strip?.update({ storms: answer.storms, coverage: answer.coverage, tooFar: !!answer.tooFar, error: answer.error || null }),
          onLoading: (busy) => S.strip?.update({ loading: busy }),
          onPaint: (day) => { if (!S.on) return; const fresh = S.pictured !== day; S.pictured = day || ''; if (readDoors(true) || fresh) apply(); }
        });
        S.layer.setMinimum(S.minimum);
      }
      S.layer.show(S.day);
      action();
    }
    function dispose(){ S.layer?.destroy(); S.strip?.destroy(); S.layer = S.strip = null; }

    function select(day, { fromHost = false } = {}){
      const next = day || 'all';
      if (fromHost) S.strip?.update({ selected: next });
      if (next !== S.day || fromHost) { S.day = next; clearOutlines(); S.layer?.show(next); }
      clearTimeout(S.routeTimer);
      S.routeTimer = setTimeout(() => { if (S.on) ctx.route(S.day === 'all' ? '' : S.day); }, 400);
      action();
    }

    /** Shows a storm; `fit` moves the map to the doors it hit, or to the company's other places when it hit no door (a link from an alert or the assistant). */
    async function open(day, { fit = false } = {}){
      const wanted = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : 'all';
      if (S.on && S.day === wanted) return true;
      const ok = await turn(true, { day: wanted });
      if (!ok || !fit || wanted === 'all') return ok;
      const here = () => S.on && S.day === wanted;
      try {
        const doors = (await ctx.allDoors()).filter((door) => !door.do_not_knock);
        const answers = doors.length ? await W().history(ctx.orgId, doors.map((door) => ({ id: door.id, lat: door.lat, lng: door.lng })), { from: wanted, until: wanted }) : new Map();
        const hit = doors.filter((door) => (answers.get(String(door.id))?.worst?.hail_in || 0) >= from());
        if (hit.length) { if (here()) ctx.map().fitPoints(hit, { maxZoom: 16 }); return ok; }
        // No door was hit: the storm was over the company's territories or its past customers' houses, maybe far from here.
        const found = await window.PlatformAPI.publication.read(ctx.orgId, { provider: 'weather', export: 'storms', args: { from: wanted, until: wanted }, target: { scope: 'organization', organizationId: ctx.orgId } });
        const area = found?.status === 'ready' ? found.value?.storms?.find((storm) => storm.day === wanted)?.area : null;
        if (area && here()) ctx.map().fitPoints([{ lat: area.south, lng: area.west }, { lat: area.north, lng: area.east }], { maxZoom: 14 });
      } catch {}
      return ok;
    }

    /* ---------- A territory from a storm ---------- */
    function action(){
      const show = S.on && S.day !== 'all' && ctx.canManage();
      if (show && !S.make) {
        S.make = document.createElement('div');
        S.make.innerHTML = `<button type="button" class="cv-btn cv-btn-primary cv-storm-make" data-fm-tooltip="${esc(L('storm_make_tip', 'Outline where this storm hit and save it as a territory'))}"><i class="fas fa-draw-polygon" aria-hidden="true"></i><span>${esc(L('storm_make', 'Make territory'))}</span></button>`;
        S.make.firstElementChild.addEventListener('click', makeTerritory);
      }
      S.strip?.actions(show ? S.make : null);
    }
    function clearOutlines(){
      for (const shape of S.outlines || []) shape.setMap(null);
      S.outlines = null;
    }
    async function makeTerritory(){
      if (S.making) return;
      const box = ctx.map().bbox(), day = S.day, size = from() > smallest() ? from() : W().hail().damage_from_in;
      S.making = true;
      S.make.firstElementChild.disabled = true;
      try {
        const { outlines } = await W().outline(ctx.orgId, { box: { south: box[0], west: box[1], north: box[2], east: box[3] }, day, minimum: size });
        if (S.dead || !S.on || S.day !== day) return;
        // Where other territories already are is left out, as when an outline is drawn by hand.
        const others = ctx.map().territoryOutlines('turf', '');
        const shapes = outlines.map((outline) => ({ drawn: outline.polygon, points: NS.MapLayer.clipOutline(outline.polygon, others).points || [] })).filter((shape) => shape.points.length >= 3);
        if (!shapes.length) {
          ctx.toast(outlines.length ? L('storm_covered', 'Your territories already cover it') : L('storm_no_outline', 'No {size} hail in view', { size: W().size(size) }), '', !!outlines.length);
          return;
        }
        const name = L('storm_territory_name', '{date} hail, {size}+', { date: W().dayLabel(day), size: W().size(size) });
        const choose = (index, typed = {}) => {
          clearOutlines();
          const shape = shapes[index];
          ctx.openTerritory({ kind: 'turf', color: TERRITORY_COLOR, assignee_refs: [], name, ...typed, polygon: shape.points.map((p) => [Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6))]), drawn: shape.drawn, drawnKind: 'turf', allowOverlap: false, fromStorm: true });
          // The storm's other patches wait beside it: a tap takes that one instead.
          S.outlines = shapes.map((other, at) => {
            if (at === index) return null;
            const polygon = new window.google.maps.Polygon({ map: ctx.map().map(), paths: other.points, strokeColor: TERRITORY_COLOR, strokeOpacity: 0.7, strokeWeight: 1.5, fillColor: TERRITORY_COLOR, fillOpacity: 0.06, zIndex: 5 });
            polygon.addListener('click', () => choose(at, ctx.typedTerritory?.() || {}));
            return polygon;
          }).filter(Boolean);
          ctx.map().fitPoints(shape.points, { maxZoom: 16 });
        };
        choose(0);
      } catch (error) { ctx.toast(L('storm_outline_failed', 'The storm could not be outlined'), error.message, false); }
      finally { S.making = false; if (S.make) S.make.firstElementChild.disabled = false; }
    }

    ctx.button?.addEventListener('click', () => turn(!S.on));
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => ctx.onLayout()) : null;
    watch?.observe(ctx.bar);

    return {
      toggle: () => turn(!S.on), open, isOn: () => S.on, day: () => S.day, picking, isHit, tagHtml, groups, doorsChanged, clearOutlines,
      /** Opens as the person left it. */
      restore: () => { if (kept.on) turn(true); },
      setQuiet: (on) => S.layer?.setQuiet(on),
      height: () => S.on ? ctx.bar.offsetHeight : 0,
      destroy(){ S.dead = true; clearTimeout(S.gone); clearTimeout(S.routeTimer); watch?.disconnect(); clearOutlines(); dispose(); }
    };
  }

  /**
   * What fell on the open door, for its sheet: one line that opens (house-storms.js). It takes no room until there is
   * something to say, and none at a home that asked not to be knocked.
   */
  function house(host, { orgId, onPick }){
    let view = null, door = null, dead = false;
    async function update(next){
      door = next;
      const point = door && !door.do_not_knock && Number.isFinite(Number(door.lat)) && Number.isFinite(Number(door.lng)) ? { lat: Number(door.lat), lng: Number(door.lng) } : null;
      if (!point) { view?.destroy(); view = null; return; }
      try { await weather(); } catch { return; }
      if (dead || door !== next || !host.isConnected) return;
      if (view) view.update({ point }); else view = window.FirstMateWeather.houseStorms(host, { orgId, point, onPick, quiet: true });
    }
    return { update, destroy(){ dead = true; view?.destroy(); view = null; } };
  }

  NS.Storms = { create, house, available, weather };
})();

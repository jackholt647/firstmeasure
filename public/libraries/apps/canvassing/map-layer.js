/* libraries/apps/canvassing/map-layer.js
 * The Canvassing map: Google Maps (the Maps JavaScript API the portal already loads), doors as pins on one
 * OverlayView layer with clustering when zoomed out, territories as outlined polygons, the person's location dot, the
 * draft pin of a door being placed (draggable) and the outline being drawn. Pins, clusters, hover tips, the animations
 * (pins drop in, shrink into clusters, pop when their outcome changes) and the smooth camera are the My Projects map's
 * (projects/map-view.js, GP-640 "parity with my projects"). It holds no data of its own: the app hands it doors and
 * territories and it patches what changed (docs/architecture/incremental-refresh.md). It brings its own stylesheet
 * (#canvassing-map-layer-css) for everything it draws.
 */
(function(){
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};

  const DEFAULT_CENTER = { lat: 39.5, lng: -98.35 };
  const CLUSTER_MAX_ZOOM = 16;   // at 17 and closer every door is its own pin
  const CLUSTER_CELL_PX = 52;
  const FALLBACK_COLOR = '#2563eb';
  const NOT_KNOCKED_COLOR = '#94a3b8';
  const NO_KNOCK_COLOR = '#991b1b';
  const ADOPT_MS = 3000;
  const ADOPT_METRES = 25;
  const MAP_STYLES = [
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit', stylers: [{ visibility: 'off' }] },
    { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
    { featureType: 'landscape', stylers: [{ saturation: -60 }, { lightness: 12 }] },
    { featureType: 'road', stylers: [{ saturation: -80 }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ lightness: 28 }] },
    { featureType: 'water', stylers: [{ saturation: -35 }, { lightness: 8 }] },
    { featureType: 'administrative', elementType: 'labels.text.fill', stylers: [{ color: '#5b6573' }] }
  ];

  const OVERSHOOT = 'cubic-bezier(.2,.9,.3,1.3)';
  const STYLES = `
    .cv-layer{position:absolute;left:0;top:0;width:0;height:0}
    .cv-pin,.cv-draft{position:absolute;left:0;top:0;width:28px;height:36px;margin:-36px 0 0 -14px;padding:0;border:0;background:transparent;cursor:pointer;touch-action:manipulation;z-index:1;outline:none;-webkit-tap-highlight-color:transparent}
    .cv-pin-body{position:absolute;inset:0;display:block;transform-origin:50% 100%;transition:transform .22s ${OVERSHOOT},opacity .22s ease,filter .2s ease}
    .cv-pin-body::before{content:"";position:absolute;left:2px;top:2px;width:24px;height:24px;box-sizing:border-box;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:var(--pin-color,${NOT_KNOCKED_COLOR});border:2.5px solid #fff;box-shadow:0 3px 8px rgba(15,23,42,.32);transition:background .25s ease}
    .cv-pin-body>i{position:absolute;left:2px;top:2px;width:24px;height:24px;line-height:24px;text-align:center;color:#fff;font-size:11px}
    .cv-pin-pulse{position:absolute;left:0;top:28px;width:28px;height:16px;border-radius:50%;background:var(--pin-color,${NOT_KNOCKED_COLOR});opacity:0;transform:scale(.4);pointer-events:none}
    .cv-pin.is-lead .cv-pin-body::after{content:"";position:absolute;top:-1px;right:-1px;width:10px;height:10px;border-radius:50%;background:#f59e0b;box-shadow:0 0 0 2px #fff}
    @media (hover:hover){.cv-pin:hover .cv-pin-body{transform:scale(1.15);filter:drop-shadow(0 6px 10px rgba(15,23,42,.22))}}
    .cv-pin.is-hot{z-index:4}
    .cv-pin.is-hot .cv-pin-body{transform:scale(1.18);filter:drop-shadow(0 6px 10px rgba(15,23,42,.22))}
    .cv-pin.is-selected{z-index:5}
    .cv-pin.is-selected .cv-pin-body{transform:scale(1.3)}
    .cv-pin.is-selected .cv-pin-pulse,.cv-pin.is-hot .cv-pin-pulse{animation:cv-pulse 1.6s ease-out infinite}
    .cv-pin:focus-visible .cv-pin-body::before{box-shadow:0 0 0 4px color-mix(in srgb,var(--pin-color,${NOT_KNOCKED_COLOR}) 35%,transparent),0 3px 8px rgba(15,23,42,.32)}
    .cv-pin.is-entering .cv-pin-body{opacity:0;transform:translateY(-14px) scale(.5)}
    .cv-pin.is-leaving,.cv-pin.is-clustered{pointer-events:none}
    .cv-pin.is-leaving .cv-pin-body,.cv-pin.is-clustered .cv-pin-body{opacity:0;transform:scale(.35)}
    .cv-pin.is-clustered .cv-pin-pulse,.cv-pin.is-leaving .cv-pin-pulse{animation:none}
    .cv-pin.is-pop .cv-pin-body{animation:cv-pin-pop .42s ${OVERSHOOT}}
    /* Door-knocking list mode: the list's doors carry their place in the walking order, a tick once knocked; others fade */
    .cv-pin-n{position:absolute;top:-8px;left:-8px;min-width:18px;height:18px;box-sizing:border-box;padding:0 4px;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;font-weight:800;line-height:18px;text-align:center;box-shadow:0 0 0 2px #fff;pointer-events:none}
    .cv-pin.is-list-pending{z-index:2}
    .cv-pin.is-list-pending .cv-pin-body::before{box-shadow:0 0 0 2px var(--primary,#d93025),0 3px 8px rgba(15,23,42,.35)}
    .cv-pin.is-list-knocked .cv-pin-n{background:#16a34a;color:#fff}
    .cv-pin.is-list-skipped{opacity:.6}
    .cv-pin.is-list-skipped .cv-pin-n{background:#667085;color:#fff}
    .cv-app.in-list .cv-pin:not(.is-listed):not(.is-selected){opacity:.4}
    /* A storm is shown (storms.js): the size at the pin's foot; with one picked, the doors it missed step back. */
    .cv-pin-hail{position:absolute;left:50%;bottom:-9px;min-width:20px;height:15px;box-sizing:border-box;padding:0 4px;border-radius:8px;background:var(--c);color:var(--ink);font-size:9.5px;font-weight:800;line-height:15px;text-align:center;white-space:nowrap;box-shadow:0 0 0 1.5px #fff,0 2px 5px rgba(15,23,42,.3);transform:translateX(-50%);pointer-events:none;animation:cv-hail-in .26s ${OVERSHOOT} both}
    @keyframes cv-hail-in{from{opacity:0;transform:translate(-50%,-5px) scale(.6)}to{opacity:1;transform:translateX(-50%)}}
    .cv-pin,.cv-cluster{transition:opacity .26s ease}
    .cv-layer.is-storm-pick .cv-pin.is-hailed{z-index:2}
    .cv-layer.is-storm-pick .cv-pin:not(.is-hailed):not(.is-selected):not(.is-hot),.cv-layer.is-storm-pick .cv-cluster:not(.is-hailed){opacity:.38}
    /* The hover tip (mouse only): the address and what happened there */
    .cv-pin-tip{position:absolute;left:14px;bottom:44px;max-width:260px;box-sizing:border-box;padding:6px 10px 7px;border-radius:9px;background:var(--fm-elevated,#fff);box-shadow:0 8px 22px rgba(15,23,42,.2),0 0 0 1px rgba(15,23,42,.06);transform:translateX(-50%);pointer-events:none;white-space:nowrap;text-align:left;animation:cv-tip-in .14s ease both}
    .cv-pin-tip::after{content:"";position:absolute;left:50%;bottom:-4px;width:8px;height:8px;margin-left:-4px;background:var(--fm-elevated,#fff);transform:rotate(45deg)}
    .cv-pin-tip-title{display:block;color:var(--fm-text,#18222d);font-size:12px;font-weight:800;line-height:1.25;overflow:hidden;text-overflow:ellipsis}
    .cv-pin-tip-sub{display:flex;align-items:center;gap:6px;margin-top:2px;color:var(--fm-text-3,#768293);font-size:11px;font-weight:700;line-height:1.25}
    .cv-pin-tip-dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--pin-color,${NOT_KNOCKED_COLOR})}
    .cv-pin-tip-lead{padding:0 6px;border-radius:999px;background:#fef3c7;color:#92400e}
    .cv-pin.is-selected .cv-pin-tip,.cv-pin.is-clustered .cv-pin-tip,.cv-pin.is-leaving .cv-pin-tip{display:none}

    .cv-cluster{position:absolute;left:0;top:0;width:var(--size,36px);height:var(--size,36px);margin:calc(var(--size,36px) / -2) 0 0 calc(var(--size,36px) / -2);padding:0;border:0;background:transparent;cursor:pointer;touch-action:manipulation;z-index:2;outline:none;-webkit-tap-highlight-color:transparent}
    .cv-cluster-ring{display:block;width:100%;height:100%;box-sizing:border-box;padding:3px;border-radius:50%;background:var(--ring,${FALLBACK_COLOR});box-shadow:0 4px 14px rgba(15,23,42,.28);transition:transform .24s ${OVERSHOOT},opacity .2s ease}
    .cv-cluster-n{display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;background:#fff;color:#17212b;font-weight:900;font-size:12px;letter-spacing:-.2px}
    @media (hover:hover){.cv-cluster:hover .cv-cluster-ring{transform:scale(1.12)}}
    .cv-cluster.is-hot .cv-cluster-ring{transform:scale(1.12)}
    .cv-cluster:focus-visible .cv-cluster-ring{box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.28),0 4px 14px rgba(15,23,42,.28)}
    .cv-cluster.is-entering .cv-cluster-ring,.cv-cluster.is-leaving .cv-cluster-ring{opacity:0;transform:scale(.4)}
    .cv-cluster.is-leaving{pointer-events:none}

    .cv-me{position:absolute;left:0;top:0;pointer-events:none;z-index:3}
    .cv-me-halo{position:absolute;width:var(--halo,24px);height:var(--halo,24px);margin:calc(var(--halo,24px) / -2) 0 0 calc(var(--halo,24px) / -2);border-radius:50%;background:rgba(37,99,235,.16);border:1px solid rgba(37,99,235,.35);transition:width .3s ease,height .3s ease,margin .3s ease}
    .cv-me-dot{position:absolute;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;background:#2563eb;box-shadow:0 0 0 3px #fff,0 1px 4px rgba(15,23,42,.4)}
    .cv-me-dot::after{content:"";position:absolute;inset:0;border-radius:50%;background:#2563eb;animation:cv-me-ping 2.2s ease-out infinite}

    /* The draft pin of a door being placed: drops in, can be dragged, settles where it is let go */
    .cv-draft{z-index:6;touch-action:none;cursor:grab}
    .cv-draft.is-dragging{cursor:grabbing}
    .cv-draft .cv-pin-body{--pin-color:var(--primary,#d93025)}
    .cv-draft .cv-pin-body>i{font-size:12px}
    .cv-draft .cv-pin-body{scale:1.4}
    /* A tag over the dropped pin says what it is and that it moves. */
    .cv-draft-tag{position:absolute;left:14px;bottom:52px;transform:translateX(-50%);padding:5px 10px;border-radius:999px;background:var(--fm-text,#101828);color:#fff;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 6px 16px rgba(15,23,42,.25);pointer-events:none;animation:cv-tag-in .3s .35s ease both}
    .cv-draft-tag::after{content:"";position:absolute;left:50%;bottom:-4px;width:8px;height:8px;margin-left:-4px;background:inherit;transform:rotate(45deg)}
    .cv-draft.is-dragging .cv-draft-tag,.cv-draft.is-leaving .cv-draft-tag{opacity:0;transition:opacity .12s ease}
    @keyframes cv-tag-in{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translateX(-50%)}}
    .cv-draft .cv-pin-pulse{background:var(--primary,#d93025);animation:cv-pulse 1.6s ease-out infinite}
    .cv-draft.is-dropping .cv-pin-body{animation:cv-drop .5s ${OVERSHOOT} both}
    .cv-draft.is-settling .cv-pin-body{animation:cv-settle .36s ease-out both}
    .cv-draft.is-dragging .cv-pin-body{transform:translateY(-10px) scale(1.08);filter:drop-shadow(0 12px 12px rgba(15,23,42,.3));transition:transform .14s ease,filter .14s ease}
    .cv-draft.is-dragging .cv-pin-pulse{animation:none}
    .cv-draft-shadow{position:absolute;left:8px;top:32px;width:12px;height:6px;border-radius:50%;background:rgba(15,23,42,.35);opacity:0;transform:scale(.5);transition:opacity .14s ease,transform .14s ease;pointer-events:none}
    .cv-draft.is-dragging .cv-draft-shadow{opacity:1;transform:none}
    .cv-draft.is-leaving{pointer-events:none}
    .cv-draft.is-leaving .cv-pin-body{opacity:0;transform:scale(.35)}

    /* The outline being drawn or edited: corners drag, edge handles pull out new corners (GP-640). */
    .cv-outline{position:absolute;left:0;top:0;width:0;height:0;z-index:8}
    .cv-vertex,.cv-midpoint{position:absolute;left:0;top:0;box-sizing:border-box;border-radius:50%;touch-action:none;cursor:grab;transition:scale .14s ease,box-shadow .14s ease,background .14s ease}
    .cv-vertex::before,.cv-midpoint::before{content:"";position:absolute;inset:-9px;border-radius:50%}
    .cv-vertex{width:16px;height:16px;margin:-8px 0 0 -8px;background:#fff;border:2.5px solid #111827;box-shadow:0 2px 6px rgba(15,23,42,.3)}
    .cv-vertex:hover{scale:1.35;box-shadow:0 0 0 6px rgba(17,24,39,.14),0 2px 6px rgba(15,23,42,.3)}
    .cv-vertex.is-dragging{scale:1.45;cursor:grabbing;background:#111827;box-shadow:0 0 0 8px rgba(17,24,39,.16),0 6px 14px rgba(15,23,42,.35)}
    .cv-vertex.is-new{animation:cv-vertex-in .26s ${OVERSHOOT} both}
    .cv-vertex-fixed{position:absolute;left:0;top:0;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:2px;background:#fff;border:2px solid #64748b;box-sizing:border-box;rotate:45deg;pointer-events:auto;cursor:not-allowed}
    .cv-vertex.is-closer{background:var(--primary,#d93025);border-color:#fff;cursor:pointer;animation:cv-closer 1.4s ease-out infinite}
    .cv-vertex.is-closer:hover{scale:1.5}
    .cv-midpoint{width:12px;height:12px;margin:-6px 0 0 -6px;background:rgba(255,255,255,.75);border:2px solid rgba(17,24,39,.55);opacity:.85}
    .cv-midpoint:hover{scale:1.4;opacity:1;background:#fff;border-color:#111827}
    .is-dragging-corner .cv-midpoint{opacity:0;pointer-events:none}
    .is-drawing-map .cv-pin,.is-drawing-map .cv-cluster{opacity:.35;pointer-events:none;transition:opacity .2s ease}
    @keyframes cv-vertex-in{from{scale:0}to{scale:1}}
    @keyframes cv-closer{0%{box-shadow:0 0 0 0 rgba(var(--primary-rgb,217,48,37),.55)}100%{box-shadow:0 0 0 12px rgba(var(--primary-rgb,217,48,37),0)}}
    @keyframes cv-pulse{0%{opacity:.5;transform:scale(.4)}100%{opacity:0;transform:scale(2.6)}}
    @keyframes cv-pin-pop{0%{transform:scale(1.3)}100%{transform:none}}
    @keyframes cv-tip-in{from{opacity:0;transform:translate(-50%,4px)}to{opacity:1;transform:translateX(-50%)}}
    @keyframes cv-drop{0%{opacity:0;transform:translateY(-42px) scale(.6)}55%{opacity:1;transform:translateY(2px) scale(1.06,.92)}78%{transform:translateY(-4px) scale(.98,1.03)}100%{transform:none}}
    @keyframes cv-settle{0%{transform:translateY(-10px) scale(1.08)}60%{transform:translateY(1px) scale(1.05,.93)}100%{transform:none}}
    @keyframes cv-me-ping{0%{opacity:.45;transform:scale(1)}100%{opacity:0;transform:scale(2.8)}}
    @media (prefers-reduced-motion: reduce){
      .cv-layer *,.cv-layer *::before,.cv-layer *::after{animation:none!important;transition:none!important}
    }
  `;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeColor = (value) => /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : FALLBACK_COLOR;
  const safeIcon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(String(value || '')) ? String(value) : 'fa-circle';
  const reducedMotion = () => { try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch { return false; } };
  const canHover = () => { try { return !!window.matchMedia?.('(hover: hover)')?.matches; } catch { return false; } };
  const t = (key, fallback, values) => {
    const text = globalThis.PlatformLanguage?.text?.('canvassing', key, fallback, values) ?? fallback;
    return values ? String(text).replace(/\{(\w+)\}/g, (m, name) => values[name] != null ? String(values[name]) : m) : text;
  };
  function metresBetween(a, b){
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /**
   * clipOutline(points, others) — the outline less the area other outlines cover (polygonClipping, the vendored
   * polygon-clipping bundle). Points are { lat, lng }; others are lists of them. Answers { points, cut, pieces,
   * fixed } where `fixed` marks the corners the cut made (on another outline's edge). A piece cut off is dropped (the
   * largest is kept: a territory is one outline); an outline inside this one is joined in by a zero-width cut so it
   * stays left out. Without the library, or with nothing overlapping, the points come back as they are.
   */
  function clipOutline(points, others){
    const list = (points || []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng));
    const same = { points: list, cut: false, pieces: 1, fixed: list.map(() => false) };
    const pc = window.polygonClipping;
    if (!pc?.difference || list.length < 3 || !(others || []).length) return same;
    const ring = (pts) => { const r = pts.map((p) => [Number(p.lng), Number(p.lat)]); r.push(r[0].slice()); return r; };
    const box = (pts) => pts.reduce((b, p) => [Math.min(b[0], p.lng), Math.min(b[1], p.lat), Math.max(b[2], p.lng), Math.max(b[3], p.lat)], [Infinity, Infinity, -Infinity, -Infinity]);
    const mine = box(list);
    const near = others.filter((o) => o && o.length >= 3).filter((o) => { const b = box(o); return b[0] <= mine[2] && b[2] >= mine[0] && b[1] <= mine[3] && b[3] >= mine[1]; });
    if (!near.length) return same;
    let result;
    try { result = pc.difference([ring(list)], ...near.map((o) => [ring(o)])); } catch { return same; }
    if (!result?.length) return { points: [], cut: true, pieces: 0, fixed: [] };
    const area = (r) => Math.abs(r.reduce((sum, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return sum + x1 * y2 - x2 * y1; }, 0) / 2);
    const open = (r) => r.slice(0, -1);
    const best = result.map((polygon) => polygon.map(open)).sort((a, b) => area(b[0]) - area(a[0]))[0];
    let outer = best[0];
    // Each hole joined to the outer ring by a zero-width cut at its nearest corners.
    for (const hole of best.slice(1)) {
      let bi = 0, bj = 0, bd = Infinity;
      outer.forEach(([x1, y1], i) => hole.forEach(([x2, y2], j) => { const d = (x1 - x2) ** 2 + (y1 - y2) ** 2; if (d < bd) { bd = d; bi = i; bj = j; } }));
      const loop = [...hole.slice(bj), ...hole.slice(0, bj), hole[bj]];
      outer = [...outer.slice(0, bi + 1), ...loop, outer[bi], ...outer.slice(bi + 1)];
    }
    const drawn = new Set(list.map((p) => `${p.lng.toFixed(9)},${p.lat.toFixed(9)}`));
    const out = outer.map(([lng, lat]) => ({ lat, lng }));
    const changed = result.length > 1 || out.length !== list.length || out.some((p) => !drawn.has(`${p.lng.toFixed(9)},${p.lat.toFixed(9)}`));
    if (!changed) return same;
    return { points: out, cut: true, pieces: result.length, fixed: out.map((p) => !drawn.has(`${p.lng.toFixed(9)},${p.lat.toFixed(9)}`)) };
  }

  function ensureStyles(){
    if (document.getElementById('canvassing-map-layer-css')) return;
    const style = document.createElement('style');
    style.id = 'canvassing-map-layer-css';
    style.textContent = STYLES;
    document.head.appendChild(style);
  }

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

  // Van Wijk and Nuij's smooth zoom-and-pan path (as in projects/map-view.js): centre and view width move together,
  // and the view widens part of the way only when the target is far from what is on screen.
  const RHO = Math.SQRT2;
  function zoomPath(from, to){
    const [ux0, uy0, w0] = from, [ux1, uy1, w1] = to;
    const dx = ux1 - ux0, dy = uy1 - uy0, d2 = dx * dx + dy * dy;
    if (Math.sqrt(d2) < Math.min(w0, w1) * 0.75) {
      const S = Math.max(Math.sqrt(d2) / Math.min(w0, w1), Math.abs(Math.log(w1 / w0)) / RHO);
      return { S, at: (k) => [ux0 + k * dx, uy0 + k * dy, w0 * Math.pow(w1 / w0, k)] };
    }
    const d1 = Math.sqrt(d2), rho2 = RHO * RHO, rho4 = rho2 * rho2;
    const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
    const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
    const S = (r1 - r0) / RHO;
    const coshr0 = Math.cosh(r0), sinhr0 = Math.sinh(r0);
    return {
      S,
      at: (k) => {
        const s = k * S;
        const u = w0 / (rho2 * d1) * (coshr0 * Math.tanh(RHO * s + r0) - sinhr0);
        return [ux0 + u * dx, uy0 + u * dy, w0 * coshr0 / Math.cosh(RHO * s + r0)];
      }
    };
  }
  const easeInOut = (k) => (1 - Math.cos(Math.PI * k)) / 2;

  /**
   * create(host, hooks) → controller.
   * hooks: onIdle(bbox), onTapMap(point), onTapDoor(id), onTapTerritory(id, point), onHoverDoor(id | ''), onDraftMove(point).
   */
  function create(host, hooks = {}){
    ensureStyles();
    const state = {
      map: null, layer: null, markers: new Map(), clusters: new Map(), outcomes: new Map(),
      territories: new Map(), hiddenTerritories: new Set(), selectedId: '', hotId: '', location: null, locationEl: null, drawing: null, listMarks: new Map(), hail: null, stepBack: false,
      mapType: 'roadmap', destroyed: false, listeners: [], insets: { top: 0, right: 0, bottom: 0, left: 0 },
      flightToken: 0, cameraAnimating: false, tipEl: null, tipId: '', draft: null, adopt: null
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
            if (event.target.closest?.('.cv-draft')) { event.stopPropagation(); return; }
            const cluster = event.target.closest?.('[data-cv-cluster]');
            if (cluster) { event.stopPropagation(); zoomToCluster(cluster.dataset.cvCluster); return; }
            const pin = event.target.closest?.('[data-door-id]');
            if (pin) { event.stopPropagation(); hooks.onTapDoor?.(pin.dataset.doorId); }
          }, true);
          this.div.addEventListener('mouseover', (event) => {
            const pin = event.target.closest?.('.cv-pin[data-door-id]');
            const id = pin ? pin.dataset.doorId : '';
            if (id === state.tipId) return;
            if (id) showTip(id); else hideTip();
            setHot(id);
            hooks.onHoverDoor?.(id);
          });
          this.div.addEventListener('mouseleave', () => {
            if (!state.tipId && !state.hotId) return;
            hideTip(); setHot(''); hooks.onHoverDoor?.('');
          });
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
        zoomControlOptions: { position: g.ControlPosition?.RIGHT_BOTTOM },
        // The camera tween moves zoom continuously; whole-level zoom would step.
        isFractionalZoomEnabled: true
      });
      const Layer = LayerClass();
      state.layer = new Layer();
      state.layer.setMap(state.map);
      state.listeners.push(state.map.addListener('idle', () => hooks.onIdle?.(bbox())));
      state.listeners.push(state.map.addListener('dragstart', () => { cancelCamera(); hideTip(); }));
      state.listeners.push(state.map.addListener('zoom_changed', () => hideTip()));
      state.listeners.push(state.map.addListener('click', (event) => {
        const point = { lat: event.latLng.lat(), lng: event.latLng.lng() };
        if (state.drawing) { addDrawPoint(point); return; }
        hooks.onTapMap?.(point);
      }));
      if (state.location) setLocation(state.location);
      if (state.draft && !state.draft.el) setDraft(state.draft.point);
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
      if (state.tipId) showTip(state.tipId);
    }
    function colorOf(door){
      const outcome = outcomeOf(door);
      return door.do_not_knock ? NO_KNOCK_COLOR : outcome ? safeColor(outcome.color) : NOT_KNOCKED_COLOR;
    }

    function paintMarker(entry, force){
      const door = entry.door;
      const outcome = outcomeOf(door);
      const mark = state.listMarks.get(String(door.id)) || null;
      const hail = state.hail?.get(String(door.id)) || null;
      const color = colorOf(door);
      const look = `${door.outcome_id || ''}|${door.do_not_knock ? 1 : 0}|${color}|${outcome?.icon || ''}|${door.project_id ? 1 : 0}|${mark ? `${mark.state}:${mark.n}` : ''}|${hail ? `${hail.text}:${hail.color}` : ''}`;
      if (!force && entry.look === look) return;
      // A door whose outcome changed (a knock here or by someone else) pops, so the change is seen.
      if (entry.color && entry.color !== color && !entry.el.classList.contains('is-entering') && !reducedMotion()) {
        entry.el.classList.remove('is-pop');
        void entry.el.offsetWidth;
        entry.el.classList.add('is-pop');
        clearTimeout(entry.popTimer);
        entry.popTimer = setTimeout(() => entry.el.classList.remove('is-pop'), 460);
      }
      entry.look = look;
      entry.color = color;
      entry.el.style.setProperty('--pin-color', color);
      const icon = door.do_not_knock ? 'fa-ban' : outcome ? safeIcon(outcome.icon) : 'fa-house';
      const iconClass = `fas ${icon}`;
      const i = entry.el.querySelector('i');
      if (i.className !== iconClass) i.className = iconClass;
      entry.el.classList.toggle('is-lead', !!door.project_id);
      // A door on the open door-knocking list: its place in the walking order, a tick once knocked, grey when skipped.
      entry.el.classList.toggle('is-listed', !!mark);
      for (const name of ['pending', 'knocked', 'skipped']) entry.el.classList.toggle(`is-list-${name}`, mark?.state === name);
      const body = entry.el.querySelector('.cv-pin-body');
      let badge = body.querySelector('.cv-pin-n');
      const badgeText = mark ? (mark.state === 'knocked' ? '✓' : String(mark.n || '')) : '';
      if (badgeText && !badge) { badge = document.createElement('b'); badge.className = 'cv-pin-n'; badge.setAttribute('aria-hidden', 'true'); body.appendChild(badge); }
      if (badge && !badgeText) badge.remove();
      else if (badge && badge.textContent !== badgeText) badge.textContent = badgeText;
      // A storm is shown: the size that fell here, in the storm's colour, at the pin's foot.
      let size = body.querySelector('.cv-pin-hail');
      if (hail && !size) { size = document.createElement('b'); size.className = 'cv-pin-hail'; size.setAttribute('aria-hidden', 'true'); body.appendChild(size); }
      if (size && !hail) size.remove();
      else if (hail) { if (size.textContent !== hail.text) size.textContent = hail.text; size.style.setProperty('--c', hail.color); size.style.setProperty('--ink', hail.ink); }
      entry.el.classList.toggle('is-hailed', !!hail);
      const label = [door.address, outcome?.label || t('map_not_knocked', 'Not knocked'), door.project_id ? t('map_lead', 'Lead') : '', mark?.label, hail?.label].filter(Boolean).join(', ');
      if (entry.el.getAttribute('aria-label') !== label) entry.el.setAttribute('aria-label', label);
    }

    /**
     * Marks the doors of the open door-knocking list: Map(door id → { state: pending|knocked|skipped, n, label }), or
     * null to clear. Only pins whose mark changed are touched.
     */
    function setListMarks(marks){
      state.listMarks = marks instanceof Map ? marks : new Map();
      for (const entry of state.markers.values()) paintMarker(entry);
    }

    /**
     * The doors a storm hit: Map(door id → { text, color, ink, label }), or null with no storm shown. `stepBack` fades the
     * doors that are not in it.
     */
    function setHail(marks, { stepBack = false } = {}){
      state.hail = marks instanceof Map && marks.size ? marks : null;
      state.stepBack = !!stepBack;
      state.layer?.div?.classList.toggle('is-storm-pick', state.stepBack);
      for (const entry of state.markers.values()) paintMarker(entry);
      for (const cluster of state.clusters.values()) hailCluster(cluster);
    }
    /** A cluster steps back when the storm hit none of its doors. */
    function hailCluster(cluster){ cluster.el.classList.toggle('is-hailed', !!state.hail && cluster.ids.some((id) => state.hail.has(id))); }

    function adoptsDraft(door){
      const adopt = state.adopt;
      if (!adopt) return false;
      if (Date.now() > adopt.until) { state.adopt = null; return false; }
      if (metresBetween(adopt.point, { lat: Number(door.lat), lng: Number(door.lng) }) > ADOPT_METRES) return false;
      state.adopt = null;
      return true;
    }

    /** Add or patch doors (by id + revision). Doors not given are left alone. */
    function upsertDoors(doors){
      if (!state.layer?.div) return;
      let changed = false;
      let entering = 0;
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
          el.innerHTML = '<span class="cv-pin-pulse" aria-hidden="true"></span><span class="cv-pin-body"><i class="fas fa-house" aria-hidden="true"></i></span>';
          entry = { el, door, look: '', color: '', x: null, y: null, clustered: false };
          state.markers.set(id, entry);
          // A new pin drops in, a few at a time; the door a draft pin just became appears where the draft was.
          if (!adoptsDraft(door) && !reducedMotion()) {
            el.classList.add('is-entering');
            const delay = Math.min(320, entering * 8);
            entering += 1;
            setTimeout(() => requestAnimationFrame(() => el.classList.remove('is-entering')), delay);
          }
          state.layer.div.appendChild(el);
        }
        const moved = entry.door.lat !== door.lat || entry.door.lng !== door.lng;
        entry.door = door;
        if (moved) entry.x = entry.y = null;
        entry.el.classList.toggle('is-selected', id === state.selectedId);
        entry.el.classList.toggle('is-hot', id === state.hotId);
        paintMarker(entry);
        if (state.tipId === id) showTip(id);
        changed = true;
      }
      if (changed) layout();
    }

    function leaveLater(el, ms = 260){
      if (reducedMotion()) { el.remove(); return; }
      el.classList.add('is-leaving');
      setTimeout(() => { if (el.classList.contains('is-leaving')) el.remove(); }, ms);
    }

    function removeDoor(id){
      const key = String(id);
      const entry = state.markers.get(key);
      if (!entry) return false;
      state.markers.delete(key);
      clearTimeout(entry.popTimer);
      if (state.tipId === key) hideTip();
      if (state.hotId === key) state.hotId = '';
      // The leaving pin is no longer the door's: nothing finds it by id or list state while it fades.
      entry.el.removeAttribute('data-door-id');
      entry.el.classList.remove('is-listed', 'is-list-pending', 'is-list-knocked', 'is-list-skipped', 'is-selected', 'is-hot');
      leaveLater(entry.el);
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
      const next = String(id || '');
      const previous = state.selectedId;
      state.selectedId = next;
      for (const target of [previous, next]) if (target) state.markers.get(target)?.el.classList.toggle('is-selected', target === next);
      if (next && state.tipId === next) hideTip();
      syncClusterHot();
    }

    /** Highlights a door's pin (or the cluster it is in), e.g. while its row in the app's list is hovered. */
    function setHot(id){
      const next = String(id || '');
      if (state.hotId === next) return;
      const previous = state.hotId;
      state.hotId = next;
      for (const target of [previous, next]) if (target) state.markers.get(target)?.el.classList.toggle('is-hot', target === next);
      syncClusterHot();
    }
    function syncClusterHot(){
      for (const cluster of state.clusters.values()) {
        const hot = (!!state.hotId && cluster.ids.includes(state.hotId)) || (!!state.selectedId && cluster.ids.includes(state.selectedId));
        if (cluster.hot !== hot) { cluster.hot = hot; cluster.el.classList.toggle('is-hot', hot); }
      }
    }

    /* ---------- The hover tip (mouse only) ---------- */
    function showTip(id){
      const entry = state.markers.get(String(id));
      if (!entry || !canHover() || String(id) === state.selectedId || entry.clustered) { hideTip(); return; }
      const door = entry.door;
      const outcome = outcomeOf(door);
      const title = door.address || `${Number(door.lat).toFixed(5)}, ${Number(door.lng).toFixed(5)}`;
      const sub = door.do_not_knock ? t('map_do_not_knock', 'Do not knock') : (outcome?.label || t('map_not_knocked', 'Not knocked'));
      const tip = state.tipEl || (state.tipEl = document.createElement('span'));
      tip.className = 'cv-pin-tip';
      tip.setAttribute('aria-hidden', 'true');
      const html = `<span class="cv-pin-tip-title">${esc(title)}</span><span class="cv-pin-tip-sub"><span class="cv-pin-tip-dot"></span><span>${esc(sub)}</span>${door.project_id ? `<span class="cv-pin-tip-lead">${esc(t('map_lead', 'Lead'))}</span>` : ''}</span>`;
      if (tip.__html !== html) { tip.__html = html; tip.innerHTML = html; }
      if (tip.parentNode !== entry.el) entry.el.appendChild(tip);
      state.tipId = String(id);
    }
    function hideTip(){ state.tipEl?.remove(); state.tipId = ''; }

    /* ---------- Layout: pins, clusters, the draft, the location dot ---------- */
    function layout(){
      const projection = state.layer?.getProjection?.();
      const mapProjection = state.map?.getProjection?.();
      if (!projection || !state.map) return;
      const g = window.google.maps;
      // Clusters use the whole zoom level, so a camera tween does not rebuild them every frame.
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
        if (zoom > CLUSTER_MAX_ZOOM || !mapProjection?.fromLatLngToPoint) continue;
        const world = mapProjection.fromLatLngToPoint(latLng);
        const key = `${Math.floor(world.x * scale / CLUSTER_CELL_PX)}:${Math.floor(world.y * scale / CLUSTER_CELL_PX)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(id);
      }
      const clustered = new Set();
      const next = new Map();
      for (const [key, ids] of cells) {
        if (ids.length < 2) continue;
        ids.forEach((id) => clustered.add(id));
        next.set(`${zoom}:${key}`, ids);
      }
      for (const [id, entry] of state.markers) {
        const hidden = clustered.has(id);
        if (entry.clustered !== hidden) {
          entry.clustered = hidden;
          entry.el.classList.toggle('is-clustered', hidden);
          if (hidden && state.tipId === id) hideTip();
        }
      }
      for (const [key, cluster] of state.clusters) {
        if (next.has(key)) continue;
        state.clusters.delete(key);
        cluster.el.removeAttribute('data-cv-cluster');
        leaveLater(cluster.el, 240);
      }
      for (const [key, ids] of next) {
        let cluster = state.clusters.get(key);
        if (!cluster) {
          const el = document.createElement('button');
          el.type = 'button';
          el.className = 'cv-cluster';
          el.dataset.cvCluster = key;
          el.innerHTML = '<span class="cv-cluster-ring"><span class="cv-cluster-n"></span></span>';
          if (!reducedMotion()) {
            el.classList.add('is-entering');
            requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-entering')));
          }
          state.layer.div.appendChild(el);
          cluster = { el, ids: [], sig: '', hot: false };
          state.clusters.set(key, cluster);
        }
        cluster.ids = ids;
        hailCluster(cluster);
        let x = 0, y = 0;
        const colors = new Map();
        for (const id of ids) {
          const px = positions.get(id); x += px.x; y += px.y;
          const color = state.markers.get(id).color || FALLBACK_COLOR;
          colors.set(color, (colors.get(color) || 0) + 1);
        }
        x = Math.round(x / ids.length); y = Math.round(y / ids.length);
        let angle = 0;
        const stops = [...colors].map(([color, count]) => { const from = angle; angle += count / ids.length * 360; return `${color} ${from.toFixed(1)}deg ${angle.toFixed(1)}deg`; });
        const size = Math.round(Math.min(58, 34 + Math.log2(ids.length) * 5));
        const sig = `${x}|${y}|${size}|${stops.join(',')}|${ids.length}`;
        if (sig === cluster.sig) continue;
        const [, , , oldStops, oldCount] = cluster.sig.split('|');
        cluster.sig = sig;
        cluster.el.style.transform = `translate(${x}px, ${y}px)`;
        cluster.el.style.setProperty('--size', `${size}px`);
        if (oldStops !== stops.join(',')) cluster.el.style.setProperty('--ring', `conic-gradient(${stops.join(',')})`);
        if (oldCount !== String(ids.length)) {
          cluster.el.querySelector('.cv-cluster-n').textContent = String(ids.length);
          cluster.el.setAttribute('aria-label', t('map_cluster_label', '{count} doors here. Zoom in.', { count: ids.length }));
        }
      }
      syncClusterHot();
      positionDraft();
      positionLocation();
      positionOutline();
    }

    function zoomToCluster(key){
      const cluster = state.clusters.get(key);
      if (!cluster || !state.map) return;
      const points = cluster.ids.map((id) => state.markers.get(id)?.door).filter(Boolean);
      fitPoints(points, { minZoom: CLUSTER_MAX_ZOOM + 1, maxZoom: 19 });
    }

    /* ---------- Territories ----------
     * setHiddenTerritories(ids): outlines this device's person turned off in the list (GP-655). They are only taken off
     * the map (no taps, nothing drawn); they stay cached and still count when a new outline is cut against the others. */
    const isHiddenTerritory = (id) => state.hiddenTerritories.has(String(id));
    /** Puts a cached outline on the map unless it is hidden, being edited, or stood in for by the preview. */
    function showTerritory(id){
      const entry = state.territories.get(String(id));
      if (!entry) return;
      const away = isHiddenTerritory(id) || (state.drawing && state.drawing.hideId === String(id)) || (state.preview && state.preview.hideId === String(id));
      const map = away ? null : state.map;
      if (entry.polygon.getMap ? entry.polygon.getMap() !== map : true) entry.polygon.setMap(map);
    }
    function setHiddenTerritories(ids){
      state.hiddenTerritories = new Set([...(ids || [])].map(String));
      for (const id of state.territories.keys()) showTerritory(id);
    }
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
          paths: path, strokeColor: noKnock ? NO_KNOCK_COLOR : color, strokeOpacity: .9, strokeWeight: 2,
          fillColor: noKnock ? NO_KNOCK_COLOR : color, fillOpacity: noKnock ? .14 : .08, clickable: true, zIndex: 1
        };
        if (existing) existing.polygon.setOptions(options);
        const polygon = existing?.polygon || new g.Polygon({ ...options, map: isHiddenTerritory(id) ? null : state.map });
        if (!existing) polygon.addListener('click', (event) => {
          if (state.drawing) { addDrawPoint({ lat: event.latLng.lat(), lng: event.latLng.lng() }); return; }
          if (hooks.onTapTerritory?.(id, { lat: event.latLng.lat(), lng: event.latLng.lng() }) === false) return;
          hooks.onTapMap?.({ lat: event.latLng.lat(), lng: event.latLng.lng() });
        });
        state.territories.set(id, { polygon, sig, territory });
      }
      for (const [id, entry] of state.territories) if (!seen.has(id)) { entry.polygon.setMap(null); state.territories.delete(id); }
    }

    /* ---------- Drawing and editing a territory outline ----------
     * startDrawing(points, onChange, { hideId }) — with fewer than 3 points the outline is open: a click on the map adds a
     * corner and a line follows the pointer from the last one; a click on the first corner closes it. With 3 or more
     * (an existing territory) it starts closed. Either way every corner can be dragged, the small handle in the middle
     * of an edge is dragged out to add a corner there, and a double-click (or right-click) on a corner removes it.
     * onChange(points, { closed }) after every change; undoDrawPoint() takes back the last change; stopDrawing() answers
     * the points. hideId hides that territory's own outline while it is edited.
     */
    function startDrawing(points, onChange, options = {}){
      stopDrawing();
      previewOutline(null);
      const g = window.google.maps;
      const list = (points || []).map((p) => ({ lat: Number(p.lat ?? p[0]), lng: Number(p.lng ?? p[1]) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
      const hideId = String(options.hideId || '');
      // The other outlines of the same kind: turf is not cut around no-knock areas (they sit inside turf on purpose).
      const noKnock = options.kind === 'no_knock';
      const others = [...state.territories.entries()].filter(([id, entry]) => id !== hideId && (entry.territory?.kind === 'no_knock') === noKnock)
        .map(([, entry]) => (entry.territory.polygon || []).map((pair) => ({ lat: Number(pair[0]), lng: Number(pair[1]) })));
      const drawing = state.drawing = {
        points: list, closed: list.length >= 3, onChange, history: [], hideId, cursor: null, drag: null,
        others, allowOverlap: !!options.allowOverlap, shape: null, fixedEls: [], clipFrame: 0,
        ghost: new g.Polyline({ map: state.map, path: [], strokeOpacity: 0, clickable: false, zIndex: 4,
          icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: .55, strokeColor: '#111827', scale: 2 }, offset: '0', repeat: '8px' }] }),
        line: new g.Polygon({ map: state.map, paths: [], strokeColor: '#111827', strokeWeight: 2.5, strokeOpacity: .95, fillColor: '#111827', fillOpacity: .1, clickable: false, zIndex: 5 }),
        rubber: new g.Polyline({ map: state.map, path: [], strokeOpacity: 0, clickable: false, zIndex: 5,
          icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: .8, strokeColor: '#111827', scale: 2.5 }, offset: '0', repeat: '10px' }] }),
        els: [], mids: [], box: document.createElement('div'), moveListener: null
      };
      drawing.box.className = 'cv-outline';
      if (state.layer?.div) state.layer.div.appendChild(drawing.box);
      bindOutline(drawing);
      drawing.moveListener = state.map.addListener('mousemove', (event) => {
        if (state.drawing !== drawing || drawing.closed || drawing.drag) return;
        drawing.cursor = { lat: event.latLng.lat(), lng: event.latLng.lng() };
        drawRubber();
      });
      const hidden = drawing.hideId && state.territories.get(drawing.hideId);
      if (hidden) hidden.polygon.setMap(null);
      // Quick clicks add corners: no double-click zoom while drawing (a double-click on a corner removes it).
      state.map.setOptions({ draggableCursor: drawing.closed ? null : 'crosshair', disableDoubleClickZoom: true });
      host.classList.add('is-drawing-map');
      redrawOutline(true);
    }
    function remember(){ const d = state.drawing; if (d) { d.history.push({ points: d.points.map((p) => ({ ...p })), closed: d.closed }); if (d.history.length > 100) d.history.shift(); } }
    function addDrawPoint(point){
      const d = state.drawing;
      if (!d || d.closed) return;
      remember();
      d.points.push(point);
      redrawOutline(true);
    }
    function closeOutline(){
      const d = state.drawing;
      if (!d || d.closed || d.points.length < 3) return;
      remember();
      d.closed = true;
      d.cursor = null;
      state.map.setOptions({ draggableCursor: null });
      redrawOutline(true);
    }
    function undoDrawPoint(){
      const d = state.drawing;
      if (!d) return;
      const last = d.history.pop();
      if (!last) return;
      d.points = last.points; d.closed = last.closed;
      state.map.setOptions({ draggableCursor: d.closed ? null : 'crosshair' });
      redrawOutline(true);
    }
    function removeCorner(index){
      const d = state.drawing;
      if (!d || !d.points[index] || (d.closed && d.points.length <= 3)) return;
      remember();
      d.points.splice(index, 1);
      if (d.points.length < 3) d.closed = false;
      redrawOutline(true);
    }
    function drawRubber(){
      const d = state.drawing;
      if (!d) return;
      const last = d.points[d.points.length - 1];
      d.rubber.setPath(!d.closed && last && d.cursor ? [last, d.cursor] : []);
    }
    const midpoint = (a, b) => ({ lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 });
    /** Draws the outline and its handles; `changed` tells onChange. */
    function redrawOutline(changed){
      const d = state.drawing;
      if (!d) return;
      drawShape();
      d.line.setOptions({ fillOpacity: d.closed ? .12 : .05 });
      drawRubber();
      // Corner handles, reused by index; the first one closes an open outline.
      while (d.els.length > d.points.length) d.els.pop().remove();
      d.points.forEach((point, index) => {
        let el = d.els[index];
        if (!el) {
          el = d.els[index] = document.createElement('div');
          el.className = 'cv-vertex is-new';
          el.dataset.cvVertex = String(index);
          d.box.appendChild(el);
          setTimeout(() => el.classList.remove('is-new'), 260);
        }
        el.dataset.cvVertex = String(index);
        const closer = !d.closed && index === 0 && d.points.length >= 3;
        el.classList.toggle('is-closer', closer);
        el.title = closer ? t('map_outline_close', 'Close the outline') : (d.closed && d.points.length <= 3 ? t('map_outline_drag', 'Drag to move') : t('map_outline_corner', 'Drag to move · double-click to remove'));
      });
      // Edge handles: one in the middle of every edge (the closing edge too once the outline is closed).
      const edges = d.points.length < 2 ? 0 : (d.closed ? d.points.length : d.points.length - 1);
      while (d.mids.length > edges) d.mids.pop().remove();
      for (let index = 0; index < edges; index += 1) {
        if (!d.mids[index]) {
          const el = d.mids[index] = document.createElement('div');
          el.className = 'cv-midpoint';
          el.title = t('map_outline_add', 'Drag to add a corner');
          d.box.appendChild(el);
        }
        d.mids[index].dataset.cvMid = String(index);
      }
      positionOutline();
      if (changed) tell();
    }
    function tell(){
      const d = state.drawing;
      if (!d) return;
      d.onChange?.(d.points.map((p) => ({ ...p })), { closed: d.closed, canUndo: d.history.length > 0, cut: !!d.shape?.cut, pieces: d.shape?.pieces ?? 1, empty: !!d.shape?.cut && !d.shape.points.length, allowOverlap: d.allowOverlap });
    }
    /** The outline as it will be saved: the corners drawn, less what other outlines cover unless overlap is allowed. */
    function drawShape(){
      const d = state.drawing;
      if (!d) return;
      d.shape = d.allowOverlap || d.points.length < 3 ? null : clipOutline(d.points, d.others);
      const cut = !!d.shape?.cut;
      d.line.setPaths(cut ? d.shape.points : d.points);
      // What was drawn shows as a dashed line where it differs from what is kept.
      d.ghost.setPath(cut && d.points.length >= 3 ? [...d.points, d.points[0]] : []);
      // The corners the cut made sit on the other outline's edge: shown, not dragged.
      const fixed = cut ? d.shape.points.filter((_, i) => d.shape.fixed[i]) : [];
      while (d.fixedEls.length > fixed.length) d.fixedEls.pop().remove();
      fixed.forEach((point, i) => {
        let el = d.fixedEls[i];
        if (!el) { el = d.fixedEls[i] = document.createElement('div'); el.className = 'cv-vertex-fixed'; el.title = t('map_outline_fixed', 'On the edge of another territory'); d.box.prepend(el); }
        el.__point = point;
      });
    }
    /** setDrawOverlap(allow) — lets the outline overlap other territories (off: the overlap is left out). */
    function setDrawOverlap(allow){
      const d = state.drawing;
      if (!d || d.allowOverlap === !!allow) return;
      d.allowOverlap = !!allow;
      drawShape();
      positionOutline();
      tell();
    }
    /** The outline as it will be saved (the clipped shape, or the corners drawn). */
    function drawnShape(){
      const d = state.drawing;
      if (!d) return [];
      return (d.shape?.cut ? d.shape.points : d.points).map((p) => ({ ...p }));
    }
    function positionOutline(){
      const d = state.drawing;
      const projection = state.layer?.getProjection?.();
      if (!d || !projection) return;
      if (!d.box.isConnected && state.layer?.div) state.layer.div.appendChild(d.box);
      const px = (point) => projection.fromLatLngToDivPixel(new window.google.maps.LatLng(point.lat, point.lng));
      // `translate`, not `transform`: a hovered handle's `scale` would otherwise scale its offset and fling it off its point.
      const place = (el, point) => { const p = point && px(point); if (p && el) el.style.translate = `${Math.round(p.x)}px ${Math.round(p.y)}px`; };
      d.points.forEach((point, index) => place(d.els[index], point));
      d.mids.forEach((el, index) => {
        const a = d.points[index], b = d.points[(index + 1) % d.points.length];
        place(el, a && b ? midpoint(a, b) : null);
      });
      d.fixedEls.forEach((el) => place(el, el.__point));
    }
    function bindOutline(d){
      const box = d.box;
      window.google.maps.OverlayView.preventMapHitsAndGesturesFrom?.(box);
      const pointAt = (drag, event) => {
        const projection = state.layer?.getProjection?.();
        const latLng = projection?.fromDivPixelToLatLng?.(new window.google.maps.Point(drag.x0 + event.clientX - drag.sx, drag.y0 + event.clientY - drag.sy));
        return latLng ? { lat: latLng.lat(), lng: latLng.lng() } : null;
      };
      box.addEventListener('pointerdown', (event) => {
        if (state.drawing !== d || (event.pointerType === 'mouse' && event.button !== 0)) return;
        const vertex = event.target.closest('[data-cv-vertex]'), mid = event.target.closest('[data-cv-mid]');
        if (!vertex && !mid) return;
        event.stopPropagation();
        event.preventDefault();
        cancelCamera();
        const el = vertex || mid;
        const projection = state.layer?.getProjection?.();
        const index = Number(vertex ? vertex.dataset.cvVertex : mid.dataset.cvMid);
        const at = vertex ? d.points[index] : midpoint(d.points[index], d.points[(index + 1) % d.points.length]);
        const origin = at && projection?.fromLatLngToDivPixel(new window.google.maps.LatLng(at.lat, at.lng));
        if (!origin) return;
        try { el.setPointerCapture(event.pointerId); } catch {}
        d.drag = { id: event.pointerId, el, index, mid: !!mid, sx: event.clientX, sy: event.clientY, x0: origin.x, y0: origin.y, moving: false };
      });
      box.addEventListener('pointermove', (event) => {
        const drag = d.drag;
        if (!drag || drag.id !== event.pointerId) return;
        event.stopPropagation();
        if (!drag.moving) {
          if (Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) < 3) return;
          drag.moving = true;
          remember();
          // An edge handle pulled out becomes a corner between the two it joins.
          if (drag.mid) { drag.index += 1; d.points.splice(drag.index, 0, midpoint(d.points[drag.index - 1], d.points[drag.index % d.points.length])); redrawOutline(false); }
          d.els[drag.index]?.classList.add('is-dragging');
          host.classList.add('is-dragging-corner');
        }
        const point = pointAt(drag, event);
        if (!point) return;
        d.points[drag.index] = point;
        drawRubber();
        positionOutline();
        // The cut follows the drag, at most once a frame.
        if (!d.clipFrame) d.clipFrame = requestAnimationFrame(() => { d.clipFrame = 0; if (state.drawing !== d) return; drawShape(); positionOutline(); });
      });
      const end = (event) => {
        const drag = d.drag;
        if (!drag || drag.id !== event.pointerId) return;
        event.stopPropagation();
        d.drag = null;
        try { drag.el.releasePointerCapture(event.pointerId); } catch {}
        host.classList.remove('is-dragging-corner');
        d.els.forEach((el) => el.classList.remove('is-dragging'));
        if (drag.moving) { redrawOutline(true); return; }
        // A click, not a drag: the first corner closes an open outline.
        if (!drag.mid && drag.index === 0 && !d.closed && d.points.length >= 3) closeOutline();
      };
      box.addEventListener('pointerup', end);
      box.addEventListener('pointercancel', end);
      const remove = (event) => {
        const vertex = event.target.closest('[data-cv-vertex]');
        if (!vertex || state.drawing !== d) return;
        event.preventDefault();
        event.stopPropagation();
        removeCorner(Number(vertex.dataset.cvVertex));
      };
      box.addEventListener('dblclick', remove);
      box.addEventListener('contextmenu', remove);
      box.addEventListener('click', (event) => event.stopPropagation());
    }
    /** previewOutline(points | null, { hideId, color }) — a territory's outline as it will be saved, shown while its form is open. */
    function previewOutline(points, options = {}){
      const old = state.preview;
      if (old) { old.polygon.setMap(null); state.preview = null; if (old.hideId) showTerritory(old.hideId); }
      const path = (points || []).map((p) => ({ lat: Number(p.lat ?? p[0]), lng: Number(p.lng ?? p[1]) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
      if (!state.map || path.length < 3) return;
      const color = safeColor(options.color || '#111827');
      const hideId = String(options.hideId || '');
      const hidden = hideId && state.territories.get(hideId);
      if (hidden) hidden.polygon.setMap(null);
      state.preview = { hideId, polygon: new window.google.maps.Polygon({ map: state.map, paths: path, strokeColor: color, strokeWeight: 2.5, strokeOpacity: .95, fillColor: color, fillOpacity: .14, clickable: false, zIndex: 4 }) };
    }
    function stopDrawing(){
      const d = state.drawing;
      if (!d) return [];
      d.line.setMap(null);
      d.rubber.setMap(null);
      d.ghost.setMap(null);
      if (d.clipFrame) cancelAnimationFrame(d.clipFrame);
      d.moveListener?.remove();
      d.box.remove();
      state.drawing = null;
      if (d.hideId) showTerritory(d.hideId);
      state.map?.setOptions({ draggableCursor: null, disableDoubleClickZoom: false });
      host.classList.remove('is-drawing-map', 'is-dragging-corner');
      // What is saved: the clipped outline; `drawn` keeps the corners as drawn (a later kind change clips again).
      const shape = d.allowOverlap || !d.shape?.cut ? d.points : d.shape.points;
      return Object.assign(shape.map((p) => ({ ...p })), { drawn: d.points.map((p) => ({ ...p })), allowOverlap: d.allowOverlap });
    }

    /* ---------- The draft pin (a door being placed) ---------- */
    const samePoint = (a, b) => !!a && !!b && Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7;
    function dropDraft(el){
      if (reducedMotion()) return;
      el.classList.remove('is-dropping', 'is-settling');
      void el.offsetWidth;
      el.classList.add('is-dropping');
    }
    /**
     * setDraft(point | null, { adopt }) — shows the draft pin of a door being placed at point (it drops in and can be
     * dragged; on release hooks.onDraftMove(point)). null removes it; { adopt: true } removes it at once and lets the
     * door it became (a new pin within 25 m in the next 3 s) appear without dropping in.
     */
    function setDraft(point, options = {}){
      const next = point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) ? { lat: Number(point.lat), lng: Number(point.lng) } : null;
      const draft = state.draft;
      if (!next) {
        if (!draft) return;
        state.draft = null;
        if (options.adopt) { state.adopt = { point: draft.point, until: Date.now() + ADOPT_MS }; draft.el?.remove(); }
        else if (draft.el) leaveLater(draft.el, 240);
        return;
      }
      if (draft && samePoint(draft.point, next)) return;
      if (draft?.el) {
        draft.point = next;
        draft.x = draft.y = null;
        positionDraft();
        dropDraft(draft.el);
        return;
      }
      state.draft = { point: next, el: null, x: null, y: null, drag: null };
      if (!state.layer?.div) return; // drawn when the map is ready
      const el = document.createElement('div');
      el.className = 'cv-draft';
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', t('map_draft_pin', 'New door here. Drag to move it.'));
      el.innerHTML = `<span class="cv-draft-shadow" aria-hidden="true"></span><span class="cv-pin-pulse" aria-hidden="true"></span><span class="cv-pin-body"><i class="fas fa-plus" aria-hidden="true"></i></span><span class="cv-draft-tag" aria-hidden="true">${esc(t('map_draft_tag', 'New door · drag to move'))}</span>`;
      state.draft.el = el;
      window.google.maps.OverlayView.preventMapHitsAndGesturesFrom?.(el);
      bindDraftDrag(el);
      state.layer.div.appendChild(el);
      positionDraft();
      dropDraft(el);
    }
    function positionDraft(){
      const draft = state.draft;
      const projection = state.layer?.getProjection?.();
      if (!draft?.el || !projection || draft.drag?.moving) return;
      const px = projection.fromLatLngToDivPixel(new window.google.maps.LatLng(draft.point.lat, draft.point.lng));
      if (!px) return;
      const x = Math.round(px.x), y = Math.round(px.y);
      if (x !== draft.x || y !== draft.y) { draft.x = x; draft.y = y; draft.el.style.transform = `translate(${x}px, ${y}px)`; }
    }
    function bindDraftDrag(el){
      el.addEventListener('pointerdown', (event) => {
        const draft = state.draft;
        if (!draft || draft.el !== el || (event.pointerType === 'mouse' && event.button !== 0)) return;
        event.stopPropagation();
        event.preventDefault();
        cancelCamera();
        try { el.setPointerCapture(event.pointerId); } catch {}
        draft.drag = { id: event.pointerId, sx: event.clientX, sy: event.clientY, x0: draft.x ?? 0, y0: draft.y ?? 0, moving: false };
      });
      el.addEventListener('pointermove', (event) => {
        const drag = state.draft?.drag;
        if (!drag || drag.id !== event.pointerId) return;
        event.stopPropagation();
        const dx = event.clientX - drag.sx, dy = event.clientY - drag.sy;
        if (!drag.moving) {
          if (Math.hypot(dx, dy) < 4) return;
          drag.moving = true;
          el.classList.remove('is-dropping', 'is-settling');
          el.classList.add('is-dragging');
        }
        drag.x = Math.round(drag.x0 + dx); drag.y = Math.round(drag.y0 + dy);
        el.style.transform = `translate(${drag.x}px, ${drag.y}px)`;
      });
      const end = (event) => {
        const draft = state.draft;
        const drag = draft?.drag;
        if (!drag || drag.id !== event.pointerId) return;
        event.stopPropagation();
        draft.drag = null;
        try { el.releasePointerCapture(event.pointerId); } catch {}
        if (!drag.moving) return;
        el.classList.remove('is-dragging');
        if (!reducedMotion()) { void el.offsetWidth; el.classList.add('is-settling'); }
        const projection = state.layer?.getProjection?.();
        const latLng = event.type === 'pointerup' ? projection?.fromDivPixelToLatLng?.(new window.google.maps.Point(drag.x, drag.y)) : null;
        if (!latLng) { draft.x = draft.y = null; positionDraft(); return; }
        draft.point = { lat: latLng.lat(), lng: latLng.lng() };
        draft.x = drag.x; draft.y = drag.y;
        hooks.onDraftMove?.({ ...draft.point });
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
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
      const transform = `translate(${Math.round(px.x)}px, ${Math.round(px.y)}px)`;
      if (state.locationEl.style.transform !== transform) state.locationEl.style.transform = transform;
      // The halo shows how sure the position is: its accuracy in metres at this zoom.
      const metresPerPx = 156543.03392 * Math.cos(state.location.lat * Math.PI / 180) / Math.pow(2, state.map.getZoom() || 0);
      const halo = `${Math.round(Math.max(18, Math.min(240, 2 * (Number(state.location.accuracy) || 0) / metresPerPx)))}px`;
      if (state.locationEl.style.getPropertyValue('--halo') !== halo) state.locationEl.style.setProperty('--halo', halo);
    }

    /* ---------- Camera ---------- */
    /** How much of the map the app's floating tray, panel and bars cover, in px. */
    function setInsets(insets = {}){
      const clean = (value) => Math.max(0, Math.round(Number(value) || 0));
      state.insets = { top: clean(insets.top), right: clean(insets.right), bottom: clean(insets.bottom), left: clean(insets.left) };
    }
    const PAD = 48;
    function canvasSize(){ return { w: canvas.clientWidth || 0, h: canvas.clientHeight || 0 }; }

    // The map centre that puts a point in the middle of the area the app leaves visible at the given zoom.
    function cameraCenter(point, zoom){
      const g = window.google.maps;
      const latLng = new g.LatLng(Number(point.lat), Number(point.lng));
      const projection = state.map.getProjection?.();
      if (!projection?.fromLatLngToPoint || !projection.fromPointToLatLng) return latLng;
      const { top, right, bottom, left } = state.insets;
      const scale = Math.pow(2, zoom);
      const world = projection.fromLatLngToPoint(latLng);
      return projection.fromPointToLatLng(new g.Point(world.x - (left - right) / 2 / scale, world.y + (bottom - top) / 2 / scale));
    }

    function cancelCamera(){
      state.flightToken += 1;
      state.cameraAnimating = false;
    }

    function moveNow(target, zoom){
      const map = state.map;
      const center = typeof target?.lat === 'function' ? { lat: target.lat(), lng: target.lng() } : target;
      if (typeof map.moveCamera === 'function') { map.moveCamera({ center, zoom }); return; }
      if (zoom != null && map.getZoom?.() !== zoom) map.setZoom(zoom);
      map.setCenter ? map.setCenter(center) : map.panTo(center);
    }

    // One requestAnimationFrame tween of centre and zoom together. A new move starts from wherever the camera is.
    function animateCamera(center, zoom, options = {}){
      const map = state.map;
      const token = ++state.flightToken;
      const projection = map.getProjection?.();
      const startCenter = map.getCenter?.();
      const startZoom = map.getZoom?.();
      const width = Math.max(256, canvasSize().w);
      if (options.instant || reducedMotion() || typeof map.moveCamera !== 'function' || !projection?.fromPointToLatLng || !startCenter || startZoom == null) {
        state.cameraAnimating = false;
        moveNow(center, zoom);
        return;
      }
      const p0 = projection.fromLatLngToPoint(startCenter);
      const p1 = projection.fromLatLngToPoint(center);
      let x1 = p1.x;
      if (x1 - p0.x > 128) x1 -= 256; else if (p0.x - x1 > 128) x1 += 256;
      const path = zoomPath([p0.x, p0.y, width / Math.pow(2, startZoom)], [x1, p1.y, width / Math.pow(2, zoom)]);
      if (!(path.S > 1e-4)) { state.cameraAnimating = false; return; }
      const duration = Math.min(700, Math.max(450, 430 + path.S * 45));
      state.cameraAnimating = true;
      let started = 0;
      const frame = (now) => {
        if (token !== state.flightToken || state.destroyed) return;
        if (!started) started = now;
        const k = Math.min(1, (now - started) / duration);
        if (k >= 1) { map.moveCamera({ center, zoom }); state.cameraAnimating = false; return; }
        const [x, y, w] = path.at(easeInOut(k));
        const wrapped = ((x % 256) + 256) % 256;
        map.moveCamera({ center: projection.fromPointToLatLng(new window.google.maps.Point(wrapped, y)), zoom: Math.log2(width / w) });
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }

    function flyTo(point, zoom, options = {}){
      if (!state.map || !point) return;
      const g = window.google.maps;
      if (!state.map.getProjection?.() && typeof g.event?.addListenerOnce === 'function') {
        // The map is still starting: aim once it can place points.
        const token = ++state.flightToken;
        g.event.addListenerOnce(state.map, 'projection_changed', () => { if (token === state.flightToken) flyTo(point, zoom, options); });
        return;
      }
      animateCamera(cameraCenter(point, zoom), zoom, options);
    }

    /** Centres a point in the visible area; zooms in to `zoom` when closer than that, never out. */
    function panTo(point, zoom, options = {}){
      if (!state.map || !point) return;
      const current = Number(state.map.getZoom()) || 0;
      flyTo({ lat: Number(point.lat), lng: Number(point.lng) }, zoom && current < zoom ? zoom : current, options);
    }

    /** Frames the points in the area the app leaves visible ({ maxZoom = 18, minZoom }), with the same camera tween. */
    function fitPoints(points, options = {}){
      const list = (points || []).map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
      if (!state.map || !list.length) return;
      const maxZoom = options.maxZoom || 18;
      if (list.length === 1) { panTo(list[0], Math.max(options.minZoom || 0, Math.min(18, maxZoom)), options); return; }
      const g = window.google.maps;
      const projection = state.map.getProjection?.();
      const { w, h } = canvasSize();
      if (!projection?.fromLatLngToPoint || !projection.fromPointToLatLng || !w || !h) {
        const bounds = new g.LatLngBounds();
        list.forEach((p) => bounds.extend(p));
        const { top, right, bottom, left } = state.insets;
        state.map.fitBounds(bounds, { top: top + PAD, right: right + PAD, bottom: bottom + PAD, left: left + PAD });
        if (options.minZoom && (state.map.getZoom() || 0) < options.minZoom) state.map.setZoom(options.minZoom);
        return;
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of list) {
        const world = projection.fromLatLngToPoint(new g.LatLng(p.lat, p.lng));
        minX = Math.min(minX, world.x); maxX = Math.max(maxX, world.x);
        minY = Math.min(minY, world.y); maxY = Math.max(maxY, world.y);
      }
      const { top, right, bottom, left } = state.insets;
      const visibleW = Math.max(80, w - left - right - 2 * PAD);
      const visibleH = Math.max(80, h - top - bottom - 2 * PAD);
      const spanZoom = Math.log2(Math.min(visibleW / Math.max(maxX - minX, 1e-9), visibleH / Math.max(maxY - minY, 1e-9)));
      const zoom = Math.max(options.minZoom || 3, Math.min(maxZoom, spanZoom));
      const middle = projection.fromPointToLatLng(new g.Point((minX + maxX) / 2, (minY + maxY) / 2));
      flyTo({ lat: middle.lat(), lng: middle.lng() }, zoom, options);
    }

    function setMapType(type){
      state.mapType = type === 'hybrid' ? 'hybrid' : 'roadmap';
      state.map?.setMapTypeId(state.mapType);
      return state.mapType;
    }

    function destroy(){
      state.destroyed = true;
      cancelCamera();
      stopDrawing();
      hideTip();
      for (const entry of state.markers.values()) clearTimeout(entry.popTimer);
      state.listeners.forEach((listener) => listener?.remove?.());
      for (const entry of state.territories.values()) entry.polygon.setMap(null);
      state.preview?.polygon.setMap(null);
      state.layer?.setMap(null);
      canvas.remove();
    }

    return {
      ready, bbox, setOutcomes, upsertDoors, removeDoor, retainDoors, select, setHot, setTerritories, setHiddenTerritories, setListMarks, setHail,
      startDrawing, undoDrawPoint, stopDrawing, previewOutline, setDrawOverlap, drawnShape, territoryOutlines: (kind, hideId) => [...state.territories.entries()].filter(([id, entry]) => id !== String(hideId || '') && (entry.territory?.kind === 'no_knock') === (kind === 'no_knock')).map(([, entry]) => (entry.territory.polygon || []).map((pair) => ({ lat: Number(pair[0]), lng: Number(pair[1]) }))), isDrawing: () => !!state.drawing, setLocation, panTo, flyTo, fitPoints,
      setInsets, setDraft, draftPoint: () => state.draft ? { ...state.draft.point } : null, cancelCamera, setMapType,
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

  NS.MapLayer = { create, ensureMaps, mapsReady, pointInPolygon, metresBetween, clipOutline, esc, safeColor, safeIcon };
})();

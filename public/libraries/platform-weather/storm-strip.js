/* libraries/platform-weather/storm-strip.js
 * Every storm over the area on one time line, their sizes, and what to do with the picked one
 * (docs/architecture/weather.md, "In the browser").
 *
 *   const strip = FirstMateWeather.stormStrip(host, { onSelect(day), onMinimum(inches), onAll? });
 *   strip.update({ storms, coverage, selected: 'all' | day, minimum, count, countLabel, loading, tooFar, error });
 *   strip.actions(element | null)      the host's own button for the picked storm
 *
 * A bar is a storm: placed by date, as tall as its hail, in the hail's colour. Pointing at the line picks the nearest one,
 * so a bar need not be hit; dragging along it runs through the storms; arrow keys step. The sizes are the legend and the
 * filter at once. It draws from data given to it and asks the server for nothing.
 */
(function(){
  const NS = window.FirstMateWeather = window.FirstMateWeather || {};
  const DAY = 86400000;

  function stormStrip(host, { onSelect, onMinimum } = {}){
    NS.ensureStyles?.();
    const { esc, t } = NS.kit;
    const state = { storms: [], coverage: null, selected: 'all', minimum: 0, count: null, countLabel: '', loading: false, tooFar: false, error: null, hot: null, drag: false };
    const root = document.createElement('div');
    root.className = 'fmw-strip';
    root.innerHTML = `<div class="fmw-strip-facts" aria-live="polite"></div>
      <div class="fmw-line">
        <button type="button" class="fmw-all" data-fmw-all>${esc(t('strip_all', 'All'))}</button>
        <div class="fmw-track" role="slider" tabindex="0" aria-label="${esc(t('strip_storms', 'Storms'))}" aria-valuemin="0"><div class="fmw-bars"></div><div class="fmw-ticks" aria-hidden="true"></div><div class="fmw-tip" hidden></div></div>
      </div>
      <div class="fmw-key" role="group" aria-label="${esc(t('strip_sizes', 'Hail size'))}"></div>
      <div class="fmw-strip-act"></div><i class="fmw-hair" aria-hidden="true"></i>`;
    host.appendChild(root);
    const facts = root.querySelector('.fmw-strip-facts'), track = root.querySelector('.fmw-track'), bars = root.querySelector('.fmw-bars'), ticks = root.querySelector('.fmw-ticks');
    const tip = root.querySelector('.fmw-tip'), key = root.querySelector('.fmw-key'), act = root.querySelector('.fmw-strip-act'), all = root.querySelector('.fmw-all');

    const shown = () => state.storms.filter((storm) => storm.peak_in >= state.minimum - 0.004);
    function span(){
      const last = Date.parse(state.coverage?.until || new Date().toISOString().slice(0, 10)), first = Date.parse(state.coverage?.from || '') || last - 730 * DAY;
      const oldest = state.storms.length ? Math.min(...state.storms.map((storm) => Date.parse(storm.day))) : last - 365 * DAY;
      // A little air at both ends, and never a line that begins long before the first storm.
      const from = Math.max(Math.max(first, last - 730 * DAY), oldest - 45 * DAY), length = Math.max(60 * DAY, last - from);
      return { from: last - length, to: last + length * 0.012 };
    }
    const placeOf = (day, { from, to }) => (Date.parse(day) - from) / (to - from) * 100;

    function factsHtml(){
      const storms = shown(), picked = state.storms.find((storm) => storm.day === state.selected);
      if (state.error && !state.storms.length) return `<b>${esc(t('strip_failed', 'Storms could not be read'))}</b>`;
      if (state.tooFar) return `<b>${esc(t('strip_too_far', 'Zoom in to see storms'))}</b>`;
      if (state.selected !== 'all') {
        // A picked storm stays picked when the map moves away from it.
        const count = state.count == null ? '' : `<em class="fmw-count">${esc(state.countLabel || state.count)}</em>`;
        return `<b>${esc(NS.dayLabel(state.selected, { year: true }))}${picked?.live ? `<em class="fmw-live">${esc(t('strip_live', 'Now'))}</em>` : ''}</b><span>${count}<em>${picked ? esc(t('strip_up_to', 'up to {size}', { size: NS.size(picked.peak_in) })) : esc(t('strip_not_here', 'not in view'))}</em></span>`;
      }
      if (!storms.length) return state.loading && !state.coverage ? '' : `<b>${esc(t('strip_none', 'No hail here'))}</b><span>${esc(sinceText())}</span>`;
      const count = state.count == null ? '' : `<em class="fmw-count">${esc(state.countLabel || state.count)}</em>`;
      return `<b>${esc(storms.length === 1 ? t('strip_one', '1 storm') : t('strip_many', '{count} storms', { count: storms.length }))}</b><span>${count}<em>${esc(sinceText())}</em></span>`;
    }
    function sinceText(){
      const from = state.coverage?.from ? Math.max(Date.parse(state.coverage.from), Date.now() - 730 * DAY) : Date.now() - 730 * DAY;
      return t('strip_since', 'since {date}', { date: new Date(from).toLocaleDateString(NS.kit.locale(), { month: 'short', year: 'numeric' }) });
    }

    function drawTicks(range){
      const width = track.clientWidth || 300, days = (range.to - range.from) / DAY, every = [1, 2, 3, 6, 12].find((months) => width / (days / 30.4 / months) >= 46) || 12;
      const shape = `${width}|${Math.round(range.from / DAY)}|${Math.round(range.to / DAY)}|${NS.kit.locale()}`;
      if (ticks.__shape === shape) return;
      ticks.__shape = shape;
      const out = [], at = new Date(range.from);
      at.setUTCDate(1); at.setUTCHours(12);
      for (at.setUTCMonth(at.getUTCMonth() + 1); at.getTime() < range.to; at.setUTCMonth(at.getUTCMonth() + 1)) {
        const month = at.getUTCMonth();
        if (month % every) continue;
        const left = (at.getTime() - range.from) / (range.to - range.from) * 100;
        if (left > 97) continue;
        out.push(`<s style="left:${left.toFixed(2)}%"${month ? '' : ' class="is-year"'}>${esc(month ? at.toLocaleDateString(NS.kit.locale(), { month: 'short', timeZone: 'UTC' }) : String(at.getUTCFullYear()))}</s>`);
      }
      const html = out.join('');
      if (ticks.__html !== html) { ticks.__html = html; ticks.innerHTML = html; }
    }

    /** Bars are kept by day, so a changed set grows, shrinks and slides instead of being drawn again. */
    function drawBars(range){
      const existing = new Map([...bars.children].map((node) => [node.dataset.day, node])), tallest = Math.max(2, ...state.storms.map((storm) => storm.peak_in));
      for (const storm of state.storms) {
        let node = existing.get(storm.day);
        if (!node) { node = document.createElement('i'); node.dataset.day = storm.day; node.className = 'is-new'; bars.appendChild(node); requestAnimationFrame(() => requestAnimationFrame(() => node.classList.remove('is-new'))); }
        existing.delete(storm.day);
        const style = `left:${placeOf(storm.day, range).toFixed(2)}%;--h:${Math.round(22 + 78 * Math.sqrt(Math.max(0, storm.peak_in - 0.5) / (tallest - 0.5)))}%;--c:${NS.band(storm.peak_in)?.color || '#98a2b3'}`;
        if (node.getAttribute('style') !== style) node.setAttribute('style', style);
        node.classList.toggle('is-off', storm.peak_in < state.minimum - 0.004);
        node.classList.toggle('is-on', storm.day === state.selected);
        node.classList.toggle('is-live', !!storm.live);
      }
      for (const node of existing.values()) { node.classList.add('is-new'); setTimeout(() => node.classList.contains('is-new') && node.remove(), 260); }
      bars.classList.toggle('has-pick', state.selected !== 'all');
    }

    function drawKey(){
      const bands = NS.bands(), smallest = bands[0]?.from_in || 0;
      const html = bands.map((band) => {
        const active = Math.max(smallest, state.minimum) <= band.from_in + 0.004, label = t('strip_size_up', '{name}, {size} and up', { name: band.name, size: NS.size(band.from_in) });
        return `<button type="button" data-fmw-min="${band.from_in}" class="${active ? '' : 'is-off'}" style="--c:${band.color};--ink:${NS.inkOn(band.color)}" aria-pressed="${Math.abs(Math.max(smallest, state.minimum) - band.from_in) < 0.01}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}">${esc(NS.shortSize(band.from_in, false))}</button>`;
      }).join('');
      if (key.__html === html) return;
      if (key.children.length !== bands.length) key.innerHTML = html;
      else {
        const next = document.createElement('div');
        next.innerHTML = html;
        [...next.children].forEach((node, index) => { for (const name of ['class', 'style', 'aria-pressed', 'aria-label', 'data-fm-tooltip', 'data-fmw-min']) { const value = node.getAttribute(name); if (key.children[index].getAttribute(name) !== value) key.children[index].setAttribute(name, value); } key.children[index].textContent = node.textContent; });
      }
      key.__html = html;
    }

    function draw(){
      const range = span(), html = factsHtml();
      if (facts.__html !== html) { facts.__html = html; facts.innerHTML = html; facts.classList.remove('is-in'); void facts.offsetWidth; facts.classList.add('is-in'); }
      drawBars(range); drawTicks(range); drawKey();
      all.classList.toggle('is-on', state.selected === 'all');
      all.setAttribute('aria-pressed', String(state.selected === 'all'));
      root.classList.toggle('is-loading', !!state.loading);
      root.classList.toggle('is-empty', !shown().length);
      const list = shown(), at = list.findIndex((storm) => storm.day === state.selected);
      track.setAttribute('aria-valuemax', String(list.length));
      track.setAttribute('aria-valuenow', String(at < 0 ? 0 : list.length - at));
      const picked = list[at];
      track.setAttribute('aria-valuetext', picked ? `${NS.dayLabel(picked.day, { year: true })}, ${NS.size(picked.peak_in)}` : t('strip_all_storms', 'All storms'));
    }

    function nearest(event){
      const list = shown(), rect = track.getBoundingClientRect(), range = span();
      if (!list.length || !rect.width) return null;
      const at = (event.clientX - rect.left) / rect.width * 100;
      let best = null, gap = Infinity;
      for (const storm of list) { const far = Math.abs(placeOf(storm.day, range) - at); if (far < gap) { gap = far; best = storm; } }
      return best && gap / 100 * rect.width <= 44 ? best : null;
    }
    function point(storm){
      if (state.hot === (storm?.day || null)) return;
      bars.querySelector('.is-hot')?.classList.remove('is-hot');
      state.hot = storm?.day || null;
      if (!storm) { tip.hidden = true; return; }
      const node = [...bars.children].find((bar) => bar.dataset.day === storm.day);
      node?.classList.add('is-hot');
      tip.innerHTML = `<b>${esc(NS.dayLabel(storm.day, { year: true }))}</b><span style="--c:${NS.band(storm.peak_in)?.color || '#98a2b3'}">${esc(NS.size(storm.peak_in))}</span>`;
      tip.hidden = false;
      const left = placeOf(storm.day, span()) / 100 * track.clientWidth, half = tip.offsetWidth / 2;
      tip.style.left = `${Math.max(half, Math.min(track.clientWidth - half, left))}px`;
    }
    function pick(day){
      const next = day || 'all';
      if (next === state.selected) return;
      state.selected = next;
      state.count = null;
      draw();
      onSelect?.(next);
    }
    let settle = 0;
    track.addEventListener('pointermove', (event) => {
      const storm = nearest(event);
      point(storm);
      if (!state.drag || !storm) return;
      event.preventDefault();
      if (Math.abs(event.clientX - state.drag.x) > 6) state.drag.moved = true;
      // Running along the line shows each storm; the map waits a moment, so it draws where the finger rests.
      if (state.drag.moved) { clearTimeout(settle); settle = setTimeout(() => pick(storm.day), 90); }
    });
    track.addEventListener('pointerleave', () => { if (!state.drag) point(null); });
    track.addEventListener('pointerdown', (event) => { if (event.button) return; state.drag = { x: event.clientX, moved: false }; track.setPointerCapture?.(event.pointerId); point(nearest(event)); });
    const release = (event) => {
      if (!state.drag) return;
      const { moved } = state.drag, storm = event.type === 'pointerup' ? nearest(event) : null;
      state.drag = false;
      clearTimeout(settle);
      if (storm) pick(!moved && storm.day === state.selected ? 'all' : storm.day);
      if (event.pointerType !== 'mouse') point(null);
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
    track.addEventListener('keydown', (event) => {
      const list = shown(), at = list.findIndex((storm) => storm.day === state.selected);
      const step = { ArrowLeft: 1, ArrowDown: 1, ArrowRight: -1, ArrowUp: -1 }[event.key];
      if (event.key === 'Home' || event.key === 'Escape') { if (state.selected === 'all') return; event.preventDefault(); event.stopPropagation(); pick('all'); return; }
      if (!step || !list.length) return;
      event.preventDefault();
      const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : at + step;
      pick(list[next]?.day || 'all');
    });
    all.addEventListener('click', () => pick('all'));
    key.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fmw-min]');
      if (!button) return;
      const value = Number(button.dataset.fmwMin), smallest = NS.bands()[0]?.from_in || 0;
      state.minimum = Math.abs(value - state.minimum) < 0.01 || value <= smallest ? 0 : value;
      draw();
      onMinimum?.(state.minimum);
    });
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { root.classList.toggle('is-narrow', root.clientWidth < 620); drawTicks(span()); }) : null;
    watch?.observe(track);
    watch?.observe(root);

    draw();
    return {
      element: root,
      update(next = {}){
        const changed = Object.keys(next).filter((key) => state[key] !== next[key]);
        Object.assign(state, next);
        // Reading starts and ends with every move of the map: only its line changes then.
        if (!changed.length || (changed.length === 1 && changed[0] === 'loading' && state.coverage)) root.classList.toggle('is-loading', !!state.loading);
        else draw();
      },
      actions(element){
        if (act.firstElementChild === element) return;
        act.replaceChildren(...(element ? [element] : []));
        root.classList.toggle('has-act', !!element);
      },
      destroy(){ watch?.disconnect(); clearTimeout(settle); root.remove(); }
    };
  }

  NS.stormStrip = stormStrip;
})();

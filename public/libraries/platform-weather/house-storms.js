/* libraries/platform-weather/house-storms.js
 * What fell on one house (docs/architecture/weather.md, "In the browser"): the largest hail first, the rest on request.
 *
 *   const view = FirstMateWeather.houseStorms(host, { orgId, point: { lat, lng } | history, open, onPick(day) });
 *   view.update({ point | history }); view.destroy();
 *   quiet: true    takes no room while it reads or when nothing fell there, and unfolds when there is something to say
 *
 * One line that opens into the list. `history` is what the server answered for the house ({ storms, worst }); give a point
 * instead and it reads. Nothing is said about the state of a roof: radar sees hail, not damage.
 */
(function(){
  const NS = window.FirstMateWeather = window.FirstMateWeather || {};

  function houseStorms(host, options = {}){
    NS.ensureStyles?.();
    const { esc, t } = NS.kit;
    const state = { ...options, open: !!options.open, history: options.history || null, coverage: options.coverage || null, turn: 0, failed: false };
    const root = document.createElement('section');
    root.className = `fmw-house${options.quiet ? ' is-quiet' : ''}`;
    host.appendChild(root);

    const swatch = (inches) => { const band = NS.band(inches); return `<i class="fmw-dot" style="--c:${band?.color || 'var(--fm-text-4,#98a2b3)'}" aria-hidden="true"></i>`; };
    function near(storm){
      if (storm.report) return t('house_reported', '{size} reported {distance} away', { size: NS.size(storm.report.size_in), distance: NS.distance(storm.report.miles) });
      return storm.near_in > storm.hail_in + 0.2 || (!NS.band(storm.hail_in) && storm.near_in > storm.hail_in) ? t('house_near', '{size} close by', { size: NS.size(storm.near_in) }) : '';
    }
    function headHtml(){
      const { history } = state;
      if (state.failed) return `<span class="fmw-house-main">${esc(t('house_failed', 'Hail history could not be read'))}</span>`;
      if (!history) return '<span class="fmw-house-main fmw-wait"></span>';
      const worst = history.worst;
      if (!worst) return `${swatch(0)}<span class="fmw-house-main">${esc(t('house_none', 'No hail on record here'))}</span>`;
      const count = history.storms.length;
      return `${swatch(worst.hail_in)}<span class="fmw-house-main"><b>${esc(t('house_about', 'About {size}', { size: NS.size(worst.hail_in) }))}</b> ${esc(NS.dayLabel(worst.day, { year: true }))}</span>${count > 1 || near(worst) ? `<span class="fmw-house-more">${count > 1 ? esc(t('house_count', '{count} storms', { count })) : ''}<i class="fas fa-chevron-down" aria-hidden="true"></i></span>` : ''}`;
    }
    function rowsHtml(){
      const storms = state.history?.storms || [], most = Math.max(2, ...storms.map((storm) => Math.max(storm.hail_in, storm.near_in)));
      return storms.map((storm) => {
        const note = near(storm), color = NS.band(storm.hail_in)?.color || 'var(--fm-text-4,#98a2b3)';
        const inside = `<span class="fmw-row-day">${esc(NS.dayLabel(storm.day, { year: true }))}</span><span class="fmw-row-bar"><i style="--w:${Math.round(storm.hail_in / most * 100)}%;--n:${Math.round(storm.near_in / most * 100)}%;--c:${color}"></i></span><span class="fmw-row-size">${storm.hail_in >= NS.hail().show_from_in ? esc(NS.shortSize(storm.hail_in)) : '<small>–</small>'}</span>${note ? `<span class="fmw-row-note">${esc(note)}</span>` : ''}`;
        return state.onPick ? `<button type="button" class="fmw-row" data-day="${storm.day}">${inside}</button>` : `<div class="fmw-row">${inside}</div>`;
      }).join('');
    }
    const silent = () => state.quiet && !state.history?.storms?.length;
    function draw(){
      root.classList.toggle('is-quiet', !!silent());
      if (silent()) return;
      const more = !!state.history?.storms?.length && (state.history.storms.length > 1 || !!near(state.history.storms[0]));
      const html = `<button type="button" class="fmw-house-head" ${more ? `aria-expanded="${state.open}"` : 'disabled'}>${headHtml()}</button><div class="fmw-fold${state.open && more ? ' is-open' : ''}"><div>${more ? rowsHtml() : ''}</div></div>`;
      if (root.__html === html) return;
      root.__html = html;
      const fold = root.querySelector('.fmw-fold');
      if (!fold) { root.innerHTML = html; return; }
      // Opening is a change of a class, so it runs as a transition and the list is not drawn again.
      const next = document.createElement('div');
      next.innerHTML = html;
      root.querySelector('.fmw-house-head').replaceWith(next.querySelector('.fmw-house-head'));
      const rows = next.querySelector('.fmw-fold > div').innerHTML;
      if (fold.firstElementChild.innerHTML !== rows) fold.firstElementChild.innerHTML = rows;
      fold.classList.toggle('is-open', state.open && more);
    }
    root.addEventListener('click', (event) => {
      const row = event.target.closest('[data-day]');
      if (row) { state.onPick?.(row.dataset.day); return; }
      const head = event.target.closest('.fmw-house-head');
      if (!head || head.disabled) return;
      state.open = !state.open;
      draw();
      root.querySelector('.fmw-house-head').focus({ preventScroll: true });
    });

    async function read(){
      if (state.history || !state.point) { draw(); return; }
      const turn = ++state.turn;
      draw();
      try {
        const answer = await NS.history(state.orgId, [{ id: 'house', lat: state.point.lat, lng: state.point.lng }]);
        if (turn !== state.turn) return;
        state.history = answer.get('house');
        state.failed = false;
      } catch { if (turn === state.turn) state.failed = true; }
      draw();
    }
    read();
    return {
      element: root,
      update(next = {}){
        const moved = next.point && (next.point.lat !== state.point?.lat || next.point.lng !== state.point?.lng);
        if (moved) { state.history = null; state.failed = false; }
        Object.assign(state, next);
        read();
      },
      destroy(){ state.turn += 1; root.remove(); }
    };
  }

  NS.houseStorms = houseStorms;
})();

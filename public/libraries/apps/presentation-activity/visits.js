/* public/libraries/apps/presentation-activity/visits.js
 *
 * What one project's customer looked at in its presentations (GP-807), latest first: how long, which slides, what they
 * came back to, what they opened and tried; and whether they are looking at this moment. `params.strip` is the one quiet
 * line over a project's documents, which opens the visits beside them; without a visit it is not there at all.
 */
(function(){
  'use strict';
  const core = window.FirstMatePresentationActivity;
  if (!core) return;
  const { S, t, ui, number, lasted, clock } = core, { clean, obj, arr, num, esc, tip, dayKey, addDays, dateNear, timeLabel } = S;

  /** "Today 9:14 PM", "Last night 9:14 PM", "Dec 24 9:14 PM". */
  function when(value){
    const date = new Date(value), day = dayKey(date), today = dayKey(), time = timeLabel(value);
    if (day === today) return t('today_at', 'Today {time}', { time });
    if (day === addDays(today, -1)) return date.getHours() >= 17 ? t('last_night_at', 'Last night {time}', { time }) : t('yesterday_at', 'Yesterday {time}', { time });
    return `${dateNear(day)} ${time}`;
  }
  /** Whoever looked: the customer by their link, or the one of us who presented. */
  const who = (visit) => (visit.how === 'link' ? clean(visit.customer) || t('customer', 'Customer') : clean(visit.person.name) || t('in_person', 'In person'));

  /** Tells `data` to read again when a visit moves on, and when one that is looking now has gone quiet. */
  function follow(ctx, live){
    let clock_ = null;
    const again = () => void ctx.data.reload(['visits']);
    const stop = window.PlatformRealtime?.subscribe?.(ctx.orgId, 'presentation.activity', (event) => { if (clean(obj(event?.payload).project_id) === clean(ctx.scope.project)) again(); }, { onResync:again });
    return {
      set(on){ if (!!clock_ === !!on) return; if (on) clock_ = window.PlatformAttention?.every?.(30000, again) || (() => {}); else { stopClock(); } },
      stop(){ if (typeof stop === 'function') stop(); stopClock(); }
    };
    function stopClock(){ if (typeof clock_ === 'function') clock_(); else clock_?.stop?.(); clock_ = null; }
  }

  function mountStrip(host, ctx){
    const { data } = ctx;
    host.classList.add('fmpa-strip-host');
    const watch = data.watch(['visits'], draw), live = follow(ctx);
    let panel = null;
    function draw(){
      const answer = data.get('visits'), visits = arr(answer?.visits), looking = visits.find((visit) => visit.live && visit.how === 'link'), last = looking || visits[0];
      live.set(!!looking);
      host.hidden = !last;
      if (!last) return;
      const words = looking ? t('looking_now', '{name} is looking at it now', { name:who(looking) }) : last.how === 'link' ? t('looked', '{name} looked', { name:who(last) }) : t('was_shown', 'Presented by {name}', { name:who(last) });
      ui.patch(host, `<button type="button" class="fmpa-strip${looking ? ' live' : ''}" data-visits data-key="strip">${looking ? '<span class="fmpa-live" aria-hidden="true"></span>' : `<i class="fas ${last.how === 'link' ? 'fa-eye' : 'fa-chalkboard-user'}" aria-hidden="true"></i>`}
        <b>${esc(words)}</b><span>${esc([last.name, looking ? '' : when(last.began_at), lasted(last.ms)].filter(Boolean).join(' \u00b7 '))}</span><em>${esc(core.counted('visits_n', '{count} visit', '{count} visits', visits.length))}</em><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`);
    }
    host.addEventListener('click', (event) => {
      if (!event.target.closest('[data-visits]')) return;
      if (panel) { panel.close('close'); return; }
      panel = ctx.panel({
        id:'visits', label:t('visits', 'Presentation visits'), width:460, header:`<div class="fmpa-panel-title"><b>${esc(t('visits', 'Presentation visits'))}</b></div>`,
        mount(body){ const inner = document.createElement('div'); inner.className = 'fms-in-panel fmpa-panel'; body.append(inner); return list(inner, ctx); },
        onClose(){ panel = null; }
      });
    });
    draw();
    return { setActive:(on) => watch.pause(!on), refresh:() => data.reload(['visits']), destroy(){ panel?.close('host'); watch.stop(); live.stop(); } };
  }

  // ---- The visits
  function visitHtml(visit, open){
    const most = Math.max(1, ...arr(visit.slides).map((slide) => slide.ms)), icon = visit.how === 'link' ? 'fa-eye' : 'fa-chalkboard-user';
    const said = (rows, name, words) => (rows.length ? `<div class="fmpa-said"><i class="fas ${name}" aria-hidden="true"${tip(words)}></i><span>${rows.map((row) => esc(row.name) + (row.ms ? ` <small>${esc(clock(row.ms))}</small>` : row.times > 1 ? ` <small>${esc(`\u00d7${number(row.times)}`)}</small>` : '')).join(', ')}</span></div>` : '');
    return `<section class="fmpa-visit" data-key="${esc(visit.id)}"><button type="button" class="fmpa-visit-head" data-visit="${esc(visit.id)}" aria-expanded="${open}">
        ${visit.live ? '<span class="fms-mark ok"><span class="fmpa-live"></span></span>' : ui.mark(icon)}
        <span class="fmpa-row-name">${esc(who(visit))}<small>${esc(visit.live ? t('now', 'Now') : when(visit.began_at))}</small></span>
        <span class="fmpa-row-end"><b>${esc(lasted(visit.ms))}</b><small>${esc(t('slides_seen', '{n} of {of} slides', { n:number(visit.slides.length), of:number(Math.max(visit.slides.length, visit.slides_total)) }))}</small></span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
      <div class="fms-folded${open ? ' open' : ''}"><div><div class="fmpa-visit-in">
        <div class="fmpa-visit-slides">${arr(visit.slides).map((slide) => `<div data-key="${esc(slide.id)}"><span class="fmpa-row-name">${esc(slide.name)}${slide.again ? ` <i class="fas fa-rotate-left" role="img" aria-label="${esc(t('again', 'Looked at again'))}"${tip(t('again', 'Looked at again'))}></i>` : ''}</span>${core.bar(slide.ms / most, clock(slide.ms))}</div>`).join('')}</div>
        ${said(arr(visit.opened), 'fa-window-restore', t('opened', 'Opened'))}${said(arr(visit.videos), 'fa-play', t('played', 'Played'))}${said(arr(visit.looked_at), 'fa-layer-group', t('looked_at', 'Looked at'))}${said(arr(visit.tried), 'fa-hand-pointer', t('tried_out', 'Tried'))}
      </div></div></div></section>`;
  }
  function list(host, ctx){
    host.classList.add('fmpa-visits');
    const { data } = ctx, open = new Set();
    let first = true;
    const watch = data.watch(['visits'], draw);
    function draw(){
      const answer = data.get('visits'), error = data.error('visits'), visits = arr(answer?.visits);
      if (error && !answer) { host.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      if (!answer) { host.innerHTML = ui.skeleton(4); return; }
      if (first && visits.length) { first = false; open.add(visits[0].id); }
      ui.patch(host, visits.length ? visits.map((visit) => visitHtml(visit, open.has(visit.id))).join('') : ui.state({ icon:'fa-eye', title:t('no_visits', 'Nobody has looked yet') }));
    }
    host.addEventListener('click', (event) => {
      const head = event.target.closest('[data-visit]');
      if (event.target.closest('[data-act="retry"]')) void data.reload(['visits']);
      if (!head) return;
      if (!open.delete(head.dataset.visit)) open.add(head.dataset.visit);
      draw();
    });
    draw();
    return { destroy(){ watch.stop(); }, refresh:draw };
  }

  core.defineView('visits', { mount(host, ctx){
    if (ctx.params.strip) return mountStrip(host, ctx);
    const body = document.createElement('div'); body.className = 'fms-scroll fmpa-panel'; host.append(body);
    const live = follow(ctx), own = list(body, ctx), watch = ctx.data.watch(['visits'], () => live.set(ctx.data.get('visits')?.live));
    live.set(ctx.data.get('visits')?.live);
    return { refresh:() => ctx.data.reload(['visits']), destroy(){ own.destroy(); watch.stop(); live.stop(); } };
  } });
})();

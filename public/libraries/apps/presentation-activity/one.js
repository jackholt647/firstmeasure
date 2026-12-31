/* public/libraries/apps/presentation-activity/one.js
 *
 * One presentation (GP-807): its slides as pictures with their time on them, which hold people and which lose them, what
 * is different when a customer signs, what gets opened, and what gets chosen. A slide opens beside the page with
 * everything that happened on it.
 */
(function(){
  'use strict';
  const core = window.FirstMatePresentationActivity;
  if (!core) return;
  const { S, t, ui, number, known, lasted, clock, share, outOf } = core, { clean, obj, arr, num, esc, tip } = S;
  /** What was used on a slide, with its mark: the server's lists, in the order they are told in. */
  const USES = [
    ['opened', 'fa-window-restore', () => t('opened', 'Opened')], ['videos', 'fa-play', () => t('played', 'Played')], ['looked_at', 'fa-layer-group', () => t('looked_at', 'Looked at')],
    ['used', 'fa-hand-pointer', () => t('tapped', 'Tapped')], ['answers', 'fa-circle-question', () => t('answered', 'Answered')]
  ];
  const FIRST = 8;

  function mount(host, ctx){
    const { params, data } = ctx, id = clean(params.id), find = params.find;
    // A version is one presentation's own.
    find.place.version = '';
    host.innerHTML = '<div data-tools></div><div class="fms-scroll fmpa-scroll" data-body></div>';
    const body = host.querySelector('[data-body]'), question = () => core.name('one', { id, ...find.question() }), SLIDES = core.name('slides', { id });
    let asked = question(), kept = null, look = 'time', drawnAs = '', all = false, paintings = null, panel = null, dead = false;
    const watch = data.watch([asked, SLIDES], draw);
    const ask = () => { asked = question(); watch.use([asked, SLIDES]); draw(); };
    const at = `/presentation-activity/presentations/${encodeURIComponent(id)}/export`;
    const head = core.tools(host.querySelector('[data-tools]'), ctx, find, ask, {
      title:() => clean(kept?.name) || '', back:params.back, files:() => [[t('slides', 'Slides'), at, 'slides'], [t('what_was_used', 'What was opened'), at, 'used'], [t('choices', 'Choices'), at, 'choices']]
    });

    // ---- The slides
    const longest = () => Math.max(1, ...arr(kept.slides).map((slide) => Math.max(num(slide.typical_ms), look === 'signed' ? num(slide.signed.typical_ms) : 0, look === 'signed' ? num(slide.not_signed.typical_ms) : 0)));
    /** What stands out: the slide people stay on longest and the one most stop at. The last one is where it ends, not where it loses them. */
    function marks(){
      const slides = arr(kept.slides), told = slides.filter((slide) => known(slide.typical_ms)), before = slides.slice(0, -1).filter((slide) => known(slide.left_share) && slide.left_share >= 5);
      const best = (rows, key) => rows.reduce((top, row) => (!top || row[key] > top[key] ? row : top), null);
      return { holds:told.length > 2 ? best(told, 'typical_ms')?.id : '', loses:best(before, 'left_share')?.id || '' };
    }
    const saw = (slide) => (known(slide.seen_share) ? t('saw_it', '{part} saw it', { part:share(slide.seen_share) }) : t('saw_it_n', 'Seen {n} times', { n:number(slide.seen) }));
    const stopped = (slide) => (!slide.left ? '' : slide.index === arr(kept.slides).length ? '' : known(slide.left_share) ? t('stopped_here', '{part} stopped here', { part:share(slide.left_share) }) : '');
    function slideHtml(slide, most, mark){
      const time = known(slide.typical_ms) ? clock(slide.typical_ms) : '', says = [slide.name, time ? `${t('typical', 'Typical time')} ${lasted(slide.typical_ms)}` : '', saw(slide), stopped(slide)].filter(Boolean).join(', ');
      const pair = (which, label) => { const own = slide[which]; return core.bar(num(own.typical_ms) / most, known(own.typical_ms) ? clock(own.typical_ms) : '\u2013', { cls:which, label:`${label}: ${known(own.typical_ms) ? lasted(own.typical_ms) : t('too_few', 'too few')}` }); };
      return `<button type="button" class="fmpa-slide${slide.seen ? '' : ' unseen'}" data-open="${esc(slide.id)}" data-key="${esc(slide.id)}" aria-label="${esc(says)}">
        <fmpa-picture data-key="pic" data-slide="${esc(slide.id)}"></fmpa-picture>
        <span class="fmpa-on" data-key="on">${mark.holds === slide.id ? `<em class="holds"><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(t('holds', 'Holds longest'))}</em>` : ''}${mark.loses === slide.id ? `<em class="loses"><i class="fas fa-person-walking-arrow-right" aria-hidden="true"></i>${esc(t('loses', 'Most stop here'))}</em>` : ''}${time ? `<b>${esc(time)}</b>` : ''}</span>
        <span class="fmpa-slide-name" data-key="name"><i>${esc(number(slide.index))}</i>${esc(slide.name)}</span>
        ${look === 'signed' ? `<span class="fmpa-pair" data-key="pair">${pair('signed', t('signed', 'Signed'))}${pair('not_signed', t('not_signed', 'Not signed'))}</span>` : `<span class="fmpa-pair" data-key="one">${core.bar(num(slide.typical_ms) / most, '')}</span>`}
        <small data-key="says">${esc([saw(slide), stopped(slide)].filter(Boolean).join(' \u00b7 '))}</small></button>`;
    }

    // ---- When they sign
    /** What is most unlike between the ones who signed and the ones who did not, biggest first; only what enough of both rest on. */
    function unlike(){
      const times = [], ratio = (row) => Math.abs(Math.log(Math.max(1000, row.signed) / Math.max(1000, row.not)));
      for (const slide of arr(kept.slides)) if (known(slide.signed.typical_ms) && known(slide.not_signed.typical_ms)) times.push({ id:slide.id, name:slide.name, icon:'fa-desktop', signed:num(slide.signed.typical_ms), not:num(slide.not_signed.typical_ms), words:lasted });
      const uses = USES.flatMap(([key, icon]) => arr(kept[key]).filter((row) => known(row.signed_share) && known(row.not_signed_share)).map((row) => ({ id:row.slide, name:row.name, icon, signed:num(row.signed_share), not:num(row.not_signed_share), words:share, of:100 })));
      return [
        ...(known(kept.signed.typical_ms) && known(kept.not_signed.typical_ms) ? [{ name:t('whole', 'Whole presentation'), icon:'fa-stopwatch', signed:num(kept.signed.typical_ms), not:num(kept.not_signed.typical_ms), words:lasted }] : []),
        ...times.filter((row) => ratio(row) > .18).sort((a, b) => ratio(b) - ratio(a)).slice(0, 4), ...uses.filter((row) => Math.abs(row.signed - row.not) >= 8).sort((a, b) => Math.abs(b.signed - b.not) - Math.abs(a.signed - a.not)).slice(0, 4)
      ];
    }
    function signedHtml(){
      const { signed, not_signed:not } = kept, needs = kept.needs.share_from;
      if (!kept.compares_outcomes) return `<p class="fmpa-few">${esc(t('compare_needs', 'Needs {n} of each: {signed} signed, {not} not signed so far', { n:number(needs), signed:number(signed.sittings), not:number(not.sittings) }))}</p>`;
      const rows = unlike();
      return `<div class="fmpa-legend"><span class="signed"><i></i>${esc(`${t('signed', 'Signed')} (${number(signed.sittings)})`)}</span><span class="not_signed"><i></i>${esc(`${t('not_signed', 'Not signed')} (${number(not.sittings)})`)}</span></div>
        ${rows.length ? `<div class="fmpa-rows two">${rows.map((row, index) => { const most = row.of || Math.max(row.signed, row.not, 1); return `<${row.id ? `button type="button" data-open="${esc(row.id)}"` : 'div'} class="fmpa-row" data-key="u${index}">${ui.mark(row.icon)}<span class="fmpa-row-name">${esc(row.name)}</span><span class="fmpa-pair">${core.bar(row.signed / most, row.words(row.signed), { cls:'signed' })}${core.bar(row.not / most, row.words(row.not), { cls:'not_signed' })}</span></${row.id ? 'button' : 'div'}>`; }).join('')}</div>` : `<p class="fmpa-few">${esc(t('no_difference', 'No clear difference'))}</p>`}`;
    }

    // ---- What gets opened, and chosen
    const uses = (only = '') => USES.flatMap(([key, icon, word]) => arr(kept[key]).filter((row) => !only || row.slide === only).map((row) => ({ ...row, icon, word:word() }))).sort((a, b) => b.sittings - a.sittings);
    const useHtml = (row, { slide = true } = {}) => `<${slide && row.slide ? `button type="button" data-open="${esc(row.slide)}"` : 'div'} class="fmpa-row" data-key="${esc([row.icon, row.slide, row.node, row.what, row.value].join('-'))}">${ui.mark(row.icon)}
      <span class="fmpa-row-name">${esc(row.name)}<small>${esc([row.word, slide ? row.slide_name : ''].filter(Boolean).join(' \u00b7 '))}</small></span>
      ${core.bar(known(row.share) ? row.share / 100 : 0, known(row.share) ? share(row.share) : '', { label:t('in_sittings', 'In {n} of {of} presentations', { n:number(row.sittings), of:number(kept.figures.sittings) }) })}
      <span class="fmpa-row-end"><b>${esc(t('times', '{n} times', { n:number(row.times) }))}</b>${row.ms ? `<small>${esc(lasted(row.ms / Math.max(1, row.times)))}</small>` : ''}</span></${slide && row.slide ? 'button' : 'div'}>`;
    function choiceHtml(group){
      const most = Math.max(1, ...group.options.map((option) => option.chosen));
      return `<div class="fmpa-choice" data-key="${esc(group.id)}"><h4>${esc(group.name || t('extras', 'Extras'))}</h4><div class="fmpa-rows">${group.options.map((option) => `<div class="fmpa-row" data-key="${esc(option.value)}">
        <span class="fmpa-row-name">${esc(option.name)}<small>${esc(option.tried ? t('tried', 'Tried in {n}', { n:number(option.tried) }) : '')}</small></span>
        ${core.bar(known(option.chosen_share) ? option.chosen_share / 100 : option.chosen / most * .5, known(option.chosen_share) ? share(option.chosen_share) : outOf(option.chosen, group.customers), { label:t('chosen_by', 'Chosen by {n} of {of} customers', { n:number(option.chosen), of:number(group.customers) }) })}
        <span class="fmpa-row-end"${tip(t('signed_with', 'Signed with it: {n}', { n:number(option.signed) }))}><b>${esc(S.moneyShort(option.signed_cents))}</b><small>${esc(t('n_signed', '{n} signed', { n:number(option.signed) }))}</small></span></div>`).join('')}</div></div>`;
    }
    const howHtml = () => arr(kept.how).map((row) => { const [icon, word] = core.HOW[row.id]; return `<div class="fmpa-how" data-key="${row.id}">${ui.mark(icon)}<span class="fmpa-row-name">${esc(word())}<small>${esc(t('times', '{n} times', { n:number(row.sittings) }))}</small></span><span class="fmpa-row-end"><b>${esc(known(row.typical_ms) ? lasted(row.typical_ms) : '\u2013')}</b><small>${esc(t('signed_n_of', '{n} signed', { n:outOf(row.signed, row.customers) }))}</small></span></div>`; }).join('');

    function draw(){
      if (dead) return;
      const answer = data.get(asked), error = data.error(asked);
      if (error && !answer) { drawnAs = 'error'; body.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:error, retry:true }); return; }
      if (!answer && !kept) { if (drawnAs !== 'wait') { drawnAs = 'wait'; body.innerHTML = `<div class="fmpa-in"><div class="fmpa-slides wait" aria-hidden="true">${'<i></i>'.repeat(8)}</div></div>`; } return; }
      body.classList.toggle('fmpa-waiting', !answer);
      if (!answer) return;
      kept = answer;
      head.offer({ ...obj(answer.options), versions:answer.versions });
      const slides = data.get(SLIDES), empty = !num(answer.figures.sittings);
      if (slides && !paintings) void ready().then(() => { if (dead || paintings) return; paintings = core.pictures(slides); host.style.setProperty('--fmpa-ratio', paintings.ratio); drawPictures(body); if (panel) drawPictures(panel.body); });
      const shape = empty ? 'empty' : 'page';
      if (shape !== drawnAs) {
        drawnAs = shape;
        body.innerHTML = empty ? core.nothing(ctx, answer) : `<div class="fmpa-in fms-enter"><div class="fmpa-figures" data-part="figures"></div>
          <section><div class="fmpa-head"><h3>${esc(t('slides', 'Slides'))}</h3><span data-part="look"></span></div><div class="fmpa-slides" data-part="slides"></div><div data-part="removed"></div></section>
          <section><h3>${esc(t('when_they_sign', 'When they sign'))}</h3><div data-part="signed"></div></section>
          <section data-has="uses"><h3>${esc(t('what_was_used', 'What was opened'))}</h3><div class="fmpa-rows" data-part="uses"></div><div data-part="more"></div></section>
          <section data-has="choices"><h3>${esc(t('choices', 'Choices'))}</h3><div class="fmpa-choices" data-part="choices"></div></section>
          <section><h3>${esc(t('shown', 'Shown'))}</h3><div class="fmpa-hows" data-part="how"></div><div class="fmpa-chart" data-part="days"></div></section></div>`;
      }
      if (empty) { ctx.changed(); return; }
      const part = (name) => body.querySelector(`[data-part="${name}"]`), most = longest(), mark = marks(), used = uses(), groups = arr(answer.choices);
      if (look === 'signed' && !answer.compares_outcomes) look = 'time';
      ui.patch(part('figures'), core.figures(answer.figures, answer.previous, answer.needs));
      ui.patch(part('look'), answer.compares_outcomes ? ui.segments([{ id:'time', label:t('everyone', 'Everyone') }, { id:'signed', label:t('signed_or_not', 'Signed or not') }], look, { attr:'data-look', label:t('slides', 'Slides') }) : '');
      ui.patch(part('slides'), arr(answer.slides).map((slide) => slideHtml(slide, most, mark)).join(''));
      ui.patch(part('removed'), arr(answer.removed_slides).length ? `<p class="fmpa-few" data-key="removed">${esc(t('removed', 'No longer in it: {names}', { names:answer.removed_slides.map((slide) => slide.name).join(', ') }))}</p>` : '');
      ui.patch(part('signed'), signedHtml());
      body.querySelector('[data-has="uses"]').hidden = !used.length;
      ui.patch(part('uses'), used.slice(0, all ? used.length : FIRST).map((row) => useHtml(row)).join(''));
      ui.patch(part('more'), used.length > FIRST ? ui.button({ label:all ? t('show_less', 'Show less') : t('show_all', 'Show all {n}', { n:number(used.length) }), tone:'quiet', attrs:'data-all data-key="all"' }) : '');
      body.querySelector('[data-has="choices"]').hidden = !groups.length;
      ui.patch(part('choices'), groups.map(choiceHtml).join(''));
      ui.patch(part('how'), howHtml());
      const days = part('days'); days.hidden = num(answer.figures.sittings) < answer.needs.typical_from;
      if (!days.hidden) core.daysChart(days, answer);
      drawPictures(body);
      panel?.redraw();
      ctx.changed();
    }
    const ready = () => Promise.all([window.FMDocRenderer ? null : window.FirstMateEmbeddableApps?.need?.('FMDocRenderer')]).catch(() => {});
    function drawPictures(root){ if (paintings) paintings.draw(root.querySelectorAll('fmpa-picture')); }

    // ---- One slide, beside the page
    function open(slideId){
      const slides = arr(kept?.slides), of = (key) => slides.findIndex((slide) => slide.id === key);
      if (of(slideId) < 0) return;
      let now = slideId;
      const title = () => { const slide = kept.slides[of(now)]; return `<div class="fmpa-panel-title"><b>${esc(slide.name)}</b><small>${esc(t('slide_of', 'Slide {n} of {of}', { n:number(slide.index), of:number(slides.length) }))}</small></div>`; };
      const steps = () => `${ui.iconButton({ label:t('previous', 'Previous slide'), icon:'fa-chevron-left', attrs:'data-step="-1"', disabled:of(now) === 0 })}${ui.iconButton({ label:t('next', 'Next slide'), icon:'fa-chevron-right', attrs:'data-step="1"', disabled:of(now) === slides.length - 1 })}`;
      function content(){
        const slide = arr(kept.slides).find((one) => one.id === now);
        if (!slide) return;
        const used = uses(now), last = slide.index === arr(kept.slides).length, most = Math.max(1, num(slide.signed.typical_ms), num(slide.not_signed.typical_ms));
        const facts = [
          core.figure({ key:'typical', label:t('typical', 'Typical time'), value:known(slide.typical_ms) ? lasted(slide.typical_ms) : '\u2013', under:known(slide.typical_ms) ? '' : t('needs', 'Needs {n}', { n:number(kept.needs.typical_from) }), tooltip:t('typical_tip', 'Half took less, half took more') }),
          core.figure({ key:'seen', label:t('saw', 'Saw it'), value:known(slide.seen_share) ? share(slide.seen_share) : number(slide.seen), under:outOf(slide.seen, kept.figures.sittings) }),
          core.figure({ key:'left', label:last ? t('finished', 'Finished') : t('stopped', 'Stopped here'), value:known(slide.left_share) ? share(slide.left_share) : number(slide.left), under:outOf(slide.left, slide.seen) }),
          core.figure({ key:'again', label:t('came_back', 'Looks each'), value:slide.seen ? new Intl.NumberFormat(S.locale(), { maximumFractionDigits:1 }).format(slide.times / slide.seen) : '\u2013', under:'' })
        ].join('');
        const pair = (which, word) => `<div class="fmpa-row" data-key="${which}"><span class="fmpa-row-name">${esc(word)}<small>${esc(known(slide[which].share) ? t('saw_it', '{part} saw it', { part:share(slide[which].share) }) : t('saw_it_n', 'Seen {n} times', { n:number(slide[which].seen) }))}</small></span>${core.bar(num(slide[which].typical_ms) / most, known(slide[which].typical_ms) ? lasted(slide[which].typical_ms) : t('too_few', 'too few'), { cls:which })}</div>`;
        ui.patch(inner, `<fmpa-picture data-key="pic-${esc(now)}" data-slide="${esc(now)}"></fmpa-picture><div class="fmpa-figures" data-key="facts">${facts}</div>
          <div class="fmpa-rows" data-key="signed">${pair('signed', t('signed', 'Signed'))}${pair('not_signed', t('not_signed', 'Not signed'))}</div>
          ${used.length ? `<section data-key="uses"><h3>${esc(t('on_it', 'On this slide'))}</h3><div class="fmpa-rows">${used.map((row) => useHtml(row, { slide:false })).join('')}</div></section>` : ''}`);
        drawPictures(inner);
      }
      const inner = document.createElement('div');
      inner.className = 'fms-in-panel fmpa-panel';
      const step = (by) => { const next = kept.slides[of(now) + by]; if (!next) return; now = next.id; opened.header(title()); opened.actions(steps()); content(); shown(); inner.parentElement?.scrollTo?.({ top:0 }); };
      const shown = () => { for (const el of body.querySelectorAll('.fmpa-slide')) el.classList.toggle('open', el.dataset.open === now && !!panel); };
      const opened = ctx.panel({
        id:'slide', label:t('slide', 'Slide'), width:440, header:title(), actions:steps(),
        mount(at){ at.append(inner); return {}; },
        onClose(){ if (panel?.of === opened) { panel = null; shown(); } }
      });
      panel = { of:opened, body:inner, redraw:content };
      content(); shown();
      opened.el.addEventListener('click', (event) => { const button = event.target.closest('[data-step]'); if (button) step(Number(button.dataset.step)); });
    }

    body.addEventListener('click', async (event) => {
      const hit = (selector) => event.target.closest(selector), slide = hit('[data-open]'), next = hit('[data-look]');
      if (hit('[data-act="retry"]')) { drawnAs = ''; void data.reload([asked]); }
      else if (next) { look = next.dataset.look; draw(); }
      else if (hit('[data-all]')) { all = !all; draw(); }
      else if (slide) open(slide.dataset.open);
      else if (hit('[data-turn-on]')) await core.turnOn(ctx);
    });
    draw();
    return {
      setActive(on){ watch.pause(!on); if (on) head.paint(); }, refresh:() => data.reload([asked]), question:() => ({ name:asked }),
      context:() => ({ screen:'presentation_activity', presentation_id:id, name:clean(kept?.name), ...find.question() }),
      destroy(){ dead = true; watch.stop(); paintings?.destroy(); find.place.version = ''; }
    };
  }
  core.defineView('one', { mount });
})();

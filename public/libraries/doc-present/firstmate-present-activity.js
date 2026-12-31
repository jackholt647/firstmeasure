/*
 * What happens while a presentation is shown (docs/architecture/presentation-visuals.md, "What is recorded"): times what
 * the player says happened, leaves out the time nobody was there, and posts it in small batches.
 *
 *   const activity = FMPresentActivity.start({ config, how, key, root, send });
 *   FMDocPresent.mount(el, { ..., onActivity: activity.note });
 *   activity.stop();                    // the presentation is closed
 *
 * `config` is the presentation's own `activity`, from the server; null, or no `send`, and nothing is recorded: an
 * editor's preview has neither. `send(batch, { leaving })` returns a promise; a rejection with `final: true` is not tried
 * again. `keep`: a name to keep unsent batches under on this device (a page with no offline queue of its own).
 *
 * How time is told. A sign of somebody there is a touch, a key, a scroll, another slide, a choice, a video that plays.
 * The time between two signs counts whole when it is no longer than `gap_s`; of a longer one only `keep_s` does, because
 * they looked for a moment and then left. Beside a customer `gap_s` is minutes: people talk over a slide. A hidden page
 * and a sleeping device count nothing. The clock is the device's own, so a test gives its own `now`.
 *
 * Nothing here may ever disturb the presentation: every call is guarded, and a lost network only means later.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FMPresentActivity = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (root) {
  'use strict';
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const NONE = Object.freeze({ note() {}, hold() {}, stop() {}, flush() {}, state: () => null });
  const TICK = 5000, SLEPT = 30000, MOST_EVENTS = 150, MOST_CHARS = 11000, MOST_WAITING = 60;
  const SIGNS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'touchmove', 'wheel', 'scroll'];
  const newId = () => { try { return root.crypto.randomUUID(); } catch (e) { return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''); } };

  function start(options) {
    const opts = obj(options), rules = obj(obj(opts.config).attention), own = obj(rules[opts.how]);
    if (!opts.config || typeof opts.send !== 'function' || !own.gap_s) return NONE;
    const now = opts.now || (() => Date.now()), clock = opts.timers || root, doc = opts.document || root.document || null, page = opts.window || root;
    const gap = own.gap_s * 1000, some = own.keep_s * 1000, away = (rules.new_sitting_s || 1800) * 1000, embed = (rules.embed_s || 300) * 1000, every = Math.max(5, obj(opts.config.send).every_s || 20) * 1000;
    const storage = (name) => { try { return page[name] || null; } catch (e) { return null; } };
    const place = `fm.present.activity.${opts.key || ''}`;

    // ------------------------------------------------------------ the sitting
    let sitting, part, began, buffer, slide, popup, videos, last, paused = false, held = false, over = false, tick = now(), touched = now();
    const fresh = () => { sitting = newId(); part = 0; began = now(); buffer = []; videos = new Map(); };
    /** The page was only opened again: the same sitting goes on. */
    function resume() {
      try {
        const kept = JSON.parse(storage('sessionStorage')?.getItem(place) || 'null');
        if (kept && now() - kept.at < away && now() >= kept.began) { fresh(); sitting = kept.sitting; part = kept.part; began = kept.began; return; }
      } catch (e) { /* a page that may keep nothing starts anew */ }
      fresh();
    }
    const remember = () => { try { storage('sessionStorage')?.setItem(place, JSON.stringify({ sitting, part, began, at: now() })); } catch (e) { /* only for a page opened again */ } };
    resume(); last = now();

    // ------------------------------------------------------------ time
    const stay = (id, more) => ({ id, ms: 0, sent: false, ...more });
    const credit = (ms) => { if (ms <= 0) return; if (slide) slide.ms += ms; if (popup) popup.ms += ms; };
    /** Up to `at` is settled, by the rule above. */
    function settle(at) {
      const since = at - last;
      if (since > 0) { if (!paused && !held) credit(since <= gap ? since : some); last = at; }
    }
    /** Somebody is there. */
    function sign(at = now()) {
      if (over) return;
      if (at - last > away && (paused || at - last > gap)) { again(); return; }
      if (paused) { paused = false; last = at; }
      settle(at);
    }
    /** Back after a long time away: what was before is one sitting, this is another. */
    function again() {
      const where = slide && slide.id;
      if (!paused && !held) credit(some);
      leaveAll(); push({ type: 'end' }); flush();
      fresh(); paused = false; last = now(); popup = null; slide = where ? stay(where) : null; remember();
    }
    function pause() { if (over) return; settle(now()); paused = true; }

    // ------------------------------------------------------------ what is said
    const push = (event) => { buffer.push({ at: Math.max(0, Math.round(Math.min(now(), Math.max(last, began)) - began)), slide: slide ? slide.id : '', ...event }); if (buffer.length >= MOST_EVENTS) flush(); };
    /** What of a stay was not said yet. A stay said in pieces says `more` from the second on, so it is one look. */
    function say(of, type, final) {
      if (!of || (of.sent && !of.ms) || (!final && of.ms < 1000)) return;
      const ms = Math.round(of.ms);
      push({ type, ...(type === 'slide' ? { slide: of.id } : { what: of.id, ...(of.node ? { node: of.node } : {}) }), ms, ...(of.sent ? { more: true } : {}) });
      of.sent = true; of.ms = 0;
    }
    const leavePopup = () => { say(popup, 'open', true); popup = null; };
    const sayVideos = (final) => videos.forEach((video, el) => {
      const ms = Math.round(video.ms);
      if (ms >= (final ? 250 : 1000)) { push({ type: 'video', slide: video.slide, ...(video.node ? { node: video.node } : {}), ms, ...(video.sent ? { more: true } : {}) }); video.sent = true; video.ms = 0; }
      if (final) videos.delete(el);
    });
    function leaveAll() { leavePopup(); sayVideos(true); say(slide, 'slide', true); }

    /** From the player's `onActivity`. */
    function note(event) {
      if (over) return;
      const { type, slide: at, node, what, value } = obj(event);
      sign();
      held = false;
      if (type === 'slide' || (at && (!slide || slide.id !== at))) { if (slide && slide.id !== at) { leavePopup(); say(slide, 'slide', true); slide = null; } if (at && !slide) slide = stay(String(at)); if (type === 'slide') { remember(); return; } }
      if (type === 'open') { leavePopup(); popup = stay(String(what || ''), node ? { node: String(node) } : {}); return; }
      if (type === 'close') { leavePopup(); return; }
      if (!['action', 'choice', 'visual', 'answer', 'draw', 'video'].includes(type)) return;
      push({ type, ...(node ? { node: String(node).slice(0, 160) } : {}), ...(what ? { what: String(what).slice(0, 160) } : {}), ...(value === undefined || value === '' ? {} : { value: typeof value === 'string' ? value.slice(0, 160) : value }) });
    }
    /** Something else is in front (a form, the signature): its time is not the slide's. The next thing done in the presentation goes on. */
    function hold() { if (over) return; settle(now()); held = true; }

    // ------------------------------------------------------------ videos
    const nodeOf = (el) => el.closest?.('[data-node-id]')?.getAttribute('data-node-id') || '';
    function played(event) {
      const el = event.target;
      if (over || !el || el.tagName !== 'VIDEO') return;
      if (event.type !== 'timeupdate') { const known = videos.get(el); if (known) known.at = 0; if (event.type === 'ended') sayVideos(false); return; }
      if (el.paused || (el.muted && el.loop)) return; // a moving background is not somebody watching
      const at = now(); let video = videos.get(el);
      if (!video) videos.set(el, video = { node: nodeOf(el) || playing(), slide: slide ? slide.id : '', ms: 0, at: 0, sent: false });
      if (video.at && at - video.at < 3000) video.ms += at - video.at;
      video.at = at;
      sign(at);
    }
    /** The element a pop-over player was opened from: it plays outside the slide. */
    let opener = '';
    const playing = () => opener;
    /** A player of another site says nothing: open and in front, it counts for a while after each touch. */
    function embedded() {
      const frame = doc?.querySelector?.('.fmdoc-lightbox-video');
      if (!frame || frame.tagName !== 'IFRAME' || now() - touched > embed) return;
      const at = now(); let video = videos.get(frame);
      if (!video) videos.set(frame, video = { node: opener, slide: slide ? slide.id : '', ms: 0, at, sent: false });
      video.ms += Math.min(TICK * 1.5, at - video.at); video.at = at;
      sign(at);
    }

    // ------------------------------------------------------------ sending
    let waiting = [], busy = false, wait = 0, retry = null;
    const box = () => (opts.keep ? storage('localStorage') : null), shelf = `fm.present.unsent.${opts.keep || ''}`;
    try { waiting = JSON.parse(box()?.getItem(shelf) || '[]'); if (!Array.isArray(waiting)) waiting = []; } catch (e) { waiting = []; }
    const save = () => { try { if (waiting.length) box()?.setItem(shelf, JSON.stringify(waiting)); else box()?.removeItem(shelf); } catch (e) { /* kept in the page only */ } };
    /** What there is becomes batches, each small enough to be taken whole. */
    function flush(leaving) {
      while (buffer.length) {
        const events = []; let size = 0;
        while (buffer.length && events.length < MOST_EVENTS) { const long = JSON.stringify(buffer[0]).length + 1; if (events.length && size + long > MOST_CHARS) break; size += long; events.push(buffer.shift()); }
        waiting.push({ sitting, part: part += 1, how: opts.how, began: new Date(began).toISOString(), events });
      }
      if (waiting.length > MOST_WAITING) waiting = waiting.slice(-MOST_WAITING);
      save(); remember();
      if (leaving) { waiting.slice(-5).forEach((batch) => Promise.resolve().then(() => opts.send(batch, { leaving: true })).then(() => done(batch), () => {})); return; }
      drain();
    }
    const done = (batch) => { waiting = waiting.filter((entry) => entry !== batch); save(); };
    async function drain() {
      if (busy || !waiting.length) return;
      busy = true; clock.clearTimeout(retry); retry = null;
      try {
        while (waiting.length) { const batch = waiting[0]; await opts.send(batch, { leaving: false }); done(batch); wait = 0; }
      } catch (error) {
        // Refused for good: it will not be taken later either. Anything else is tried again, less and less often.
        if (obj(error).final) done(waiting[0]);
        wait = Math.min(300000, wait ? wait * 2 : 5000);
        retry = clock.setTimeout(drain, obj(error).final ? 0 : wait);
      } finally { busy = false; }
    }

    // ------------------------------------------------------------ listening
    const safe = (run) => (event) => { try { run(event); } catch (e) { /* never in the way of the presentation */ } };
    const offs = [], on = (target, names, run) => { if (!target?.addEventListener) return; const listener = safe(run); names.forEach((name) => { target.addEventListener(name, listener, { capture: true, passive: true }); offs.push(() => target.removeEventListener(name, listener, { capture: true })); }); };
    let moved = 0;
    on(opts.root || doc, SIGNS, (event) => {
      // Moving is told once a second: enough to know somebody is there.
      if (event.type !== 'pointerdown' && event.type !== 'keydown') { if (now() - moved < 1000) return; moved = now(); }
      if (event.type === 'pointerdown') {
        touched = now(); opener = nodeOf(event.target) || opener;
        // Back on the slide after a form was in front of it.
        if (held && event.target.closest?.('.fmdp-stage')) { last = now(); held = false; }
      }
      if (!held) sign();
    });
    on(doc, ['timeupdate', 'pause', 'ended', 'seeking'], played);
    on(doc, ['visibilitychange'], () => { if (doc.visibilityState === 'hidden') { pause(); leavePart(); flush(true); } else if (!over) { tick = now(); if (now() - last > away) again(); else { paused = false; last = now(); } drain(); } });
    on(page, ['pagehide'], () => { if (over) return; pause(); leaveAll(); push({ type: 'end' }); flush(true); slide = slide && stay(slide.id); });
    on(page, ['pageshow'], (event) => { if (event.persisted) { paused = false; last = tick = now(); } });
    on(page, ['online'], () => drain());
    /** What was seen so far, without ending the stay. */
    function leavePart() { say(popup, 'open', false); sayVideos(false); say(slide, 'slide', false); }

    let told = now();
    const timer = clock.setInterval(safe(() => {
      const at = now();
      // No tick for this long: the device slept. What it knows of ends at the last one.
      if (at - tick > SLEPT && !paused) { settle(tick); paused = true; }
      tick = at;
      if (doc?.visibilityState !== 'hidden') embedded();
      if (at - told >= every) { told = at; leavePart(); if (buffer.length) flush(); }
    }), TICK);
    drain();

    return {
      note: safe(note), hold: safe(hold), flush: safe(() => { leavePart(); flush(); }),
      /** The presentation is closed. */
      stop: safe(() => {
        if (over) return;
        settle(now()); leaveAll(); push({ type: 'end' }); over = true;
        clock.clearInterval(timer); offs.splice(0).forEach((off) => off()); flush();
        try { storage('sessionStorage')?.removeItem(place); } catch (e) { /* nothing kept */ }
      }),
      /** For a test: the time so far. */
      state: () => ({ sitting, part, slide: slide && { id: slide.id, ms: Math.round(slide.ms) }, popup: popup && { id: popup.id, ms: Math.round(popup.ms) }, paused, held, waiting: waiting.length })
    };
  }

  /** `send` for a presentation shown in the portal: through the platform's client, so the offline queue keeps what cannot go now. */
  const throughPlatform = (platform, address) => (batch, { leaving }) => platform.request(address, { method: 'POST', body: batch, ...(leaving ? { keepalive: true } : {}) }).catch((error) => { throw Object.assign(new Error('unsent'), { final: error.status >= 400 && error.status < 500 && error.status !== 429 && error.status !== 408 }); });
  /** `send` for the customer's own page. Its cookie goes along so that somebody of the company trying the link is not counted. */
  const throughLink = (address) => async (batch, { leaving }) => {
    const answer = await root.fetch(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch), credentials: 'same-origin', cache: 'no-store', ...(leaving ? { keepalive: true } : {}) });
    if (!answer.ok) throw Object.assign(new Error('unsent'), { final: answer.status >= 400 && answer.status < 500 && answer.status !== 429 && answer.status !== 408 });
  };
  return { start, throughPlatform, throughLink };
});

/*
 * The assistant's changes to a document, live in its preview (GP-373).
 *
 * While the assistant works on a document (documents/agent-turn.ts on the server), each of its saves is a platform
 * event on the page's one realtime stream: `documents.agent.working` when it starts on the document,
 * `documents.agent.changed` (document_id, revision, nodes) as each save lands, `documents.agent.done` when its reply
 * is written. A preview this library is attached to shows a quiet "working on it" state, draws the document again
 * in place as each change lands, and points out what changed: new blocks reveal top down and fade in, changed blocks
 * glow briefly, a block that grew opens to its new height, and the first change is scrolled into view. Under
 * prefers-reduced-motion nothing moves: changed blocks get a short outline only.
 *
 * Any host that draws a document with the renderer (nodes carry data-node-id / data-node-type) can use it:
 *
 *   const live = FMDocAgentLive.attach(host, { orgId, documentId, reload: async () => redrawn });
 *   await live.refresh();   // draw again now (after a reply), pointing out what changed; ends the working state
 *   live.destroy();
 *
 * `reload` resolves the document again and draws it in place; it returns false when it could not (the host then draws
 * it its own way). Never opens a stream of its own: PlatformRealtime.subscribe (docs/architecture/realtime.md).
 */
(function (root) {
  'use strict';

  const TOPIC = 'documents.agent.';
  const STYLE_ID = 'fm-dal-style';
  const WORKING_TIMEOUT_MS = 120000;
  const MAX_MARKED = 24;
  const CONTAINERS = new Set(['frame', 'repeater', 'page_break', 'group']);

  const text = (value) => String(value == null ? '' : value).trim();
  const t = (key, fallback) => {
    try { return root.PlatformLanguage?.text?.('documents', key, fallback) ?? fallback; } catch (e) { return fallback; }
  };

  function ensureStyle(doc) {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.fm-dal-host{position:relative}
.fm-dal-bar{position:absolute;left:0;right:0;top:0;height:2px;overflow:hidden;opacity:0;transition:opacity .25s ease;z-index:6;pointer-events:none}
.fm-dal-bar::after{content:'';position:absolute;top:0;bottom:0;left:-30%;width:30%;background:linear-gradient(90deg,transparent,var(--fm-primary,#2563eb),transparent);animation:fm-dal-sweep 1.4s ease-in-out infinite}
.fm-dal-pill{position:absolute;top:var(--fm-dal-top,12px);left:50%;z-index:6;display:inline-flex;align-items:center;gap:8px;padding:6px 12px 6px 10px;border-radius:999px;background:rgba(17,24,39,.86);color:#fff;font:500 12.5px/1.2 Inter,system-ui,-apple-system,sans-serif;box-shadow:0 6px 18px rgba(15,23,42,.18);pointer-events:none;white-space:nowrap;opacity:0;transform:translate(-50%,-6px);transition:opacity .25s ease,transform .25s ease}
.fm-dal-dot{width:7px;height:7px;border-radius:50%;background:#60a5fa;animation:fm-dal-pulse 1.2s ease-in-out infinite}
.fm-dal-working>.fm-dal-bar{opacity:1}
.fm-dal-working>.fm-dal-pill{opacity:1;transform:translate(-50%,0)}
.fm-dal-working [data-viewer-stage]{transition:opacity .3s ease}
.fm-dal-glow{animation:fm-dal-glow 2.6s ease-out both}
.fm-dal-new{animation:fm-dal-reveal .65s cubic-bezier(.2,.7,.2,1) both,fm-dal-glow 2.6s ease-out .15s both}
.fm-dal-still{outline:2px solid rgba(37,99,235,.55);outline-offset:2px}
@keyframes fm-dal-sweep{from{left:-30%}to{left:100%}}
@keyframes fm-dal-pulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1)}}
@keyframes fm-dal-glow{0%{box-shadow:0 0 0 2px rgba(37,99,235,.65),0 0 0 7px rgba(59,130,246,.22)}70%{box-shadow:0 0 0 2px rgba(37,99,235,.3),0 0 0 7px rgba(59,130,246,.08)}100%{box-shadow:0 0 0 2px rgba(37,99,235,0),0 0 0 7px rgba(59,130,246,0)}}
@keyframes fm-dal-reveal{from{opacity:0;clip-path:inset(0 0 100% 0)}to{opacity:1;clip-path:inset(0 0 0 0)}}
@media (prefers-reduced-motion:reduce){
  .fm-dal-bar::after,.fm-dal-dot{animation:none}
  .fm-dal-bar::after{left:0;width:100%;opacity:.5}
  .fm-dal-pill{transition:none}
  .fm-dal-glow,.fm-dal-new{animation:none}
}`;
    (doc.head || doc.documentElement).appendChild(style);
  }

  /** What the page shows of each node: its text, its pictures and its size; split parts count once. */
  function snapshot(scope) {
    const nodes = new Map();
    scope.querySelectorAll('[data-node-id]').forEach((el) => {
      const id = text(el.getAttribute('data-node-id'));
      if (!id) return;
      const known = nodes.get(id);
      if (known) { known.els.push(el); return; }
      const parentEl = el.parentElement && el.parentElement.closest('[data-node-id]');
      const box = el.getBoundingClientRect();
      const media = [...el.querySelectorAll('img')].map((img) => text(img.getAttribute('src')).split('?')[0]);
      const background = text(el.style && el.style.backgroundImage);
      nodes.set(id, {
        els: [el],
        type: text(el.getAttribute('data-node-type')),
        parent: parentEl ? text(parentEl.getAttribute('data-node-id')) : '',
        text: text(el.textContent).replace(/\s+/g, ' '),
        media: media.join('|') + (background ? `|${background}` : ''),
        w: Math.round(box.width),
        h: Math.round(box.height)
      });
    });
    return nodes;
  }

  /** The nodes that changed between two drawings, top-most first: new ones, and blocks whose content or size changed. */
  function changes(before, after, hinted) {
    const found = [];
    const isNew = (id) => after.has(id) && !before.has(id);
    for (const [id, now] of after) {
      if (isNew(id)) {
        // Inside a new block, the block itself is what is pointed out.
        if (now.parent && isNew(now.parent)) continue;
        found.push({ id, now, kind: 'new' });
        continue;
      }
      const was = before.get(id);
      if (!was || CONTAINERS.has(now.type)) continue;
      const content = was.text !== now.text || was.media !== now.media;
      const resized = Math.abs(was.h - now.h) > 2 || Math.abs(was.w - now.w) > 2;
      // A node the save names (a style change: same text, same size) counts too, unless the save named many.
      if (content || resized || (hinted.has(id) && hinted.size <= 8)) found.push({ id, now, was, kind: 'changed' });
    }
    return found;
  }

  function attach(host, options) {
    const opts = options || {};
    const doc = host.ownerDocument || root.document;
    const win = doc.defaultView || root;
    ensureStyle(doc);
    if (win.getComputedStyle(host).position === 'static') host.classList.add('fm-dal-host');
    const reduced = () => { try { return !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
    const documentId = text(opts.documentId);
    const bar = doc.createElement('div');
    bar.className = 'fm-dal-bar';
    bar.setAttribute('aria-hidden', 'true');
    const pill = doc.createElement('div');
    pill.className = 'fm-dal-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.innerHTML = '<span class="fm-dal-dot" aria-hidden="true"></span><span data-fm-dal-label></span>';
    let gone = false, working = false, workingTimer = 0, running = null, again = false;
    const hints = new Set();
    const timers = new Set();
    const later = (fn, ms) => { const id = win.setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };

    // The host may draw its content again (innerHTML): the bar and the pill are put back when they are needed.
    const place = () => {
      if (!bar.isConnected || bar.parentElement !== host) host.appendChild(bar);
      if (!pill.isConnected || pill.parentElement !== host) host.appendChild(pill);
    };
    const setWorking = (on, label) => {
      if (gone) return;
      win.clearTimeout(workingTimer);
      working = !!on;
      if (working) {
        place();
        pill.querySelector('[data-fm-dal-label]').textContent = label || t('dal_working', 'Working on your document…');
        workingTimer = win.setTimeout(() => setWorking(false), WORKING_TIMEOUT_MS);
      }
      host.classList.toggle('fm-dal-working', working);
    };

    /** Waits until the renderer has laid the pages out (its fmdoc:ready), or a moment. */
    const drawn = () => new Promise((resolve) => {
      const stage = host.querySelector('[data-viewer-stage]') || host;
      let done = false;
      const finish = () => { if (done) return; done = true; stage.removeEventListener('fmdoc:ready', finish); win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)); };
      stage.addEventListener('fmdoc:ready', finish);
      win.setTimeout(finish, 700);
    });

    const scrollTo = (el) => {
      const scroller = el.closest('[data-viewer-scroll]') || host.querySelector('[data-viewer-scroll]');
      if (!scroller) return;
      const view = scroller.getBoundingClientRect(), box = el.getBoundingClientRect();
      if (box.top >= view.top + 8 && box.bottom <= view.bottom - 8) return;
      const top = scroller.scrollTop + (box.top - view.top) - Math.max(24, view.height * 0.25);
      try { scroller.scrollTo({ top: Math.max(0, top), behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) { scroller.scrollTop = Math.max(0, top); }
    };

    const mark = (found) => {
      if (!found.length) return;
      const still = reduced();
      const marked = found.slice(0, MAX_MARKED);
      if (found.length > MAX_MARKED) {
        // A change everywhere (another template, every line generated): the pages fade in again instead.
        host.querySelectorAll('.fmdoc-page').forEach((page) => {
          if (still || !page.animate) return;
          page.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 600, easing: 'ease-out' });
        });
      }
      for (const entry of marked) {
        for (const el of entry.now.els) {
          el.classList.remove('fm-dal-glow', 'fm-dal-new', 'fm-dal-still');
          void el.offsetWidth; // restart the animation for a block changed twice in a row
          if (still) { el.classList.add('fm-dal-still'); later(() => el.classList.remove('fm-dal-still'), 2400); continue; }
          el.classList.add(entry.kind === 'new' ? 'fm-dal-new' : 'fm-dal-glow');
          later(() => el.classList.remove('fm-dal-glow', 'fm-dal-new'), 3000);
          // A block that grew opens to its new height (clipped: the blocks around it are already in place).
          if (entry.kind === 'changed' && entry.was && entry.now.h - entry.was.h > 4 && el.animate) {
            el.animate([{ clipPath: `inset(0 0 ${entry.now.h - entry.was.h}px 0)` }, { clipPath: 'inset(0 0 0 0)' }], { duration: 520, easing: 'cubic-bezier(.2,.7,.2,1)' });
          }
        }
      }
      const first = marked.map((entry) => entry.now.els[0]).filter(Boolean)
        .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0];
      if (first) scrollTo(first);
    };

    /** Draws the document again in place and points out what changed. Saves arriving meanwhile draw once more after. */
    const apply = () => {
      if (gone) return Promise.resolve(false);
      if (running) { again = true; return running; }
      running = (async () => {
        let drewAny = false;
        do {
          again = false;
          const before = snapshot(host);
          const hinted = new Set(hints);
          hints.clear();
          let drew = false;
          try { drew = (await opts.reload?.()) !== false; } catch (error) { console.warn('[FMDocAgentLive] could not draw the document again', error); drew = false; }
          if (gone) return false;
          if (!drew) return drewAny;
          drewAny = true;
          await drawn();
          if (gone) return false;
          // The first drawing (nothing on the page before) has nothing to compare with.
          if (before.size) mark(changes(before, snapshot(host), hinted));
        } while (again && !gone);
        return drewAny;
      })().finally(() => { running = null; });
      return running;
    };

    const onEvent = (event) => {
      const payload = event && event.payload || {};
      if (gone || text(payload.document_id) !== documentId) return;
      const phase = text(event.topic).slice(TOPIC.length);
      if (phase === 'working') setWorking(true);
      else if (phase === 'changed') {
        setWorking(true);
        (Array.isArray(payload.nodes) ? payload.nodes : []).forEach((id) => hints.add(text(id)));
        void apply();
      } else if (phase === 'done') {
        const settle = running || Promise.resolve();
        void settle.then(() => setWorking(false));
      }
    };
    let stop = null;
    const realtime = (() => { try { return root.PlatformRealtime || (root.parent !== root ? root.parent.PlatformRealtime : null); } catch (e) { return root.PlatformRealtime || null; } })();
    if (documentId && text(opts.orgId) && realtime?.subscribe) {
      try { stop = realtime.subscribe(text(opts.orgId), TOPIC, onEvent, { onResync: () => { if (working) void apply(); } }); } catch (error) { console.warn('[FMDocAgentLive] live changes unavailable', error); }
    }

    return {
      /** Draw now (the reply is in): what changed is pointed out, and the working state ends. Resolves false when not drawn. */
      async refresh() {
        const drew = await apply();
        setWorking(false);
        return drew;
      },
      working: (on, label) => setWorking(on, label),
      destroy() {
        if (gone) return;
        gone = true;
        try { stop?.(); } catch (e) {}
        win.clearTimeout(workingTimer);
        timers.forEach((id) => win.clearTimeout(id));
        host.classList.remove('fm-dal-working', 'fm-dal-host');
        bar.remove();
        pill.remove();
      }
    };
  }

  root.FMDocAgentLive = { attach, snapshot, changes };
})(typeof window !== 'undefined' ? window : globalThis);

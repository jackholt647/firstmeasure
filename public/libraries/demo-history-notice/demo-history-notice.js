/* libraries/demo-history-notice/demo-history-notice.js
 *
 * Development only (loaded by portal/index.php on development hosts, beside the sandbox dev bar). A Signup Suite
 * "Fully set up" launch opens the organization while its demo history is still being written in a worker
 * (v1/development/demo-history, about an hour). Until it finishes, the portal's one attention bar
 * (PlatformBanners "topbar", as a client source) says so: progress, time left, and "don't edit yet". When it
 * finishes it says "Sample data ready" for a few seconds and goes. If it stops, it says so and points at the Suite.
 *
 * It reads GET /v1/signup-sandbox/development/demo-history, which answers only for a sandbox test organization: any
 * other organization (and every real one) gets an error or `idle` on the first read, and nothing more is asked or
 * shown. Polls on PlatformAttention.every (paused while the page is unseen); never a stream.
 */
(function () {
  'use strict';
  const root = window;
  const SOURCE = 'demo_history';
  const ROUTE = '/v1/signup-sandbox/development/demo-history';
  const POLL_MS = 5000;
  const READY_MS = 8000;
  /** A run that ended longer ago than this is old news: nothing is shown for it. */
  const RECENT_MS = 6 * 60 * 60 * 1000;
  /** A launch opens the organization while its company is still being set up, before the history starts (it reads
   *  `idle` then): a sandbox organization is asked again now and then for this long after the page opened. */
  const SETUP_WINDOW_MS = 10 * 60 * 1000;
  const SETUP_POLL_MS = 30000;
  const openedAt = Date.now();

  let history = null;
  let sawRunning = false;
  let readyUntil = 0;
  let poll = null;
  let registered = false;

  const T = (key, text) => {
    try { const value = root.PlatformLanguage?.text?.(key, text); if (value) return value; } catch (_) { /* fallback */ }
    return text;
  };
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));

  function minutesLeft(h) {
    const started = Date.parse(h.started_at || '');
    if (!Number.isFinite(started) || !h.total || h.done < 5) return null;
    const perProject = (Date.now() - started) / h.done;
    return Math.max(1, Math.round((perProject * (h.total - h.done)) / 60000));
  }

  function entries() {
    const h = history;
    if (!h) return [];
    const base = { source: SOURCE, key: 'demo_history', surfaces: ['topbar'], state: 'active', dismissible: { topbar: false }, priority: 1000 };
    if (h.status === 'running') {
      const left = minutesLeft(h);
      return [{
        ...base, id: 'attention_demo_history_running', tone: 'primary', state: 'waiting',
        title: T('dh_notice_running_title', "Still building sample data, don't edit yet"),
        body: fill(left == null ? (h.total ? T('dh_notice_running_body_first', '{done} of {total} projects written, estimating time left…') : T('dh_notice_running_body_start', 'Planning the projects…'))
          : T('dh_notice_running_body', '{done} of {total} projects written, about {minutes} min left'), { done: h.done, total: h.total || '…', minutes: left })
      }];
    }
    if (h.status === 'complete' && Date.now() < readyUntil) {
      return [{ ...base, id: 'attention_demo_history_ready', tone: 'neutral', title: T('dh_notice_ready_title', 'Sample data ready'), body: fill(T('dh_notice_ready_body', '{total} projects are in. Edit away.'), { total: h.total }) }];
    }
    // A run a person stopped from the Signup Suite (development/demo-history STOPPED_BY_PERSON) was meant to stop: no banner.
    if (h.status === 'failed' && /^Stopped from the Signup Suite/.test(String(h.error || ''))) return [];
    if (h.status === 'failed' && Date.now() - Date.parse(h.finished_at || '') < RECENT_MS) {
      return [{ ...base, id: 'attention_demo_history_failed', tone: 'danger', title: T('dh_notice_failed_title', 'Sample data stopped'),
        body: fill(T('dh_notice_failed_body', 'It stopped at {done} of {total} projects. Resume it from the Signup Suite (Instances).'), { done: h.done, total: h.total || '…' }) }];
    }
    return [];
  }

  function changed() {
    if (!root.PlatformBanners?.registerClientSource) return;
    if (!registered) { registered = true; root.PlatformBanners.registerClientSource(SOURCE, entries); return; }
    root.PlatformBanners.notifySourceChanged(SOURCE);
  }

  async function read() {
    const response = await fetch(ROUTE, { credentials: 'include', headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    return payload && payload.history ? payload.history : null;
  }

  let waitingPoll = null;
  /** Idle in a sandbox organization just opened: its setup may still be going. Ask again slowly for a few minutes. */
  function waitForStart() {
    if (waitingPoll || Date.now() - openedAt > SETUP_WINDOW_MS || !root.PlatformAttention?.every) return;
    waitingPoll = root.PlatformAttention.every(SETUP_POLL_MS, () => {
      if (Date.now() - openedAt > SETUP_WINDOW_MS) { waitingPoll.stop(); waitingPoll = null; return; }
      tick();
    });
  }
  function stopWaiting() { if (waitingPoll) { waitingPoll.stop(); waitingPoll = null; } }

  async function tick() {
    let next = null;
    try { next = await read(); } catch (_) { return; /* a network blip: try again next tick */ }
    if (!next) { stop(); stopWaiting(); if (history) { history = null; changed(); } return; }
    if (next.status === 'idle') { stop(); if (history) { history = null; changed(); } waitForStart(); return; }
    stopWaiting();
    const before = history && history.status;
    const signature = history && `${history.status}:${history.done}/${history.total}`;
    history = next;
    if (next.status === 'running') sawRunning = true;
    if (next.status === 'complete' && (before === 'running' || (sawRunning && !readyUntil))) {
      readyUntil = Date.now() + READY_MS;
      setTimeout(changed, READY_MS + 50);
    }
    if (next.status !== 'running') stop();
    else if (!poll && root.PlatformAttention?.every) poll = root.PlatformAttention.every(POLL_MS, tick);
    if (signature !== `${next.status}:${next.done}/${next.total}` || next.status === 'running') changed();
  }

  function stop() { if (poll) { poll.stop(); poll = null; } }

  function boot() {
    if (!root.PlatformBanners) { setTimeout(boot, 500); return; }
    // The route answers only those who manage the company's settings: wait for the session, and ask only then.
    const may = root.Portal?.util?.mayUse?.('manage_company_settings');
    if (may === null) { root.addEventListener('fm:platform-session:updated', boot, { once: true }); return; }
    if (may === false) return;
    tick();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 600));
  else setTimeout(boot, 600);
})();

/* libraries/flows/play-widget.js
 * The `flow.play` widget (docs/architecture/flows.md, "Playing a flow from the assistant"): a flow played for the
 * person with answers filled in, which the assistant shows with flows_play. A card with the flow's name and what has
 * been chosen, and the flow itself:
 *
 *   - `display: inline`  the flow player (FirstMateFlows.mount) inside the card, starting with `answers` filled in;
 *   - `display: window`  the flow in the window it opens in anywhere in the app, opened once when the assistant asks
 *                        (and again from the card's Open). A flow its app plays itself is opened by that app's host:
 *                        FirstMateFlowPlay.registerHost(flowId, { open(config, { onProgress, onDone }) }).
 *
 * The widget's selection follows what the person chooses (`{ flow_id, done, summary, answers }`) and is confirmed when
 * they finish the flow (booked, saved, done), so the assistant hears back exactly as it does from a picker. Playing a
 * flow books or saves nothing: the person does that in the flow.
 */
(function(global){
  'use strict';
  if (global.FirstMateFlowPlay) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const source = document.currentScript?.src || new URL('/libraries/flows/play-widget.js', location.href).href;
  const L = (key, fallback) => global.PlatformLanguage?.text?.('flows', key, fallback) ?? fallback;
  const loads = new Map();
  function load(path){
    if (!loads.has(path)) loads.set(path, new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = new URL(path, source).href;
      script.onload = resolve; script.onerror = () => { loads.delete(path); script.remove(); reject(new Error(L('play_load_failed', 'This flow could not be loaded.'))); };
      document.head.append(script);
    }));
    return loads.get(path);
  }

  /* Hosts: flows whose app plays them in a window of its own (their style is booking_dialog). */
  const hosts = new Map();
  function registerHost(flowId, host){ hosts.set(clean(flowId), host); return () => { if (hosts.get(clean(flowId)) === host) hosts.delete(clean(flowId)); }; }
  // The New appointment pop-up: FirstMateBooking.open with the answers as its prefill.
  registerHost('appointment_new', {
    async open(config, { onProgress }){
      if (!global.FirstMateBooking) await load('../appointment-booking/booking.js');
      const answers = config.answers || {};
      return global.FirstMateBooking.open({ orgId: config.orgId, ...(clean(config.project_id) ? { projectId: clean(config.project_id) } : {}), prefill: answers, onProgress });
    }
  });
  // An appointment's editor (schedule_event) is played by Scheduling, which registers itself when it is on the page;
  // elsewhere it is opened there (the app opens the queued event once it has loaded).
  registerHost('schedule_event', {
    async open(config, callbacks){
      const request = { eventId: clean(config.event_id), projectId: clean(config.project_id), ...callbacks };
      // Scheduling comes forward first; an editor asked for before it has loaded opens once its items are in.
      if (global.Portal?.tabs?.activeId !== 'scheduling') global.Portal?.tabs?.activateTab?.('scheduling', false, { history: 'push', source: 'flow-play' });
      if (global.FirstMateScheduleEvent?.open) { await new Promise((resolve) => requestAnimationFrame(resolve)); return global.FirstMateScheduleEvent.open(request.eventId, request); }
      (global.__fmScheduleEventQueue ||= []).push(request);
      return null;
    }
  });

  /* What the card says has been chosen. */
  function facts(answers){
    const rows = Object.entries(answers || {}).filter(([key, value]) => value !== '' && value !== null && value !== undefined && !/(^|_)(id|at|label)$/.test(key) && !['project', 'type', 'event'].includes(key));
    return rows.slice(0, 6).map(([key, value]) => `<li><span>${esc(key.replace(/_/g, ' '))}</span><b>${esc(typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value)}</b></li>`).join('');
  }
  const CSS = `.fm-flow-play{display:flex;flex-direction:column;gap:10px;font:inherit;color:var(--text,#1d2939);background:var(--panel,#fff);border:1px solid var(--border,#e4e7ec);border-radius:12px;padding:12px 14px;min-width:0}
.fm-flow-play-head{display:flex;align-items:center;gap:10px;min-width:0}.fm-flow-play-mark{flex:none;width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:color-mix(in srgb,var(--fm-flow-color,#d93025) 14%,#fff);color:var(--fm-flow-color,#d93025)}
.fm-flow-play-head strong{flex:1;min-width:0;font-size:14px;font-weight:650;overflow-wrap:anywhere}.fm-flow-play-open{font:inherit;font-size:12px;font-weight:600;padding:7px 12px;border:1px solid var(--border,#d0d5dd);border-radius:8px;background:#fff;color:inherit;cursor:pointer}
.fm-flow-play-status{margin:0;font-size:12.5px;color:var(--muted,#667085);overflow-wrap:anywhere}.fm-flow-play-status[data-done=true]{color:#067647;font-weight:600}
.fm-flow-play ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}.fm-flow-play li{display:flex;gap:8px;font-size:12px}.fm-flow-play li span{color:var(--muted,#667085);text-transform:capitalize;min-width:72px}.fm-flow-play li b{font-weight:600;overflow-wrap:anywhere}
.fm-flow-play-inline{min-width:0}.fm-flow-play-inline:empty{display:none}`;
  function styles(){ if (document.getElementById('fm-flow-play-css')) return; const style = document.createElement('style'); style.id = 'fm-flow-play-css'; style.textContent = CSS; document.head.append(style); }
  /* Opened by this page already (a chat drawn again opens nothing). */
  const OPENED = 'fm:flow-play:opened';
  const opened = () => { try { return JSON.parse(sessionStorage.getItem(OPENED) || '[]'); } catch { return []; } };
  const markOpened = (key) => { try { sessionStorage.setItem(OPENED, JSON.stringify([key, ...opened().filter((entry) => entry !== key)].slice(0, 40))); } catch {} };

  function render(root, { data, config, context, reference, notifySelection }){
    styles();
    const target = reference.target || context.target || {};
    const orgId = clean(target.organizationId);
    const flowId = clean(config.flow_id);
    let alive = true, player = null, done = false, current = null;
    const readPlayable = async () => {
      if (data && data.flow_id === flowId) return data;
      const read = context.read || ((src, to) => global.PlatformAPI.publication.read(to.organizationId, { ...src, target: to }));
      const result = await read({ provider: 'flows', export: 'playable', args: { flow_id: flowId, ...(clean(config.project_id) ? { project_id: clean(config.project_id) } : {}) } }, { scope: 'organization', organizationId: orgId });
      if (result.status !== 'ready' || !result.value) throw new Error(result.message || L('play_unavailable', 'This flow is not available to you.'));
      return result.value;
    };
    return readPlayable().then((flow) => {
      if (!alive) return null;
      const icon = /^fa-[a-z0-9-]+$/.test(flow.icon) ? flow.icon : 'fa-diagram-project';
      const windowed = flow.window || config.display !== 'inline';
      root.innerHTML = `<section class="fm-flow-play" style="--fm-flow-color:${/^#[0-9a-f]{3,8}$/i.test(flow.color) ? flow.color : '#d93025'}" aria-label="${esc(flow.name)}"><div class="fm-flow-play-head"><span class="fm-flow-play-mark" aria-hidden="true"><i class="fas ${icon}"></i></span><strong>${esc(flow.name)}</strong>${windowed ? `<button type="button" class="fm-flow-play-open" data-flow-play-open>${esc(L('play_open', 'Open'))}</button>` : ''}</div><ul data-flow-play-facts>${facts(config.answers)}</ul><p class="fm-flow-play-status" role="status" data-flow-play-status></p><div class="fm-flow-play-inline" data-flow-play-inline></div></section>`;
      const status = root.querySelector('[data-flow-play-status]'), list = root.querySelector('[data-flow-play-facts]');
      /* Reports what is chosen: the widget's selection, confirmed once the flow is finished. */
      const progress = ({ answers = {}, done: finished = false, summary = '' } = {}) => {
        if (!alive) return;
        const plain = Object.fromEntries(Object.entries(answers || {}).filter(([key, value]) => /^[a-z][a-z0-9_]{0,63}$/.test(key) && (value === null || ['string', 'number', 'boolean'].includes(typeof value)))
          .slice(0, 40).map(([key, value]) => [key, typeof value === 'string' ? value.replace(/[<>]/g, '').slice(0, 300) : value]));
        done = done || finished === true;
        current = { flow_id: flowId, done, summary: clean(summary).replace(/[<>]/g, '').slice(0, 300), answers: plain };
        // A host's summary says what was chosen in words; only a flow without one lists its answers.
        list.innerHTML = current.summary ? '' : facts({ ...(config.answers || {}), ...plain });
        status.textContent = current.summary; status.dataset.done = String(done);
        notifySelection(current, { confirmed: done, label: `${flow.name}: ${current.summary || (done ? L('play_done', 'done') : '')}`.slice(0, 120) });
      };
      const callbacks = { orgId, onProgress: progress, onDone: (summary) => progress({ ...(current || {}), done: true, summary: clean(summary) || current?.summary || L('play_done', 'Done') }) };
      async function openWindow(){
        try {
          const host = hosts.get(flowId);
          if (host) { await host.open({ ...config, orgId }, callbacks); return; }
          if (!global.FirstMateFlows?.open) await load('flow-player.js');
          global.FirstMateFlows.open(flowId, { projectId: clean(config.project_id), prefill: config.answers || {}, label: flow.name, icon: flow.icon,
            onAnswers: (answers) => progress({ answers, summary: '' }), onDone: (view) => progress({ answers: view?.run?.answers || current?.answers || {}, done: true, summary: L('play_finished', 'Finished') }) });
        } catch (error) { if (alive) status.textContent = error.message || L('play_load_failed', 'This flow could not be loaded.'); }
      }
      root.querySelector('[data-flow-play-open]')?.addEventListener('click', () => void openWindow());
      if (windowed) {
        // Opened once, when the assistant has just asked (not when an old conversation is drawn again).
        const key = `${flowId}:${clean(config.requested_at)}`;
        const fresh = Date.now() - new Date(config.requested_at).getTime() < 120000;
        if (fresh && !opened().includes(key)) { markOpened(key); void openWindow(); }
      } else {
        const inline = root.querySelector('[data-flow-play-inline]');
        const mount = () => {
          if (!alive) return;
          player = global.FirstMateFlows.mount(inline, { flowId, surface: 'panel', projectId: clean(config.project_id) || undefined, prefill: config.answers || {},
            onAnswers: (answers) => progress({ answers, summary: '' }), onDone: (view) => progress({ answers: view?.run?.answers || current?.answers || {}, done: true, summary: L('play_finished', 'Finished') }) });
        };
        if (global.FirstMateFlows?.mount) mount(); else load('flow-player.js').then(mount, (error) => { if (alive) status.textContent = error.message; });
      }
      return {
        selection: () => current,
        serialize: () => ({}),
        destroy(){ alive = false; try { player?.destroy?.(); } catch {} root.replaceChildren(); }
      };
    });
  }

  function register(){
    const W = global.FirstMateWidgets;
    if (!W?.attachRenderer) return false;
    W.attachRenderer('flow.play', '1', render);
    return true;
  }
  global.FirstMateFlowPlay = { registerHost, hosts: () => [...hosts.keys()], host: (flowId) => hosts.get(clean(flowId)) || null };
  if (!register()) global.addEventListener('load', register, { once: true });
})(window);

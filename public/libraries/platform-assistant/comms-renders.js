/*
 * What the assistant does on the person's screen in Communications (GP-748; public/v1/comms/assistant.ts,
 * docs/architecture/global-assistant.md "Communications"): it hands a draft to the reply box and opens the calling
 * panel. Nothing is sent and nothing is dialed: the person presses Send or Call.
 *
 * A draft is offered as a cancelable `fm:comms:draft` event on the window the person is looking at (the project window
 * in front, otherwise the portal). A reply box takes it with preventDefault(). When none does, the conversation is
 * opened with the agent navigator, as platform_navigate would, and the draft is offered again for a moment.
 *
 * detail: { conversation_id, project_id?, channel, subject?, text }                    a reply
 *         { to, project_id?, contact_id?, channel, subject?, text }                     a new message
 *         channel is sms, email or webchat.
 *
 * Loaded by platform-assistant.js the first time a reply carries one of these.
 */
(function(){
  'use strict';
  if (window.PlatformCommsRenders) return;
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const EVENT = 'fm:comms:draft';
  const TIMING = { again: 150, moment: 3000 };

  /** The portal's own window: a project window's assistant runs in a frame of it. */
  function portal(){
    try { if (window.top !== window && window.top.Portal) return window.top; } catch (_) {}
    return window;
  }
  /** The project window in front of the portal, if one is. */
  function projectInFront(){
    try {
      const windows = (portal().FirstMateProjectWindows?.list?.() || []).filter((win) => win.mode !== 'minimized');
      const win = windows.find((entry) => entry.active) || windows[0], view = win?.frame?.contentWindow;
      return view?.document ? { id: clean(win.projectId), view } : null;
    } catch (_) { return null; }
  }
  /** Offers the draft where the person is looking. True when a reply box took it. */
  function offer(detail){
    const view = projectInFront()?.view || portal();
    try { return !view.dispatchEvent(new view.CustomEvent(EVENT, { cancelable: true, detail: { ...detail } })); }
    catch (error) { console.warn('[assistant] draft hand-over failed', error); return false; }
  }
  async function offerForAMoment(detail){
    const until = Date.now() + TIMING.moment;
    do { if (offer(detail)) return true; await sleep(TIMING.again); } while (Date.now() < until);
    return false;
  }
  /** Where the draft's reply box is, nearest first. */
  function places(detail){
    const project = clean(detail.project_id), conversation = clean(detail.conversation_id), out = [];
    // In that project's window already, or a new message about a project: its Comms tab. Otherwise the inbox.
    if (project && (projectInFront()?.id === project || !conversation)) out.push({ project_id: project, tab: 'comms' });
    if (conversation) out.push({ app: 'portal.chat', place: { chatConversation: conversation } });
    else if (!project) out.push({ app: 'portal.chat' });
    return out;
  }
  async function draft(render, navigate){
    const detail = object(render.draft);
    if (!clean(detail.text)) return false;
    if (offer(detail)) return true;
    for (const target of places(detail)) {
      const [result] = await navigate([{ type: 'platform_navigate', target }]).catch(() => []);
      // The person took over on the way: they are somewhere else on purpose.
      if (result?.reason === 'interrupted') return false;
      if (result?.arrived && await offerForAMoment(detail)) return true;
    }
    return false;
  }
  /** Opens the calling panel with one person in it. Only CustomerPhone.open's preparation: the call starts on the person's press. */
  async function openCall(render){
    const call = object(render.call), front = projectInFront(), root = portal();
    if (!clean(call.customer_number)) return false;
    const input = { ...call };
    if (front && front.id === clean(call.project_id) && front.view.Portal?.ProjectCallTray) return (await front.view.Portal.ProjectCallTray.open(input)) !== false;
    const tray = root.Portal?.CallTray || await root.Portal?.PhoneTray?.ensureCallTray?.();
    if (tray) return (await tray.open(input)) !== false;
    if (!root.Portal?.CustomerPhone?.open) return false;
    return (await root.Portal.CustomerPhone.open(input)) !== false;
  }

  let last = {};
  window.PlatformCommsRenders = Object.freeze({
    /** Plays a reply's renders in turn. `navigate(renders)` is the agent navigator's playRenders. Returns { type, ok, render } for each. */
    async play(renders, { navigate } = {}){
      const results = [];
      for (const render of renders) {
        let ok = false;
        try { ok = render.type === 'comms_draft' ? await draft(render, navigate) : await openCall(render); }
        catch (error) { console.warn(`[assistant] ${render.type} failed`, error); }
        results.push({ type: render.type, ok, render });
        last = render.type === 'comms_draft'
          ? { ...last, comms_draft: ok ? 'placed' : 'not_placed', comms_draft_for: (clean(object(render.draft).conversation_id) || clean(object(render.draft).to)).slice(0, 200) }
          : { ...last, comms_call: ok ? 'opened' : 'not_opened', comms_call_to: clean(object(render.call).customer_number).slice(0, 200) };
      }
      return results;
    },
    /** How the last ones went, for the next turn's ui_context (flat short values). */
    context: () => ({ ...last })
  });
})();

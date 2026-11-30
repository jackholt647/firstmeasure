/* libraries/flows/agentic-flow-chat.js
 *
 * The agentic flow editor's chat column (GP-363; docs/architecture/flows.md, "Dev mode", "Talking to the editor"): a
 * conversation with the shared assistant about the flow open in the editor, in the person's own thread with subject
 * `agentic-editor:<flow id>` (POST /v1/flows/organizations/:orgId/agentic/:flowId/editor/conversation; development tools
 * audience only). Ask about the flow, then have it changed: the agent saves each change at once where the flow lives
 * (marked as an in-app tweak), and `onSaved(render)` lets the editor reload it.
 *
 * While the agent works the column shows what it is doing, step by step, from the platform event stream
 * (`flows.agentic-editor.<flow id>`, PlatformRealtime.subscribe: never a stream of its own) and a running clock; a save
 * is announced there the moment it happens, before the reply.
 *
 *   mountAgenticFlowChat(el, { api, orgId, flowId, T?, onSaved?(render), where?() }) -> { destroy(), focus() }
 */

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (value) => String(value ?? '').trim();
const array = (value) => Array.isArray(value) ? value : [];

/** A reply as light markdown: paragraphs, lists, **bold** and `code`; everything escaped first. */
export function replyHtml(text) {
  const inline = (line) => esc(line).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const blocks = String(text ?? '').replace(/\r/g, '').split(/\n{2,}/).map((block) => block.split('\n'));
  return blocks.map((lines) => lines.every((line) => /^\s*([-*]|\d+\.)\s+/.test(line))
    ? `<ul>${lines.map((line) => `<li>${inline(line.replace(/^\s*([-*]|\d+\.)\s+/, ''))}</li>`).join('')}</ul>`
    : `<p>${lines.map(inline).join('<br>')}</p>`).join('');
}

/** A save the agent made, as one line ("Saved to the library (r12): shorter opening"). */
export function savedLine(render, T = (_k, f) => f) {
  const where = render?.saved_to === 'library' ? `${T('dc_afc_saved_library', 'Saved to the library')} (r${Number(render.revision) || 0})` : `${T('dc_afc_saved_org', "Saved this organization's copy")} (v${Number(render?.version) || 0})`;
  return `${where}${clean(render?.note) ? `: ${clean(render.note)}` : ''}`;
}
export const saveKey = (render) => `${clean(render?.flow_id)}:${clean(render?.saved_to)}:${Number(render?.version) || 0}:${Number(render?.revision) || 0}`;

export function mountAgenticFlowChat(el, options) {
  const { api, flowId } = options;
  const orgId = () => String(typeof options.orgId === 'function' ? options.orgId() : options.orgId || '');
  const T = options.T || ((_key, fallback) => fallback);
  const state = { thread: null, messages: [], busy: false, steps: [], started: 0, error: '', destroyed: false, saves: new Set() };
  let stopLive = null, clock = null;

  el.classList.add('fm-dc-afc');
  el.innerHTML = `<div class="fm-dc-afc-head"><strong><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ${esc(T('dc_afc_title', 'Talk to the flow'))}</strong>
      <button type="button" class="fm-dc-btn" data-afc-new>${esc(T('dc_afc_new', 'New chat'))}</button></div>
    <div class="fm-dc-afc-log" data-afc-log role="log" aria-live="polite"><p class="fm-dc-empty">${esc(T('dc_afc_loading', 'Opening the conversation…'))}</p></div>
    <div class="fm-dc-afc-replies" data-afc-replies></div>
    <form class="fm-dc-afc-compose" data-afc-form><textarea data-afc-input rows="2" placeholder="${esc(T('dc_afc_placeholder', 'Ask about this flow, or say what to change…'))}" aria-label="${esc(T('dc_afc_placeholder', 'Ask about this flow, or say what to change…'))}"></textarea>
      <button type="submit" class="fm-dc-btn fm-dc-primary" data-afc-send>${esc(T('dc_afc_send', 'Send'))}</button></form>`;
  const log = el.querySelector('[data-afc-log]');
  const input = el.querySelector('[data-afc-input]');
  const path = (suffix) => `/v1/flows/organizations/${encodeURIComponent(orgId())}/agentic/${encodeURIComponent(flowId)}${suffix}`;

  async function open(fresh = false) {
    state.error = '';
    try {
      const answer = await api(path('/editor/conversation'), { method: 'POST', body: fresh ? { fresh: true } : {} });
      state.thread = answer.thread || null;
      state.messages = array(answer.messages);
      // Saves already in the conversation are not announced again.
      state.messages.forEach((message) => array(message?.data?.renders).forEach((render) => { if (render?.type === 'agentic_editor_saved') state.saves.add(saveKey(render)); }));
    } catch (error) { state.error = error.status === 403 || error.status === 404 ? T('dc_afc_denied', 'The flow chat is for the development tools audience, on development.') : error.message; }
    draw();
  }

  function messageHtml(message) {
    const role = clean(message?.role);
    if (role !== 'user' && role !== 'assistant') return '';
    const saves = array(message?.data?.renders).filter((render) => render?.type === 'agentic_editor_saved');
    const steps = array(message?.data?.trace).filter((entry) => entry?.tool && entry.tool !== 'model' && entry.tool !== 'report_result');
    return `<div class="fm-dc-afc-msg is-${role}">${role === 'assistant' ? replyHtml(message.content) : `<p>${esc(message.content).replace(/\n/g, '<br>')}</p>`}
      ${saves.map((render) => `<span class="fm-dc-afc-saved"><i class="fas fa-check" aria-hidden="true"></i> ${esc(savedLine(render, T))}</span>`).join('')}
      ${steps.length ? `<details class="fm-dc-afc-trace"><summary>${esc(T('dc_afc_steps', 'What it did'))} (${steps.length})</summary><ul>${steps.map((entry) => `<li>${esc(entry.tool)}${entry.ok === false ? ' ✗' : ''}</li>`).join('')}</ul></details>` : ''}</div>`;
  }
  function workingHtml() {
    const seconds = Math.max(0, Math.round((Date.now() - state.started) / 1000));
    return `<div class="fm-dc-afc-msg is-assistant is-working" data-afc-working><p class="fm-dc-afc-status"><span class="fm-dc-afc-dots" aria-hidden="true"><i></i><i></i><i></i></span> ${esc(state.steps.length ? T('dc_afc_working', 'Working') : T('dc_afc_thinking', 'Thinking'))} · ${seconds}s</p>
      ${state.steps.length ? `<ol class="fm-dc-afc-steps">${state.steps.map((step) => `<li class="is-${esc(step.state)}">${step.state === 'running' ? '<i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>' : step.state === 'failed' ? '<i class="fas fa-xmark" aria-hidden="true"></i>' : step.state === 'text' ? '<i class="fas fa-comment" aria-hidden="true"></i>' : '<i class="fas fa-check" aria-hidden="true"></i>'} ${esc(step.label)}${step.detail ? `<small>${esc(step.detail)}</small>` : ''}</li>`).join('')}</ol>` : ''}</div>`;
  }
  function draw() {
    if (state.destroyed) return;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = state.error && !state.thread ? `<p class="fm-dc-error">${esc(state.error)}</p>`
      : `${state.messages.map(messageHtml).join('')}${state.busy ? workingHtml() : ''}${state.error ? `<p class="fm-dc-error">${esc(state.error)}</p>` : ''}`;
    if (atBottom || state.busy) log.scrollTop = log.scrollHeight;
    const last = [...state.messages].reverse().find((message) => clean(message?.role) === 'assistant');
    const replies = !state.busy && clean(state.messages.at(-1)?.role) === 'assistant' ? array(last?.data?.suggested_replies).slice(0, 4) : [];
    el.querySelector('[data-afc-replies]').innerHTML = replies.map((reply) => `<button type="button" class="fm-dc-btn" data-afc-reply="${esc(reply)}">${esc(reply)}</button>`).join('');
    el.querySelector('[data-afc-send]').disabled = state.busy || !state.thread;
    el.querySelector('[data-afc-new]').disabled = state.busy;
  }
  const redrawWorking = () => { const node = log.querySelector('[data-afc-working]'); if (node) { node.outerHTML = workingHtml(); log.scrollTop = log.scrollHeight; } };

  // ── What the agent is doing, from the one event stream ─────────────────
  function watch() {
    try { stopLive?.(); } catch (_) {}
    stopLive = null;
    const realtime = window.PlatformRealtime;
    if (!realtime?.subscribe || !orgId()) return;
    stopLive = realtime.subscribe(orgId(), `flows.agentic-editor.${flowId}`, (message) => {
      const data = message?.payload || {};
      if (state.destroyed || data.flow_id !== flowId || !state.busy || Number(data.at) < state.started - 2000) return;
      if (data.kind === 'tool_start') state.steps.push({ name: data.name, label: clean(data.label), state: 'running' });
      else if (data.kind === 'tool_end') {
        const step = state.steps.find((entry) => entry.name === data.name && entry.state === 'running');
        if (step) { step.state = data.ok === false ? 'failed' : 'done'; if (data.detail) step.detail = clean(data.detail); }
      } else if (data.kind === 'text' && clean(data.label)) state.steps.push({ label: clean(data.label).slice(0, 240), state: 'text' });
      else if (data.kind === 'saving' || data.kind === 'refused') state.steps.push({ label: clean(data.label), detail: clean(data.detail), state: data.kind === 'refused' ? 'failed' : 'done' });
      else if (data.kind === 'saved') { state.steps.push({ label: clean(data.label), state: 'done' }); announce(data.render); }
      redrawWorking();
    });
  }
  function announce(render) {
    if (!render || render.type !== 'agentic_editor_saved' || state.saves.has(saveKey(render))) return;
    state.saves.add(saveKey(render));
    try { options.onSaved?.(render); } catch (error) { console.warn('[agentic-flow-chat] reload failed', error); }
  }

  async function send(text) {
    text = clean(text);
    if (!text || state.busy || !state.thread) return;
    state.busy = true; state.steps = []; state.started = Date.now(); state.error = '';
    state.messages.push({ role: 'user', content: text });
    input.value = '';
    draw();
    clock = setInterval(redrawWorking, 1000);
    try {
      const answer = await api(`/v1/agents/organizations/${encodeURIComponent(orgId())}/agents/assistant/threads/${encodeURIComponent(state.thread.id)}/messages`, { method: 'POST', body: { message: text } });
      if (state.destroyed) return;
      const reply = answer.assistant_message || { role: 'assistant', content: T('dc_afc_no_reply', 'No reply came back.') };
      state.messages[state.messages.length - 1] = answer.user_message || state.messages.at(-1);
      state.messages.push(reply);
      array(answer.renders).forEach(announce);
    } catch (error) {
      state.error = error.message || T('dc_afc_failed', 'The agent could not answer.');
    } finally {
      clearInterval(clock); clock = null;
      state.busy = false;
      draw();
    }
  }

  function onSubmit(event) { event.preventDefault(); send(input.value); }
  function onKey(event) { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(input.value); } }
  function onClick(event) {
    const reply = event.target.closest('[data-afc-reply]');
    if (reply) return send(reply.dataset.afcReply);
    if (event.target.closest('[data-afc-new]')) { state.messages = []; draw(); open(true); }
  }
  el.querySelector('[data-afc-form]').addEventListener('submit', onSubmit);
  input.addEventListener('keydown', onKey);
  el.addEventListener('click', onClick);
  watch();
  open();
  return {
    focus: () => input.focus(),
    send,
    get state() { return state; },
    destroy() {
      state.destroyed = true;
      clearInterval(clock);
      try { stopLive?.(); } catch (_) {}
      el.removeEventListener('click', onClick);
      el.innerHTML = '';
    }
  };
}

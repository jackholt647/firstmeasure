/* A request to FirstMate in the conversation (docs/architecture/product-requests.md, "The assistant"): the one form
 * (libraries/product-requests/requests.js) filled in by the assistant, for the person to check and send. Which draft it
 * is comes with it (config.draft_id), so once that draft was sent, from here, from another device or by the assistant,
 * it shows as sent wherever it is drawn and cannot be sent again. The form is drawn by its own library; only the sent
 * line is drawn here. */
(function(global){
  'use strict';
  const text = (value) => String(value ?? '').trim();
  const t = (key, english) => global.PlatformLanguage?.text?.('product-requests', `requests_widget_${key}`, english) ?? english;
  const live = new Set();
  const CSS = `.fmrw{min-width:0;scroll-margin-bottom:32px;color:var(--fm-text,#101828)}.fmrw:focus{outline:0}.fmrw[data-moving]{overflow:hidden}
.fmrw-line{display:flex;gap:10px;align-items:flex-start;padding:4px 0;font-size:13px;line-height:1.5}
.fmrw-line>i{flex:none;margin-top:3px;font-size:14px;color:var(--fm-success,#067647)}.fmrw-line[data-state=older]>i,.fmrw-line[data-state=older] b{color:var(--fm-text-3,#667085)}
.fmrw-line>div{flex:1;min-width:0}.fmrw-line b{font-weight:600}.fmrw-line small{margin-left:8px;font-size:12px;color:var(--fm-text-3,#667085);white-space:nowrap}
.fmrw-line p{margin:2px 0 0;max-height:9em;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--fm-text-2,#344054)}`;
  function styles(){
    if (document.getElementById('fm-request-widget-css')) return;
    const style = document.createElement('style'); style.id = 'fm-request-widget-css'; style.textContent = CSS; document.head.append(style);
  }
  const element = (tag, content, className) => { const node = document.createElement(tag); if (content) node.textContent = content; if (className) node.className = className; return node; };
  function line(state, icon, title, sent = {}){
    const row = element('div', '', 'fmrw-line'), body = element('div'), mark = element('i', '', `fa-solid ${icon}`);
    row.dataset.state = state; mark.setAttribute('aria-hidden', 'true'); body.setAttribute('role', 'status');
    body.append(element('b', title));
    if (sent.sent_at) { const at = element('small', new Date(sent.sent_at).toLocaleString(undefined, { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })); body.append(at); }
    if (sent.attachments) { const files = element('small'), clip = element('i', '', 'fa-solid fa-paperclip'); clip.setAttribute('aria-hidden', 'true'); files.append(clip, ` ${sent.attachments}`); body.append(files); }
    if (sent.text) body.append(element('p', sent.text));
    row.append(mark, body);
    return row;
  }

  async function render(host, { config, context, reference, notifySelection }){
    styles();
    const orgId = text(reference.target?.organizationId || context.target?.organizationId), place = element('div', '', 'fmrw');
    let alive = true, form = null, state = '', edited = false, settled = false;
    host.append(place);
    const chosen = () => ({ sent:settled, edited:!settled && state === 'form' && edited }), tell = () => notifySelection(chosen());
    const readSent = async () => {
      const source = { provider:'product-requests', export:'sent', args:{ draft_id:config.draft_id } }, target = { scope:'organization', organizationId:orgId };
      const read = context.read || ((from, to) => global.PlatformAPI.publication.read(to.organizationId, { ...from, target:to }));
      const result = await read(source, target);
      return result?.status === 'ready' ? result.value?.[0] || null : null;
    };
    /* Puts `fill` in the place, growing or shrinking from what was there. */
    function change(next, fill){
      const before = state ? place.offsetHeight : 0, focused = place.contains(document.activeElement);
      state = next; form?.destroy?.(); form = null; place.replaceChildren(); fill();
      // Whoever pressed Send stays where they were on the page, not at its top.
      if (focused) { place.tabIndex = -1; place.focus({ preventScroll:true }); }
      if (!before || !place.animate || global.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      place.dataset.moving = '';
      const move = place.animate([{ height:`${before}px`, opacity:.35 }, { height:`${place.offsetHeight}px`, opacity:1 }], { duration:240, easing:'cubic-bezier(.2,.8,.2,1)' });
      move.onfinish = move.oncancel = () => delete place.dataset.moving;
    }
    const entry = {
      draft:config.draft_id, at:text(config.drafted_at),
      /* This draft was sent, here or in another place showing it. Its last wording says so; an earlier one stays quiet. */
      sent(request){
        if (!alive) return;
        settled = true;
        if (others().some((other) => other.at > entry.at)) entry.older();
        else if (state !== 'sent') change('sent', () => place.append(line('sent', 'fa-circle-check', t('sent', 'Sent to FirstMate'), request)));
        tell();
      },
      /* A later wording of the same draft is on the page: only that one can be sent. */
      older(){ if (!alive || state === 'older') return; change('older', () => place.append(line('older', 'fa-arrow-down', t('newer', 'Changed below')))); tell(); }
    };
    const others = () => [...live].filter((other) => other !== entry && other.draft === entry.draft);
    const done = (request) => { entry.sent(request); for (const other of others()) other.sent(request); };
    /* The form's file is not in the page until someone reaches for it; Help knows the way where it is on the page. */
    async function formLibrary(){
      if (!global.FirstMateRequests) await (global.FirstMateHelp?.requests?.() ?? global.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/product-requests/requests.js']));
      return global.FirstMateRequests;
    }
    async function openForm(){
      const library = await formLibrary().catch(() => null);
      if (!alive) return;
      if (!library?.mount) throw Error(t('unavailable', 'This form is unavailable here.'));
      change('form', () => {
        const box = element('div'); place.append(box);
        form = library.mount(box, {
          place:'assistant', type:config.type, text:config.text, title:config.title, media_ids:config.media_ids || [],
          context:Object.fromEntries(['draft_id', 'app', 'tab', 'screen', 'project_id'].filter((key) => config[key]).map((key) => [key, config[key]])),
          onChange(value){ const now = !!value && (text(value.text) !== text(config.text) || text(value.type) !== text(config.type)); if (now !== edited) { edited = now; tell(); } },
          onSent:(request) => done({ text:config.text, sent_at:new Date().toISOString(), ...request })
        });
      });
      tell(); keepInView();
    }
    /* The form draws itself after the conversation has scrolled to its end: just written, its Send button is brought in. */
    function keepInView(){
      if (!(Math.abs(Date.now() - Date.parse(entry.at)) < 60000) || !global.ResizeObserver) return;
      const observer = new ResizeObserver(() => { if (state === 'form') place.scrollIntoView({ block:'nearest' }); }), stop = () => observer.disconnect();
      observer.observe(place); place.addEventListener('pointerdown', stop, { once:true }); place.addEventListener('input', stop, { once:true }); setTimeout(stop, 1500);
    }
    live.add(entry);
    // Not knowing whether it was sent is no reason to hold the form back: one draft is one request on the server too.
    const sent = await readSent().catch(() => null);
    if (alive) {
      for (const other of others()) if (other.at < entry.at) other.older();
      if (sent) done(sent);
      else if (others().some((other) => other.at > entry.at)) entry.older();
      else await openForm();
    }
    return {
      async refresh(){ if (settled) return; const request = await readSent(); if (request) done(request); },
      selection:chosen,
      destroy(){ alive = false; live.delete(entry); form?.destroy?.(); form = null; host.replaceChildren(); }
    };
  }
  global.FirstMateWidgets.attachRenderer('product-requests.form', '1', render);
})(window);

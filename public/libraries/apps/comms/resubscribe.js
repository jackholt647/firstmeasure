/* public/libraries/apps/comms/resubscribe.js
 *
 * Putting someone who opted out of texts back (GP-745; docs/architecture/sms-compliance.md, "Resubscribing"): one
 * dialog for a conversation, a new text and the Do not text list. The server writes what has to be confirmed
 * (messaging/resubscribe.ts) and stores exactly the words shown here, so they are drawn as they came and never
 * rewritten in the browser.
 *
 *   FirstMateSmsResubscribe.open({ orgId, numbers }) -> the new `sms_status`, or null when it was closed
 *
 * It is a modal <dialog>, so it lies over whatever window it was opened from; a sheet from the bottom on a phone.
 */
(function(root){
  'use strict';
  if (root.FirstMateSmsResubscribe) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const t = (key, fallback, values) => root.PlatformLanguage?.text?.('comms', key, fallback, values) ?? fallback.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? '');
  const fa = (icon) => `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
  const phone = (value) => root.Portal?.PhoneTray?.formatPhone?.(value) || clean(value).replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
  const day = (value) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString(root.PlatformLanguage?.locale || undefined, { month:'short', day:'numeric', year:'numeric' }) : '';
  const METHODS = () => ({ phone:['fa-phone', t('resub_phone', 'By phone')], in_person:['fa-handshake', t('resub_in_person', 'In person')], email:['fa-envelope', t('resub_email', 'By email')], written:['fa-pen', t('resub_written', 'In writing')] });
  const WHY = () => ({ inbound_stop:t('resub_replied_stop', 'Replied STOP'), provider_block:t('resub_carrier', 'Blocked by the carrier'), staff:t('resub_by_team', 'Added by your team') });

  function styles(){
    if (document.getElementById('fmrs-css')) return;
    const style = document.createElement('style'); style.id = 'fmrs-css';
    style.textContent = `
.fmrs{--ease:cubic-bezier(.2,.8,.2,1);width:min(440px,calc(100vw - 24px));max-width:none;max-height:min(720px,calc(100dvh - 24px));padding:0;border:0;border-radius:16px;overflow:hidden;background:var(--fm-elevated,var(--fm-surface,#fff));color:var(--fm-text,#101828);box-shadow:var(--fm-shadow-lg,0 24px 60px rgba(15,23,42,.28));font-size:13.5px;line-height:1.45;text-align:left}
.fmrs[open]{display:flex;flex-direction:column;animation:fmrs-in .22s var(--ease)}
.fmrs::backdrop{background:rgba(15,23,42,.42);animation:fmrs-fade .2s ease-out}
.fmrs.is-leaving{animation:fmrs-out .14s ease-in both}.fmrs.is-leaving::backdrop{animation:fmrs-unfade .14s ease-in both}
.fmrs *{box-sizing:border-box}.fmrs button,.fmrs input{font:inherit;color:inherit;margin:0}.fmrs button{cursor:pointer}
.fmrs :focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:2px}
.fmrs header{flex:none;display:flex;align-items:center;gap:10px;padding:14px 12px 10px 18px}
.fmrs h2{flex:1;min-width:0;margin:0;font-size:16px;line-height:1.3;font-weight:680;color:inherit}
.fmrs-x{flex:none;display:grid;place-items:center;width:34px;height:34px;border:0;border-radius:9px;background:none;color:var(--fm-text-3,#667085)}
.fmrs-x:hover{background:var(--fm-hover,#f2f4f7)}
.fmrs-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;display:grid;gap:14px;align-content:start;padding:2px 18px 16px}
.fmrs-who{display:grid;gap:6px}
.fmrs-who div{display:flex;align-items:center;gap:9px;min-width:0}.fmrs-who i{flex:none;width:16px;text-align:center;color:var(--fm-danger,#b42318)}
.fmrs-who b{font-weight:650;white-space:nowrap}.fmrs-who span{min-width:0;color:var(--fm-text-3,#667085)}
.fmrs-carrier{display:flex;gap:10px;padding:10px 12px;border-radius:10px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708);font-weight:600}
.fmrs-carrier i{margin-top:3px}
.fmrs fieldset{min-width:0;margin:0;padding:0;border:0}.fmrs legend{padding:0;margin:0 0 7px;font-weight:650}
.fmrs-ways{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.fmrs-ways label{position:relative;display:grid;justify-items:center;gap:5px;padding:10px 4px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;font-size:12.5px;font-weight:600;text-align:center;color:var(--fm-text-2,#344054);cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.fmrs-ways i{font-size:14px;color:var(--fm-text-3,#667085);transition:color .15s}
.fmrs-ways input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:inherit}
.fmrs-ways label:hover{background:var(--fm-hover,#f2f4f7)}
.fmrs-ways label:has(:checked){border-color:var(--primary,#d93025);background:color-mix(in srgb,var(--primary,#d93025) 8%,transparent);color:var(--primary-readable,var(--primary,#d93025))}
.fmrs-ways label:has(:checked) i{color:inherit}.fmrs-ways label:has(:focus-visible){outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:2px}
.fmrs-note{width:100%;min-height:38px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff)}
.fmrs-says{display:grid;gap:2px;padding:4px 12px;border-radius:12px;background:var(--fm-surface-2,#f8fafc)}
.fmrs-says label{display:flex;gap:11px;padding:9px 0;cursor:pointer}.fmrs-says label+label{border-top:1px solid var(--fm-border,#e4e7ec)}
.fmrs-says input{flex:none;width:19px;height:19px;margin:1px 0 0;accent-color:var(--primary,#d93025);cursor:inherit}
.fmrs footer{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid var(--fm-border,#e4e7ec)}
.fmrs-error{flex:1;min-width:0;color:var(--fm-danger,#b42318);font-weight:600;font-size:12.5px}
.fmrs-btn{flex:none;min-height:38px;padding:0 15px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);font-weight:650;transition:opacity .15s,background .15s}
.fmrs .fmrs-go{border-color:transparent;background:var(--primary,#d93025);color:var(--on-primary,#fff)}.fmrs-go:disabled{opacity:.42;cursor:default}
.fmrs-wait{display:grid;place-items:center;min-height:180px;color:var(--fm-text-3,#667085)}
@media (max-width:600px){
  .fmrs{width:100%;max-height:92dvh;margin:auto 0 0;border-radius:18px 18px 0 0}.fmrs[open]{animation-name:fmrs-up}.fmrs.is-leaving{animation-name:fmrs-down}
  .fmrs-ways{grid-template-columns:repeat(2,minmax(0,1fr))}.fmrs-ways label{display:flex;justify-content:center;align-items:center;min-height:44px}
  .fmrs-note{min-height:44px;font-size:16px}.fmrs footer{flex-wrap:wrap;padding-bottom:calc(12px + env(safe-area-inset-bottom))}.fmrs-error:not(:empty){flex-basis:100%}.fmrs-btn{flex:1;min-height:46px}
}
@keyframes fmrs-in{from{opacity:0;transform:translateY(8px) scale(.98)}}@keyframes fmrs-out{to{opacity:0;transform:translateY(6px) scale(.98)}}
@keyframes fmrs-up{from{transform:translateY(100%)}}@keyframes fmrs-down{to{transform:translateY(100%)}}
@keyframes fmrs-fade{from{opacity:0}}@keyframes fmrs-unfade{to{opacity:0}}
@media (prefers-reduced-motion:reduce){.fmrs,.fmrs::backdrop{animation-duration:.01ms!important}}`;
    document.head.appendChild(style);
  }

  function body(found){
    const why = WHY(), ways = METHODS(), carrier = found.numbers.some((number) => number.carrier_block);
    return `<div class="fmrs-who">${found.numbers.map((number) => `<div>${fa('fa-ban')}<b>${esc(phone(number.phone_number))}</b><span>${esc([why[number.source] || why.staff, day(number.opted_out_at)].filter(Boolean).join(' · '))}</span></div>`).join('')}</div>
      ${carrier ? `<div class="fmrs-carrier" role="note">${fa('fa-triangle-exclamation')}<span>${esc(t('resub_carrier_note', 'The carrier blocks them too. Texts only arrive once they text START to your number.'))}</span></div>` : ''}
      <fieldset><legend>${esc(t('resub_how', 'How did they give permission?'))}</legend><div class="fmrs-ways">${found.methods.filter((id) => ways[id]).map((id) => `<label><input type="radio" name="fmrs-method" value="${esc(id)}">${fa(ways[id][0])}<span>${esc(ways[id][1])}</span></label>`).join('')}</div></fieldset>
      <input class="fmrs-note" data-note maxlength="500" autocomplete="off" placeholder="${esc(t('resub_note', 'Note (optional)'))}" aria-label="${esc(t('resub_note', 'Note (optional)'))}">
      <div class="fmrs-says">${found.statements.map((statement) => `<label><input type="checkbox" data-statement="${esc(statement.id)}"><span>${esc(statement.text)}</span></label>`).join('')}</div>`;
  }

  let opened = null;
  function open({ orgId, numbers }){
    if (opened) return opened;
    styles();
    opened = new Promise((resolve) => {
      const from = document.activeElement, box = document.createElement('dialog'), api = root.CommsAPI.sms.resubscribe;
      box.className = 'fmrs';
      box.setAttribute('aria-labelledby', 'fmrs-title');
      box.style.fontFamily = getComputedStyle(from && from !== document.body ? from : document.body).fontFamily;
      box.innerHTML = `<header><h2 id="fmrs-title">${esc(t('resub_title', 'Resubscribe to texts'))}</h2><button type="button" class="fmrs-x" data-close aria-label="${esc(t('kit_close', 'Close'))}">${fa('fa-xmark')}</button></header>
        <div class="fmrs-body"><div class="fmrs-wait" role="status">${fa('fa-circle-notch fa-spin')}</div></div>
        <footer><span class="fmrs-error" role="alert"></span><button type="button" class="fmrs-btn" data-close>${esc(t('kit_cancel', 'Cancel'))}</button><button type="button" class="fmrs-btn fmrs-go" data-go disabled>${esc(t('resub_go', 'Resubscribe'))}</button></footer>`;
      const at = (selector) => box.querySelector(selector), go = at('[data-go]'), error = at('.fmrs-error');
      let found = null, busy = false, over = false;
      const ready = () => !!found && !!at('[name=fmrs-method]:checked') && [...box.querySelectorAll('[data-statement]')].every((one) => one.checked);
      const sync = () => { go.disabled = busy || !ready(); };
      function close(answer = null){
        if (over || (busy && !answer)) return;
        over = true; opened = null;
        root.removeEventListener('keydown', key, true);
        box.classList.add('is-leaving');
        setTimeout(() => { box.close(); box.remove(); if (from?.isConnected) from.focus?.({ preventScroll:true }); }, 140);
        resolve(answer);
      }
      // Before the window underneath hears it: Escape closes this, not that.
      const key = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); } };
      async function read(){
        const answer = await api.read(orgId, numbers);
        found = answer.confirmation;
        at('.fmrs-body').innerHTML = body(found);
      }
      async function confirm(){
        if (busy || !ready()) return;
        busy = true; error.textContent = ''; sync();
        try {
          const answer = await api.confirm(orgId, { phone_numbers:found.numbers.map((number) => number.phone_number), hash:found.hash, confirmed:[...box.querySelectorAll('[data-statement]:checked')].map((one) => one.dataset.statement), method:at('[name=fmrs-method]:checked').value, note:clean(at('[data-note]').value) });
          close(answer.sms_status || { state:'ok' });
          return;
        } catch (failure) {
          // They texted STOP again meanwhile, or the words changed: what is confirmed is always what is shown.
          if (failure.code === 'sms_resubscribe_changed') await read().catch(() => {});
          error.textContent = failure.message;
        }
        busy = false; sync();
      }
      box.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
      box.addEventListener('change', sync);
      box.addEventListener('pointerdown', (event) => { event.stopPropagation(); if (event.target === box) { const edge = box.getBoundingClientRect(); if (event.clientX < edge.left || event.clientX > edge.right || event.clientY < edge.top || event.clientY > edge.bottom) close(); } });
      box.addEventListener('click', (event) => { event.stopPropagation(); if (event.target.closest('[data-close]')) close(); else if (event.target.closest('[data-go]')) void confirm(); });
      root.addEventListener('keydown', key, true);
      document.body.appendChild(box);
      box.showModal();
      read().then(() => { at('[name=fmrs-method]')?.focus({ preventScroll:true }); if (!found.numbers.length) close({ state:'ok' }); }, (failure) => { at('.fmrs-body').innerHTML = ''; error.textContent = failure.message; });
    });
    return opened;
  }

  root.FirstMateSmsResubscribe = { open };
})(window);

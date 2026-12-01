/* libraries/mic-access/mic-access.js
 * The one way browser code asks for the microphone (GP-432).
 *
 *   const stream = await FirstMateMicAccess.getStream({ audio:true }, { purpose:'record an audio note' });
 *
 * getStream() asks for the microphone like getUserMedia, but when the browser or
 * the phone app refuses it does not just fail: it says why (blocked, in use, no
 * microphone), how to allow it (site settings in a browser, app settings in the
 * phone app) and offers Try again. Requests from one page go one at a time,
 * because the Android app refuses a request while another is being answered,
 * and a refusal inside the app is retried once by itself for the same reason.
 * Each failure is logged with the browser's error name so a report can tell a
 * refusal (NotAllowedError) from a busy microphone (NotReadableError).
 *
 * Errors it throws carry `code`: 'unsupported', 'insecure', 'denied', 'busy',
 * 'missing', 'failed' or 'cancelled'. A person closing the explanation throws
 * code 'cancelled' with a message containing "cancelled", which callers that
 * already ignore cancelled recordings stay quiet about.
 */
(function(root){
  'use strict';
  if (root.FirstMateMicAccess) return;

  const T = (key, fallback) => root.PlatformLanguage?.text?.('mic-access', key, fallback) ?? fallback;
  const H = (key, fallback) => root.PlatformLanguage?.htmlText?.('mic-access', key, fallback) ?? esc(fallback);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
  const sleep = (ms) => new Promise((resolve) => root.setTimeout(resolve, ms));
  const coded = (code, message, cause) => Object.assign(new Error(message), { code, cause, errorName:cause?.name || '' });

  let queue = Promise.resolve();

  function inApp(){
    return !!(root.PhoneFeatures?.isNative?.() || root.FirstMeasureNative?.postMessage || root.webkit?.messageHandlers?.firstmeasure);
  }

  async function permissionState(){
    try { return (await navigator.permissions?.query?.({ name:'microphone' }))?.state || ''; }
    catch { return ''; }
  }

  function classify(error){
    switch (error?.name) {
      case 'NotAllowedError': case 'PermissionDeniedError': return 'denied';
      case 'SecurityError': return root.isSecureContext === false ? 'insecure' : 'denied';
      case 'NotReadableError': case 'TrackStartError': case 'AbortError': return 'busy';
      case 'NotFoundError': case 'DevicesNotFoundError': return 'missing';
      case 'OverconstrainedError': case 'ConstraintNotSatisfiedError': return 'constraints';
      default: return 'failed';
    }
  }

  function plainAudio(constraints){
    return { ...constraints, audio:true };
  }

  function ensureStyles(){
    if (document.getElementById('fm-mic-access-styles')) return;
    const style = document.createElement('style');
    style.id = 'fm-mic-access-styles';
    style.textContent = `
.fm-mic-backdrop{position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.46);display:grid;place-items:center;padding:18px;box-sizing:border-box}
.fm-mic-dialog{width:min(100%,400px);border-radius:18px;background:#fff;box-shadow:0 24px 70px rgba(15,23,42,.28);padding:20px;box-sizing:border-box;color:#101828;font-family:inherit}
.fm-mic-icon{width:44px;height:44px;border-radius:13px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:19px;margin-bottom:12px}
.fm-mic-dialog h2{margin:0 0 7px;font-size:16px;font-weight:900;line-height:1.3}
.fm-mic-dialog p{margin:0 0 8px;color:#475467;font-size:13px;line-height:1.45}
.fm-mic-detail{color:#98a2b3!important;font-size:10px!important;margin-top:10px!important}
.fm-mic-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}
.fm-mic-actions button{border:0;border-radius:10px;padding:10px 14px;font:inherit;font-size:13px;font-weight:850;cursor:pointer;min-height:40px}
.fm-mic-cancel{background:#f2f4f7;color:#475467}.fm-mic-settings{background:#fff;color:#101828;box-shadow:inset 0 0 0 1px #d0d5dd}.fm-mic-retry{background:var(--primary,#d93025);color:var(--on-primary,#fff)}`;
    document.head.appendChild(style);
  }

  function copyFor(kind, state, purpose){
    const app = inApp();
    const why = purpose
      ? T('why_purpose', 'FirstMate needs your microphone to {purpose}.').replace('{purpose}', purpose)
      : T('why', 'FirstMate needs your microphone for this.');
    if (kind === 'busy') return {
      title:T('busy_title', 'Your microphone is busy'),
      body:[T('busy_body', 'Another app or call is using the microphone. Finish or close it, then try again.')],
      retry:T('retry', 'Try again')
    };
    if (kind === 'missing') return {
      title:T('missing_title', 'No microphone found'),
      body:[T('missing_body', 'Connect a microphone or headset, then try again.')],
      retry:T('retry', 'Try again')
    };
    if (app) return {
      title:T('allow_title', 'Allow the microphone'),
      body:[why, T('app_body', 'If your phone asks, choose Allow. If it does not ask, open the app settings, turn on Microphone under Permissions, then come back and try again.')],
      retry:T('retry', 'Try again'),
      settings:T('open_settings', 'Open app settings')
    };
    if (state === 'denied') return {
      title:T('blocked_title', 'The microphone is blocked'),
      body:[why, T('browser_blocked_body', 'Your browser is blocking it for this site. Open the site settings (the icon beside the web address), set Microphone to Allow, then try again.')],
      retry:T('retry', 'Try again')
    };
    return {
      title:T('allow_title', 'Allow the microphone'),
      body:[why, T('browser_prompt_body', 'Choose Allow when your browser asks. If it does not ask, open the site settings (the icon beside the web address) and set Microphone to Allow.')],
      retry:T('allow', 'Allow microphone')
    };
  }

  // Resolves 'retry' or 'cancel'. Shown in the document that asked, so a
  // project window frame explains inside itself.
  function explain(kind, state, error, options){
    ensureStyles();
    const copy = copyFor(kind, state, options.purpose);
    return new Promise((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'fm-mic-backdrop';
      backdrop.innerHTML = `<section class="fm-mic-dialog" role="alertdialog" aria-modal="true" aria-labelledby="fm-mic-title">
        <div class="fm-mic-icon" aria-hidden="true"><i class="fas fa-microphone-slash"></i></div>
        <h2 id="fm-mic-title">${esc(copy.title)}</h2>
        ${copy.body.map((line) => `<p>${esc(line)}</p>`).join('')}
        <p class="fm-mic-detail">${esc([error?.name, error?.message].filter(Boolean).join(': '))}</p>
        <div class="fm-mic-actions">
          <button type="button" class="fm-mic-cancel">${H('cancel', 'Cancel')}</button>
          ${copy.settings ? `<button type="button" class="fm-mic-settings">${esc(copy.settings)}</button>` : ''}
          <button type="button" class="fm-mic-retry">${esc(copy.retry)}</button>
        </div>
      </section>`;
      const finish = (choice) => {
        document.removeEventListener('keydown', onKey, true);
        options.signal?.removeEventListener?.('abort', onAbort);
        backdrop.remove();
        resolve(choice);
      };
      const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish('cancel'); } };
      const onAbort = () => finish('cancel');
      document.addEventListener('keydown', onKey, true);
      options.signal?.addEventListener?.('abort', onAbort, { once:true });
      backdrop.addEventListener('click', (event) => { if (event.target === backdrop) finish('cancel'); });
      backdrop.querySelector('.fm-mic-cancel').addEventListener('click', () => finish('cancel'));
      backdrop.querySelector('.fm-mic-retry').addEventListener('click', () => finish('retry'));
      backdrop.querySelector('.fm-mic-settings')?.addEventListener('click', () => {
        root.PhoneFeatures?.openSettings?.().catch?.(() => {});
      });
      document.body.appendChild(backdrop);
      backdrop.querySelector('.fm-mic-retry').focus();
    });
  }

  async function ask(constraints, options){
    let quietRetry = inApp();
    let current = constraints;
    for (;;) {
      if (options.signal?.aborted) throw coded('cancelled', 'Microphone request was cancelled.');
      try {
        return await navigator.mediaDevices.getUserMedia(current);
      } catch (error) {
        const kind = classify(error);
        const state = await permissionState();
        try { console.warn('[mic-access] getUserMedia failed', error?.name || 'Error', error?.message || '', { kind, permission:state || 'unknown', inApp:inApp(), frame:root !== root.top }); } catch {}
        if (kind === 'constraints' && current.audio !== true) { current = plainAudio(current); continue; }
        if (kind === 'insecure') throw coded(kind, T('insecure', 'The microphone needs a secure (https) page.'), error);
        if (kind === 'failed') throw coded(kind, T('failed', 'The microphone could not be started.'), error);
        // The Android app refuses a request while another is still being answered.
        if (quietRetry && (kind === 'denied' || kind === 'busy')) { quietRetry = false; await sleep(450); continue; }
        if (options.explain === false) {
          throw coded(kind, kind === 'busy' ? T('busy_body', 'Another app or call is using the microphone. Finish or close it, then try again.')
            : kind === 'missing' ? T('missing_title', 'No microphone found')
            : T('denied', 'Microphone access is required. Allow the microphone, then try again.'), error);
        }
        const choice = await explain(kind, state, error, options);
        if (choice !== 'retry') throw coded('cancelled', 'Microphone request was cancelled.', error);
      }
    }
  }

  function getStream(constraints = { audio:true }, options = {}){
    if (!navigator.mediaDevices?.getUserMedia) {
      return Promise.reject(coded(root.isSecureContext === false ? 'insecure' : 'unsupported',
        root.isSecureContext === false ? T('insecure', 'The microphone needs a secure (https) page.') : T('unsupported', 'This browser cannot use the microphone.')));
    }
    const run = queue.then(() => ask(constraints, options));
    queue = run.catch(() => {});
    return run;
  }

  root.FirstMateMicAccess = Object.freeze({ version:1, getStream, permissionState, classify });
})(window);

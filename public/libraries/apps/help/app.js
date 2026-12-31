/**
 * public/libraries/apps/help/app.js
 * Self-contained help & support card: Help Center, free live classes (FM-643) and the form that sends FirstMate a request
 * (libraries/product-requests/requests.js, GP-778), which loads the first time the card opens.
 * Injects its own styles + markup; uses the app's CSS custom properties
 * (--primary, --primary-rgb, --on-primary, --primary-dark) for theming.
 * It is opened by the sidebar's Help launcher (window.FirstMateHelp.toggle), which every
 * customer has (1M8-243). Its old floating "?" button covered UI such as chat composers.
 */
(function () {
  /* ── Prevent double-init ─────────────────────────────────── */
  if (document.getElementById('fmHelpWidget')) return;

  /* ── Stylesheet ──────────────────────────────────────────── */
  const css = `
    /* ----- Popup card ----- */
    #fmHelpPopup{
      position:fixed;
      bottom:24px;
      left:24px;
      z-index:2147483600;
      width:320px;
      max-width:calc(100vw - 32px);
      max-height:calc(100dvh - 24px);
      display:flex;
      flex-direction:column;
      box-sizing:border-box;
      background:var(--fm-surface,#fff);
      border-radius:18px;
      box-shadow:0 16px 48px rgba(0,0,0,.14),
                 0 2px 8px rgba(0,0,0,.06);
      overflow:hidden;
      /* start hidden */
      opacity:0;
      transform:translateY(12px) scale(.92);
      transform-origin:bottom left;
      visibility:hidden;
      pointer-events:none;
      transition:opacity .28s cubic-bezier(.4,0,.2,1),
                 transform .28s cubic-bezier(.4,0,.2,1),
                 bottom .2s ease,
                 visibility 0s linear .28s;
    }
    #fmHelpPopup.fm-open{
      visibility:visible;
      opacity:1;
      transform:translateY(0) scale(1);
      pointer-events:auto;
      transition-delay:0s;
    }
    @media(prefers-reduced-motion:reduce){ #fmHelpPopup{ transition:none; } }

    /* header bar */
    .fmHelp-header{
      background:var(--primary,#d93025);
      color:var(--on-primary,#fff);
      padding:18px 18px 16px;
      flex:none;
      display:flex;
      align-items:center;
      justify-content:space-between;
    }
    .fmHelp-header h3{
      margin:0;
      font-size:17px;
      font-weight:800;
      letter-spacing:-.15px;
    }
    .fmHelp-close{
      background:rgba(var(--on-primary-rgb,255,255,255),.18);
      border:none;
      color:var(--on-primary,#fff);
      width:30px;
      height:30px;
      border-radius:50%;
      display:flex;
      align-items:center;
      justify-content:center;
      cursor:pointer;
      font-size:20px;
      line-height:1;
      transition:background .16s ease;
      flex-shrink:0;
    }
    .fmHelp-close:hover{
      background:rgba(var(--on-primary-rgb,255,255,255),.3);
    }

    /* body: one row per way to get help */
    .fmHelp-body{
      padding:4px 18px;
      min-height:0;
      overflow:auto;
      overscroll-behavior:contain;
    }
    /* the request form: its room is kept while it loads */
    .fmHelp-request{
      min-height:208px;
      margin:0 -18px;
      padding:16px 18px 14px;
      border-top:1px solid var(--fm-border,#ececec);
      box-sizing:border-box;
    }
    .fmHelp-retry{
      display:block;
      margin:64px auto 0;
      padding:9px 14px;
      border:0;
      border-radius:9px;
      background:var(--fm-surface-3,#f2f4f7);
      color:var(--fm-text-2,#344054);
      font-size:13px;
      font-weight:700;
      cursor:pointer;
    }
    .fmHelp-link{
      display:flex;
      align-items:center;
      gap:14px;
      padding:15px 0;
      color:var(--fm-text,#222);
      font-size:14px;
      font-weight:600;
      text-decoration:none;
      transition:opacity .14s;
    }
    .fmHelp-link + .fmHelp-link{ border-top:1px solid var(--fm-border,#ececec); }
    .fmHelp-link:hover{ opacity:.78; }
    .fmHelp-link:focus-visible{ outline:2px solid var(--primary,#d93025); outline-offset:2px; border-radius:6px; }
    .fmHelp-link svg{
      width:20px;
      height:20px;
      flex-shrink:0;
      fill:none;
      stroke:currentColor;
      stroke-width:1.8;
      stroke-linecap:round;
      stroke-linejoin:round;
    }
    .fmHelp-icon{ color:var(--primary-readable,#d93025); }
    .fmHelp-label{ flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .fmHelp-link .fmHelp-go{ width:16px; height:16px; color:var(--fm-text-4,#b3b3b3); }

    /* ----- Mobile tweak ----- */
    @media(max-width:820px){
      #fmHelpPopup{
        bottom:calc(12px + var(--referral-mobile-inset,0px));
        left:10px;
        width:min(420px,calc(100vw - 20px));
        max-width:none;
        border-radius:14px;
      }
      .fmHelp-header{padding:13px 14px 11px}
      .fmHelp-header h3{font-size:15px}
      .fmHelp-close{width:28px;height:28px;font-size:18px}
      .fmHelp-body{padding:2px 14px}
      .fmHelp-request{margin:0 -14px;padding:14px 14px 12px}
      .fmHelp-link{padding:13px 0;gap:12px;font-size:13.5px}
      .fmHelp-link svg{width:18px;height:18px}
      .fmHelp-link .fmHelp-go{width:15px;height:15px}
    }
  `;

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  /* ── Markup ──────────────────────────────────────────────── */
  const wrapper = document.createElement('div');
  wrapper.id = 'fmHelpWidget';
  wrapper.innerHTML = `
    <div id="fmHelpPopup" role="dialog" aria-labelledby="fmHelpTitle" aria-hidden="true">
      <div class="fmHelp-header">
        <h3 id="fmHelpTitle">${(globalThis.PlatformLanguage?.htmlText("help","m_0db6efc53ab2ed","Need a hand?") ?? "Need a hand?")}</h3>
        <button class="fmHelp-close" id="fmHelpCloseBtn" aria-label="${(globalThis.PlatformLanguage?.htmlText("help","m_3742924668fb10","Close") ?? "Close")}">${(globalThis.PlatformLanguage?.htmlText("help","m_dd0c616953d455","&times;") ?? "&times;")}</button>
      </div>
      <div class="fmHelp-body">
        <a class="fmHelp-link" href="https://1m8.ai/help-center/" target="_blank" rel="noopener">
          <svg class="fmHelp-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/><path d="M8 7h8"/><path d="M8 11h6"/></svg>
          <span class="fmHelp-label">${(globalThis.PlatformLanguage?.htmlText("help","m_e787c575fd450b","Help Center") ?? "Help Center")}</span>
          <svg class="fmHelp-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
        </a>
        <a class="fmHelp-link" href="https://1m8.ai/classes/" target="_blank" rel="noopener">
          <svg class="fmHelp-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21.42 10.92a1 1 0 0 0-.02-1.84L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></svg>
          <span class="fmHelp-label">${(globalThis.PlatformLanguage?.htmlText("help","m_3943a4539c22f1","Free live classes") ?? "Free live classes")}</span>
          <svg class="fmHelp-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
        </a>
        <div class="fmHelp-request" data-help-request></div>
      </div>
    </div>
  `;
  document.body.appendChild(wrapper);

  /* ── Behaviour ───────────────────────────────────────────── */
  const popup = document.getElementById('fmHelpPopup');
  const close = document.getElementById('fmHelpCloseBtn');
  const requestHost = popup.querySelector('[data-help-request]');
  let open = false;
  let opener = null;

  /* Beside the launcher that opened it (the sidebar's bottom row); phones use the stylesheet's corner. */
  function place(trigger) {
    popup.style.left = popup.style.bottom = popup.style.maxHeight = '';
    if (!trigger || window.matchMedia('(max-width:820px)').matches) return;
    const rect = trigger.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const edge = trigger.closest('.sidebar')?.getBoundingClientRect().right ?? rect.right;
    const width = popup.offsetWidth || 320;
    popup.style.left = Math.max(12, Math.min(edge + 12, window.innerWidth - width - 12)) + 'px';
    const bottom = Math.max(12, window.innerHeight - rect.bottom);
    popup.style.bottom = bottom + 'px';
    popup.style.maxHeight = window.innerHeight - bottom - 12 + 'px';
  }

  /* ── The request form ────────────────────────────────────── */
  /* The one way in for Settings, its search and this card: it is not in the page until someone reaches for it. */
  let requestsLoading = null;
  function requests() {
    if (window.FirstMateRequests) return Promise.resolve(window.FirstMateRequests);
    const runtime = window.FirstMateEmbeddableApps;
    requestsLoading = requestsLoading || Promise.resolve(runtime?.need?.('FirstMateRequests'))
      .then((found) => found || runtime?.ensureFiles?.(['/libraries/product-requests/requests.js']))
      .then(() => window.FirstMateRequests || Promise.reject(new Error('The request form did not load.')))
      .finally(() => { requestsLoading = null; });
    return requestsLoading;
  }
  async function sendRequest(options) {
    try { return await (await requests()).open(options); }
    catch (error) { console.error('[help]', error); window.PlatformUI?.showToast?.(loadFailed(), '', false); return null; }
  }
  const loadFailed = () => (globalThis.PlatformLanguage?.text("product-requests","requests_form_load_failed","This did not load. Try again.") ?? "This did not load. Try again.");
  let form = null;
  function mountRequest() {
    if (form) return;
    requests().then((library) => {
      if (form) return;
      requestHost.replaceChildren();
      form = library.mount(requestHost, { place: 'help' });
    }).catch(() => {
      const again = document.createElement('button');
      again.type = 'button'; again.className = 'fmHelp-retry'; again.textContent = loadFailed();
      again.addEventListener('click', () => { requestHost.replaceChildren(); mountRequest(); });
      requestHost.replaceChildren(again);
    });
  }
  /* A phone's keyboard covers the bottom of the page: the card stands on it, no taller than what is left. */
  let onKeyboard = false;
  function standOnKeyboard() {
    const view = window.visualViewport;
    const covered = open && view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
    if (covered > 60) {
      onKeyboard = true;
      popup.style.bottom = covered + 8 + 'px';
      popup.style.maxHeight = view.height - 16 + 'px';
    } else if (onKeyboard) {
      onKeyboard = false;
      place(opener);
    }
  }
  window.visualViewport?.addEventListener('resize', standOnKeyboard);

  function show(trigger) {
    opener = trigger || null;
    window.__mobileSidebar?.close?.();
    mountRequest();
    place(opener);
    open = true;
    popup.classList.add('fm-open');
    popup.setAttribute('aria-hidden', 'false');
    opener?.setAttribute?.('aria-expanded', 'true');
  }
  function hide() {
    if (!open) return;
    open = false;
    if (popup.contains(document.activeElement)) (opener?.isConnected ? opener : document.activeElement)[opener?.isConnected ? 'focus' : 'blur']({ preventScroll: true });
    popup.classList.remove('fm-open');
    popup.setAttribute('aria-hidden', 'true');
    opener?.setAttribute?.('aria-expanded', 'false');
  }

  close.addEventListener('click', hide);

  /* Close on outside click (the launcher toggles it itself) */
  document.addEventListener('mousedown', function (e) {
    if (!open) return;
    if (popup.contains(e.target) || e.target.closest?.('[data-fm-help-open]')) return;
    hide();
  });

  /* Close on Escape */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && open) hide();
  });

  window.FirstMateHelp = {
    open: show,
    close: hide,
    toggle(trigger) { if (open) hide(); else show(trigger); },
    isOpen: () => open,
    requests,
    sendRequest
  };
})();

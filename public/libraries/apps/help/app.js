/**
 * public/libraries/apps/help/app.js
 * Self-contained help & support card: Help Center, free live classes and support@1m8.ai (FM-643).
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
      background:#fff;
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
                 transform .28s cubic-bezier(.4,0,.2,1);
    }
    #fmHelpPopup.fm-open{
      visibility:visible;
      opacity:1;
      transform:translateY(0) scale(1);
      pointer-events:auto;
    }

    /* header bar */
    .fmHelp-header{
      background:var(--primary,#d93025);
      color:var(--on-primary,#fff);
      padding:18px 18px 16px;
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
    }
    .fmHelp-link{
      display:flex;
      align-items:center;
      gap:14px;
      padding:15px 0;
      color:#222;
      font-size:14px;
      font-weight:600;
      text-decoration:none;
      transition:opacity .14s;
    }
    .fmHelp-link + .fmHelp-link{ border-top:1px solid #ececec; }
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
    .fmHelp-link .fmHelp-go{ width:16px; height:16px; color:#b3b3b3; }

    /* ----- Mobile tweak ----- */
    @media(max-width:820px){
      #fmHelpPopup{
        bottom:calc(12px + var(--referral-mobile-inset,0px));
        left:10px;
        width:min(300px,calc(100vw - 20px));
        border-radius:14px;
      }
      .fmHelp-header{padding:13px 14px 11px}
      .fmHelp-header h3{font-size:15px}
      .fmHelp-close{width:28px;height:28px;font-size:18px}
      .fmHelp-body{padding:2px 14px}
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
        <a class="fmHelp-link" href="mailto:support@1m8.ai">
          <svg class="fmHelp-icon" viewBox="0 0 24 24" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
          <span class="fmHelp-label">${(globalThis.PlatformLanguage?.htmlText("help","m_6132b3067588fe","\n            support@1m8.ai\n          ") ?? "\n            support@1m8.ai\n          ")}</span>
          <svg class="fmHelp-go" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
        </a>
      </div>
    </div>
  `;
  document.body.appendChild(wrapper);

  /* ── Behaviour ───────────────────────────────────────────── */
  const popup = document.getElementById('fmHelpPopup');
  const close = document.getElementById('fmHelpCloseBtn');
  let open = false;
  let opener = null;

  /* Beside the launcher that opened it (the sidebar's bottom row); phones use the stylesheet's corner. */
  function place(trigger) {
    popup.style.left = popup.style.bottom = '';
    if (!trigger || window.matchMedia('(max-width:820px)').matches) return;
    const rect = trigger.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const edge = trigger.closest('.sidebar')?.getBoundingClientRect().right ?? rect.right;
    const width = popup.offsetWidth || 320;
    popup.style.left = Math.max(12, Math.min(edge + 12, window.innerWidth - width - 12)) + 'px';
    popup.style.bottom = Math.max(12, window.innerHeight - rect.bottom) + 'px';
  }
  function show(trigger) {
    opener = trigger || null;
    window.__mobileSidebar?.close?.();
    place(opener);
    open = true;
    popup.classList.add('fm-open');
    popup.setAttribute('aria-hidden', 'false');
    opener?.setAttribute?.('aria-expanded', 'true');
  }
  function hide() {
    if (!open) return;
    open = false;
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
    isOpen: () => open
  };
})();

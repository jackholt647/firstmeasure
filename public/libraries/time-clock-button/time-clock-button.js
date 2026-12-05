/* public/libraries/time-clock-button/time-clock-button.js
 * The New button as the person's time clock (GP-565, docs/architecture/app-experience.md "Experience options").
 *
 * For someone whose experience option `new_button_time_clock` is on and whose Today time clock is on (the
 * `time_clock` option of `portal.crew_overview`), the portal's New button (portal/index.php, initNewMenu) hands its
 * elements to this library: Clock in; Clock out with the shift's worked time ticking, Take a break in its menu; Back
 * from break, Clock out in its menu. It is Today's time clock, not another one: the same routes through
 * CrewAPI.me.clock, and both follow `fm:crew:time-updated`.
 */
(function(root){
  if (root.FirstMateTimeClockButton) return;

  const T = (key, fallback) => root.PlatformLanguage?.text?.('crew', key, fallback) ?? fallback;
  const COPY = {
    clockIn: () => T('m_a5a3b1f08ca908', 'Clock in'),
    clockOut: () => T('m_a955f5181dc29d', 'Clock out'),
    takeBreak: () => T('m_c1ea95e8d876b1', 'Take a break'),
    backFromBreak: () => T('m_21b2fa6a20d074', 'Back from break'),
    onBreak: () => T('m_c2365f0f044b8c', 'On break'),
    clockedIn: () => T('m_410d93bf32f6bb', 'Clocked in'),
    clockedOut: () => T('m_f6e32dfe019e40', 'Clocked out'),
    timeClock: () => T('m_dbf79908eea881', 'Time clock'),
    failed: () => T('m_b2d1aaf0147f7c', 'Could not update your shift.')
  };
  const ICONS = { clock_in:'fa-circle-play', clock_out:'fa-right-from-bracket', break_start:'fa-mug-hot', break_end:'fa-play' };

  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => clean(value).replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const orgId = () => clean(root.__APP?.userOrgId || root.__APP?.orgId);

  /** Today's time clock, as the server checks it (`appOptionEnabled`). */
  function timeClockOn(){
    const entries = root.Portal?.currentUser?.appEntitlements;
    const today = Array.isArray(entries) ? entries.find((entry) => entry?.id === 'portal.crew_overview') : null;
    return !!today && today.allowed === true && !today.offered && today.option_values?.time_clock === true;
  }

  /** Whether the New button is this person's time clock. */
  function wanted(){
    return root.Portal?.appExperience?.options?.new_button_time_clock === true && timeClockOn()
      && !!orgId() && typeof root.CrewAPI?.me?.clock === 'function';
  }

  // The shift as the button needs it, from the time clock read or an action's answer.
  function shiftFrom(result){
    const value = result?.time_clock || result || {};
    const shift = value.current_shift && value.active !== false ? value.current_shift : null;
    if (!shift || clean(shift.status || 'active') !== 'active') return { state:'out', worked:0, at:Date.now() };
    return { state:shift.on_break === true ? 'break' : 'in', worked:Math.max(0, Number(shift.worked_seconds) || 0), at:Date.now() };
  }

  /** Worked seconds now: the server's figure, plus the time since it was read unless on a break. */
  const workedNow = (shift) => shift.worked + (shift.state === 'in' ? Math.max(0, Math.floor((Date.now() - shift.at) / 1000)) : 0);
  const clockText = (seconds) => {
    const total = Math.max(0, Math.floor(seconds));
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };
  const durationText = (seconds) => {
    const minutes = Math.max(0, Math.round(seconds / 60));
    return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
  };

  let parts = null;      // { wrap, btn, menu, mobileBtn, openMenu, closeMenu, closeDrawer }
  let shift = null;      // null until the first read answers
  let loading = null;
  let busy = '';
  let ticker = null;
  let refresher = null;
  let readFor = '';

  /** The actions the menu offers in this state; the first is the button's own. */
  function actions(){
    if (!shift || shift.state === 'out') return ['clock_in'];
    return shift.state === 'break' ? ['break_end', 'clock_out'] : ['clock_out', 'break_start'];
  }
  const actionLabel = (action) => ({ clock_in:COPY.clockIn, clock_out:COPY.clockOut, break_start:COPY.takeBreak, break_end:COPY.backFromBreak }[action] || COPY.timeClock)();

  function render(){
    if (!parts) return;
    const { wrap, btn, menu, mobileBtn } = parts;
    const state = shift?.state || 'out';
    const [primary] = actions();
    // Until the first read answers it says what it is, not what it will do.
    const label = shift ? actionLabel(primary) : COPY.timeClock();
    const time = state === 'out' ? '' : clockText(workedNow(shift));
    const status = state === 'break' ? COPY.onBreak() : state === 'in' ? COPY.clockedIn() : '';
    wrap.classList.add('is-time-clock');
    wrap.dataset.timeClockState = state;
    btn.dataset.newButtonMode = 'clock';
    btn.toggleAttribute('aria-busy', !!busy);
    btn.disabled = !shift || !!busy;
    btn.setAttribute('aria-haspopup', state === 'out' ? 'false' : 'menu');
    if (state === 'out') btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', time ? `${label}, ${status} ${time}` : label);
    const face = btn.querySelector('span');
    const faceHtml = `<span class="tcb-label">${esc(label)}</span>${time ? `<span class="tcb-time" data-tcb-time>${esc(time)}</span>` : ''}`;
    if (face && face.dataset.tcbFace !== faceHtml) { face.innerHTML = faceHtml; face.dataset.tcbFace = faceHtml; }
    const full = btn.querySelector('.sidebar-new-full-icon');
    if (full) full.className = `fas ${state === 'out' ? 'fa-clock' : 'fa-chevron-down'} sidebar-new-full-icon`;
    const mini = btn.querySelector('.sidebar-new-mini-icon');
    if (mini) mini.className = `fas ${state === 'break' ? 'fa-mug-hot' : state === 'in' ? 'fa-stopwatch' : 'fa-clock'} sidebar-new-mini-icon`;
    const items = actions();
    const menuHtml = state === 'out' ? '' : `<div class="tcb-menu-status" role="presentation"><span class="tcb-dot"></span><span>${esc(status)}</span><strong data-tcb-time>${esc(time)}</strong></div>${items.map((action) => `<button type="button" class="new-menu-item${action === 'clock_out' ? ' tcb-out' : ''}" role="menuitem" data-time-clock-action="${action}"${busy ? ' disabled' : ''}><i class="fas ${ICONS[action]}"></i><span>${esc(actionLabel(action))}</span></button>`).join('')}`;
    if (menu.dataset.tcbMenu !== menuHtml) { menu.innerHTML = menuHtml; menu.dataset.tcbMenu = menuHtml; }
    if (mobileBtn) {
      mobileBtn.classList.add('is-time-clock');
      mobileBtn.dataset.timeClockState = state;
      mobileBtn.disabled = !shift || !!busy;
      mobileBtn.setAttribute('aria-label', time ? `${label}, ${status} ${time}` : label);
      mobileBtn.setAttribute('data-fm-tooltip', label);
      const icon = mobileBtn.querySelector('i');
      if (icon) icon.className = `fas ${state === 'break' ? 'fa-mug-hot' : state === 'in' ? 'fa-stopwatch' : 'fa-clock'}`;
      const text = mobileBtn.querySelector('span');
      if (text) {
        const value = time || label;
        if (text.textContent !== value) text.textContent = value;
        text.toggleAttribute('data-tcb-time', !!time);
      }
    }
    syncTicker();
  }

  // Only the seconds change while the shift runs: write just the time, and only while someone sees the page.
  function tick(){
    if (!parts || !shift || shift.state !== 'in') return;
    const time = clockText(workedNow(shift));
    for (const node of [...parts.btn.querySelectorAll('[data-tcb-time]'), ...parts.menu.querySelectorAll('[data-tcb-time]'), ...(parts.mobileBtn?.querySelectorAll('[data-tcb-time]') || [])]) {
      if (node.textContent !== time) node.textContent = time;
    }
  }
  function syncTicker(){
    const running = !!parts && shift?.state === 'in';
    if (running && !ticker) ticker = root.PlatformAttention?.every?.(1000, tick, { onShow:true }) || null;
    if (!running && ticker) { ticker.stop(); ticker = null; }
  }

  async function read(){
    const id = orgId();
    if (!id) return;
    loading ||= root.CrewAPI.me.timeClock(id).then((result) => {
      if (orgId() !== id) return;
      shift = shiftFrom(result);
      readFor = id;
    }).catch(() => {
      // Without an answer the button still clocks in; the server refuses what does not fit the shift.
      if (!shift) shift = { state:'out', worked:0, at:Date.now() };
    }).finally(() => { loading = null; render(); });
    return loading;
  }

  async function run(action){
    if (!parts || busy) return;
    busy = action;
    parts.closeMenu?.();
    parts.closeDrawer?.();
    render();
    try {
      const result = await root.CrewAPI.me.clock(orgId(), action, { source:'new_button' });
      shift = shiftFrom(result);
      if (action === 'clock_out') {
        const worked = Number(result?.shift?.worked_seconds);
        root.Portal?.ui?.showToast?.(COPY.clockedOut(), Number.isFinite(worked) ? durationText(worked) : '', true);
      }
    } catch (error) {
      root.Portal?.ui?.showToast?.(COPY.timeClock(), clean(error?.data?.message || error?.message) || COPY.failed(), false);
      // The shift may have changed elsewhere (Today, another device): show what the server has.
      void read();
    } finally {
      busy = '';
      render();
    }
  }

  // Clocking from Today (or another tab of this page) moves the button too.
  root.addEventListener('fm:crew:time-updated', (event) => {
    if (clean(event.detail?.source) === 'new_button') return;
    shift = shiftFrom(event.detail);
    render();
  });
  root.addEventListener('fm:language:updated', () => render());

  root.FirstMateTimeClockButton = {
    wanted,
    /** Take over the New button's elements (idempotent); the first call reads the clock. */
    attach(next){
      parts = next;
      if (!shift || readFor !== orgId()) { shift = readFor === orgId() ? shift : null; void read(); }
      // A shift changed on another device shows when the page is seen again, and every few minutes while it is.
      refresher ||= root.PlatformAttention?.every?.(180000, read, { onShow:true }) || null;
      Promise.resolve(root.PlatformLanguage?.ensure?.(['crew'])).then(render).catch(() => null);
      render();
    },
    /** Give the button back: the New menu redraws it. */
    detach(){
      if (!parts) return;
      const { wrap, btn, menu, mobileBtn } = parts;
      wrap.classList.remove('is-time-clock');
      delete wrap.dataset.timeClockState;
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      const face = btn.querySelector('span');
      if (face) delete face.dataset.tcbFace;
      delete menu.dataset.tcbMenu;
      if (mobileBtn) { mobileBtn.classList.remove('is-time-clock'); mobileBtn.disabled = false; delete mobileBtn.dataset.timeClockState; mobileBtn.querySelector('span')?.removeAttribute('data-tcb-time'); }
      parts = null;
      refresher?.stop();
      refresher = null;
      syncTicker();
    },
    /** The button was pressed: clock in, or open the menu that offers the rest. */
    press(){
      if (!parts || !shift || busy) return;
      if (shift.state === 'out') { void run('clock_in'); return; }
      parts.wrap.classList.contains('open') ? parts.closeMenu?.() : parts.openMenu?.();
    },
    /** A menu item was chosen. */
    choose(action){
      if (actions().includes(action)) void run(action);
    },
    /** The phone's top bar button: clock in at once; otherwise the drawer opens with the menu. */
    pressMobile(openDrawer){
      if (!parts || !shift || busy) return;
      if (shift.state === 'out') { void run('clock_in'); return; }
      openDrawer?.();
      setTimeout(() => parts?.openMenu?.(), 0);
    },
    state: () => (shift ? { state:shift.state, worked_seconds:workedNow(shift) } : null)
  };
})(window);

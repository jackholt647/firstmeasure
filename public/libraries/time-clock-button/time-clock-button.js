/* public/libraries/time-clock-button/time-clock-button.js
 * The New button as the person's time clock (GP-565, docs/architecture/app-experience.md "Experience options").
 *
 * For someone whose experience option `new_button_time_clock` is on and whose Today time clock is on (the
 * `time_clock` option of `portal.crew_overview`), the portal's New button (portal/index.php, initNewMenu) hands its
 * elements to this library: Clock in; Clock out with the shift's worked time ticking, and under it, always in view, a
 * thinner Take a break (Back from break while on one). No menu, and nothing on the phone's top bar: clocking lives in
 * the left column only (GP-566). It is Today's time clock, not another one: the same routes through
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

  let parts = null;      // { wrap, btn, menu, closeMenu }
  let breakBtn = null;   // the thinner bubble under Clock out, this library's own
  let shownState = '';   // the state last drawn, so a change can be animated
  let shift = null;      // null until the first read answers
  let loading = null;
  let busy = '';
  let ticker = null;
  let refresher = null;
  let readFor = '';

  /** The actions offered in this state: the button's own, then the break bubble's. */
  function actions(){
    if (!shift || shift.state === 'out') return ['clock_in'];
    return ['clock_out', shift.state === 'break' ? 'break_end' : 'break_start'];
  }
  const actionLabel = (action) => ({ clock_in:COPY.clockIn, clock_out:COPY.clockOut, break_start:COPY.takeBreak, break_end:COPY.backFromBreak }[action] || COPY.timeClock)();

  function render(){
    if (!parts) return;
    const { wrap, btn, menu } = parts;
    const state = shift?.state || 'out';
    const [primary, second] = actions();
    // Until the first read answers it says what it is, not what it will do.
    const label = shift ? actionLabel(primary) : COPY.timeClock();
    const time = state === 'out' ? '' : clockText(workedNow(shift));
    const status = state === 'break' ? COPY.onBreak() : state === 'in' ? COPY.clockedIn() : '';
    wrap.classList.add('is-time-clock');
    wrap.classList.toggle('has-tcb-break', !!second);
    wrap.dataset.timeClockState = state;
    btn.dataset.newButtonMode = 'clock';
    // Busy does not dim anything: the new state is already drawn (GP-566); presses wait until the server answers.
    btn.toggleAttribute('aria-busy', !!busy);
    btn.disabled = !shift;
    btn.setAttribute('aria-haspopup', 'false');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', time ? `${label}, ${status} ${time}` : label);
    const face = btn.querySelector('span');
    const faceHtml = `<span class="tcb-label">${esc(label)}</span>${time ? `<span class="tcb-time" data-tcb-time>${esc(time)}</span>` : ''}`;
    if (face && face.dataset.tcbFace !== faceHtml) { face.innerHTML = faceHtml; face.dataset.tcbFace = faceHtml; }
    const full = btn.querySelector('.sidebar-new-full-icon');
    if (full) full.className = `fas ${state === 'out' ? 'fa-clock' : ICONS.clock_out} sidebar-new-full-icon`;
    const mini = btn.querySelector('.sidebar-new-mini-icon');
    if (mini) mini.className = `fas ${state === 'break' ? 'fa-mug-hot' : state === 'in' ? 'fa-stopwatch' : 'fa-clock'} sidebar-new-mini-icon`;
    if (menu.dataset.tcbMenu !== '') { menu.innerHTML = ''; menu.dataset.tcbMenu = ''; }
    // Take a break (Back from break) is always in view under Clock out, not in a menu.
    if (second) {
      if (!breakBtn) {
        breakBtn = document.createElement('button');
        breakBtn.type = 'button';
        breakBtn.className = 'tcb-break';
        breakBtn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          const action = breakBtn?.dataset.timeClockAction;
          if (action && actions().includes(action)) void run(action);
        });
      }
      breakBtn.getAnimations?.().forEach((animation) => animation.cancel());
      if (breakBtn.parentNode !== wrap) { btn.after(breakBtn); if (shownState) animate(breakBtn, ENTER); }
      breakBtn.dataset.timeClockAction = second;
      const text = actionLabel(second);
      breakBtn.setAttribute('aria-label', text);
      breakBtn.setAttribute('data-fm-tooltip', text);
      const html = `<i class="fas ${ICONS[second]}" aria-hidden="true"></i><span>${esc(text)}</span>`;
      if (breakBtn.dataset.tcbFace !== html) { breakBtn.innerHTML = html; breakBtn.dataset.tcbFace = html; }
    } else if (breakBtn?.parentNode) {
      const leaving = breakBtn;
      const animation = shownState ? animate(leaving, LEAVE) : null;
      if (animation) animation.onfinish = () => { if (leaving.parentNode && !wrap.classList.contains('has-tcb-break')) leaving.remove(); };
      else leaving.remove();
    }
    // A change of state answers the press where it was made: the drawer stays open and the button moves.
    if (shownState && shownState !== state) animate(btn, POP);
    if (shift) shownState = state;
    syncTicker();
  }

  const POP = [{ transform:'scale(.95)' }, { transform:'scale(1.02)', offset:.6 }, { transform:'scale(1)' }];
  const ENTER = [{ opacity:0, transform:'translateY(-8px) scale(.97)' }, { opacity:1, transform:'none' }];
  const LEAVE = [{ opacity:1, transform:'none' }, { opacity:0, transform:'translateY(-8px) scale(.97)' }];
  function animate(node, frames){
    if (typeof node?.animate !== 'function' || root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return null;
    return node.animate(frames, { duration:frames === POP ? 320 : 220, easing:'cubic-bezier(.2,.8,.2,1)', fill:frames === LEAVE ? 'forwards' : 'none' });
  }

  /** What the shift will be once the server takes `action`: drawn at once, then replaced by the server's answer. */
  function expected(action){
    const now = Date.now();
    const worked = shift ? workedNow(shift) : 0;
    if (action === 'clock_in') return { state:'in', worked:0, at:now };
    if (action === 'break_start') return { state:'break', worked, at:now };
    if (action === 'break_end') return { state:'in', worked, at:now };
    return { state:'out', worked:0, at:now };
  }

  // Only the seconds change while the shift runs: write just the time, and only while someone sees the page.
  function tick(){
    if (!parts || !shift || shift.state !== 'in') return;
    const time = clockText(workedNow(shift));
    for (const node of parts.btn.querySelectorAll('[data-tcb-time]')) {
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
    const before = shift;
    shift = expected(action);
    render();
    try {
      const result = await root.CrewAPI.me.clock(orgId(), action, { source:'new_button' });
      // Cancelled the "Did you forget to clock out?" question: nothing changed.
      if (result?.cancelled) { shift = before; return; }
      shift = shiftFrom(result);
      if (action === 'clock_out') {
        const worked = Number(result?.shift?.worked_seconds);
        root.Portal?.ui?.showToast?.(COPY.clockedOut(), Number.isFinite(worked) ? durationText(worked) : '', true);
      }
    } catch (error) {
      shift = before;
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
      const { wrap, btn, menu } = parts;
      wrap.classList.remove('is-time-clock', 'has-tcb-break');
      delete wrap.dataset.timeClockState;
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      const face = btn.querySelector('span');
      if (face) delete face.dataset.tcbFace;
      delete menu.dataset.tcbMenu;
      breakBtn?.remove();
      breakBtn = null;
      shownState = '';
      parts = null;
      refresher?.stop();
      refresher = null;
      syncTicker();
    },
    /** The button was pressed: Clock in or Clock out, at once. */
    press(){
      if (!parts || !shift || busy) return;
      void run(actions()[0]);
    },
    /** An action was chosen (the break bubble, or a caller that names one). */
    choose(action){
      if (actions().includes(action)) void run(action);
    },
    state: () => (shift ? { state:shift.state, worked_seconds:workedNow(shift) } : null)
  };
})(window);

/* public/libraries/assignee-tracking/tracking-client.js
 * Location tracking while clocked in, the page's half (native/firstmate/README.md, "Location tracking").
 *
 * In the FirstMate phone app (capability `locationTracking`) it reads `…/crew/me/location-tracking` at page start,
 * after every clock action (`fm:crew:time-updated`, which carries the action's `tracking` answer) and when the page
 * is seen again, and makes the native tracker match: `recording` starts it with the server's sampling, anything else
 * stops it. The phone records and uploads by itself, also with the app closed; this page only steers it and shows a
 * small indicator while it records ("Location is shared while you're clocked in"), which turns into a tap to fix the
 * permission when the phone cannot record in the background.
 *
 * In a browser it never tracks: after a clock action for someone whose tracking is on, it tells the server once per
 * browser session that this person clocks from the web (a batch without points, `device.platform: "web"`).
 *
 * Loaded at page start (portal/index.php): tracking must resume after a page load or a relaunch whatever app is open.
 */
(function(root){
  'use strict';
  if (root.FirstMateAssigneeTracking) return;

  const NS = 'assignee-tracking';
  const T = (key, fallback) => root.PlatformLanguage?.text?.(NS, key, fallback) ?? fallback;
  const COPY = {
    sharing: () => T('at_sharing', "Location is shared while you're clocked in"),
    sharingShort: () => T('at_sharing_short', 'Location shared'),
    fixShort: () => T('at_fix_short', 'Location needs attention'),
    services: () => T('at_fix_services', 'Location services are off. Tap to turn them on.'),
    foreground: () => T('at_fix_foreground', 'FirstMate is not allowed to use your location. Tap to allow it.'),
    background: () => T('at_fix_background', 'Location stops when the app is closed. Tap and choose "Allow all the time".'),
    notifications: () => T('at_fix_notifications', 'Notifications are off, so the location notice cannot show. Tap to allow them.'),
    battery: () => T('at_fix_battery', 'Battery saving may pause your location. Tap to let FirstMate run.'),
    signIn: () => T('at_sign_in', 'Sign in again so your location can be sent.')
  };
  const clean = (value) => String(value ?? '').trim();
  const orgId = () => clean(root.__APP?.userOrgId || root.__APP?.orgId);
  const csrfCookie = () => {
    const name = clean(root.__APP?.platformSessionCookieName || 'fm_platform_session');
    return /^[A-Za-z0-9_-]{1,80}$/.test(name) ? name + '_csrf' : '';
  };
  const csrfToken = () => {
    const prefix = csrfCookie() + '=';
    const part = document.cookie.split(';').map((p) => p.trim()).find((p) => p.startsWith(prefix));
    try { return part ? decodeURIComponent(part.slice(prefix.length)) : ''; } catch { return ''; }
  };
  // The workforce routes' base, as CrewAPI finds it (crew-api.js loads only with the apps that use it).
  const workforceBase = () => {
    const app = root.__APP || {};
    if (app.workforceApiBase) return clean(app.workforceApiBase).replace(/\/+$/, '');
    if (app.platformApiBase) return clean(app.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/workforce').replace(/\/+$/, '');
    return `${location.origin}/v1/workforce`;
  };
  const request = (url, options) => (root.PlatformAPI?.fetch || fetch)(url, options);
  const phone = () => root.PhoneFeatures;

  /** The server's tracking state for the signed-in person, or null when it cannot be read. */
  async function readTracking(){
    const org = orgId();
    if (!org) return null;
    try {
      const response = await request(`${workforceBase()}/organizations/${encodeURIComponent(org)}/crew/me/location-tracking`,
        { credentials:'include', cache:'no-store', headers:{ Accept:'application/json' } });
      if (!response.ok) return null;
      const body = await response.json();
      return body && typeof body.tracking === 'object' ? body.tracking : null;
    } catch { return null; }
  }

  // ---- native: make the phone match the server ----

  let running = null, rerun = null, status = null;

  /** One sync at a time; a request during one runs once after it, with the latest reason. */
  function sync(reason, given){
    if (running) { rerun = { reason: rerun?.reason === 'clock' ? 'clock' : reason, given: given || rerun?.given }; return running; }
    running = (async () => {
      try { await syncOnce(reason, given); }
      catch (error) { console.warn('[assignee-tracking] sync failed', error); }
      finally {
        running = null;
        if (rerun) { const next = rerun; rerun = null; void sync(next.reason, next.given); }
      }
    })();
    return running;
  }

  async function syncOnce(reason, given){
    const tracker = phone()?.locationTracking;
    if (!tracker?.available()) return;
    const tracking = given && typeof given === 'object' && 'recording' in given ? given : await readTracking();
    if (!tracking) { await refreshStatus(); return; } // Offline or not signed in: the phone keeps what it was doing.
    const shiftId = clean(tracking.shift?.id);
    if (tracking.enabled && tracking.recording && shiftId && clean(tracking.upload_url)) {
      // The person just clocked in: ask now, while they are looking. Otherwise the indicator offers the fix.
      if (reason === 'clock') await askPermission(tracker);
      status = await tracker.start({
        shiftId, orgId: clean(tracking.organization_id) || orgId(), userId: clean(tracking.user_id),
        uploadUrl: tracking.upload_url, sampling: tracking.sampling || {}, csrfCookie: csrfCookie()
      });
    } else {
      status = await tracker.stop();
    }
    render();
  }

  async function askPermission(tracker){
    let permission = (await tracker.status())?.permission || {};
    if (permission.foreground !== 'granted') permission = await tracker.requestPermission('foreground') || {};
    if (permission.foreground === 'granted' && (permission.background === 'undetermined' || permission.background === 'denied'))
      await tracker.requestPermission('background');
  }

  async function refreshStatus(){
    const tracker = phone()?.locationTracking;
    if (!tracker?.available()) return;
    try { status = await tracker.status(); } catch { return; }
    render();
  }

  /** What stands in the way of recording in the background, most important first, or null. */
  function problem(value){
    const p = value?.permission || {};
    if (p.services_enabled === false) return { text: COPY.services(), fix: (t) => t.openSettings('location') };
    if (p.foreground && p.foreground !== 'granted')
      return { text: COPY.foreground(), fix: async (t) => { const r = await t.requestPermission('foreground'); if (r?.foreground !== 'granted') await t.openSettings('app'); } };
    if (p.background === 'denied' || p.background === 'undetermined')
      return { text: COPY.background(), fix: async (t) => { const r = await t.requestPermission('background'); if (r?.background !== 'granted') await t.openSettings('app'); } };
    if (p.notifications === 'denied') return { text: COPY.notifications(), fix: (t) => t.openSettings('app') };
    if (value?.waitingForSignIn) return { text: COPY.signIn(), fix: null };
    if (p.battery_unrestricted === false) return { text: COPY.battery(), fix: (t) => t.openSettings('battery'), soft: true };
    return null;
  }

  // ---- indicator ----

  let chip = null, collapseTimer = 0;
  function ensureStyle(){
    if (document.getElementById('fm-assignee-tracking-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-assignee-tracking-style';
    // The bar is as wide as the page; its own width (a container) decides between the long and the short text.
    style.textContent = `
      .fm-at-bar{position:fixed;left:0;right:0;bottom:calc(env(safe-area-inset-bottom,0px) + 72px);z-index:2147482000;display:flex;justify-content:flex-start;padding:0 12px;pointer-events:none;container-type:inline-size;container-name:fm-at}
      .fm-at-chip{pointer-events:auto;display:inline-flex;align-items:center;gap:8px;max-width:100%;min-height:36px;padding:6px 12px;border:0;border-radius:18px;background:#0f766e;color:#fff;font:500 13px/1.3 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.2);cursor:pointer;text-align:left}
      .fm-at-chip.is-problem{background:#b45309}
      .fm-at-chip.is-soft{background:#0f766e}
      .fm-at-chip .fm-at-dot{flex:none;width:8px;height:8px;border-radius:50%;background:#a7f3d0;box-shadow:0 0 0 3px rgba(167,243,208,.35)}
      .fm-at-chip.is-problem .fm-at-dot{background:#fde68a;box-shadow:0 0 0 3px rgba(253,230,138,.35)}
      .fm-at-chip .fm-at-short{display:none}
      .fm-at-chip.is-collapsed .fm-at-long{display:none}
      .fm-at-chip.is-collapsed .fm-at-short{display:inline}
      @container fm-at (max-width: 340px){ .fm-at-chip .fm-at-long{display:none} .fm-at-chip .fm-at-short{display:inline} .fm-at-chip.is-open .fm-at-long{display:inline} .fm-at-chip.is-open .fm-at-short{display:none} }
    `;
    document.head.appendChild(style);
  }
  function render(){
    const recording = !!status?.recording || !!status?.wanted;
    if (!recording) { chip?.parentNode?.remove(); chip = null; return; }
    ensureStyle();
    const issue = problem(status);
    const hard = issue && !issue.soft;
    const long = issue ? issue.text : COPY.sharing(), short = hard ? COPY.fixShort() : COPY.sharingShort();
    if (!chip) {
      const bar = document.createElement('div');
      bar.className = 'fm-at-bar';
      bar.setAttribute('data-fmr-ignore', '');
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'fm-at-chip';
      chip.innerHTML = '<span class="fm-at-dot" aria-hidden="true"></span><span class="fm-at-long"></span><span class="fm-at-short"></span>';
      chip.addEventListener('click', onTap);
      bar.appendChild(chip);
      document.body.appendChild(bar);
      chip.dataset.issue = '';
      // The words load with the indicator, not with every page (the namespace is not eager).
      root.PlatformLanguage?.ensure?.([NS]).then(() => { if (chip) { chip.dataset.key = ''; render(); } }).catch(() => {});
    }
    // Write only what changed (frontend performance: a refresh that finds nothing new writes nothing).
    const key = `${long}|${short}|${hard ? 1 : 0}|${issue?.soft ? 1 : 0}`;
    if (chip.dataset.key === key) return;
    const expandAgain = chip.dataset.issue !== (issue ? issue.text : '');
    chip.dataset.key = key;
    chip.dataset.issue = issue ? issue.text : '';
    chip.querySelector('.fm-at-long').textContent = long;
    chip.querySelector('.fm-at-short').textContent = short;
    chip.setAttribute('aria-label', long);
    chip.classList.toggle('is-problem', !!hard);
    chip.classList.toggle('is-soft', !!issue?.soft);
    if (expandAgain) expand();
  }
  /** Shows the long text, then folds to the short one after a while unless something needs fixing. */
  function expand(){
    if (!chip) return;
    clearTimeout(collapseTimer);
    chip.classList.remove('is-collapsed');
    chip.classList.add('is-open');
    const issue = problem(status);
    if (issue && !issue.soft) return;
    collapseTimer = setTimeout(() => { chip?.classList.add('is-collapsed'); chip?.classList.remove('is-open'); }, 6000);
  }
  async function onTap(){
    const tracker = phone()?.locationTracking;
    const issue = problem(status);
    if (!tracker || !issue?.fix || chip?.classList.contains('is-collapsed')) { expand(); return; }
    try { await issue.fix(tracker); } catch {}
    await refreshStatus();
  }

  // ---- browsers: say once that this person clocks from the web ----

  const WEB_KEY = 'fm-assignee-tracking-web';
  async function reportWeb(tracking){
    if (!tracking?.enabled || !clean(tracking.upload_url)) return;
    const key = `${WEB_KEY}:${orgId()}:${clean(tracking.user_id)}`;
    try { if (root.sessionStorage?.getItem(key)) return; root.sessionStorage?.setItem(key, '1'); } catch {}
    const uuid = root.crypto?.randomUUID?.() || `${Date.now().toString(16)}-${String(Math.random()).slice(2)}`;
    const id = uuid.replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
    try {
      await request(new URL(tracking.upload_url, location.origin).href, {
        method: 'POST', credentials: 'include', cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Platform-CSRF': csrfToken(), 'Idempotency-Key': `fmo1-${uuid}` },
        body: JSON.stringify({ batch_id: `lb_web_${id}`, device: { id: `web_${id}`, platform: 'web', app_version: null, os_version: null }, points: [] })
      });
    } catch {}
  }

  // ---- start ----

  async function start(){
    const features = phone();
    if (!features) return;
    await features.ready;
    if (!features.locationTracking?.available()) {
      // A browser (or an app without the capability): never track, only report the platform after a clock action.
      root.addEventListener('fm:crew:time-updated', (event) => { if (!features.isNative()) void reportWeb(event.detail?.tracking); });
      return;
    }
    root.addEventListener('fm:crew:time-updated', (event) => { void sync('clock', event.detail?.tracking); });
    void sync('load');
    // Seen again (back from the background or from Settings): read the server, then the phone; every 10 minutes while seen.
    if (root.PlatformAttention?.every) {
      root.PlatformAttention.every(600000, () => sync('resume'), { onShow: true });
      root.PlatformAttention.every(60000, () => { if (status?.wanted) return refreshStatus(); });
    } else {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void sync('resume'); });
    }
  }

  root.FirstMateAssigneeTracking = Object.freeze({ sync: (reason = 'manual') => sync(reason), status: () => status, problem });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void start(), { once: true });
  else void start();
})(window);

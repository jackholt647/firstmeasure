/* public/libraries/color-scheme/color-scheme.js
 *
 * A person's colour scheme (docs/architecture/color-scheme.md): System (the default), Light or Dark. It is a person
 * preference (`color_scheme` on /me/preferences), kept in this browser too so the page starts in the right scheme
 * before anything loads (index.php's head snippet reads the same key). The page carries the result as
 * <html data-fm-theme="light|dark">; the tokens in portal/theme.css do the rest.
 *
 * window.FirstMateColorScheme = { preference(), scheme(), set(pref), control(), subscribe(fn) }
 */
(function () {
  if (window.FirstMateColorScheme) return;
  const KEY = 'fm-color-scheme';
  const CHOICES = ['system', 'light', 'dark'];
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const listeners = new Set();
  const say = (key, fallback) => globalThis.PlatformLanguage?.text?.('platform', key, fallback) ?? fallback;
  const valid = (value) => (CHOICES.includes(String(value)) ? String(value) : 'system');

  let preference = 'system';
  try { preference = valid(localStorage.getItem(KEY)); } catch (_) {}

  const resolve = (pref) => (pref === 'system' ? (media?.matches ? 'dark' : 'light') : pref);

  function apply() {
    const scheme = resolve(preference);
    const root = document.documentElement;
    if (root.dataset.fmTheme !== scheme) root.dataset.fmTheme = scheme;
    root.dataset.fmThemePreference = preference;
    listeners.forEach((fn) => { try { fn({ preference, scheme }); } catch (_) {} });
  }

  function remember(pref) {
    try { if (pref === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, pref); } catch (_) {}
  }

  async function set(pref, { save = true } = {}) {
    const next = valid(pref);
    const changed = next !== preference;
    preference = next;
    remember(next);
    apply();
    if (save && changed && window.PlatformAPI?.preferences?.patch) {
      await window.PlatformAPI.preferences.patch({ color_scheme: next }).catch(() => null);
    }
    return { preference, scheme: resolve(preference) };
  }

  // The stored preference wins over this browser's copy once it arrives (another device may have changed it).
  function adopt(preferences) {
    if (!preferences || !Object.prototype.hasOwnProperty.call(preferences, 'color_scheme')) return;
    const next = valid(preferences.color_scheme);
    if (next !== preference) set(next, { save: false });
  }

  /* A segmented control (System / Light / Dark) for a menu: a fresh element each call, kept in step with the scheme. */
  function control() {
    const row = document.createElement('div');
    row.className = 'fm-color-scheme-row';
    const label = document.createElement('span');
    label.className = 'fm-color-scheme-label';
    label.id = `fmColorSchemeLabel${Math.random().toString(36).slice(2, 8)}`;
    label.textContent = say('color_scheme_label', 'Appearance');
    const group = document.createElement('div');
    group.className = 'fm-color-scheme-choices';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-labelledby', label.id);
    const names = {
      system: [say('color_scheme_system', 'System'), 'fa-circle-half-stroke'],
      light: [say('color_scheme_light', 'Light'), 'fa-sun'],
      dark: [say('color_scheme_dark', 'Dark'), 'fa-moon']
    };
    const buttons = CHOICES.map((choice) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.fmColorScheme = choice;
      button.setAttribute('role', 'radio');
      button.innerHTML = `<i class="fas ${names[choice][1]}" aria-hidden="true"></i><span></span>`;
      button.querySelector('span').textContent = names[choice][0];
      button.addEventListener('click', (event) => { event.stopPropagation(); set(choice); });
      return button;
    });
    // A menu redraws often: a control that has left the page stops listening.
    let placed = false;
    setTimeout(() => { placed = true; }, 0);
    const sync = () => placed && !row.isConnected ? listeners.delete(sync) : buttons.forEach((button) => {
      const on = button.dataset.fmColorScheme === preference;
      button.setAttribute('aria-checked', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
    });
    group.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const next = CHOICES[(CHOICES.indexOf(preference) + step + CHOICES.length) % CHOICES.length];
      set(next).then(() => group.querySelector(`[data-fm-color-scheme="${next}"]`)?.focus());
    });
    group.append(...buttons);
    row.append(label, group);
    sync();
    listeners.add(sync);
    return row;
  }

  function injectStyles() {
    if (document.getElementById('fm-color-scheme-styles')) return;
    const style = document.createElement('style');
    style.id = 'fm-color-scheme-styles';
    style.textContent = `.fm-color-scheme-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-top:1px solid var(--fm-border,#e4e7ec)}
.fm-color-scheme-label{font-size:12.5px;font-weight:700;color:var(--fm-text-2,#344054)}
.fm-color-scheme-choices{display:inline-flex;padding:2px;gap:2px;border-radius:9px;background:var(--fm-surface-3,#f2f4f7)}
.fm-color-scheme-choices button{display:inline-flex;align-items:center;gap:5px;min-height:30px;padding:0 9px;border:0;border-radius:7px;background:transparent;color:var(--fm-text-3,#667085);font:inherit;font-size:12px;font-weight:700;cursor:pointer}
.fm-color-scheme-choices button i{font-size:11px}
.fm-color-scheme-choices button[aria-checked="true"]{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:var(--fm-shadow-sm,0 1px 2px rgba(16,24,40,.06))}
.fm-color-scheme-choices button:focus-visible{outline:2px solid var(--primary-readable,#d93025);outline-offset:1px}
@media (max-width:380px){.fm-color-scheme-choices button span{display:none}.fm-color-scheme-choices button{padding:0 11px}}`;
    document.head.append(style);
  }

  media?.addEventListener?.('change', () => { if (preference === 'system') apply(); });
  // Another tab or the project window frame changed it.
  window.addEventListener('storage', (event) => { if (event.key === KEY) { preference = valid(event.newValue); apply(); } });
  window.addEventListener('fm:user-preferences:updated', (event) => adopt(event.detail?.preferences));
  apply();
  injectStyles();
  const identity = window.Portal?.currentUser?.identity?.preferences;
  if (identity) adopt(identity);

  window.FirstMateColorScheme = {
    preference: () => preference,
    scheme: () => resolve(preference),
    set,
    control,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };
})();

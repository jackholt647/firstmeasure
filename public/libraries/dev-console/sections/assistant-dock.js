/*
 * Assistant (GP-338): compare the classic assistant tray with the docked assistant, live, in this browser only.
 * Placement is the organization's platform.assistant_side (Tray, Docked left, Docked right); "In windows" is
 * platform.assistant_window_tray (the agent inside a project or contact tab, or the old tray beside the window).
 * A choice here is a preview (PlatformAssistant.dock.preview): it applies at once, on this page and in its windows,
 * and nobody else sees it. "Follow the organization" clears it. The organization's own values are changed in
 * Flags and settings.
 */
export function mount(root, { T, esc }) {
  const dock = () => window.PlatformAssistant?.dock;
  const PLACEMENTS = [
    ['', T('dc_ad_follow', 'Follow the organization')],
    ['tray', T('dc_ad_tray', 'Tray (classic, top right)')],
    ['left', T('dc_ad_left', 'Docked left')],
    ['right', T('dc_ad_right', 'Docked right')]
  ];
  const WINDOWS = [
    ['', T('dc_ad_follow', 'Follow the organization')],
    ['inline', T('dc_ad_inline', 'Inside the open tab')],
    ['tray', T('dc_ad_window_tray', 'Tray beside the window')]
  ];
  function draw() {
    const api = dock();
    if (!api?.preview) { root.innerHTML = `<p class="fm-dc-empty">${esc(T('dc_ad_unavailable', 'The assistant is not on this page.'))}</p>`; return; }
    const preview = api.preview() || {};
    const side = preview.side || '', windows = typeof preview.windowTray === 'boolean' ? (preview.windowTray ? 'tray' : 'inline') : '';
    const group = (name, options, value) => `<div class="fm-dc-actions" role="radiogroup">${options.map(([id, label]) => `<button type="button" class="fm-dc-btn${id === value ? ' fm-dc-primary' : ''}" role="radio" aria-checked="${id === value}" data-dc-ad-${name}="${esc(id)}">${esc(label)}</button>`).join('')}</div>`;
    root.innerHTML = `<p class="fm-dc-intro">${esc(T('dc_ad_intro', 'Switch between the classic assistant tray and the docked assistant to compare them. This changes only this browser, at once; nobody else sees it.'))}</p>
      <h3 class="fm-dc-h">${esc(T('dc_ad_placement', 'Assistant'))}</h3>
      ${group('side', PLACEMENTS, side)}
      <p class="fm-dc-sub">${esc(T('dc_ad_now', 'Showing now'))}: ${esc(api.side() === 'tray' ? T('dc_ad_tray', 'Tray (classic, top right)') : api.side() === 'left' ? T('dc_ad_left', 'Docked left') : T('dc_ad_right', 'Docked right'))}</p>
      <h3 class="fm-dc-h">${esc(T('dc_ad_windows', 'In project and contact windows'))}</h3>
      ${group('windows', WINDOWS, windows)}
      <p class="fm-dc-sub">${esc(T('dc_ad_windows_note', 'Inside the open tab needs the assistant docked. An open agent moves at once.'))}</p>
      <p class="fm-dc-sub">${esc(T('dc_ad_org_note', 'To change it for the whole organization: Flags and settings › Assistant Placement and Assistant Tray in Windows.'))}</p>`;
    root.querySelectorAll('[data-dc-ad-side]').forEach((button) => button.addEventListener('click', () => {
      const current = dock().preview() || {};
      dock().preview({ ...current, side: button.dataset.dcAdSide || undefined });
      draw();
    }));
    root.querySelectorAll('[data-dc-ad-windows]').forEach((button) => button.addEventListener('click', () => {
      const current = dock().preview() || {}, value = button.dataset.dcAdWindows;
      dock().preview({ ...current, windowTray: value ? value === 'tray' : undefined });
      draw();
    }));
  }
  draw();
  return { shown: draw };
}

/*
 * Signup Suite (docs/architecture/signup-journey.md): launch a test organization at a layer of the signup funnel and
 * switch this page, or the phone app it runs in, to it. The launch signs the browser in as the new organization's
 * owner (the session cookies the app's web view shares), so it becomes the session here; nothing logs out first.
 * The full Suite (presets, timelines) is /portal/signup-suite/.
 */
const API = '/v1/signup-suite';
const LAYERS = [
  { id: 'signup', preset: 'incoming', icon: 'fa-door-open', label: ['dc_suite_into_signup', 'Into the signup flow'], hint: ['dc_suite_into_signup_hint', 'A new org that starts the signup workflow with what we knew before it.'] },
  { id: 'org', preset: 'signup', icon: 'fa-building', label: ['dc_suite_as_org', 'As a new org'], hint: ['dc_suite_as_org_hint', 'Signup already done: lands in the app as it is right after signup.'] },
  { id: 'configured', preset: 'configured', icon: 'fa-circle-check', label: ['dc_suite_set_up', 'Fully set up'], hint: ['dc_suite_set_up_hint', 'Signup done and the app set up, with sample data.'] }
];

async function call(path, body) {
  const response = await fetch(API + path, { method: body ? 'POST' : 'GET', credentials: 'include', headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

export function mount(root, { T, esc }) {
  let presets = [], instances = [], busy = false, error = '';
  const when = (iso) => { const at = Date.parse(iso || ''); return Number.isFinite(at) ? new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
  const render = () => {
    // A preset tagged `default` comes first, so it is the one chosen (the Fully set up demo company).
    const isDefault = (preset) => (preset.data?.tags || []).includes('default') ? 0 : 1;
    const options = (layer) => presets.filter((preset) => preset.data?.layer === layer.preset)
      .sort((a, b) => isDefault(a) - isDefault(b))
      .map((preset) => `<option value="${esc(preset.id)}">${esc(preset.data?.title || preset.id)}</option>`).join('');
    root.innerHTML = `<p class="fm-dc-intro">${esc(T('dc_suite_intro', 'Make a new test organization and switch to it here. You stay signed in to it until you switch again.'))}</p>
      ${error ? `<p class="fm-dc-error" role="alert">${esc(error)}</p>` : ''}
      ${busy ? `<p class="fm-dc-note" role="status"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(T('dc_suite_busy', 'Making the organization and switching to it. This takes a few seconds.'))}</p>` : ''}
      ${LAYERS.map((layer) => {
        const list = options(layer);
        return `<section class="fm-dc-suite-layer" style="border:1px solid #e4e7ec;border-radius:10px;padding:10px 12px;margin:0 0 10px">
          <h3 class="fm-dc-h" style="margin-top:0"><i class="fas ${layer.icon}" aria-hidden="true"></i> ${esc(T(...layer.label))}</h3>
          <p class="fm-dc-sub" style="margin:0 0 8px">${esc(T(...layer.hint))}</p>
          <label class="fm-dc-field">${esc(T('dc_suite_preset', 'Preset'))}
            <select data-suite-preset="${layer.id}">${layer.id === 'signup' ? `<option value="">${esc(T('dc_suite_no_preset', 'No incoming data (MVP platform)'))}</option>` : ''}${list}</select></label>
          <div class="fm-dc-actions" style="margin-top:8px"><button type="button" class="fm-dc-btn fm-dc-primary" data-suite-launch="${layer.id}" style="min-height:40px"${busy || (layer.id !== 'signup' && !list) ? ' disabled' : ''}><i class="fas fa-rocket" aria-hidden="true"></i> ${esc(T('dc_suite_launch', 'Launch and switch'))}</button></div>
        </section>`;
      }).join('')}
      <h3 class="fm-dc-h">${esc(T('dc_suite_recent', 'Recent Suite organizations'))}</h3>
      ${instances.length ? `<ul class="fm-dc-list">${instances.slice(0, 8).map((instance) => `<li class="fm-dc-row"><span><strong>${esc(instance.org_name || instance.org_id)}</strong><small>${esc([instance.suite?.layer, instance.suite?.preset_id, when(instance.created_at)].filter(Boolean).join(' · '))}</small></span><button type="button" class="fm-dc-btn" data-suite-open="${esc(instance.id)}" style="min-height:40px"${busy ? ' disabled' : ''}>${esc(T('dc_suite_switch', 'Switch to'))}</button></li>`).join('')}</ul>`
        : `<p class="fm-dc-empty">${esc(T('dc_suite_none', 'Nothing launched from the Suite yet.'))}</p>`}
      <div class="fm-dc-actions"><a class="fm-dc-btn" href="/portal/signup-suite/" style="min-height:40px"><i class="fas fa-diagram-project" aria-hidden="true"></i> ${esc(T('dc_suite_open', 'Open the Signup Suite'))}</a></div>`;
  };
  const load = async () => {
    try {
      const [p, i] = await Promise.all([call('/presets'), call('/instances')]);
      presets = p.presets || []; instances = i.instances || []; error = '';
    } catch (failure) { error = failure.message; }
    render();
  };
  const go = async (run) => {
    if (busy) return;
    busy = true; error = ''; render();
    try {
      const result = await run();
      // Land in the app, not back in the console (it remembers being open), with a full load: the new session's
      // organization, apps and flags are read from scratch.
      window.FirstMateDevConsole?.fold?.();
      location.assign(result.redirect || '/portal/');
    } catch (failure) { busy = false; error = failure.message; render(); }
  };
  root.addEventListener('click', (event) => {
    const launch = event.target.closest('[data-suite-launch]');
    if (launch) {
      const layer = launch.dataset.suiteLaunch;
      const preset = root.querySelector(`[data-suite-preset="${layer}"]`)?.value || '';
      go(() => call('/launch', { layer, ...(preset ? { preset_id: preset } : {}) }));
      return;
    }
    const open = event.target.closest('[data-suite-open]');
    if (open) go(() => call(`/instances/${encodeURIComponent(open.dataset.suiteOpen)}/open`, {}));
  });
  render(); load();
  return { shown: load };
}

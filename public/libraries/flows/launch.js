/* libraries/flows/launch.js
 * Flow launch points (docs/architecture/flows.md, "Launch points", GP-320): anywhere that opens a flow asks this which
 * of its candidates to open.
 *
 *   FirstMateFlowLaunch.choose(pointId, { orgId, candidates, context }) -> Promise<candidate | null>
 *     candidates: what the caller offers, in its order, e.g.
 *       [{ id: 'agentic', kind: 'agentic', flow_id: 'proposal_generate', label: 'Generate Proposal (agent)' },
 *        { id: 'stepped', kind: 'document_workflow', label: 'Step by step (the template's workflow)', steps: 6 }]
 *     context: optional, shown in the selector ({ title, subtitle }).
 *   The server adds the organization's flows (and library templates) whose `metadata.launch_points` lists the point,
 *   each { id: 'flow:<id>', kind, flow_id, label, source, version, style, steps }. The answer is one of the candidates
 *   (with `source` and `is_default`), or null when the person closed the selector.
 *
 * Which one: the organization's default, else the platform's (config library `flow_launch_default`), else the first.
 * On development, for the development tools audience (the dev console's, `selector` in the server's answer), it shows
 * the dev-only selector instead: the candidates with what they are, the default marked, Launch, and "Make default for
 * this organization". Everyone else gets the default at once, with no UI. If the server cannot answer, the first
 * candidate launches: launching never fails because of this.
 *
 * One candidate (GP-324): a launch that offers one candidate of its own, at a point with no flow tagged for it, opens
 * that one at once, with no UI and no read of the point. Which points have tagged flows is read once per organization
 * (`GET …/launch-points`, `tagged`) and kept for a minute (`warm(orgId)` reads it ahead).
 *
 *   FirstMateFlowLaunch.registerOpener(pointId, (candidate, context) => boolean | Promise<boolean>) -> unregister
 *     The app that owns a point opens a pick it does not handle in its own code path (the documents app opens the
 *     agentic documents setup for `documents.setup`). Resolve once it has opened, not when it closes. A page that
 *     does not know whether this has loaded yet queues it: (window.__fmFlowLaunchOpeners ||= []).push([pointId, fn]).
 *   FirstMateFlowLaunch.open(pointId, candidate, context) -> Promise<boolean>
 *     Opens a pick: the point's opener first (true = it opened it); else a flow candidate itself, an agentic flow with
 *     FirstMateAgenticFlow.open(null, { orgId, flowId, subject }) over the page, any other with FirstMateFlows.open.
 *     context: { orgId?, projectId?, subject?, source? } plus whatever the caller tells the opener (the guided runtime
 *     passes experience_id, trigger, held, selector). False: nothing opened it.
 *   FirstMateFlowLaunch.chooseFlow(flowId, { orgId, label, kind, context }) -> Promise<candidate | null>
 *     A flow's own point, `flow:<flow id>`: the flow (`{ id: 'flow:<id>', flow_id }`) and every flow tagged for it.
 *
 * A guided setup is a caller's candidate: { id: 'guided', kind: 'guided_setup', experience_id, label, steps }.
 */
(function(){
  const root = window;
  if (root.FirstMateFlowLaunch) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const L = (key, fallback, values) => root.PlatformLanguage?.text?.('flows', key, fallback, values) ?? fallback;
  const currentOrg = () => clean(root.__APP?.userOrgId || root.__APP?.orgId || root.Portal?.currentUser?.orgId);
  const SCRIPT_SRC = clean(document.currentScript?.src);
  const flowsBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');

  function csrf(){
    const name = clean(root.__APP?.platformSessionCookieName) || 'fm_platform_session';
    const prefix = `${encodeURIComponent(`${name}_csrf`)}=`;
    let jar = ''; try { jar = document.cookie; } catch (_) {}
    const cookie = jar.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
    try { return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : ''; } catch (_) { return ''; }
  }
  /** The platform API's request when the page has it (session, CSRF, refresh), else a plain same-origin fetch. */
  async function api(orgId, path, options = {}){
    const url = `${flowsBase()}/organizations/${encodeURIComponent(orgId)}${path}`;
    if (root.PlatformAPI?.request) return root.PlatformAPI.request(url, options);
    const method = (options.method || 'GET').toUpperCase();
    const headers = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') { const token = csrf(); if (token) headers['X-Platform-CSRF'] = token; }
    const response = await fetch(url, { method, headers, credentials: 'include', cache: 'no-store', body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    let data = null; try { data = await response.json(); } catch (_) {}
    if (!response.ok || data?.ok === false) throw Object.assign(new Error(clean(data?.message) || `Request failed (${response.status})`), { status: response.status, code: clean(data?.error) });
    return data || {};
  }

  const KIND_LABELS = { guided_setup: ['launch_kind_guided_setup', 'Guided setup'], agentic: ['launch_kind_agentic', 'Agentic'], document_workflow: ['launch_kind_document_workflow', 'Document workflow'], workflow: ['launch_kind_workflow', 'Steps'], call: ['launch_kind_call', 'Call script'] };
  const SOURCE_LABELS = { caller: ['launch_source_caller', 'Offered by the app'], organization: ['launch_source_organization', "This organization's flow"], library: ['launch_source_library', 'Platform template'] };
  const kindLabel = (kind) => { const pair = KIND_LABELS[clean(kind)]; return pair ? L(...pair) : clean(kind) || L('launch_kind_unknown', 'Flow'); };

  /** Merges the caller's candidates (first, in its order) with the server's; a server candidate with the same id is skipped. */
  function mergeCandidates(offered, fromServer){
    const out = [], seen = new Set();
    for (const candidate of offered || []) { const id = clean(candidate?.id); if (id && !seen.has(id)) { seen.add(id); out.push({ source: 'caller', ...candidate, id }); } }
    for (const candidate of fromServer || []) { const id = clean(candidate?.id); if (id && !seen.has(id)) { seen.add(id); out.push({ ...candidate, id }); } }
    return out;
  }
  const withDefault = (list, id) => list.map((candidate) => ({ ...candidate, is_default: candidate.id === id }));

  // ── Which points have flow candidates (one read per organization, kept a minute) ──
  const TAGGED_TTL = 60_000;
  const summaries = new Map();
  /** `{ [pointId]: ['flow:<id>', …] }`, or null when the server cannot say. A stale answer is used while it is read again. */
  function tagged(orgId){
    const org = clean(orgId) || currentOrg();
    const entry = summaries.get(org) || {};
    const load = () => {
      const pending = api(org, '/launch-points').then((answer) => {
        const value = answer?.tagged && typeof answer.tagged === 'object' ? answer.tagged : {};
        summaries.set(org, { at: Date.now(), value }); return value;
      }, () => { summaries.set(org, { at: Date.now(), value: entry.value || null }); return entry.value || null; });
      summaries.set(org, { ...entry, pending });
      return pending;
    };
    if (entry.value) { if (Date.now() - entry.at > TAGGED_TTL && !entry.pending) load(); return Promise.resolve(entry.value); }
    return entry.pending || load();
  }
  // A flow saved or published (its launch points may have changed): read again on the next launch.
  root.addEventListener?.('fm:flows:changed', () => summaries.clear());

  async function choose(pointId, options = {}){
    const point = clean(pointId), orgId = clean(options.orgId) || currentOrg();
    const offered = Array.isArray(options.candidates) ? options.candidates : [];
    // One candidate of the caller's and no flow tagged for the point: it opens, with no UI and no read of the point.
    if (offered.length <= 1) {
      const own = offered.map((candidate) => clean(candidate?.id)).filter(Boolean);
      const points = await tagged(orgId).catch(() => null);
      if (points && !(Array.isArray(points[point]) ? points[point] : []).some((id) => !own.includes(clean(id)))) {
        return own.length ? { source: 'caller', ...offered[0], id: own[0], is_default: true } : null;
      }
    }
    let answer = null;
    try {
      const ids = offered.map((candidate) => clean(candidate?.id)).filter(Boolean).join(',');
      answer = await api(orgId, `/launch-points/${encodeURIComponent(point)}${ids ? `?offered=${encodeURIComponent(ids)}` : ''}`);
    } catch (_) { answer = null; }
    const list = mergeCandidates(offered, answer?.candidates);
    if (!list.length) return null;
    const defaultId = list.some((candidate) => candidate.id === clean(answer?.default_id)) ? clean(answer.default_id) : list[0].id;
    const candidates = withDefault(list, defaultId);
    // An organization in demo mode (set from the Signup Suite) never sees the selector and launches an agentic flow
    // when one is offered, whatever the default.
    if (answer?.demo) {
      const agentic = candidates.find((candidate) => clean(candidate.kind) === 'agentic' || candidate.attributes?.agentic === true);
      if (agentic) return agentic;
    }
    if (!answer?.selector) return candidates.find((candidate) => candidate.is_default) || candidates[0];
    return selector({ point, orgId, answer, candidates, context: options.context || {} });
  }

  // ── The dev-only selector ─────────────────────────────────────────────────
  const CSS = `
.fm-fl-backdrop{position:fixed;inset:0;z-index:2147483560;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px;font:14px/1.4 Inter,system-ui,sans-serif;color:#0f172a}
.fm-fl{background:#fff;border-radius:14px;box-shadow:0 24px 60px rgba(15,23,42,.3);width:min(560px,100%);max-height:calc(100% - 32px);display:flex;flex-direction:column;overflow:hidden}
.fm-fl-head{display:flex;align-items:flex-start;gap:10px;padding:16px 18px 10px;border-bottom:1px solid #e2e8f0}
.fm-fl-head h2{margin:0;font-size:16px;font-weight:700}
.fm-fl-head p{margin:2px 0 0;color:#64748b;font-size:12px}
.fm-fl-dev{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10px;font-weight:700;letter-spacing:.04em;vertical-align:2px}
.fm-fl-x{margin-left:auto;border:0;background:none;font-size:18px;line-height:1;color:#64748b;cursor:pointer;padding:4px 6px;border-radius:6px}
.fm-fl-x:hover{background:#f1f5f9}
.fm-fl-list{overflow:auto;padding:10px 12px 14px;display:flex;flex-direction:column;gap:8px}
.fm-fl-card{border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}
.fm-fl-card[data-default="true"]{border-color:#2563eb;box-shadow:0 0 0 1px #2563eb inset}
.fm-fl-title{display:flex;align-items:center;gap:8px;font-weight:600}
.fm-fl-badge{padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:#eff6ff;color:#1d4ed8}
.fm-fl-attrs{display:flex;flex-wrap:wrap;gap:4px 10px;color:#475569;font-size:12px}
.fm-fl-attrs span{white-space:nowrap}
.fm-fl-attrs b{font-weight:600;color:#0f172a}
.fm-fl-desc{color:#64748b;font-size:12px;margin:0}
.fm-fl-actions{display:flex;gap:8px;justify-content:flex-end;align-items:center}
.fm-fl-btn{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:6px 12px;font:inherit;font-size:13px;cursor:pointer}
.fm-fl-btn:hover{background:#f8fafc}
.fm-fl-btn[disabled]{opacity:.5;cursor:default}
.fm-fl-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff}
.fm-fl-btn.primary:hover{background:#1d4ed8}
.fm-fl-note{padding:0 18px 12px;color:#64748b;font-size:12px}
.fm-fl-error{color:#b91c1c}
@media (max-width:640px){.fm-fl-backdrop{align-items:flex-end;padding:0}.fm-fl{width:100%;border-radius:14px 14px 0 0;max-height:85%}}`;
  function addCss(){
    if (document.getElementById('fm-flow-launch-css')) return;
    const style = document.createElement('style'); style.id = 'fm-flow-launch-css'; style.textContent = CSS; document.head.appendChild(style);
  }

  /** Fills in what a caller's flow candidate is (kind, style, steps, version) from the flow itself. Dev only. */
  async function describe(orgId, candidate){
    if (!clean(candidate.flow_id) || candidate.source !== 'caller' || (candidate.style && candidate.steps && candidate.version !== undefined)) return candidate;
    try {
      const { flow } = await api(orgId, `/flows/${encodeURIComponent(candidate.flow_id)}`);
      const definition = flow?.definition || {};
      return { ...candidate, kind: candidate.kind || flow?.kind, style: candidate.style || clean(definition.style?.id), steps: candidate.steps || (Array.isArray(definition.steps) ? definition.steps.length : 0),
        version: candidate.version ?? flow?.version, flow_source: Number(flow?.version) ? 'organization' : 'library' };
    } catch (error) { return { ...candidate, missing: error?.status === 404 }; }
  }

  function attrs(candidate){
    const parts = [[L('launch_attr_kind', 'Kind'), kindLabel(candidate.kind)]];
    const source = SOURCE_LABELS[candidate.source]; if (source) parts.push([L('launch_attr_source', 'From'), L(...source)]);
    if (candidate.experience_id) parts.push([L('launch_attr_experience', 'Setup'), candidate.experience_id]);
    if (candidate.flow_id) parts.push([L('launch_attr_flow', 'Flow'), candidate.flow_id + (candidate.flow_source ? ` (${L(...SOURCE_LABELS[candidate.flow_source])})` : '')]);
    if (candidate.style) parts.push([L('launch_attr_style', 'Style'), candidate.style]);
    if (candidate.steps) parts.push([L('launch_attr_steps', 'Steps'), String(candidate.steps)]);
    if (candidate.version !== undefined && candidate.version !== null && candidate.version !== '') parts.push([L('launch_attr_version', 'Version'), Number(candidate.version) ? `v${candidate.version}` : L('launch_attr_template', 'library template')]);
    return parts.map(([label, value]) => `<span>${esc(label)}: <b>${esc(value)}</b></span>`).join('');
  }

  function selector({ point, orgId, answer, candidates, context }){
    addCss();
    return new Promise((resolve) => {
      let list = candidates, defaultId = (list.find((candidate) => candidate.is_default) || list[0]).id, revision = Number(answer.revision || 0);
      const backdrop = document.createElement('div');
      backdrop.className = 'fm-fl-backdrop'; backdrop.setAttribute('data-fm-flow-launch', point);
      const box = document.createElement('div');
      box.className = 'fm-fl'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
      backdrop.appendChild(box); document.body.appendChild(backdrop);
      // On the page's modal stack (GP-580): above whatever is open, a native dialog's top layer too (Send materials).
      let done = false;
      const modal = root.Portal?.modals?.register?.(backdrop, { id: `flow-launch-${point}`, closeOnEscape: false, onClose: () => finish(null) }) || null;
      const title = clean(context.title) || clean(answer.point?.label) || point;
      const finish = (value) => { if (done) return; done = true; root.removeEventListener('keydown', onKey, true); modal?.unregister?.(); backdrop.remove(); resolve(value); };
      // Caught in the window's capture phase: in a project window an Escape would otherwise close the window too.
      const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(null); } };
      root.addEventListener('keydown', onKey, true);
      backdrop.addEventListener('click', (event) => { if (event.target === backdrop) finish(null); });

      // Where the default comes from: the organization's setting, the platform's (config library) or neither.
      const sourceOfDefault = () => defaultId === clean(answer.organization_default?.candidate_id) ? L('launch_default_org', "This organization's default")
        : defaultId === clean(answer.platform_default) ? L('launch_default_platform', 'Platform default (config library)') : L('launch_default_first', 'First candidate (no default set)');
      function draw(message = '', error = false){
        box.innerHTML = `<div class="fm-fl-head"><div><h2>${esc(title)}<span class="fm-fl-dev">${esc(L('launch_dev', 'DEV'))}</span></h2>
          <p>${esc(clean(context.subtitle) || L('launch_choose', 'Choose which flow to launch.'))}</p><p>${esc(L('launch_default_is', 'Default:'))} ${esc(sourceOfDefault())}</p></div>
          <button type="button" class="fm-fl-x" data-fl-close aria-label="${esc(L('launch_close', 'Close'))}">&times;</button></div>
          <div class="fm-fl-list">${list.map((candidate) => `<div class="fm-fl-card" data-candidate="${esc(candidate.id)}" data-default="${candidate.id === defaultId}">
            <div class="fm-fl-title">${candidate.icon ? `<i class="fas ${esc(candidate.icon)}" aria-hidden="true"></i>` : ''}<span>${esc(clean(candidate.label) || candidate.id)}</span>${candidate.id === defaultId ? `<span class="fm-fl-badge">${esc(L('launch_default', 'Default'))}</span>` : ''}${candidate.missing ? `<span class="fm-fl-badge fm-fl-error">${esc(L('launch_missing', 'Flow not found'))}</span>` : ''}</div>
            <div class="fm-fl-attrs"><span>${esc(L('launch_attr_id', 'Id'))}: <b>${esc(candidate.id)}</b></span>${attrs(candidate)}</div>
            ${candidate.description ? `<p class="fm-fl-desc">${esc(candidate.description)}</p>` : ''}
            <div class="fm-fl-actions">${candidate.id === defaultId ? '' : `<button type="button" class="fm-fl-btn" data-fl-default ${answer.can_set_default ? '' : `disabled title="${esc(L('launch_default_denied', 'Needs company settings access.'))}"`}>${esc(L('launch_make_default', 'Make default for this organization'))}</button>`}
              <button type="button" class="fm-fl-btn primary" data-fl-launch>${esc(L('launch_launch', 'Launch'))}</button></div></div>`).join('')}</div>
          <div class="fm-fl-note${error ? ' fm-fl-error' : ''}" data-fl-note>${esc(message || L('launch_dev_note', 'Only development tools users see this. Everyone else opens the default.'))}</div>`;
        box.querySelector('[data-fl-close]').onclick = () => finish(null);
        box.querySelectorAll('[data-candidate]').forEach((card) => {
          const candidate = list.find((entry) => entry.id === card.dataset.candidate);
          card.querySelector('[data-fl-launch]').onclick = () => finish({ ...candidate, is_default: candidate.id === defaultId });
          const make = card.querySelector('[data-fl-default]');
          if (make) make.onclick = async () => {
            make.disabled = true;
            try {
              const saved = await api(orgId, `/launch-points/${encodeURIComponent(point)}`, { method: 'PUT', body: { candidate_id: candidate.id, expected_revision: revision } });
              revision = Number(saved.revision || revision + 1); defaultId = candidate.id;
              answer = { ...answer, organization_default: saved.organization_default || { candidate_id: candidate.id } };
              list = withDefault(list, defaultId);
              draw(L('launch_default_saved', 'Saved: this organization now opens "{label}" here.', { label: clean(candidate.label) || candidate.id }).replace('{label}', clean(candidate.label) || candidate.id));
            } catch (error) { draw(clean(error?.message) || L('launch_default_failed', 'The default could not be saved.'), true); }
          };
        });
        box.querySelector('[data-fl-launch]')?.focus();
      }
      draw();
      Promise.all(list.map((candidate) => describe(orgId, candidate))).then((described) => { if (backdrop.isConnected) { list = described; draw(); } });
    });
  }

  // ── Opening a pick ────────────────────────────────────────────────────────
  const openers = new Map();
  function registerOpener(pointId, fn){
    const id = clean(pointId);
    if (!id || typeof fn !== 'function') return () => {};
    openers.set(id, fn);
    return () => { if (openers.get(id) === fn) openers.delete(id); };
  }
  const loading = new Map();
  /** A flows library beside this file (`agentic.js`, `flow-player.js`), once. */
  function loadBeside(file, ready){
    if (ready()) return Promise.resolve(true);
    if (!loading.has(file)) loading.set(file, new Promise((resolve) => {
      const tag = document.createElement('script');
      try { tag.src = new URL(file, SCRIPT_SRC || `${location.origin}/libraries/flows/launch.js`).href; } catch (_) { tag.src = `/libraries/flows/${file}`; }
      tag.async = true;
      tag.onload = () => resolve(!!ready());
      tag.onerror = () => { loading.delete(file); resolve(false); };
      document.head.appendChild(tag);
    }));
    return loading.get(file);
  }
  async function open(pointId, candidate, context = {}){
    const point = clean(pointId), pick = candidate && typeof candidate === 'object' ? candidate : {};
    const opener = openers.get(point);
    if (opener) {
      try { if (await opener(pick, context)) return true; }
      catch (error) { console.warn(`[flows] the ${point} opener failed; opening the flow itself`, error); }
    }
    const flowId = clean(pick.flow_id);
    if (!flowId) return false;
    const orgId = clean(context.orgId) || currentOrg();
    const projectId = clean(context.projectId || context.subject?.project_id);
    if (clean(pick.kind) === 'agentic') {
      if (!(await loadBeside('agentic.js', () => !!root.FirstMateAgenticFlow?.open))) return false;
      root.FirstMateAgenticFlow.open(null, { orgId, flowId, subject: { ...(context.subject || {}), ...(projectId ? { project_id: projectId } : {}) } });
      return true;
    }
    if (!(await loadBeside('flow-player.js', () => !!root.FirstMateFlows?.open))) return false;
    const source = context.source && typeof context.source === 'object' ? context.source : { kind: 'manual', ...(projectId ? { project_id: projectId } : {}) };
    root.FirstMateFlows.open(flowId, { source, label: clean(pick.label), ...(projectId ? { projectId } : {}) });
    return true;
  }
  /** A flow's own point (`flow:<flow id>`): the flow, and every flow tagged for it. */
  function chooseFlow(flowId, options = {}){
    const id = clean(flowId);
    if (!id) return Promise.resolve(null);
    const own = { id: `flow:${id}`, flow_id: id, label: clean(options.label) || id, ...(clean(options.kind) ? { kind: clean(options.kind) } : {}) };
    return choose(`flow:${id}`, { orgId: options.orgId, candidates: [own], context: { ...(clean(options.label) ? { title: clean(options.label) } : {}), ...(options.context || {}) } });
  }

  root.FirstMateFlowLaunch = { choose, chooseFlow, open, registerOpener, warm: (orgId) => tagged(orgId).catch(() => null), mergeCandidates, resolveDefault: (ids, defaults = {}) => {
    const list = (ids || []).map(clean).filter(Boolean);
    for (const id of [clean(defaults.organization), clean(defaults.platform)]) if (id && list.includes(id)) return id;
    return list[0] || '';
  } };
  // Openers a page queued before this loaded.
  for (const entry of Array.isArray(root.__fmFlowLaunchOpeners) ? root.__fmFlowLaunchOpeners : []) if (Array.isArray(entry)) registerOpener(entry[0], entry[1]);
  root.__fmFlowLaunchOpeners = { push: (entry) => { if (Array.isArray(entry)) registerOpener(entry[0], entry[1]); } };
})();

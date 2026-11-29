/*
 * Agentic flows (GP-319; docs/architecture/flows.md, "Agentic flows (GP-317)", "Dev mode"): every agentic flow this
 * organization plays, the one open on this page first, each opened in the agentic flow editor
 * (libraries/flows/agentic-flow-editor.js): its instructions, opening, steps and widgets, a picker over the surface's
 * widgets and the whole widget catalog, the code behind it, saved as the organization's copy or to the library.
 *
 * An open workspace says so with `fm:agentic-flow:open` ({ key?, orgId?, flowId, name?, widgets, files?, reload? }) and
 * `fm:agentic-flow:close` ({ key? | flowId }); it answers `fm:agentic-flow:query` by announcing again, which this
 * section sends when it loads (it loads the first time it is opened, often after the workspace).
 */
export function mount(root, { api, T, esc, orgId, toast, VERSION }) {
  const open = new Map();
  let editor = null, editing = '', token = 0;
  const keyOf = (detail) => String(detail?.key || detail?.flowId || '');
  const onOpen = (event) => { const detail = event.detail || {}; if (!detail.flowId) return; open.set(keyOf(detail), detail); if (!editing) list(); };
  const onClose = (event) => { open.delete(keyOf(event.detail)); if (!editing) list(); };
  window.addEventListener('fm:agentic-flow:open', onOpen);
  window.addEventListener('fm:agentic-flow:close', onClose);

  async function list() {
    const mine = ++token;
    editor?.destroy(); editor = null; editing = '';
    let flows = [], templates = [], failure = '';
    try {
      const answer = await api(`/v1/flows/organizations/${encodeURIComponent(orgId())}/flows`);
      flows = (answer.flows || []).filter((flow) => flow.kind === 'agentic');
      templates = (answer.templates || []).filter((template) => template.definition?.kind === 'agentic' && !flows.some((flow) => flow.id === template.id));
    } catch (error) { failure = error.message; }
    if (mine !== token) return;
    const row = (id, title, sub, badge = '', tone = '') => `<li class="fm-dc-row"><button type="button" class="fm-dc-link" data-af-open="${esc(id)}"><strong>${esc(title || id)}</strong><small>${esc(sub)}</small></button>${badge ? `<span class="fm-dc-badge ${tone}">${esc(badge)}</span>` : ''}</li>`;
    const here = [...open.values()].filter((detail) => !detail.orgId || detail.orgId === orgId());
    root.innerHTML = `<p class="fm-dc-intro">${esc(T('dc_af_intro', 'Flows the agent plays in a workspace: its instructions, opening, steps and widgets. Saving makes this organization’s copy; the library entry is the default until then.'))}</p>
      ${here.length ? `<h3 class="fm-dc-h">${esc(T('dc_af_here', 'Open on this page'))}</h3><ul class="fm-dc-list">${here.map((detail) => row(keyOf(detail), detail.name || detail.flowId, detail.flowId, T('dc_af_open_badge', 'open'), 'fm-dc-ok')).join('')}</ul>` : ''}
      ${failure ? `<p class="fm-dc-error">${esc(failure)}</p>` : ''}
      <h3 class="fm-dc-h">${esc(T('dc_af_org_flows', 'This organization'))}</h3>
      <ul class="fm-dc-list">${flows.map((flow) => row(flow.id, flow.name, `${flow.id} · v${Number(flow.latest_version) || 0}${flow.published_version !== flow.latest_version ? ` (${T('dc_af_published', 'published')} v${Number(flow.published_version) || 0})` : ''}`, T('dc_af_own_copy', 'own copy'))).join('') || `<li class="fm-dc-empty">${esc(T('dc_af_no_org_flows', 'No agentic flows of its own.'))}</li>`}</ul>
      <h3 class="fm-dc-h">${esc(T('dc_af_library_flows', 'Library defaults'))}</h3>
      <ul class="fm-dc-list">${templates.map((template) => row(template.id, template.title || template.definition?.name, `flow_template/${template.id}`, T('dc_af_library_badge', 'library'))).join('') || `<li class="fm-dc-empty">${esc(T('dc_af_no_library', 'No agentic flows in the library.'))}</li>`}</ul>`;
  }

  async function edit(key) {
    const detail = open.get(key) || [...open.values()].find((entry) => entry.flowId === key) || null;
    const flowId = detail?.flowId || key;
    ++token; editing = flowId;
    const { mountAgenticFlowEditor } = await import(`../../flows/agentic-flow-editor.js?v=${VERSION}`);
    if (editing !== flowId) return;
    editor?.destroy();
    root.innerHTML = '';
    editor = mountAgenticFlowEditor(root, { api, orgId, flowId, host: detail, T, toast, onBack: list });
  }

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-af-open]');
    if (target) edit(target.dataset.afOpen);
  });
  list();
  // Workspaces that opened before this section loaded announce themselves again.
  window.dispatchEvent(new CustomEvent('fm:agentic-flow:query'));
  return { shown: () => { if (!editing) list(); } };
}

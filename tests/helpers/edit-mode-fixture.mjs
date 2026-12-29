// A page for edit mode's browser tests (tests/edit-mode-browser.test.mjs) and for looking at it by hand
// (`node tests/helpers/edit-mode-fixture.mjs 8790`, then open http://127.0.0.1:8790/fixture.html).
//
// It serves public/ as the site does and fakes the edit-mode API in memory with the shared operations
// (public/libraries/edit-mode/ops.js), so the editor runs against the registration contract alone: a fake slot
// library (declared items -> published overlay -> draft), a second slot that accepts moves from the first, a slot in
// a same-origin frame, and a fake flow player whose run keeps its step and answers whatever the presentation.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const ops = await import(pathToFileURL(path.join(ROOT, 'libraries/edit-mode/ops.js')).href);
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' };
const ORG = 'org_test';

const SLOT_LIBRARY = `
(function(){
  const DECLARED = {
    'project.header.actions': { label: ['em_test_header', 'Project header buttons'], layout: 'row', items: [
      { id: 'close', label: 'Close out', icon: 'fa-flag-checkered', emphasis: 'primary', priority: 100, group: 'actions', action: { type: 'handler', id: 'close' } },
      { id: 'archive', label: 'Archive', icon: 'fa-box-archive', tooltip: 'Archive this project', priority: 200, group: 'actions', action: { type: 'handler', id: 'archive' } },
      { id: 'share', label: 'Share', icon: 'fa-share', priority: 300, group: 'actions', action: { type: 'handler', id: 'share' } },
      { id: 'settings', label: 'Settings', icon: 'fa-gear', priority: 1000, group: 'settings', action: { type: 'handler', id: 'settings' } }
    ], accepts: { emphasis: ['default', 'primary', 'quiet'], actions: ['flow', 'action', 'route', 'url'] } },
    'project.header.menu': { label: ['em_test_menu', 'Project menu'], layout: 'menu', items: [
      { id: 'print', label: 'Print', icon: 'fa-print', priority: 100, group: 'actions', action: { type: 'handler', id: 'print' } }
    ], accepts: { emphasis: ['default', 'quiet'], actions: ['flow', 'route'], moves_from: ['slot:project.header.actions'] } },
    'frame.toolbar': { label: ['em_test_frame', 'Frame toolbar'], layout: 'toolbar', items: [
      { id: 'refresh', label: 'Refresh', icon: 'fa-rotate', priority: 100, group: 'actions', action: { type: 'handler', id: 'refresh' } },
      { id: 'filter', label: 'Filter', icon: 'fa-filter', priority: 200, group: 'actions', action: { type: 'handler', id: 'filter' } }
    ], accepts: { emphasis: ['default', 'primary'], actions: ['flow'] } },
    'project.footer.extra': { label: ['em_test_empty', 'Footer extras'], layout: 'row', items: [], accepts: { emphasis: ['default'], actions: ['flow'] } }
  };
  window.__clicks = [];
  window.__published = window.__published || {};
  function resolve(slotId, overlay){
    const declared = DECLARED[slotId].items.map((item) => ({ ...item, origin: 'code' }));
    const added = (overlay?.added || []).map((item) => ({ group: 'actions', priority: 900, ...item, origin: 'organization' }));
    const items = [...declared, ...added].map((item) => ({ ...item, ...(overlay?.changes?.[item.id] || {}) }));
    const groups = ['actions', 'settings'];
    return items.map((item, i) => ({ item, i })).sort((a, b) => groups.indexOf(a.item.group || 'actions') - groups.indexOf(b.item.group || 'actions') || (a.item.priority ?? 500) - (b.item.priority ?? 500) || a.i - b.i).map((x) => x.item);
  }
  window.mountTestSlot = function(el, slotId){
    const target = 'slot:' + slotId;
    let items = [];
    function draw(){
      const E = window.FirstMateEditables;
      const overlay = E.draftFor(target) ?? window.__published[target]?.value ?? null;
      items = resolve(slotId, overlay);
      const editing = E.active && !E.previewing;
      el.innerHTML = items.filter((item) => editing || !item.hidden).map((item) => '<button type="button" class="tb ' + (item.emphasis || 'default') + (item.hidden ? ' is-hidden' : '') + '"' + (item.tooltip ? ' title="' + String(item.tooltip).replace(/[<>&"]/g, '') + '"' : '') + ' data-fm-slot-item="' + item.id + '"><i class="fas ' + (item.icon || '') + '"></i> <span>' + String(item.label || '').replace(/[<>&]/g, '') + '</span></button>').join('');
      handle && handle.changed();
    }
    el.addEventListener('click', (event) => { const b = event.target.closest('[data-fm-slot-item]'); if (b) window.__clicks.push(slotId + ':' + b.getAttribute('data-fm-slot-item')); });
    let handle = null;
    handle = window.FirstMateEditables.register(el, {
      kind: 'slot', target, label: DECLARED[slotId].label,
      describe: () => ({ kind: 'slot', slot_id: slotId, context: { app: 'project.overview' }, layout: DECLARED[slotId].layout, items: items.map((i) => ({ id: i.id, kind: i.kind || 'button', label: i.label, tooltip: i.tooltip || '', icon: i.icon, emphasis: i.emphasis, hidden: !!i.hidden, presentation: i.presentation || [], origin: i.origin, action: i.action, priority: i.priority, group: i.group })), accepts: DECLARED[slotId].accepts }),
      preview: () => draw(),
      try: (id) => window.__clicks.push('try:' + slotId + ':' + id)
    });
    window.FirstMateEditables.on('change', () => draw());
    draw();
    return { draw };
  };
})();`;

const FLOW_PLAYER = `
(function(){
  const PARAMS = [
    { key: 'style', label: ['em_test_style', 'Style'], type: 'choice', options: [{ value: 'cards', label: 'Cards' }, { value: 'panel', label: 'Panel' }, { value: 'sheet', label: 'Sheet' }] },
    { key: 'size', label: ['em_test_size', 'Size'], type: 'size', options: [{ value: 's', label: 'S' }, { value: 'm', label: 'M' }, { value: 'l', label: 'L' }, { value: 'full', label: 'Full' }] },
    { key: 'steps', label: ['em_test_steps', 'Steps'], type: 'choice', options: [{ value: 'none', label: 'None' }, { value: 'top', label: 'Top' }, { value: 'rail', label: 'Rail' }] },
    { key: 'progress', label: ['em_test_progress', 'Progress'], type: 'boolean' },
    { key: 'accent', label: ['em_test_accent', 'Accent'], type: 'color' },
    { key: 'preset', label: ['flows_param_preset', 'Preset'], type: 'choice', options: [{ value: 'closeout', label: ['flows_param_preset_checklist', 'Checklist'] }, { value: 'wizard', label: ['flows_param_preset_sheet', 'Sheet'] }] },
    { key: 'markers', label: ['em_test_markers', 'Step markers'], type: 'choice', options: [{ value: 'preset', label: 'As the preset' }, { value: 'letters', label: 'Letters' }, { value: 'numbers', label: 'Numbers' }, { value: 'none', label: 'None' }] }
  ];
  const PRESETS = { closeout: { markers: 'letters' }, wizard: { markers: 'numbers' } };
  window.mountTestFlow = function(el){
    const run = { step: 2, answers: {} };
    const inherited = { style: 'cards', size: 'm', steps: 'top', progress: false, accent: '#2563eb', preset: 'closeout', markers: 'preset' };
    let presentation = { ...inherited };
    el.innerHTML = '<div class="flow-frame" data-fm-flow-surface><h3 class="flow-title"></h3><label>Name <input id="flow-answer"></label><button type="button" id="flow-next">Next</button></div>';
    const frame = el.querySelector('.flow-frame');
    const input = el.querySelector('#flow-answer');
    input.addEventListener('input', () => { run.answers.name = input.value; });
    el.querySelector('#flow-next').addEventListener('click', () => { run.step += 1; draw(); });
    function draw(){
      frame.className = 'flow-frame style-' + presentation.style + ' size-' + presentation.size;
      frame.dataset.steps = presentation.steps; frame.dataset.markers = presentation.markers === 'preset' || !presentation.markers ? PRESETS[presentation.preset].markers : presentation.markers; frame.dataset.progress = String(!!presentation.progress); frame.style.borderColor = presentation.accent;
      el.querySelector('.flow-title').textContent = 'Step ' + run.step;
      if (input.value !== (run.answers.name || '')) input.value = run.answers.name || '';
    }
    window.__flowRun = run;
    window.__flowPresentation = () => presentation;
    // As the flow player does: the kind's and this flow's override, each the draft when edit mode has one, else published.
    function resolve(){
      const E = window.FirstMateEditables;
      const layer = (target) => E.draftFor(target) ?? window.__published[target]?.value ?? null;
      let next = { ...inherited };
      for (const value of [layer('flows:workflow'), layer('flow:flow_closeout')]) if (value) next = { ...next, ...(value.id ? { style: value.id } : {}), ...(value.params || {}) };
      return next;
    }
    window.FirstMateEditables.register(el, {
      kind: 'flow', target: 'flow:flow_closeout', label: ['em_test_flow', 'Closeout'],
      describe: () => Promise.resolve({ kind: 'flow', flow_id: 'flow_closeout', flow_kind: 'workflow', surface: 'modal', presentation: resolve(), resolved: (() => { const p = resolve(); return { ...p, markers: p.markers === 'preset' || !p.markers ? PRESETS[p.preset].markers : p.markers }; })(), parameters: PARAMS, presets: PRESETS, editable: { flow: true }, hot_edit_id: 'flow_closeout' }),
      preview: (next) => { presentation = next ? { ...resolve(), ...next } : resolve(); draw(); }
    });
    window.FirstMateEditables.on('change', () => { presentation = resolve(); draw(); });
    presentation = resolve();
    draw();
  };
})();`;

const PAGE = (body, extraHead = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:Arial,sans-serif;margin:0;padding:60px 40px 120px}@media (max-width:640px){body{padding:60px 12px 160px}}.row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.menu{display:flex;flex-direction:column;gap:4px;width:160px;margin-top:16px}.tb{padding:6px 10px;border:1px solid #ccc;border-radius:6px;background:#fff}.tb.primary{background:#2563eb;color:#fff}.tb.quiet{border-style:dashed}.is-hidden{opacity:.35;text-decoration:line-through}.flow-frame{margin-top:80px;border:2px solid #2563eb;padding:16px;width:520px;max-width:100%;box-sizing:border-box}.flow-frame.size-s{width:360px}.flow-frame.size-l{width:640px}.flow-frame.size-full{width:auto}.flow-frame.style-panel{background:#f8fafc}.flow-frame.style-sheet{border-radius:16px}iframe{width:420px;max-width:100%;height:90px;border:1px solid #ddd;margin-top:16px}</style>
<script>window.__APP={orgId:'${ORG}',orgName:'Test Co'};</script>${extraHead}
<script src="/libraries/edit-mode/registry.js"></script>
</head><body>${body}</body></html>`;

const MAIN = PAGE(`<h1>Fixture project</h1>
<div class="row" id="slot-actions"></div>
<div class="menu" id="slot-menu"></div>
<button type="button" id="other">Not a slot</button>
<iframe id="frame" src="/frame.html"></iframe>
<div id="flow"></div>
<div class="row" id="slot-empty" style="justify-content:flex-end;width:520px;max-width:100%;min-height:40px;border:1px solid #eee"></div>
<div class="fm-tooltip" id="fmTooltip" style="position:fixed;right:8px;top:8px;background:#000;color:#fff">Page tooltip</div>
<script>${SLOT_LIBRARY}${FLOW_PLAYER}
window.__otherClicks = 0; document.getElementById('other').addEventListener('click', () => window.__otherClicks++);
window.__realtime = [];
window.PlatformRealtime = { subscribe(org, prefix, fn){ window.__realtime.push(fn); return () => {}; } };
window.FirstMateFlowEditor = { open(id){ window.__openedFlow = id; }, edit(id){ window.__openedFlow = id; } };
window.FirstMateFlows = { preview(el, definition){ window.__previewedFlow = definition.id; el.textContent = 'Preview of ' + definition.id; return { destroy(){} }; } };
fetch('/__test/published').then((r) => r.json()).then((published) => {
  window.__published = published;
  window.__slots = { actions: mountTestSlot(document.getElementById('slot-actions'), 'project.header.actions'), menu: mountTestSlot(document.getElementById('slot-menu'), 'project.header.menu'), empty: mountTestSlot(document.getElementById('slot-empty'), 'project.footer.extra') };
  mountTestFlow(document.getElementById('flow'));
  window.__ready = true;
});
</script>`);
const FRAME = PAGE(`<div class="row" id="slot-frame"></div><script>${SLOT_LIBRARY}
fetch('/__test/published').then((r) => r.json()).then((published) => { window.__published = published; mountTestSlot(document.getElementById('slot-frame'), 'frame.toolbar'); window.__ready = true; });</script>`).replace('padding:60px 40px 120px', 'padding:8px');

export async function startFixture(port = 0) {
  const state = { published: new Map(), draft: { revision: 0, destination: 'organization', ops: [], bases: {} }, changesets: [], seq: 0, flows: [{ id: 'flow_closeout', name: 'Closeout', kind: 'workflow', icon: 'fa-flag-checkered', status: 'published' }], requests: [] };
  const read = (target) => state.published.get(target) || { value: null, revision: 0 };
  const LABELS = { 'slot:project.header.actions': 'Project header buttons', 'slot:project.header.menu': 'Project menu', 'slot:frame.toolbar': 'Frame toolbar', 'slot:project.footer.extra': 'Footer extras', 'flow:flow_closeout': 'Closeout', 'flows:workflow': 'All workflows' };
  function write(target, value, author, note = '', reverts = '') {
    const before = read(target);
    state.published.set(target, { value, revision: before.revision + 1 });
    return { target, label: LABELS[target] || target, before: before.value, after: value, revision_before: before.revision, revision_after: before.revision + 1 };
  }
  function publishOps(list, bases, note, author, reverts = '') {
    const prepared = [];
    for (const target of ops.targetsOf(list)) {
      const current = read(target);
      const base = bases[target] || current;
      const conflicts = base.revision === current.revision ? [] : ops.findConflicts(target, base.value, current.value, list);
      const applied = ops.applyOps(current.value, list, target);
      const value = Object.keys(applied).length ? applied : null;
      const errors = [];
      for (const item of value?.added || []) if (item.action?.type === 'flow' && !state.flows.find((f) => f.id === item.action.flow_id && f.status === 'published')) errors.push({ target, message: `The flow ${item.action.flow_id} is not published.` });
      prepared.push({ target, current, value, conflicts, errors });
    }
    const conflicts = prepared.flatMap((p) => p.conflicts);
    if (conflicts.length) return { status: 409, body: { ok: false, error: 'edit_mode_conflict', message: 'Someone else published.', details: { conflicts, current: Object.fromEntries(prepared.filter((p) => p.conflicts.length).map((p) => [p.target, p.current])) } } };
    const errors = prepared.flatMap((p) => p.errors);
    if (errors.length) return { status: 400, body: { ok: false, error: 'edit_mode_invalid', message: 'Not published.', details: { errors } } };
    const targets = prepared.filter((p) => JSON.stringify(p.value) !== JSON.stringify(p.current.value)).map((p) => write(p.target, p.value));
    const changeset = { id: `emc_${++state.seq}`, organization_id: ORG, destination: 'organization', author_id: author, author_name: author, note, reverts, targets, created_at: new Date().toISOString(), seq: state.seq };
    state.changesets.unshift(changeset);
    return { status: 200, body: { ok: true, changeset } };
  }
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const body = (req) => new Promise((resolve) => { let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } }); });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    state.requests.push(`${req.method} ${p}`);
    if (p === '/fixture.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(MAIN); }
    if (p === '/frame.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(FRAME); }
    if (p === '/__test/published') return json(res, 200, Object.fromEntries(state.published));
    if (p === '/__test/state') return json(res, 200, { draft: state.draft, published: Object.fromEntries(state.published), changesets: state.changesets });
    if (p === '/__test/publish-as-other' && req.method === 'POST') { const b = await body(req); return json(res, 200, publishOps(b.ops, {}, b.note || '', 'Ben').body); }
    const prefix = `/v1/edit-mode/organizations/${ORG}`;
    if (p === `${prefix}/access`) return json(res, 200, { ok: true, allowed: true, destinations: ['organization'], organization: { id: ORG, name: 'Test Co' } });
    if (p === `${prefix}/draft` && req.method === 'GET' && state.draftDelayMs) await new Promise((r) => setTimeout(r, state.draftDelayMs)); // a slow start, as on dev
    if (p === `${prefix}/draft` && req.method === 'GET') return json(res, 200, { ok: true, draft: state.draft, published: Object.fromEntries(ops.targetsOf(state.draft.ops).map((t) => [t, { ...read(t), label: LABELS[t] }])) });
    if (p === `${prefix}/draft` && req.method === 'PUT') {
      const b = await body(req);
      if (Number(b.expected_revision) !== state.draft.revision) return json(res, 409, { ok: false, error: 'edit_mode_draft_conflict', message: 'Changed in another tab', details: { revision: state.draft.revision } });
      state.draft = { revision: state.draft.revision + 1, destination: b.destination || 'organization', ops: b.ops || [], bases: b.bases || {} };
      return json(res, 200, { ok: true, draft: state.draft });
    }
    if (p === `${prefix}/targets`) {
      const targets = String(url.searchParams.get('target') || '').split(',').filter(Boolean);
      return json(res, 200, { ok: true, targets: Object.fromEntries(targets.map((t) => [t, { ...read(t), label: LABELS[t] || t }])), unavailable: [] });
    }
    if (p === `${prefix}/publish` && req.method === 'POST') {
      const b = await body(req);
      if (b.draft_revision !== undefined && b.draft_revision !== state.draft.revision) return json(res, 409, { ok: false, error: 'edit_mode_draft_conflict', message: 'stale' });
      const result = publishOps(state.draft.ops, state.draft.bases, b.note || '', 'Jack');
      if (result.status !== 200) return json(res, result.status, result.body);
      state.draft = { revision: state.draft.revision + 1, destination: state.draft.destination, ops: [], bases: {} };
      return json(res, 200, { ...result.body, draft: state.draft });
    }
    if (p === `${prefix}/changesets`) return json(res, 200, { ok: true, changesets: url.searchParams.get('target') ? state.changesets.filter((c) => c.targets.some((t) => t.target === url.searchParams.get('target'))) : state.changesets });
    const revert = p.match(new RegExp(`^${prefix}/changesets/([^/]+)/revert$`));
    if (revert && req.method === 'POST') {
      const changeset = state.changesets.find((c) => c.id === revert[1]);
      const list = changeset.targets.flatMap((t) => ops.opsBetween(t.target, t.after, t.before, 'r'));
      const bases = Object.fromEntries(changeset.targets.map((t) => [t.target, { revision: t.revision_after, value: t.after }]));
      const result = publishOps(list, bases, `Revert ${changeset.note}`, 'Jack', changeset.id);
      return json(res, result.status, result.body);
    }
    if (p === `/v1/flows/organizations/${ORG}/flows` && req.method === 'POST') {
      const b = await body(req);
      const flow = { id: `flow_new${state.flows.length}`, name: b.definition?.name, kind: b.definition?.kind, icon: b.definition?.icon, status: 'draft' };
      state.flows.push(flow);
      return json(res, 201, { ok: true, flow });
    }
    if (p === `/v1/flows/organizations/${ORG}/flows`) return json(res, 200, { ok: true, flows: state.flows });
    const flowPut = p.match(new RegExp(`^/v1/flows/organizations/${ORG}/flows/([^/]+)$`));
    if (flowPut && req.method === 'PUT') { const f = state.flows.find((x) => x.id === flowPut[1]); if (f) f.status = 'published'; return json(res, 200, { ok: true, flow: f }); }
    if (flowPut) return json(res, 200, { ok: true, flow: { ...state.flows.find((x) => x.id === flowPut[1]), definition: {}, version: 1 } });
    if (p.startsWith('/v1/')) return json(res, 404, { ok: false, error: 'not_found' });
    try {
      const file = path.join(ROOT, path.normalize(p).replace(/^([/\\])+/, ''));
      if (!file.startsWith(ROOT)) throw new Error('outside');
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404); res.end('not found'); }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((resolve) => server.close(resolve)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const fixture = await startFixture(Number(process.argv[2]) || 8790);
  console.log(`${fixture.url}/fixture.html`);
}

/* libraries/flows/run-view.js
 * A finished flow run, read back (docs/architecture/flows.md, "Reading a run back"): who ran it, when, what it was about,
 * how it ended and every answer, step by step, as question → answer. Read-only. Works anywhere:
 *
 *   FirstMateFlowRunView.open({ runId })                                     // one run
 *   FirstMateFlowRunView.open({ flowId, projectId?, eventId?, contactId? })  // the latest finished run about a subject
 *   FirstMateFlowRunView.mount(host, sameOptions)                            // drawn inline: { refresh, destroy }
 *
 * `open` draws a bottom tray when the page is narrow and a window when it is wide. That follows the overlay's own size
 * (a container query on the overlay), never the screen's, so it is right inside a phone app, an iframe or a split view.
 * The catalog widget `flow.run_view` (overview tiles, the job view, the assistant) shows a card and opens this; a slot
 * button naming the handler `flows.run_view` with `input: { flow_id }` opens it too (app-slots.js). The server decides who may read a run.
 */
(function(){
  const root = window;
  if (root.FirstMateFlowRunView) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const fill = (text, values) => (values ? String(text).replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : text);
  const L = (key, fallback, values) => fill(root.PlatformLanguage?.text?.('flows', key, fallback, values) ?? fallback, values);
  const lang = () => root.PlatformLanguage;
  const orgOf = (options) => clean(options?.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
  const flowsBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
  const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

  /** The read-back from the server: one run by id, or the latest finished run of a flow about a subject (null: none). */
  async function load(options){
    if (options.readback !== undefined) return options.readback;
    if (!root.PlatformAPI?.request) throw new Error(L('rv_unavailable', 'Answers are not available here.'));
    const org = orgOf(options);
    const runId = clean(options.runId || options.run_id);
    let path;
    if (runId) path = `/runs/${encodeURIComponent(runId)}/readback`;
    else {
      const query = new URLSearchParams();
      for (const [name, value] of [['flow_id', options.flowId || options.flow_id], ['project_id', options.projectId || options.project_id], ['event_id', options.eventId || options.event_id], ['contact_id', options.contactId || options.contact_id]]) if (clean(value)) query.set(name, clean(value));
      if (!query.get('flow_id')) throw new Error(L('rv_no_flow', 'Choose which workflow to show.'));
      path = `/readback?${query}`;
    }
    const answer = await root.PlatformAPI.request(`${flowsBase()}/organizations/${encodeURIComponent(org)}${path}`);
    return answer?.readback ?? null;
  }

  // ── Words for values ──────────────────────────────────────────────────────
  const currency = () => clean(lang()?.context?.()?.currency) || 'USD';
  function when(iso, options = { dateStyle: 'medium', timeStyle: 'short' }){
    if (!clean(iso)) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return clean(iso);
    try { return lang()?.date ? lang().date(date, options) : new Intl.DateTimeFormat(undefined, options).format(date); } catch { return date.toLocaleString(); }
  }
  const numberText = (value, options) => { try { return lang()?.number ? lang().number(Number(value), options) : new Intl.NumberFormat(undefined, options).format(Number(value)); } catch { return String(value); } };
  const listText = (items) => { try { return lang()?.list ? lang().list(items) : new Intl.ListFormat(undefined).format(items); } catch { return items.join(', '); } };
  const humanKey = (key) => clean(key).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

  /** One answer as HTML (escaped): a pick's words, a date, an amount, yes or no, a link for a phone or an email. */
  function answerHtml(answer){
    const value = answer.value;
    const options = Array.isArray(answer.options) ? answer.options : [];
    const named = (id) => options.find((option) => option.id === clean(id))?.label || clean(id);
    switch (answer.input) {
      case 'select': return esc(named(value));
      case 'multi': return esc(listText((Array.isArray(value) ? value : [value]).map(named)));
      case 'yes_no': return esc(value === true || value === 'yes' || value === 'true' ? L('rv_yes', 'Yes') : L('rv_no', 'No'));
      case 'money': return Number.isFinite(Number(value)) ? esc(numberText(value, { style: 'currency', currency: currency() })) : esc(value);
      case 'percent': return Number.isFinite(Number(value)) ? esc(numberText(Number(value) / 100, { style: 'percent', maximumFractionDigits: 2 })) : esc(value);
      case 'number': return Number.isFinite(Number(value)) ? esc(numberText(value)) : esc(value);
      case 'date': return esc(/^\d{4}-\d{2}-\d{2}$/.test(clean(value)) ? when(`${clean(value)}T12:00:00`, { dateStyle: 'medium' }) : when(value));
      case 'phone': return `<a href="tel:${esc(clean(value).replace(/[^\d+]/g, ''))}">${esc(value)}</a>`;
      case 'email': return `<a href="mailto:${esc(value)}">${esc(value)}</a>`;
      case 'signature': return esc(L('rv_signed', 'Signed'));
      default: break;
    }
    if (typeof value === 'boolean') return esc(value ? L('rv_yes', 'Yes') : L('rv_no', 'No'));
    if (Array.isArray(value)) return esc(listText(value.map((entry) => isObject(entry) ? clean(entry.label || entry.name || entry.title || entry.id) : clean(entry)).filter(Boolean)));
    if (isObject(value)) {
      // A record (an address, a module's or a document block's answer): its plain fields, never its raw shape.
      const rows = Object.entries(value).filter(([, entry]) => ['string', 'number', 'boolean'].includes(typeof entry) && clean(entry) !== '').slice(0, 12);
      if (!rows.length) return esc(L('rv_recorded', 'Recorded'));
      if (answer.input === 'address') return esc(rows.map(([, entry]) => clean(entry)).join(', '));
      return `<span class="fm-run-view-fields">${rows.map(([key, entry]) => `<span><em>${esc(humanKey(key))}</em> ${esc(typeof entry === 'boolean' ? (entry ? L('rv_yes', 'Yes') : L('rv_no', 'No')) : entry)}</span>`).join('')}</span>`;
    }
    return esc(value);
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  const CSS = `
.fm-run-view{container:fm-run-view/inline-size;font:inherit;color:var(--text,#101828);min-width:0}
.fm-run-view *{box-sizing:border-box}
.fm-run-view-head{display:flex;gap:12px;align-items:flex-start;min-width:0}
.fm-run-view-icon{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:color-mix(in srgb,var(--run-color,var(--primary,#1769aa)) 14%,transparent);color:var(--run-color,var(--primary,#1769aa));font-size:17px}
.fm-run-view-title{min-width:0;flex:1}
.fm-run-view-title h2{margin:0;font-size:17px;line-height:1.3;font-weight:650;overflow-wrap:anywhere}
.fm-run-view-meta{margin:3px 0 0;color:var(--text-muted,#667085);font-size:13px;line-height:1.45;overflow-wrap:anywhere}
.fm-run-view-pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.fm-run-view-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:color-mix(in srgb,var(--pill,#667085) 14%,transparent);color:var(--pill-text,var(--text,#101828))}
.fm-run-view-pill::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--pill,#667085)}
.fm-run-view-steps{display:flex;flex-direction:column;gap:14px;margin-top:16px}
.fm-run-view-step h3{margin:0 0 6px;font-size:12px;font-weight:650;letter-spacing:.03em;text-transform:uppercase;color:var(--text-muted,#667085)}
.fm-run-view-step dl{margin:0;border:1px solid var(--border,#e4e7ec);border-radius:12px;overflow:hidden;background:var(--surface,#fff)}
.fm-run-view-row{display:grid;grid-template-columns:minmax(0,1fr);gap:2px;padding:10px 12px;border-top:1px solid var(--border,#e4e7ec)}
.fm-run-view-row:first-child{border-top:0}
.fm-run-view-row dt{color:var(--text-muted,#667085);font-size:13px;line-height:1.4}
.fm-run-view-row dd{margin:0;font-size:15px;line-height:1.45;font-weight:550;white-space:pre-wrap;overflow-wrap:anywhere}
.fm-run-view-row dd a{color:var(--primary-readable,var(--primary,#1769aa))}
.fm-run-view-fields{display:flex;flex-direction:column;gap:2px;white-space:normal}
.fm-run-view-fields em{font-style:normal;color:var(--text-muted,#667085);font-weight:500;margin-right:4px}
.fm-run-view-empty,.fm-run-view-status{padding:18px 4px;color:var(--text-muted,#667085);font-size:14px;line-height:1.5}
@container fm-run-view (min-width:520px){.fm-run-view-row{grid-template-columns:minmax(140px,2fr) minmax(0,3fr);gap:16px;align-items:baseline}}
.fm-run-view-overlay{position:fixed;inset:0;z-index:2147483300;container:fm-run-view-overlay/size;background:rgba(16,24,40,.45)}
.fm-run-view-frame{height:100%;display:flex;align-items:flex-end;justify-content:center}
.fm-run-view-sheet{width:100%;max-height:88%;display:flex;flex-direction:column;background:var(--surface,#fff);color:var(--text,#101828);border-radius:18px 18px 0 0;box-shadow:0 -12px 40px rgba(16,24,40,.25);overflow:hidden;padding-bottom:env(safe-area-inset-bottom,0)}
.fm-run-view-grab{flex:none;width:40px;height:4px;border-radius:2px;background:var(--border,#d0d5dd);margin:8px auto 0}
.fm-run-view-top{flex:none;display:flex;justify-content:flex-end;padding:6px 8px 0}
.fm-run-view-close{width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:var(--text-muted,#667085);cursor:pointer;font-size:17px}
.fm-run-view-close:hover,.fm-run-view-close:focus-visible{background:var(--surface-hover,#f2f4f7)}
.fm-run-view-body{overflow:auto;padding:0 18px 20px;overscroll-behavior:contain}
@container fm-run-view-overlay (min-width:720px){
  .fm-run-view-frame{align-items:center;padding:24px}
  .fm-run-view-sheet{width:min(640px,100%);max-height:min(760px,calc(100% - 48px));border-radius:18px;box-shadow:0 24px 60px rgba(16,24,40,.3);padding-bottom:0}
  .fm-run-view-grab{display:none}
  .fm-run-view-body{padding:0 24px 24px}
}
.fm-run-card{container:fm-run-card/size;height:100%;min-height:0;display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--border,#e4e7ec);border-radius:14px;background:var(--surface,#fff);color:var(--text,#101828);min-width:0;overflow:hidden}
.fm-run-card .fm-run-view-head h2{font-size:15px}
.fm-run-card-preview{flex:1;min-height:0;overflow:hidden;margin:0;display:flex;flex-direction:column;gap:6px}
.fm-run-card-preview div{display:flex;gap:8px;font-size:13px;min-width:0}
.fm-run-card-preview dt{color:var(--text-muted,#667085);flex:none;max-width:50%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-run-card-preview dd{margin:0;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-run-card-open{align-self:flex-start;font:inherit;font-size:13px;font-weight:600;padding:8px 14px;border-radius:10px;border:1px solid var(--border,#d0d5dd);background:var(--surface,#fff);color:var(--text,#101828);cursor:pointer}
.fm-run-card-open:hover,.fm-run-card-open:focus-visible{border-color:var(--primary,#1769aa)}
@container fm-run-card (max-height:150px){.fm-run-card-preview{display:none}}
`;
  function styles(){
    if (document.getElementById('fm-run-view-styles')) return;
    const style = document.createElement('style');
    style.id = 'fm-run-view-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  const outcomeColor = (color) => (/^#[0-9a-f]{3,8}$/i.test(clean(color)) || /^[a-z]+$/i.test(clean(color)) ? clean(color) : '');
  const iconClass = (icon) => (/^fa-[a-z0-9-]+$/.test(clean(icon)) ? clean(icon) : 'fa-clipboard-check');

  /** Who and when, and what it was about: "Sam Lee · Dec 7, 2026, 3:10 PM", "Sales visit, Dec 7 · 12 Main St". */
  function metaLines(readback){
    const run = readback.run || {}, subject = readback.subject || {};
    const done = run.status === 'done';
    const by = clean(readback.by?.name);
    const at = when(done ? run.finished_at || run.started_at : run.started_at);
    const who = by && at ? L('rv_by_at', '{name} \u00b7 {when}', { name: by, when: at }) : by || at;
    const about = [];
    if (subject.event) about.push([clean(subject.event.title), when(subject.event.start, { dateStyle: 'medium' })].filter(Boolean).join(', '));
    if (subject.project?.title) about.push(clean(subject.project.title));
    if (subject.contact?.name && !subject.project?.title) about.push(clean(subject.contact.name));
    return { who, about: about.filter(Boolean).join(' \u00b7 ') };
  }
  function headHtml(readback, tag = 'h2', titleId = ''){
    const flow = readback.flow || {}, run = readback.run || {};
    const { who, about } = metaLines(readback);
    const outcome = readback.outcome;
    const pills = [];
    if (outcome) pills.push(`<span class="fm-run-view-pill" data-outcome="${esc(outcome.id)}" style="${outcomeColor(outcome.color) ? `--pill:${esc(outcomeColor(outcome.color))}` : ''}">${esc(outcome.label)}</span>`);
    if (run.status === 'open') pills.push(`<span class="fm-run-view-pill" data-status="open" style="--pill:#f79009">${esc(L('rv_in_progress', 'In progress'))}</span>`);
    if (run.status === 'abandoned') pills.push(`<span class="fm-run-view-pill" data-status="abandoned">${esc(L('rv_abandoned', 'Stopped before the end'))}</span>`);
    if (run.test) pills.push(`<span class="fm-run-view-pill" data-status="test" style="--pill:#7a5af8">${esc(L('rv_test', 'Test run'))}</span>`);
    return `<div class="fm-run-view-head" style="${outcomeColor(flow.color) ? `--run-color:${esc(outcomeColor(flow.color))}` : ''}">
      <span class="fm-run-view-icon" aria-hidden="true"><i class="fas ${esc(iconClass(flow.icon))}"></i></span>
      <div class="fm-run-view-title"><${tag}${titleId ? ` id="${esc(titleId)}"` : ''}>${esc(flow.name || L('rv_workflow', 'Workflow'))}</${tag}>
        ${who ? `<p class="fm-run-view-meta" data-run-who>${esc(who)}</p>` : ''}${about ? `<p class="fm-run-view-meta" data-run-about>${esc(about)}</p>` : ''}
        ${pills.length ? `<div class="fm-run-view-pills">${pills.join('')}</div>` : ''}</div></div>`;
  }
  function stepsHtml(readback){
    const steps = (Array.isArray(readback.steps) ? readback.steps : []).filter((step) => Array.isArray(step.answers) && step.answers.length);
    if (Array.isArray(readback.other) && readback.other.length) steps.push({ id: '_other', title: L('rv_other_answers', 'Other answers'), answers: readback.other });
    if (!steps.length) return `<p class="fm-run-view-empty">${esc(readback.flow?.kind === 'agentic' ? L('rv_no_answers_agentic', 'Nothing was recorded in this conversation\u2019s steps.') : L('rv_no_answers', 'Nothing was answered in this run.'))}</p>`;
    const single = steps.length === 1 && !clean(steps[0].title);
    return `<div class="fm-run-view-steps">${steps.map((step) => `<section class="fm-run-view-step" data-step="${esc(step.id)}">${single ? '' : `<h3>${esc(step.title)}</h3>`}<dl>${step.answers.map((answer) =>
      `<div class="fm-run-view-row" data-key="${esc(answer.key)}"><dt>${esc(answer.label)}</dt><dd>${answerHtml(answer)}</dd></div>`).join('')}</dl></section>`).join('')}</div>`;
  }
  function draw(el, readback, options = {}){
    if (!readback) { el.innerHTML = `<p class="fm-run-view-empty" data-run-none>${esc(options.noneText || L('rv_none', 'This hasn\u2019t been done yet.'))}</p>`; return; }
    el.innerHTML = `${headHtml(readback, 'h2', options.titleId)}${stepsHtml(readback)}`;
  }
  const status = (el, text) => { el.innerHTML = `<p class="fm-run-view-status" role="status">${esc(text)}</p>`; };
  const failure = (error) => clean(error?.message) || L('rv_failed', 'The answers could not be loaded.');

  /** Draws a run read back into `host`. */
  function mount(host, options = {}){
    styles();
    const el = document.createElement('div');
    el.className = 'fm-run-view';
    el.dataset.fmRunView = '';
    host.replaceChildren(el);
    let alive = true, generation = 0;
    async function refresh(){
      const mine = ++generation;
      if (!el.childElementCount) status(el, L('rv_loading', 'Loading\u2026'));
      try {
        const readback = await load(options);
        if (!alive || mine !== generation) return;
        draw(el, readback, options);
        el.dataset.runId = clean(readback?.run?.id);
        options.onLoad?.(readback);
      } catch (error) { if (alive && mine === generation) status(el, failure(error)); }
    }
    refresh();
    return { el, refresh, destroy(){ alive = false; el.remove(); } };
  }

  let openCount = 0;
  /** Opens a run read back over the page: a bottom tray when the page is narrow, a window when it is wide. */
  function open(options = {}){
    styles();
    const id = `fm-run-view-${++openCount}`;
    const overlay = document.createElement('div');
    overlay.className = 'fm-run-view-overlay';
    overlay.dataset.fmRunViewOverlay = '';
    overlay.innerHTML = `<div class="fm-run-view-frame"><div class="fm-run-view-sheet" role="dialog" aria-modal="true" aria-labelledby="${id}-title" tabindex="-1"><div class="fm-run-view-grab" aria-hidden="true"></div>
      <div class="fm-run-view-top"><button type="button" class="fm-run-view-close" aria-label="${esc(L('rv_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>
      <div class="fm-run-view-body"></div></div></div>`;
    const sheet = overlay.querySelector('.fm-run-view-sheet');
    const before = document.activeElement;
    document.body.appendChild(overlay);
    const view = mount(overlay.querySelector('.fm-run-view-body'), { ...options, titleId: `${id}-title`, onLoad(readback){ if (!readback) sheet.setAttribute('aria-label', L('rv_workflow', 'Workflow')); options.onLoad?.(readback); } });
    let closed = false;
    const remove = () => { if (closed) return; closed = true; view.destroy(); overlay.remove(); options.onClose?.(); if (before?.focus && before.isConnected) before.focus(); };
    // The portal's modal stack (Escape, the phone's back gesture, stacking above project windows) when it is here.
    const handle = root.Portal?.modals?.register?.(overlay, { id, closeOnBackdrop: true, onClose: remove });
    const close = () => (handle?.close ? handle.close('close') : remove());
    overlay.querySelector('.fm-run-view-close').addEventListener('click', close);
    overlay.addEventListener('click', (event) => { if (event.target === overlay || event.target.classList?.contains('fm-run-view-frame')) close(); });
    overlay.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !handle) { event.stopPropagation(); close(); } });
    sheet.focus({ preventScroll: true });
    return { el: overlay, close, refresh: view.refresh };
  }

  // ── The catalog widget `flow.run_view` ────────────────────────────────────
  /** A card: the flow, its outcome, who and when, the first answers, and View answers (which opens the whole run). */
  function renderWidget(host, { config = {}, reference = {}, context = {} }){
    styles();
    const target = reference.target || context.target || {};
    const card = document.createElement('div');
    card.className = 'fm-run-card';
    host.replaceChildren(card);
    let alive = true, readback = null;
    const args = Object.fromEntries(['run_id', 'flow_id', 'event_id', 'contact_id'].map((key) => [key, clean(config[key])]).filter(([, value]) => value));
    const read = (source) => (context.read || ((src, tgt) => root.PlatformAPI.publication.read(tgt.organizationId, { ...src, target: tgt })))(source, target);
    async function refresh(){
      if (!args.run_id && !args.flow_id) { card.innerHTML = `<p class="fm-run-view-empty">${esc(L('rv_no_flow', 'Choose which workflow to show.'))}</p>`; return; }
      const result = await read({ provider: 'flows', export: 'run_readback', args });
      if (!alive) return;
      if (result?.status !== 'ready') { card.innerHTML = `<p class="fm-run-view-empty">${esc(result?.message || L('rv_failed', 'The answers could not be loaded.'))}</p>`; return; }
      readback = result.value || null;
      if (!readback) { card.innerHTML = `<p class="fm-run-view-empty" data-run-none>${esc(clean(config.empty_text) || L('rv_none', 'This hasn\u2019t been done yet.'))}</p>`; return; }
      const preview = (readback.steps || []).flatMap((step) => step.answers || []).slice(0, 4);
      card.innerHTML = `${headHtml(readback, 'h2')}${preview.length ? `<dl class="fm-run-card-preview">${preview.map((answer) => `<div><dt>${esc(answer.label)}</dt><dd>${answerHtml(answer).replace(/<[^>]+>/g, ' ')}</dd></div>`).join('')}</dl>` : ''}
        <button type="button" class="fm-run-card-open" data-run-open>${esc(L('rv_view_answers', 'View answers'))}</button>`;
      card.querySelector('[data-run-open]').addEventListener('click', () => open({ orgId: target.organizationId, runId: readback.run.id, readback }));
    }
    refresh().catch((error) => { if (alive) card.innerHTML = `<p class="fm-run-view-empty">${esc(failure(error))}</p>`; });
    return { refresh, destroy(){ alive = false; card.remove(); } };
  }
  function attach(){ root.FirstMateWidgets?.attachRenderer?.('flow.run_view', '1', renderWidget); }
  attach();

  root.FirstMateFlowRunView = { open, mount, load, answerHtml, attachWidget: attach };
})();

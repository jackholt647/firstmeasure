/* The Automations app (docs/architecture/automations-app.md, "The app"): every automation the organization has, in
 * plain English, grouped where it lives, with the assistant beside it to explain and change them.
 *
 *   FirstMateAutomations.mount(host, { orgId, branchId, scope, focus, openEditor, toast })
 *     scope:  { template_id?, groups?: ['new_leads','pipeline',...] }  narrows the list (the CRM passes its own)
 *     focus:  { ref } opens one; { template_id, stage_id } scrolls to a pipeline's stage
 *     openEditor(entry): optional; where an entry's editor opens (Settings passes its own route writer)
 *   FirstMateAutomations.mountInventory(el, options)   // the list alone: the widget automations.inventory
 *   FirstMateAutomations.mountDetail(el, { orgId, ref }) // one entry: the widget automations.detail
 *   FirstMateAutomations.model                          // the pure functions, for tests
 *
 * It reads GET /v1/automations/organizations/:orgId/inventory and writes titles, descriptions and on/off with
 * PATCH .../inventory/:ref (the revision it read; a 409 reloads). Nothing is stored here. The conversation is the
 * standard assistant workspace (PlatformAssistant.workspace), conversation on the left and open; the refs a person
 * selects go with every turn as ui_context.selected_refs, so "this one" means them. Controls are FirstMateSelectList
 * and the styles below; there is no unstyled native select, checkbox or button. Layout follows the app's own width
 * (container queries), never the screen.
 */
(function(root){
  'use strict';
  if (root.FirstMateAutomations?.mount) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('automations', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const enc = encodeURIComponent;

  // ---- The model: pure functions over inventory entries -----------------------------------------------------------

  const GROUP_ORDER = ['new_leads', 'pipeline', 'contacts', 'organization', 'flows', 'connections'];
  const GROUP_ICONS = { new_leads: 'fa-inbox', pipeline: 'fa-diagram-next', contacts: 'fa-address-book', organization: 'fa-building', flows: 'fa-diagram-project', connections: 'fa-plug' };
  const TOPICS = () => [
    ['messages', L('topic_messages', 'Messages')], ['tasks', L('topic_tasks', 'To-dos and tasks')], ['pipeline', L('topic_pipeline', 'Leads and pipelines')],
    ['notifications', L('topic_notifications', 'Notifications')], ['payments', L('topic_payments', 'Payments and invoices')], ['documents', L('topic_documents', 'Documents')],
    ['feedback', L('topic_feedback', 'Feedback')], ['other', L('topic_other', 'Other')]
  ];
  const ORIGINS = () => [
    ['platform_default', L('origin_platform_default', 'FirstMate default')], ['crm', L('origin_crm', 'Made in the CRM')], ['automations_hub', L('origin_hub', 'Made in Project Scopes')],
    ['setup', L('origin_setup', 'Made by a setup')], ['assistant', L('origin_assistant', 'Made by the assistant')], ['person', L('origin_person', 'Made by a person')], ['unknown', L('origin_unknown', 'Not recorded')]
  ];
  const WHERE = () => ({
    crm_automation: L('where_crm', 'CRM automations'), project_scopes: L('where_scopes', 'Project Scopes'), contact_automations: L('where_contacts', 'Contact automations'),
    lead_routing: L('where_routing', 'Lead routing'), flows: L('where_flows', 'Forms and Workflows'), connections: L('where_connections', 'Connections'), rules: L('where_rules', 'Organization rules')
  });
  const missingDescription = (entry) => !text(entry.description);
  const missingTitle = (entry) => !text(entry.title);

  /** Whether an entry belongs in a scope ({ template_id, groups }). */
  function inScope(entry, scope = {}){
    const group = obj(entry.group), kinds = arr(scope.groups);
    if (kinds.length && !kinds.includes(text(group.kind))) return false;
    const ids = arr(scope.template_ids).map(text).filter(Boolean);
    if (text(group.kind) === 'pipeline' && ids.length && !ids.includes(text(group.id).replace(/^pipeline:/, ''))) return false;
    return true;
  }
  /** Entries passing the filters ({ topic, origin, state, text, missing }). */
  function filterEntries(entries, filters = {}){
    const needle = text(filters.text).toLowerCase();
    return arr(entries).filter((entry) => {
      if (filters.topic && entry.topic !== filters.topic) return false;
      if (filters.origin && entry.origin !== filters.origin) return false;
      if (filters.state === 'on' && entry.enabled === false) return false;
      if (filters.state === 'off' && entry.enabled !== false) return false;
      if (filters.missing && !missingDescription(entry)) return false;
      if (!needle) return true;
      const words = obj(entry.words);
      return [entry.ref, entry.title, entry.description, words.when, ...arr(words.then), words.only_if, words.summary, obj(entry.group).label, obj(entry.group).stage_title]
        .some((value) => text(value).toLowerCase().includes(needle));
    });
  }
  /** Groups in the order the app lists them; a pipeline's entries by stage, the ones for every stage first. */
  function groupEntries(entries){
    const groups = new Map();
    for (const entry of arr(entries)) {
      const group = obj(entry.group), id = text(group.id) || text(group.kind) || 'organization';
      if (!groups.has(id)) groups.set(id, { id, kind: text(group.kind) || 'organization', label: text(group.label) || id, stages: new Map() });
      const stageId = text(group.stage_id);
      const stages = groups.get(id).stages;
      if (!stages.has(stageId)) stages.set(stageId, { id: stageId, title: text(group.stage_title), entries: [] });
      stages.get(stageId).entries.push(entry);
    }
    const rank = (kind) => { const i = GROUP_ORDER.indexOf(kind); return i < 0 ? GROUP_ORDER.length : i; };
    return [...groups.values()]
      .map((group, index) => ({ ...group, index, stages: [...group.stages.values()].sort((a, b) => (a.id ? 1 : 0) - (b.id ? 1 : 0)) }))
      .sort((a, b) => rank(a.kind) - rank(b.kind) || a.index - b.index)
      .map(({ index, ...group }) => ({ ...group, count: group.stages.reduce((n, stage) => n + stage.entries.length, 0) }));
  }
  /** One line of English from `words`: "When …: …; then …". */
  function wordsLine(entry){
    const words = obj(entry.words), then = arr(words.then).map(text).filter(Boolean);
    const head = text(words.when);
    const body = then.join('; ');
    const condition = text(words.only_if) ? ` ${L('only_if_inline', '(only if {condition})', { condition: text(words.only_if) })}` : '';
    return head && body ? `${head}: ${body}${condition}` : (text(words.summary) || head || body);
  }
  const model = { inScope, filterEntries, groupEntries, wordsLine, missingDescription, missingTitle };

  // ---- Styles ------------------------------------------------------------------------------------------------------

  function ensureStyles(){
    if (document.getElementById('fmau-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmau-styles';
    style.textContent = `
.fmau,.fmau *{box-sizing:border-box}
.fmau{--fmau-line:var(--fm-border,#e4e7ec);--fmau-soft:var(--fm-surface-2,#f8fafc);--fmau-text:var(--fm-text,#101828);--fmau-muted:var(--fm-text-3,#667085);--fmau-faint:var(--fm-text-4,#98a2b3);--fmau-brand:var(--primary-readable,var(--primary,#d93025));
  container:fmau/inline-size;display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;color:var(--fmau-text);font-size:13.5px;background:var(--fm-bg,#f0f2f5)}
.fmau-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 20px 10px;flex:0 0 auto}
.fmau-heading{flex:1 1 260px;min-width:0}
.fmau-heading h2{margin:0;font-size:19px;font-weight:750;letter-spacing:-.01em;display:flex;align-items:center;gap:9px}
.fmau-heading h2 i{color:var(--fmau-brand);font-size:16px}
.fmau-heading p{margin:3px 0 0;color:var(--fmau-muted);font-size:12.5px;line-height:1.4}
.fmau-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.fmau-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;padding:7px 13px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:600 12.5px/1.2 inherit;font-family:inherit;white-space:nowrap;cursor:pointer;transition:background .14s,border-color .14s,color .14s}
.fmau-btn:hover{background:var(--fm-hover,#f8fafc);border-color:var(--fm-text-4,#98a2b3)}
.fmau-btn:focus-visible{outline:2px solid var(--fmau-brand);outline-offset:2px}
.fmau-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmau-btn.primary:hover{filter:brightness(.95)}
.fmau-btn.ghost{background:transparent;border-color:transparent;color:var(--fm-text-2,#344054)}
.fmau-btn.ghost:hover{background:var(--fm-hover,#f2f4f7)}
.fmau-btn.small{min-height:28px;padding:5px 10px;font-size:12px}
.fmau-btn.icon{width:34px;padding:0}
.fmau-missing[aria-pressed="true"]{background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.08));border-color:color-mix(in srgb,var(--fmau-brand) 45%,transparent);color:var(--fmau-brand)}
.fmau-btn[disabled]{opacity:.55;cursor:default}
.fmau-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:0 20px 12px;flex:0 0 auto}
.fmau-search{position:relative;flex:1 1 200px;min-width:170px;max-width:340px;display:flex}
.fmau-search i{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--fmau-faint);font-size:12px;pointer-events:none}
.fmau-input{width:100%;min-height:36px;padding:7px 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fmau-text);font:inherit;font-size:13px;outline:none}
.fmau-input:focus{border-color:var(--fmau-brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmau-brand) 15%,transparent)}
.fmau-search .fmau-input{padding-left:31px}
.fmau-filter{flex:0 1 170px;min-width:140px}
.fmau-filter .fm-select-list-trigger{min-height:36px;font-size:13px;border-radius:9px;background:var(--fm-surface,#fff)}
.fmau-missing .fmau-count{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;border-radius:99px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708);font-size:11px;font-weight:750}
.fmau-body{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:minmax(0,1fr);gap:14px;padding:0 20px 20px;overflow:hidden}
.fmau-body.has-detail{grid-template-columns:minmax(0,1fr) minmax(330px,min(440px,46%))}
.fmau-list{min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:14px;padding-bottom:12px;scrollbar-width:thin}
.fmau-group{background:var(--fm-surface,#fff);border:1px solid var(--fmau-line);border-radius:14px;overflow:hidden;flex:0 0 auto}
.fmau-group.focus{border-color:color-mix(in srgb,var(--fmau-brand) 55%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmau-brand) 10%,transparent)}
.fmau-group-head{display:flex;align-items:center;gap:9px;margin:0;padding:12px 16px;font-size:13.5px;font-weight:750;border-bottom:1px solid var(--fmau-line);background:var(--fmau-soft)}
.fmau-group-head i{color:var(--fmau-brand);width:16px;text-align:center}
.fmau-group-head .fmau-n{margin-left:auto;color:var(--fmau-muted);font-weight:600;font-size:12px}
.fmau-stage{margin:0;padding:9px 16px 5px;font-size:11px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--fmau-muted)}
.fmau-stage.focus{color:var(--fmau-brand)}
.fmau-row{display:flex;align-items:flex-start;gap:11px;padding:12px 16px;border-top:1px solid #f2f4f7;border-top-color:color-mix(in srgb,var(--fmau-line) 60%,transparent);cursor:pointer;transition:background .12s;outline:none}
.fmau-stage+.fmau-row{border-top:0}
.fmau-group-head+.fmau-row{border-top:0}
.fmau-row:hover{background:var(--fm-hover,#f8fafc)}
.fmau-row:focus-visible{box-shadow:inset 0 0 0 2px var(--fmau-brand)}
.fmau-row.open{background:var(--fm-surface-2,#f8fafc);box-shadow:inset 3px 0 0 var(--primary,#d93025)}
.fmau-row.off .fmau-row-main{opacity:.62}
.fmau-row-main{flex:1 1 auto;min-width:0;display:grid;gap:4px}
.fmau-row-top{display:flex;align-items:flex-start;gap:9px;min-width:0}.fmau-row-top>.fmau-ref,.fmau-row-top>.fmau-switch,.fmau-row-top>.fmau-state{flex:0 0 auto}.fmau-row-top>.fmau-title{flex:0 1 auto;min-width:0;padding-top:1px}
.fmau-ref{flex:0 0 auto;display:inline-flex;align-items:center;height:21px;padding:0 7px;border-radius:6px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font:700 11px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.02em}
.fmau-title{min-width:0;font-weight:700;font-size:13.5px;color:var(--fmau-text);overflow-wrap:anywhere}
.fmau-title.none{font-weight:600;color:var(--fmau-faint);font-style:italic}
.fmau-desc{margin:0;color:var(--fm-text-2,#344054);line-height:1.45;overflow-wrap:anywhere}
.fmau-desc.none{display:inline-flex;align-items:center;gap:6px;width:max-content;max-width:100%;padding:2px 8px;border-radius:99px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708);font-size:11.5px;font-weight:650}
.fmau-words{margin:0;color:var(--fmau-muted);font-size:12.5px;line-height:1.45;overflow-wrap:anywhere}
.fmau-state{flex:0 0 auto;font-size:11.5px;font-weight:650;color:var(--fmau-muted);padding:2px 8px;border-radius:999px;border:1px solid var(--fm-border,#e5e7eb)}.fmau-state.on{color:var(--primary-readable,#1d4ed8)}
.fmau-switch{position:relative;display:inline-flex;align-items:center;gap:7px;flex:0 0 auto;cursor:pointer;color:var(--fmau-muted);font-size:11.5px;font-weight:650}
.fmau-switch input{position:absolute;z-index:1;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:pointer}
.fmau-switch-track{position:relative;flex:none;width:32px;height:18px;border-radius:99px;background:var(--fm-border-strong,#d0d5dd);transition:background .16s}
.fmau-switch-track::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:transform .16s}
.fmau-switch input:checked+.fmau-switch-track{background:var(--primary,#d93025)}
.fmau-switch input:checked+.fmau-switch-track::after{transform:translateX(14px)}
.fmau-switch input:focus-visible+.fmau-switch-track{outline:2px solid var(--fmau-brand);outline-offset:2px}
.fmau-check{position:relative;flex:0 0 auto;display:inline-grid;place-items:center;width:18px;height:18px;margin-top:2px;cursor:pointer}
.fmau-check input{position:absolute;z-index:1;inset:-4px;width:26px;height:26px;opacity:0;margin:0;cursor:pointer}
.fmau-check span{width:16px;height:16px;border:1.5px solid var(--fm-border-strong,#c3c9d2);border-radius:5px;background:var(--fm-surface,#fff);display:grid;place-items:center;transition:background .12s,border-color .12s}
.fmau-check input:checked+span{background:var(--primary,#d93025);border-color:var(--primary,#d93025)}
.fmau-check input:checked+span::after{content:"";width:8px;height:4px;border-left:2px solid var(--on-primary,#fff);border-bottom:2px solid var(--on-primary,#fff);transform:translateY(-1px) rotate(-45deg)}
.fmau-check input:focus-visible+span{outline:2px solid var(--fmau-brand);outline-offset:2px}
.fmau-empty{padding:40px 20px;text-align:center;color:var(--fmau-muted);line-height:1.5}
.fmau-empty b{display:block;color:var(--fmau-text);font-size:14px;margin-bottom:4px}
.fmau-detail{min-height:0;overflow-y:auto;overscroll-behavior:contain;background:var(--fm-surface,#fff);border:1px solid var(--fmau-line);border-radius:14px;display:flex;flex-direction:column;scrollbar-width:thin}
.fmau-detail[hidden]{display:none}
.fmau-detail-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;padding:10px 12px 10px 16px;background:var(--fm-surface,#fff);border-bottom:1px solid var(--fmau-line)}
.fmau-detail-head .fmau-grow{flex:1}
.fmau-detail-body{display:grid;gap:18px;padding:16px}
.fmau-detail h3{margin:0;font-size:16px;font-weight:750;line-height:1.3;overflow-wrap:anywhere}
.fmau-detail h3.none{color:var(--fmau-faint);font-style:italic;font-weight:650}
.fmau-sec{display:grid;gap:8px}
.fmau-sec>h4{margin:0;font-size:11px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--fmau-muted)}
.fmau-say{display:grid;gap:6px;margin:0;padding:12px 14px;border-radius:12px;background:var(--fmau-soft);border:1px solid var(--fmau-line);line-height:1.45}
.fmau-say b{font-weight:700}
.fmau-say ol{margin:0;padding-left:20px;display:grid;gap:3px}
.fmau-field{display:grid;gap:5px}
.fmau-field>span{font-size:12px;font-weight:650;color:var(--fm-text-2,#344054)}
.fmau-field textarea.fmau-input{min-height:92px;resize:vertical;line-height:1.45}
.fmau-hint{margin:0;color:var(--fmau-muted);font-size:12px;line-height:1.45}
.fmau-row-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.fmau-where{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 13px;border:1px solid var(--fmau-line);border-radius:12px}
.fmau-where>div{flex:1 1 180px;min-width:0;display:grid;gap:2px}
.fmau-where small{color:var(--fmau-muted)}
.fmau-raw{border:1px solid var(--fmau-line);border-radius:12px;overflow:hidden}
.fmau-raw summary{list-style:none;cursor:pointer;padding:10px 13px;font-weight:650;color:var(--fm-text-2,#344054);display:flex;align-items:center;gap:8px}
.fmau-raw summary::-webkit-details-marker{display:none}
.fmau-raw summary i{transition:transform .15s;font-size:11px;color:var(--fmau-muted)}
.fmau-raw[open] summary i{transform:rotate(90deg)}
.fmau-raw pre{margin:0;padding:12px 13px;border-top:1px solid var(--fmau-line);background:var(--fmau-soft);font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:340px;overflow:auto}
.fmau-status{font-size:12px;color:var(--fmau-muted)}
.fmau-status.ok{color:var(--fm-success,#067647)}
.fmau-status.bad{color:var(--fm-danger,#b42318)}
.fmau-menu{position:absolute;z-index:2147483000;min-width:260px;max-width:340px;padding:6px;border:1px solid var(--fmau-line);border-radius:12px;background:var(--fm-elevated,#fff);box-shadow:0 12px 34px rgba(16,24,40,.18);display:grid;gap:2px}
.fmau-menu button{appearance:none;display:grid;grid-template-columns:22px minmax(0,1fr);gap:2px 8px;align-items:start;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:var(--fmau-text);font:inherit;text-align:left;cursor:pointer}
.fmau-menu button:hover,.fmau-menu button:focus-visible{background:var(--fm-hover,#f2f4f7);outline:none}
.fmau-menu button i{grid-row:span 2;color:var(--fmau-brand);margin-top:2px}
.fmau-menu button b{font-weight:650}
.fmau-menu button small{color:var(--fmau-muted);line-height:1.35}
.fmau-editor{min-height:0;overflow:auto}
.fmau .fmau-crm{display:block;height:auto;min-height:0;background:transparent;overflow:visible}
.fmau-crm .fm-select-list{width:auto;min-width:0}
.fmau-chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px 14px 0}
.fmau-chips:empty{display:none}
.fmau-chip{appearance:none;display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:28px;padding:4px 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:600 11.5px/1.25 inherit;font-family:inherit;cursor:pointer;text-align:left}
.fmau-chip:hover{border-color:var(--fmau-brand);color:var(--fmau-brand)}
.fmau-chip.ref{border-color:color-mix(in srgb,var(--fmau-brand) 40%,transparent);background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.06));color:var(--fmau-brand)}
.fmau-chip.ref b{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.fmau-chip em{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmau-chip i{font-size:10px;opacity:.7}
.fmau-pane-switch{display:none}
.fmau-ws{flex:1 1 auto;min-height:0}
.fmau-shell{container:fmau-shell/inline-size;display:flex;flex-direction:column;height:100%;min-height:0}
/* A narrow shell (Settings at 1280, beside its nav): the conversation narrows first so the list keeps its room. */
@container fmau-shell (max-width:1100px){.fma-ws.fmau-ws{--fma-ws-chat-col:clamp(240px,var(--fma-ws-chat),290px);--fma-ws-gap:14px}}
@container fmau (max-width:760px){
  .fmau-body.has-detail{grid-template-columns:minmax(0,1fr)}
  .fmau-body.has-detail .fmau-list{display:none}
  .fmau.detail-open .fmau-filters,.fmau.detail-open .fmau-head{display:none}
  .fmau.detail-open .fmau-body{padding-top:10px}
}
@container fmau (max-width:560px){
  .fmau-head{padding:12px 14px 8px}
  .fmau-heading h2{font-size:17px}
  .fmau-filters{padding:0 14px 10px;display:grid;grid-template-columns:1fr 1fr;gap:7px}
  .fmau-search{grid-column:1/-1;max-width:none}
  .fmau-filter{min-width:0}
  .fmau-missing{grid-column:span 1;justify-content:space-between}
  .fmau-body{padding:0 10px 14px}
  .fmau-row{padding:11px 12px;gap:9px}
  .fmau-group-head{padding:11px 12px}
  .fmau-stage{padding:8px 12px 4px}
  .fmau-actions{width:100%;flex-wrap:nowrap}
  .fmau-actions .fmau-btn{flex:1}
}
@media(max-width:900px){.fmau-pane-switch{display:inline-flex}.fmau-wide-only{display:none!important}}
.fmau-close .fmau-narrow{display:none}
@container fmau (max-width:760px){.fmau-close .fmau-narrow{display:inline}.fmau-close .fmau-wide{display:none}}
`;
    document.head.appendChild(style);
  }

  // ---- Server --------------------------------------------------------------------------------------------------------

  function client(options){
    const base = `${location.origin}/v1/automations/organizations/${enc(options.orgId)}`;
    const request = async (path, init = {}) => {
      if (typeof options.request === 'function') return options.request(path, init);
      const url = `${base}${path}`;
      if (root.PlatformAPI?.request) return root.PlatformAPI.request(url, init);
      const csrf = (document.cookie.match(/(?:^|;\s*)fm_platform_session_csrf=([^;]+)/) || [])[1];
      const response = await (root.PlatformAPI?.fetch || fetch)(url, { method: init.method || 'GET', credentials: 'include', headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(csrf ? { 'x-platform-csrf': decodeURIComponent(csrf) } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
      const data = await response.json().catch(() => null);
      if (!response.ok) { const error = new Error(text(data?.message || data?.error) || `Request failed (${response.status})`); error.status = response.status; error.data = data; throw error; }
      return data;
    };
    const branch = () => options.branchId ? `branch_id=${enc(options.branchId)}` : '';
    return {
      inventory: (scope = {}) => request(`/inventory?${[branch(), scope.template_id ? `template_id=${enc(scope.template_id)}` : ''].filter(Boolean).join('&')}`),
      entry: (ref) => request(`/inventory/${enc(ref)}${branch() ? `?${branch()}` : ''}`),
      patch: (ref, body) => request(`/inventory/${enc(ref)}${branch() ? `?${branch()}` : ''}`, { method: 'PATCH', body }),
      conversation: (body) => request('/conversation', { method: 'POST', body })
    };
  }

  // ---- Small shared pieces -------------------------------------------------------------------------------------------

  const switchHtml = (on, attrs, label) => `<label class="fmau-switch" title="${esc(label)}"><input type="checkbox" role="switch" ${attrs} ${on ? 'checked' : ''} aria-label="${esc(label)}"><span class="fmau-switch-track" aria-hidden="true"></span></label>`;
  const checkHtml = (on, attrs, label) => `<label class="fmau-check" title="${esc(label)}"><input type="checkbox" ${attrs} ${on ? 'checked' : ''} aria-label="${esc(label)}"><span aria-hidden="true"></span></label>`;
  const titleOf = (entry) => text(entry.title);
  /** The server has no switch for triggers, flow outcomes, lead routing rules or the routing default (400 automation_switch_unsupported). */
  const switchable = (entry) => {
    const source = text(entry.source), edit = obj(entry.edit);
    if (source === 'scope_trigger' || source === 'flow_effect') return false;
    if (source === 'org_rule' && (edit.where === 'lead_routing' || text(edit.rule_id).startsWith('crm_routing_'))) return false;
    if (source === 'intake_routing' && /(^|:)default$/.test(text(entry.source_key))) return false;
    return true;
  };
  const stateHtml = (entry, attrs) => switchable(entry)
    ? switchHtml(entry.enabled !== false, attrs, entry.enabled !== false ? L('turn_off', 'On: turn it off') : L('turn_on', 'Off: turn it on'))
    : `<span class="fmau-state${entry.enabled !== false ? ' on' : ''}" title="${esc(L('no_switch', 'This one has no switch here: change it where it lives.'))}">${esc(entry.enabled !== false ? L('state_on', 'On') : L('state_off', 'Off'))}</span>`;
  const shortName = (entry) => titleOf(entry) || text(obj(entry.words).summary) || wordsLine(entry);
  /** A styled FirstMateSelectList over a hidden select; without the library the select stays (it is still styled). */
  function selectList(select, items, label){
    select.innerHTML = items.map((item) => `<option value="${esc(item.value)}">${esc(item.label)}</option>`).join('');
    const list = root.FirstMateSelectList?.attach?.(select, { items, label, floating: true, sheet: true }) || null;
    if (!list) { select.hidden = false; select.classList.add('fmau-input'); }
    return list;
  }
  function popMenu(anchor, items, onPick){
    document.querySelectorAll('.fmau-menu').forEach((menu) => menu.remove());
    const menu = document.createElement('div');
    menu.className = 'fmau-menu'; menu.setAttribute('role', 'menu');
    menu.innerHTML = items.map((item, i) => `<button type="button" role="menuitem" data-i="${i}"><i class="fas ${esc(item.icon)}" aria-hidden="true"></i><b>${esc(item.label)}</b><small>${esc(item.hint || '')}</small></button>`).join('');
    document.body.appendChild(menu);
    const box = anchor.getBoundingClientRect(), width = menu.offsetWidth;
    menu.style.top = `${Math.round(box.bottom + window.scrollY + 6)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - width - 8, box.right - width)) + window.scrollX)}px`;
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true); };
    const outside = (event) => { if (!menu.contains(event.target) && !anchor.contains(event.target)) close(); };
    const key = (event) => { if (event.key === 'Escape') { close(); anchor.focus(); } };
    menu.addEventListener('click', (event) => { const b = event.target.closest('[data-i]'); if (!b) return; close(); onPick(items[Number(b.dataset.i)]); });
    setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key, true); }, 0);
    menu.querySelector('button')?.focus();
    return close;
  }

  /** The CRM's own automation editor (crm/automations.js), opened on one automation or a new one. */
  let crmLoading = null;
  function crmEditorLibrary(){
    if (root.FirstMateCrmAutomations?.mount) return Promise.resolve(root.FirstMateCrmAutomations);
    if (!crmLoading) {
      crmLoading = new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        tag.src = SCRIPT_SRC ? new URL('../crm/automations.js', SCRIPT_SRC).href : '/libraries/apps/crm/automations.js';
        tag.onload = () => root.FirstMateCrmAutomations?.mount ? resolve(root.FirstMateCrmAutomations) : reject(new Error(L('crm_editor_missing', 'The CRM automation editor could not be loaded.')));
        tag.onerror = () => { tag.remove(); reject(new Error(L('crm_editor_missing', 'The CRM automation editor could not be loaded.'))); };
        document.head.appendChild(tag);
      }).catch((error) => { crmLoading = null; throw error; });
    }
    return crmLoading;
  }
  /** Gives a host's native selects (the CRM editor's) our select list. */
  function upgradeSelects(host){
    if (!root.FirstMateSelectList?.attach) return;
    host.querySelectorAll('select').forEach((select) => {
      if (select.dataset.fmauUpgraded) { select.__fmauList?.sync?.(); return; }
      select.dataset.fmauUpgraded = '1';
      select.__fmauList = root.FirstMateSelectList.attach(select, { label: select.getAttribute('aria-label') || '', floating: true, sheet: true, compact: !!select.closest('.crm-am-step-when') });
    });
  }

  /** Where an entry's editor is, by default: the Settings page that owns it (Portal navigation). */
  function defaultOpenEditor(entry){
    const edit = obj(entry.edit), nav = root.Portal?.navigation;
    const routes = {
      project_scopes: { tab: 'company_settings', sub: 'project_scopes', settingsView: edit.template_id ? 'editor' : '', settingsEntity: edit.template_id ? `scope:${edit.template_id}` : '', scopeTemplateView: edit.template_id ? 'automations' : '' },
      lead_routing: { tab: 'company_settings', sub: 'project_scopes' },
      flows: { tab: 'company_settings', sub: 'forms' },
      connections: { tab: 'company_settings', sub: 'connections' },
      contact_automations: { tab: 'crm' }
    };
    const route = routes[edit.where];
    if (!route || !nav?.navigate) return false;
    nav.navigate(route, { source: 'automations-app', ownedKeys: Object.keys(route) });
    return true;
  }

  // ---- The app ------------------------------------------------------------------------------------------------------

  /**
   * options.chat: false draws no conversation (the widgets). options.only: 'list' | 'detail'.
   */
  function mount(host, options = {}){
    ensureStyles();
    const orgId = text(options.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    const branchId = text(options.branchId) || 'default';
    const scope = obj(options.scope);
    const api = client({ orgId, branchId, request: options.request });
    const toast = typeof options.toast === 'function' ? options.toast : () => {};
    const urlRef = (() => { try { return text(new URLSearchParams(location.search).get('automation')); } catch { return ''; } })();
    const focus = { ...obj(options.focus) };
    if (!focus.ref && urlRef && options.only !== 'list') focus.ref = urlRef;
    const state = {
      entries: [], counts: {}, loaded: false, error: '', filters: { topic: '', origin: '', state: '', text: '', missing: false, ...obj(options.filters) },
      selected: new Set(), openRef: text(focus.ref), detail: null, detailError: '', saving: false, editor: null, destroyed: false, signature: ''
    };
    const assistantOn = options.chat !== false && options.only !== 'list' && options.only !== 'detail' && typeof root.PlatformAssistant?.workspace === 'function'
      && (() => { const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags; return !flags?.current?.() || flags.has?.('apps', 'assistant') === true; })();
    const listOn = options.only !== 'detail', detailOn = options.only !== 'list';

    host.classList.add('fmau-host');
    const shell = document.createElement('div');
    shell.className = 'fmau-shell';
    host.replaceChildren(shell);
    const app = document.createElement('div');
    app.className = 'fmau';
    app.dataset.fmau = '';
    if (options.only) app.dataset.only = options.only;
    let workspace = null, surface = null, chips = null;
    if (assistantOn) {
      workspace = root.PlatformAssistant.workspace(shell, { side: 'left', content: app, chatWidth: 34, widthKey: 'automations', className: 'fmau-ws', label: L('assistant_label', 'Automations assistant') });
      chips = document.createElement('div');
      chips.className = 'fmau-chips';
      chips.dataset.fmauChips = '';
      workspace.compose.parentElement.insertBefore(chips, workspace.compose);
      // On a phone the list shows first; the conversation is a tap away and comes forward when something is sent.
      workspace.showChat(false);
    } else shell.append(app);

    app.innerHTML = `${listOn && !options.compact ? `<header class="fmau-head">
        <div class="fmau-heading"><h2><i class="fas fa-bolt" aria-hidden="true"></i>${esc(L('title', 'Automations'))}</h2><p>${esc(L('subtitle', 'Everything that happens automatically, in plain English.'))}</p></div>
        <div class="fmau-actions">
          ${assistantOn ? `<button type="button" class="fmau-btn fmau-pane-switch" data-fmau-chat-show><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(L('ask_assistant', 'Ask the assistant'))}</button>
          <button type="button" class="fmau-btn fmau-wide-only" data-fmau-chat-toggle aria-pressed="true"><i class="fas fa-comments" aria-hidden="true"></i><span>${esc(L('hide_conversation', 'Hide conversation'))}</span></button>` : ''}
          <button type="button" class="fmau-btn primary" data-fmau-new aria-haspopup="menu"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('new', 'New automation'))}</button>
        </div>
      </header>` : ''}
      ${listOn ? `<div class="fmau-filters" role="search">
        <label class="fmau-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" class="fmau-input" data-fmau-text placeholder="${esc(L('search_ph', 'Search automations'))}" aria-label="${esc(L('search_ph', 'Search automations'))}"></label>
        <div class="fmau-filter"><select data-fmau-filter="topic" hidden></select></div>
        <div class="fmau-filter"><select data-fmau-filter="origin" hidden></select></div>
        <div class="fmau-filter"><select data-fmau-filter="state" hidden></select></div>
        <button type="button" class="fmau-btn fmau-missing" data-fmau-missing aria-pressed="false"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><span>${esc(L('missing_description', 'Missing a description'))}</span><span class="fmau-count" data-fmau-missing-count>0</span></button>
      </div>` : ''}
      <div class="fmau-body" data-fmau-body>
        ${listOn ? `<div class="fmau-list" data-fmau-list aria-live="polite"><div class="fmau-empty">${esc(L('loading', 'Loading automations…'))}</div></div>` : ''}
        ${detailOn ? `<aside class="fmau-detail" data-fmau-detail hidden aria-label="${esc(L('detail_label', 'Automation'))}"></aside>` : ''}
      </div>`;
    const $ = (selector) => app.querySelector(selector);
    const body = $('[data-fmau-body]'), list = $('[data-fmau-list]'), detail = $('[data-fmau-detail]');

    // Filters: our select lists.
    const filterLists = {};
    if (listOn) {
      filterLists.topic = selectList($('[data-fmau-filter="topic"]'), [{ value: '', label: L('all_topics', 'Every topic') }, ...TOPICS().map(([value, label]) => ({ value, label }))], L('topic', 'Topic'));
      filterLists.origin = selectList($('[data-fmau-filter="origin"]'), [{ value: '', label: L('all_origins', 'Made anywhere') }, ...ORIGINS().map(([value, label]) => ({ value, label }))], L('origin', 'Made by'));
      filterLists.state = selectList($('[data-fmau-filter="state"]'), [{ value: '', label: L('all_states', 'On and off') }, { value: 'on', label: L('only_on', 'On') }, { value: 'off', label: L('only_off', 'Off') }], L('on_off', 'On or off'));
      for (const [key, handle] of Object.entries(filterLists)) { const select = $(`[data-fmau-filter="${key}"]`); select.value = state.filters[key] || ''; handle?.sync?.(); }
      $('[data-fmau-text]').value = state.filters.text || '';
      $('[data-fmau-missing]').setAttribute('aria-pressed', String(!!state.filters.missing));
      app.querySelectorAll('[data-fmau-filter]').forEach((select) => select.addEventListener('change', () => { state.filters[select.dataset.fmauFilter] = select.value; renderList(); }));
      let typing = 0;
      $('[data-fmau-text]').addEventListener('input', (event) => { clearTimeout(typing); typing = setTimeout(() => { state.filters.text = event.target.value; renderList(); }, 120); });
      $('[data-fmau-missing]').addEventListener('click', (event) => { state.filters.missing = !state.filters.missing; event.currentTarget.setAttribute('aria-pressed', String(state.filters.missing)); renderList(); });
    }

    const scoped = () => state.entries.filter((entry) => inScope(entry, scope));
    const entryByRef = (ref) => state.entries.find((entry) => entry.ref === ref) || null;

    // ---- The list ----
    function rowHtml(entry){
      const title = titleOf(entry), desc = text(entry.description), on = entry.enabled !== false;
      return `<div class="fmau-row${on ? '' : ' off'}${state.openRef === entry.ref ? ' open' : ''}" data-ref="${esc(entry.ref)}" tabindex="0" role="button" aria-label="${esc(`${entry.ref} ${title || L('no_title', 'No title')}`)}">
        ${assistantOn || options.selectable ? checkHtml(state.selected.has(entry.ref), 'data-fmau-select', assistantOn ? L('select_for_chat', 'Bring into the conversation') : L('select', 'Select')) : ''}
        <div class="fmau-row-main">
          <div class="fmau-row-top"><span class="fmau-ref">${esc(entry.ref)}</span>${title ? `<span class="fmau-title">${esc(title)}</span>` : `<span class="fmau-title none">${esc(L('no_title', 'No title'))}</span>`}${stateHtml(entry, 'data-fmau-toggle')}</div>
          ${desc ? `<p class="fmau-desc">${esc(desc)}</p>` : `<p class="fmau-desc none"><i class="fas fa-circle-exclamation" aria-hidden="true"></i>${esc(L('no_description', 'No description'))}</p>`}
          <p class="fmau-words">${esc(wordsLine(entry))}</p>
        </div>
      </div>`;
    }
    const rowKey = (entry) => JSON.stringify([entry.ref, entry.revision, entry.enabled, entry.title, entry.description, wordsLine(entry), state.selected.has(entry.ref), state.openRef === entry.ref]);
    function renderList(){
      if (!list) return;
      if (!state.loaded) return;
      if (state.error) { list.innerHTML = `<div class="fmau-empty"><b>${esc(L('load_failed', 'Automations could not be loaded'))}</b>${esc(state.error)}<div style="margin-top:12px"><button type="button" class="fmau-btn" data-fmau-retry>${esc(L('retry', 'Try again'))}</button></div></div>`; return; }
      const all = scoped();
      const missing = all.filter(missingDescription).length;
      const count = $('[data-fmau-missing-count]'); if (count) count.textContent = String(missing);
      const shown = filterEntries(all, state.filters);
      const groups = groupEntries(shown);
      const signature = JSON.stringify(groups.map((group) => [group.id, group.stages.map((stage) => [stage.id, stage.entries.map((entry) => entry.ref)])]));
      // Same rows in the same places: only rows that changed are drawn again (a refresh never redraws the list).
      if (signature === state.signature && list.querySelector('.fmau-row, .fmau-empty')) {
        for (const entry of shown) {
          const row = list.querySelector(`.fmau-row[data-ref="${CSS.escape(entry.ref)}"]`);
          if (!row || row.dataset.key === rowKey(entry)) continue;
          const fresh = document.createElement('div'); fresh.innerHTML = rowHtml(entry);
          const next = fresh.firstElementChild; next.dataset.key = rowKey(entry);
          const hadFocus = row.contains(document.activeElement);
          row.replaceWith(next);
          if (hadFocus) next.focus({ preventScroll: true });
        }
        return;
      }
      state.signature = signature;
      if (!all.length) { list.innerHTML = `<div class="fmau-empty"><b>${esc(L('none_yet', 'No automations yet'))}</b>${esc(L('none_yet_hint', 'Ask the assistant to set one up, or make one with New automation.'))}</div>`; return; }
      if (!shown.length) { list.innerHTML = `<div class="fmau-empty"><b>${esc(L('none_match', 'Nothing matches these filters'))}</b><button type="button" class="fmau-btn small" data-fmau-clear>${esc(L('clear_filters', 'Clear filters'))}</button></div>`; return; }
      const scrollTop = list.scrollTop;
      list.innerHTML = groups.map((group) => {
        const label = group.kind === 'new_leads' ? term('crm.new_leads', group.label) : group.label;
        const pipeline = group.kind === 'pipeline';
        return `<section class="fmau-group" data-group="${esc(group.id)}" data-kind="${esc(group.kind)}">
          <h3 class="fmau-group-head"><i class="fas ${GROUP_ICONS[group.kind] || 'fa-bolt'}" aria-hidden="true"></i>${esc(label)}<span class="fmau-n">${esc(L('count', '{n} automations', { n: group.count }))}</span></h3>
          ${group.stages.map((stage) => `${pipeline ? `<h4 class="fmau-stage" data-stage="${esc(stage.id)}">${esc(stage.id ? stage.title || stage.id : L('all_stages', 'All {stages}', { stages: term('work.stages', 'stages').toLowerCase() }))}</h4>` : ''}${stage.entries.map(rowHtml).join('')}`).join('')}
        </section>`;
      }).join('');
      list.querySelectorAll('.fmau-row').forEach((row) => { row.dataset.key = rowKey(entryByRef(row.dataset.ref) || {}); });
      list.scrollTop = scrollTop;
    }
    function scrollToFocus(){
      if (!list) return;
      if (focus.template_id) {
        const group = list.querySelector(`[data-group="pipeline:${CSS.escape(focus.template_id)}"]`);
        if (!group) return;
        group.classList.add('focus');
        const stage = focus.stage_id ? group.querySelector(`[data-stage="${CSS.escape(focus.stage_id)}"]`) : null;
        stage?.classList.add('focus');
        (stage || group).scrollIntoView({ block: 'start' });
      }
    }

    list?.addEventListener('click', (event) => {
      if (event.target.closest('[data-fmau-retry]')) { void load(); return; }
      if (event.target.closest('[data-fmau-clear]')) { clearFilters(); return; }
      const row = event.target.closest('.fmau-row'); if (!row) return;
      if (event.target.closest('.fmau-switch, .fmau-check')) return;
      if (!detailOn) { options.onOpen?.(row.dataset.ref); return; }
      void openEntry(row.dataset.ref);
    });
    list?.addEventListener('keydown', (event) => {
      const row = event.target.closest?.('.fmau-row');
      if (!row || event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (detailOn) void openEntry(row.dataset.ref); else options.onOpen?.(row.dataset.ref); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const rows = [...list.querySelectorAll('.fmau-row')], i = rows.indexOf(row);
        rows[Math.max(0, Math.min(rows.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      }
    });
    list?.addEventListener('change', (event) => {
      const row = event.target.closest('.fmau-row'); if (!row) return;
      if (event.target.matches('[data-fmau-select]')) { toggleSelected(row.dataset.ref, event.target.checked); return; }
      if (event.target.matches('[data-fmau-toggle]')) void setEnabled(row.dataset.ref, event.target.checked);
    });
    function clearFilters(){
      state.filters = { topic: '', origin: '', state: '', text: '', missing: false };
      app.querySelectorAll('[data-fmau-filter]').forEach((select) => { select.value = ''; });
      Object.values(filterLists).forEach((handle) => handle?.sync?.());
      const input = $('[data-fmau-text]'); if (input) input.value = '';
      $('[data-fmau-missing]')?.setAttribute('aria-pressed', 'false');
      renderList();
    }

    // ---- Selection, into the conversation ----
    function toggleSelected(ref, on){
      if (on) state.selected.add(ref); else state.selected.delete(ref);
      renderList(); renderChips(); notifySelection();
    }
    function renderChips(){
      if (!chips) return;
      const refs = [...state.selected];
      const asks = !refs.length ? [] : [[refs.length === 1 ? L('ask_what_one', 'What does this one do?') : L('ask_what_many', 'What do these do?'), refs.length === 1 ? L('ask_what_one_msg', 'What does {ref} do, exactly?', { ref: refs[0] }) : L('ask_what_many_msg', 'What do {refs} do?', { refs: refs.join(', ') })],
          [L('ask_describe', 'Write a description'), L('ask_describe_msg', 'Write a title and a plain-English description for {refs}.', { refs: refs.join(', ') })]];
      chips.innerHTML = `${refs.map((ref) => { const entry = entryByRef(ref) || {}; return `<button type="button" class="fmau-chip ref" data-fmau-unselect="${esc(ref)}" title="${esc(L('remove_from_chat', 'Leave out of the conversation'))}"><b>${esc(ref)}</b><em>${esc(shortName(entry))}</em><i class="fas fa-xmark" aria-hidden="true"></i></button>`; }).join('')}
        ${asks.map(([label, message]) => `<button type="button" class="fmau-chip" data-fmau-ask="${esc(message)}">${esc(label)}</button>`).join('')}`;
    }
    chips?.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-fmau-unselect]');
      if (remove) { toggleSelected(remove.dataset.fmauUnselect, false); return; }
      const ask = event.target.closest('[data-fmau-ask]');
      if (ask) void askAssistant(ask.dataset.fmauAsk);
    });
    function notifySelection(){ options.onSelection?.([...state.selected]); }
    function context(){
      return {
        surface: 'automations', branch_id: branchId,
        ...(Object.keys(scope).length ? { scope } : {}),
        selected_refs: [...state.selected].slice(0, 40),
        ...(state.openRef ? { open_ref: state.openRef } : {}),
        filters: Object.fromEntries(Object.entries(state.filters).filter(([, value]) => value))
      };
    }
    async function askAssistant(message, { send = true } = {}){
      if (!surface) return;
      workspace?.setChatHidden(false); syncChatToggle(true);
      workspace?.showChat(true);
      await Promise.resolve(surface.ready).catch(() => null);
      if (send && surface.sendWithFiles) return surface.sendWithFiles(message, []);
      surface.setDraft?.(message);
    }

    // ---- On and off, title and description ----
    async function setEnabled(ref, on){
      const entry = entryByRef(ref); if (!entry || !switchable(entry)) { renderList(); renderDetail(); return; }
      const before = entry.enabled;
      entry.enabled = on; renderList(); if (state.detail?.ref === ref) { state.detail.enabled = on; renderDetail(); }
      try { applySaved(await api.patch(ref, { enabled: on, revision: entry.revision })); toast(on ? L('turned_on', '{ref} is on.', { ref }) : L('turned_off', '{ref} is off.', { ref }), true); }
      catch (error) { entry.enabled = before; await failed(error); }
    }
    function applySaved(result){
      const saved = obj(result?.entry);
      if (!saved.ref) return;
      const i = state.entries.findIndex((entry) => entry.ref === saved.ref);
      if (i >= 0) state.entries[i] = { ...state.entries[i], ...saved };
      if (state.detail?.ref === saved.ref) state.detail = { ...state.detail, ...saved };
      renderList(); renderDetail(); renderChips();
    }
    async function failed(error){
      const conflict = error?.status === 409;
      const unsupported = error?.code === 'automation_switch_unsupported' || error?.data?.error === 'automation_switch_unsupported' || /automation_switch_unsupported/.test(text(error?.message));
      toast(conflict ? L('conflict', 'Someone else changed this. It was reloaded; make the change again.') : (unsupported ? L('no_switch', 'This one has no switch here: change it where it lives.') : error?.message || L('save_failed', 'That could not be saved.')), false);
      if (conflict) { await load(); if (state.openRef) await openEntry(state.openRef, { quiet: true }); }
      else { renderList(); renderDetail(); }
    }

    // ---- The detail ----
    async function openEntry(ref, { quiet = false } = {}){
      if (!detailOn || !ref) return;
      closeEditor();
      state.openRef = ref; state.detailError = '';
      const known = entryByRef(ref);
      state.detail = known ? { ...known } : null;
      renderList(); renderDetail();
      try {
        const result = await api.entry(ref);
        if (state.openRef !== ref || state.destroyed) return;
        state.detail = { ...(known || {}), ...obj(result?.entry) };
      } catch (error) {
        if (state.openRef !== ref) return;
        if (!known) state.detailError = error?.status === 404 ? L('not_found', 'There is no automation {ref}.', { ref }) : (error?.message || L('detail_failed', 'It could not be loaded.'));
      }
      renderDetail();
      if (!quiet) detail?.querySelector('[data-fmau-detail-title]')?.focus({ preventScroll: true });
      options.onOpen?.(ref);
    }
    function closeDetail(){
      closeEditor();
      const ref = state.openRef;
      state.openRef = ''; state.detail = null; state.detailError = '';
      renderList(); renderDetail();
      if (ref) list?.querySelector(`.fmau-row[data-ref="${CSS.escape(ref)}"]`)?.focus({ preventScroll: true });
    }
    function renderDetail(){
      if (!detail || state.editor) return;
      const entry = state.detail;
      const open = !!(state.openRef && (entry || state.detailError));
      detail.hidden = !open && options.only !== 'detail';
      body.classList.toggle('has-detail', open && options.only !== 'detail');
      app.classList.toggle('detail-open', open && options.only !== 'detail');
      if (!open) { detail.innerHTML = options.only === 'detail' ? `<div class="fmau-empty">${esc(state.openRef ? L('loading_one', 'Loading…') : L('pick_one', 'No automation chosen.'))}</div>` : ''; return; }
      if (!entry) { detail.innerHTML = `<div class="fmau-detail-head"><span class="fmau-grow"></span>${options.only === 'detail' ? '' : `<button type="button" class="fmau-btn ghost icon" data-fmau-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</div><div class="fmau-empty">${esc(state.detailError)}</div>`; return; }
      const words = obj(entry.words), edit = obj(entry.edit), group = obj(entry.group), where = WHERE()[edit.where] || '';
      const on = entry.enabled !== false, title = titleOf(entry);
      const draft = detail.querySelector('[data-fmau-describe]');
      // Keep what the person is typing when the same entry is drawn again (a refresh, a toggle).
      const typed = draft && draft.dataset.ref === entry.ref ? { title: detail.querySelector('[data-fmau-title-input]')?.value, description: detail.querySelector('[data-fmau-desc-input]')?.value, focus: document.activeElement?.dataset?.fmauField } : null;
      const location = [group.kind === 'new_leads' ? term('crm.new_leads', group.label) : group.label, group.stage_title].filter(Boolean).join(' › ');
      const canEdit = edit.where && edit.where !== 'rules';
      detail.innerHTML = `<div class="fmau-detail-head">
          ${options.only === 'detail' ? '' : `<button type="button" class="fmau-btn ghost small fmau-close" data-fmau-close><i class="fas fa-arrow-left fmau-narrow" aria-hidden="true"></i><span class="fmau-narrow">${esc(L('back', 'All automations'))}</span><i class="fas fa-xmark fmau-wide" aria-hidden="true"></i><span class="fmau-wide">${esc(L('close', 'Close'))}</span></button>`}
          <span class="fmau-grow"></span><span class="fmau-ref">${esc(entry.ref)}</span>${stateHtml(entry, 'data-fmau-detail-toggle')}
        </div>
        <div class="fmau-detail-body">
          <h3 tabindex="-1" data-fmau-detail-title class="${title ? '' : 'none'}">${esc(title || L('no_title', 'No title'))}</h3>
          <section class="fmau-sec"><h4>${esc(L('what_it_does', 'What it does'))}</h4>
            <div class="fmau-say" data-fmau-words>
              ${text(words.when) ? `<div><b>${esc(words.when)}</b></div>` : ''}
              ${arr(words.then).length ? `<ol>${arr(words.then).map((line) => `<li>${esc(line)}</li>`).join('')}</ol>` : ''}
              ${text(words.only_if) ? `<div>${esc(L('only_if', 'Only if {condition}.', { condition: words.only_if }))}</div>` : ''}
              ${!text(words.when) && !arr(words.then).length ? `<div>${esc(words.summary || '')}</div>` : ''}
            </div>
          </section>
          <section class="fmau-sec" data-fmau-describe data-ref="${esc(entry.ref)}"><h4>${esc(L('describe', 'Title and description'))}</h4>
            <label class="fmau-field"><span>${esc(L('title_label', 'Title'))}</span><input class="fmau-input" data-fmau-title-input data-fmau-field="title" maxlength="120" value="${esc(typed?.title ?? entry.title ?? '')}" placeholder="${esc(L('title_placeholder', 'A short name'))}"></label>
            <label class="fmau-field"><span>${esc(L('description_label', 'Description'))}</span><textarea class="fmau-input" data-fmau-desc-input data-fmau-field="description" maxlength="1200" placeholder="${esc(L('description_ph', 'When it runs, what it does, and why'))}">${esc(typed?.description ?? entry.description ?? '')}</textarea></label>
            <p class="fmau-hint">${esc(L('description_hint', 'Plain English for the people who run the business: when it runs, what it does, why. Customers never see it.'))}</p>
            <div class="fmau-row-btns"><button type="button" class="fmau-btn primary small" data-fmau-save>${esc(L('save', 'Save'))}</button>${surface ? `<button type="button" class="fmau-btn small" data-fmau-write><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(L('write_for_me', 'Write it for me'))}</button>` : ''}<span class="fmau-status" data-fmau-status role="status"></span></div>
          </section>
          <section class="fmau-sec"><h4>${esc(L('where_it_lives', 'Where it lives'))}</h4>
            <div class="fmau-where"><div><b>${esc(location || '—')}</b><small>${esc(where ? L('edited_in', 'Changed in {place}', { place: where }) : '')}</small></div>
              ${canEdit ? `<button type="button" class="fmau-btn small" data-fmau-edit><i class="fas fa-pen" aria-hidden="true"></i>${esc(L('open_editor', 'Open its editor'))}</button>` : ''}
            </div>
            ${edit.where === 'rules' && surface ? `<p class="fmau-hint">${esc(L('rules_hint', 'Organization rules are changed by asking the assistant.'))}</p>` : ''}
          </section>
          ${surface ? `<div class="fmau-row-btns"><button type="button" class="fmau-btn" data-fmau-ask-this><i class="fas fa-comment-dots" aria-hidden="true"></i>${esc(L('ask_about_this', 'Ask about this'))}</button></div>` : ''}
          <details class="fmau-raw" data-fmau-raw><summary><i class="fas fa-chevron-right" aria-hidden="true"></i>${esc(L('raw', 'Declaration as stored'))}</summary><pre>${esc(entry.raw ? JSON.stringify(entry.raw, null, 2) : L('raw_loading', 'Loading…'))}</pre></details>
        </div>`;
      if (typed?.focus) detail.querySelector(`[data-fmau-field="${typed.focus}"]`)?.focus({ preventScroll: true });
    }
    detail?.addEventListener('click', (event) => {
      const b = event.target.closest('button'); if (!b) return;
      const entry = state.detail;
      if (b.dataset.fmauClose !== undefined) return closeDetail();
      if (!entry) return;
      if (b.dataset.fmauSave !== undefined) return void saveDescription(entry);
      if (b.dataset.fmauWrite !== undefined) { state.selected.add(entry.ref); renderList(); renderChips(); return void askAssistant(L('ask_write_msg', 'Write a short title and a plain-English description for {ref}, then save them.', { ref: entry.ref })); }
      if (b.dataset.fmauAskThis !== undefined) { state.selected.add(entry.ref); renderList(); renderChips(); return void askAssistant(L('ask_this_msg', 'What does {ref} do, exactly? When does it run and what would happen if I turned it off?', { ref: entry.ref })); }
      if (b.dataset.fmauEdit !== undefined) return void editEntry(entry);
    });
    detail?.addEventListener('change', (event) => { if (event.target.matches('[data-fmau-detail-toggle]') && state.detail) void setEnabled(state.detail.ref, event.target.checked); });
    detail?.addEventListener('keydown', (event) => { if (event.key === 'Escape' && options.only !== 'detail' && !state.editor) closeDetail(); });
    async function saveDescription(entry){
      if (state.saving) return;
      const title = text(detail.querySelector('[data-fmau-title-input]')?.value), description = text(detail.querySelector('[data-fmau-desc-input]')?.value);
      const status = detail.querySelector('[data-fmau-status]');
      state.saving = true; if (status) { status.className = 'fmau-status'; status.textContent = L('saving', 'Saving…'); }
      try {
        const result = await api.patch(entry.ref, { title, description, revision: entry.revision });
        const draft = detail.querySelector('[data-fmau-describe]'); if (draft) draft.dataset.ref = '';
        applySaved(result?.entry ? result : { entry: { ...entry, title, description, missing: [!title && 'title', !description && 'description'].filter(Boolean), revision: Number(entry.revision || 0) + 1 } });
        const after = detail.querySelector('[data-fmau-status]'); if (after) { after.className = 'fmau-status ok'; after.textContent = L('saved', 'Saved.'); }
      } catch (error) { if (status) { status.className = 'fmau-status bad'; status.textContent = error?.status === 409 ? L('conflict_short', 'Changed elsewhere; reloaded.') : (error?.message || L('save_failed', 'That could not be saved.')); } await failed(error); }
      finally { state.saving = false; }
    }

    // ---- Editors: the CRM's for its kinds; everything else where it lives, or the assistant ----
    function closeEditor(){
      if (!state.editor) return;
      state.editor = null;
      detail?.classList.remove('fmau-editor');
    }
    async function openCrmEditor(editor){
      if (!detail) return;
      state.openRef = editor.ref || ''; state.detail = null;
      state.editor = editor;
      detail.hidden = false; detail.classList.add('fmau-editor'); body.classList.add('has-detail'); app.classList.add('detail-open');
      detail.innerHTML = `<div class="fmau-detail-head"><button type="button" class="fmau-btn ghost small" data-fmau-editor-back><i class="fas fa-arrow-left" aria-hidden="true"></i><span>${esc(L('back', 'All automations'))}</span></button></div><div class="fmau-detail-body" data-fmau-editor-host><div class="fmau-empty">${esc(L('loading_one', 'Loading…'))}</div></div>`;
      renderList();
      detail.querySelector('[data-fmau-editor-back]').addEventListener('click', () => { closeEditor(); closeDetail(); });
      try {
        const crm = await crmEditorLibrary();
        if (state.editor !== editor) return;
        const slot = detail.querySelector('[data-fmau-editor-host]');
        if (!document.getElementById('crm-app-styles')) {
          const link = document.createElement('link');
          link.id = 'crm-app-styles'; link.rel = 'stylesheet';
          link.href = SCRIPT_SRC ? new URL('../crm/crm.css', SCRIPT_SRC).href : '/libraries/apps/crm/crm.css';
          document.head.appendChild(link);
        }
        // The editor is drawn with the CRM's own look (its tokens live on .crm).
        const target = document.createElement('div');
        target.className = 'crm fmau-crm';
        slot.replaceChildren(target);
        crm.mount(target, {
          orgId, branchId, toast, target: { template_id: editor.template_id || focus.template_id || '' },
          editor: { where: editor.where, stage_id: editor.stage_id, automation_id: editor.automation_id, rule_id: editor.rule_id },
          upgradeControls: upgradeSelects,
          conditionEditor: options.conditionEditor,
          onClose: ({ saved } = {}) => { if (state.editor !== editor) return; closeEditor(); const ref = editor.ref; closeDetail(); if (saved) void load().then(() => { if (ref) void openEntry(ref, { quiet: true }); }); }
        });
      } catch (error) {
        const target = detail.querySelector('[data-fmau-editor-host]');
        if (target) target.innerHTML = `<div class="fmau-empty">${esc(error?.message || '')}</div>`;
      }
    }
    function editEntry(entry){
      const edit = obj(entry.edit);
      if (edit.where === 'crm_automation') return openCrmEditor({ ref: entry.ref, where: edit.rule_id ? 'new_leads' : 'stage', template_id: edit.template_id, stage_id: obj(entry.group).stage_id || '', automation_id: edit.crm_automation_id || edit.automation_id, rule_id: edit.rule_id });
      if (typeof options.openEditor === 'function' && options.openEditor(entry) !== false) return;
      if (defaultOpenEditor(entry)) return;
      if (surface) void askAssistant(L('ask_change_msg', 'I want to change {ref}. What can I change, and how?', { ref: entry.ref }), { send: false });
    }
    function newAutomation(anchor){
      const crm = options.crm !== false;
      const items = [
        ...(crm ? [
          { id: 'stage', icon: 'fa-diagram-next', label: L('new_stage', 'In a {stage}', { stage: term('work.stage', 'stage').toLowerCase() }), hint: L('new_stage_hint', 'Text, email, call or a to-do when a {lead} enters a {stage}, or a follow-up over days.', { lead: term('crm.lead', 'lead').toLowerCase(), stage: term('work.stage', 'stage').toLowerCase() }) },
          { id: 'new_leads', icon: 'fa-inbox', label: L('new_lead_arrives', 'When a new {lead} arrives', { lead: term('crm.lead', 'lead').toLowerCase() }), hint: L('new_lead_arrives_hint', 'Before any {pipeline}: greet them, tell someone.', { pipeline: term('crm.pipeline', 'pipeline').toLowerCase() }) }
        ] : []),
        ...(surface ? [{ id: 'assistant', icon: 'fa-wand-magic-sparkles', label: L('new_other', 'Something else'), hint: L('new_other_hint', 'Tell the assistant what should happen and when.') }] : [])
      ];
      if (items.length === 1 && items[0].id === 'assistant') return void askAssistant(L('new_draft', 'I want a new automation: '), { send: false });
      popMenu(anchor, items, (item) => {
        if (item.id === 'assistant') return void askAssistant(L('new_draft', 'I want a new automation: '), { send: false });
        void openCrmEditor({ where: item.id, template_id: focus.template_id || arr(scope.template_ids)[0] || '', stage_id: focus.stage_id || '' });
      });
    }
    $('[data-fmau-new]')?.addEventListener('click', (event) => newAutomation(event.currentTarget));

    // ---- The conversation ----
    function syncChatToggle(open){
      const button = $('[data-fmau-chat-toggle]'); if (!button) return;
      button.setAttribute('aria-pressed', String(open));
      button.querySelector('span').textContent = open ? L('hide_conversation', 'Hide conversation') : L('show_conversation', 'Show conversation');
    }
    $('[data-fmau-chat-toggle]')?.addEventListener('click', () => {
      const open = workspace.element.dataset.chat === 'hidden';
      workspace.setChatHidden(!open); syncChatToggle(open);
      try { localStorage.setItem('fmau:chat', open ? 'open' : 'closed'); } catch (_) {}
    });
    $('[data-fmau-chat-show]')?.addEventListener('click', () => { workspace.setChatHidden(false); syncChatToggle(true); workspace.showChat(true); });
    function mountAssistant(){
      if (!workspace) return;
      let closed = false; try { closed = localStorage.getItem('fmau:chat') === 'closed'; } catch (_) {}
      if (closed) { workspace.setChatHidden(true); syncChatToggle(false); }
      // A back button above the conversation on a phone.
      const back = document.createElement('button');
      back.type = 'button'; back.className = 'fmau-btn small fmau-pane-switch'; back.dataset.fmauChatBack = '';
      back.innerHTML = `<i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('back_to_list', 'Automations'))}`;
      back.style.margin = '8px 12px 0'; back.style.alignSelf = 'flex-start';
      back.addEventListener('click', () => workspace.showChat(false));
      workspace.chat.parentElement.insertBefore(back, workspace.chat);
      try {
        surface = workspace.mount({
          orgId, conversations: false, intro: true,
          welcome: L('welcome', 'Ask about any automation by its code, like “what does A-7K3Q do?”, or tick a few and ask about them. I can write their descriptions, turn them on or off and change what they do.'),
          suggestions: [L('ask_missing_msg', 'Which automations have no description? Suggest one for each.'), L('ask_new_lead_msg', 'Walk me through everything that happens automatically when a new lead arrives.'), L('ask_messages_msg', 'Which automations text or email customers?')],
          getContext: context,
          loadContext: async () => {
            try {
              const { thread } = await api.conversation({ branch_id: branchId, ...(scope.template_id ? { template_id: scope.template_id } : {}) });
              if (thread?.id) return { main_thread: thread, threads: [thread], agents: [], dashboard: [] };
            } catch (error) { if (error?.status !== 404) throw error; }
            // Until the inventory's conversation route is there, the person's own conversation holds it.
            return root.AssistantAPI.context(orgId);
          },
          onTurn: (phase) => { if (phase === 'done' && !state.destroyed) void load({ background: true }); }
        });
        Promise.resolve(surface?.ready).catch((error) => { if (!state.destroyed) workspace.chat.innerHTML = `<p class="fmau-empty">${esc(error?.message || L('assistant_unavailable', 'The assistant is unavailable.'))}</p>`; });
      } catch (error) {
        surface = null;
        workspace.chat.innerHTML = `<p class="fmau-empty">${esc(error?.message || L('assistant_unavailable', 'The assistant is unavailable.'))}</p>`;
      }
      renderChips();
    }

    // ---- Loading ----
    async function load({ background = false } = {}){
      try {
        const result = await api.inventory(scope);
        if (state.destroyed) return;
        state.entries = arr(result?.entries); state.counts = obj(result?.counts); state.error = '';
      } catch (error) {
        if (background && state.loaded) return;
        state.error = error?.status === 404 ? L('not_ready', 'The automation inventory is not available yet.') : (error?.message || '');
      }
      state.loaded = true;
      for (const ref of [...state.selected]) if (!entryByRef(ref)) state.selected.delete(ref);
      if (state.detail && entryByRef(state.detail.ref)) state.detail = { ...state.detail, ...entryByRef(state.detail.ref) };
      renderList(); renderDetail(); renderChips();
    }

    mountAssistant();
    const ready = load().then(() => {
      scrollToFocus();
      if (state.openRef) return openEntry(state.openRef, { quiet: true });
    });
    const handle = {
      ready,
      element: app,
      reload: () => load({ background: true }),
      open: (ref) => openEntry(text(ref)),
      focus(target = {}){ Object.assign(focus, obj(target)); scrollToFocus(); if (target.ref) void openEntry(text(target.ref)); },
      select(refs = []){ state.selected = new Set(arr(refs).map(text).filter(Boolean)); renderList(); renderChips(); notifySelection(); },
      selection: () => [...state.selected],
      context,
      setSize(){},
      destroy(){ state.destroyed = true; try { workspace?.destroy?.(); } catch (_) {} document.querySelectorAll('.fmau-menu').forEach((menu) => menu.remove()); host.replaceChildren(); host.classList.remove('fmau-host'); }
    };
    return handle;
  }

  const mountInventory = (el, options = {}) => mount(el, { compact: true, selectable: true, ...options, chat: false, only: 'list' });
  const mountDetail = (el, options = {}) => mount(el, { ...options, chat: false, only: 'detail', focus: { ref: options.ref } });

  root.FirstMateAutomations = { mount, mountInventory, mountDetail, model };
})(window);

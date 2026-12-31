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
 * PATCH .../inventory/:ref (the revision it read; a 409 reloads). Nothing is stored here but which sections a person
 * folded (per organization, in this browser). The list is one header row, then the groups (new leads, each pipeline
 * by stage, contacts…), each folding open and closed; a row is its title and its description, and opens in place,
 * full width, to what it does, its title and description, where it lives and what is stored. The conversation is the
 * assistant workspace (PlatformAssistant.workspace) on the page's own background, and it is the page's assistant
 * (PlatformAssistant.dock.host): the top bar's button opens and closes it. The refs a person ticks go with every turn
 * as ui_context.selected_refs, so "this one" means them. Controls are FirstMateSelectList and the styles below; there
 * is no unstyled native select, checkbox or button. Layout follows the app's own width (container queries).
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
  const reducedMotion = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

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
  /** Inactive: it belongs to something the organization does not run (a kind of work it does not do). The server says so. */
  const inactive = (entry) => entry.active === false;
  const groupIdOf = (entry) => text(obj(entry.group).id) || text(obj(entry.group).kind) || 'organization';

  /** Whether an entry belongs in a scope ({ template_id, groups }). */
  function inScope(entry, scope = {}){
    const group = obj(entry.group), kinds = arr(scope.groups);
    if (kinds.length && !kinds.includes(text(group.kind))) return false;
    const ids = arr(scope.template_ids).map(text).filter(Boolean);
    if (text(group.kind) === 'pipeline' && ids.length && !ids.includes(text(group.id).replace(/^pipeline:/, ''))) return false;
    return true;
  }
  /**
   * Entries passing the filters ({ where, topic, origin, state, text, missing, inactive }). `where` is `g:<group id>`
   * or `s:<group id>|<stage id>`; inactive entries are left out unless `inactive` is set.
   */
  function filterEntries(entries, filters = {}){
    const needle = text(filters.text).toLowerCase();
    const where = text(filters.where);
    return arr(entries).filter((entry) => {
      if (!filters.inactive && inactive(entry)) return false;
      if (where.startsWith('g:') && groupIdOf(entry) !== where.slice(2)) return false;
      if (where.startsWith('s:')) {
        const [groupId, stageId] = where.slice(2).split('|');
        if (groupIdOf(entry) !== groupId || text(obj(entry.group).stage_id) !== text(stageId)) return false;
      }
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
      const group = obj(entry.group), id = groupIdOf(entry);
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
  /** A row's two lines: the title (or none) and the description, or what it does when it has no description. */
  function rowLines(entry){
    const description = text(entry.description);
    return { title: text(entry.title), second: description || wordsLine(entry), described: !!description };
  }
  const model = { inScope, filterEntries, groupEntries, wordsLine, rowLines, missingDescription, missingTitle, inactive };

  // ---- Styles ------------------------------------------------------------------------------------------------------

  function ensureStyles(){
    if (document.getElementById('fmau-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmau-styles';
    style.textContent = `
.fmau,.fmau *{box-sizing:border-box}
.fmau{--fmau-line:var(--fm-border,#e4e7ec);--fmau-soft:var(--fm-surface-2,#f8fafc);--fmau-text:var(--fm-text,#101828);--fmau-muted:var(--fm-text-3,#667085);--fmau-faint:var(--fm-text-4,#98a2b3);--fmau-brand:var(--primary-readable,var(--primary,#d93025));--fmau-ease:cubic-bezier(.2,.8,.25,1);
  container:fmau/inline-size;display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;color:var(--fmau-text);font-size:13.5px;background:transparent}
.fmau-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 0 10px;flex:0 0 auto}
.fmau-bar h2{margin:0 6px 0 0;font-size:17px;font-weight:750;letter-spacing:-.01em;display:flex;align-items:center;gap:8px;white-space:nowrap}
.fmau-bar h2 i{color:var(--fmau-brand);font-size:14px}
.fmau-grow{flex:1 1 0;min-width:0}
.fmau-host .fmau-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:32px;padding:6px 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:600 12.5px/1.2 inherit;font-family:inherit;white-space:nowrap;cursor:pointer;transition:background .14s,border-color .14s,color .14s}
.fmau-host .fmau-btn:hover{background:var(--fm-hover,#f8fafc);border-color:var(--fm-text-4,#98a2b3)}
.fmau-host .fmau-btn:focus-visible{outline:2px solid var(--fmau-brand);outline-offset:2px}
.fmau-host .fmau-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmau-host .fmau-btn.primary:hover{filter:brightness(.95)}
.fmau-host .fmau-btn.ghost{background:transparent;border-color:transparent;color:var(--fm-text-2,#344054)}
.fmau-host .fmau-btn.ghost:hover{background:var(--fm-hover,#f2f4f7)}
.fmau-host .fmau-btn.small{min-height:28px;padding:4px 10px;font-size:12px}
.fmau-host .fmau-btn[disabled]{opacity:.55;cursor:default}
.fmau-host .fmau-toggle[aria-pressed="true"]{background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.08));border-color:color-mix(in srgb,var(--fmau-brand) 45%,transparent);color:var(--fmau-brand)}
.fmau-host .fmau-toggle[hidden]{display:none}
.fmau-count{display:inline-grid;place-items:center;min-width:19px;height:19px;padding:0 5px;border-radius:99px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font-size:11px;font-weight:750}
.fmau-missing .fmau-count{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
.fmau-search{position:relative;flex:1 1 150px;min-width:120px;max-width:260px;display:flex}
.fmau-search i{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--fmau-faint);font-size:12px;pointer-events:none}
.fmau-input{width:100%;min-height:32px;padding:6px 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fmau-text);font:inherit;font-size:13px;outline:none}
.fmau-input:focus{border-color:var(--fmau-brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmau-brand) 15%,transparent)}
.fmau-search .fmau-input{padding-left:29px}
.fmau-filterset{display:contents}
.fmau-host .fmau-filters-btn{display:none}
.fmau-filters-btn .fmau-count[hidden]{display:none}
.fmau-filter{flex:0 0 auto;min-width:0}
.fmau-filter .fm-select-list.compact .fm-select-list-trigger{max-width:190px}
.fmau-filter .fm-select-list-trigger{min-height:32px;font-size:12.5px;border-radius:9px;background:var(--fm-surface,#fff)}
.fmau-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.fmau-list{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:10px;padding:0 2px 12px 0;scrollbar-width:thin}
.fmau-list[hidden]{display:none}
.fmau-group{background:var(--fm-surface,#fff);border:1px solid var(--fmau-line);border-radius:12px;overflow:hidden;flex:0 0 auto}
.fmau-group.focus{border-color:color-mix(in srgb,var(--fmau-brand) 55%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmau-brand) 10%,transparent)}
.fmau-host .fmau-fold{appearance:none;display:flex;align-items:center;gap:8px;width:100%;margin:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.fmau-host .fmau-fold:focus-visible{outline:2px solid var(--fmau-brand);outline-offset:-2px}
.fmau-host .fmau-fold .fmau-chev{width:12px;color:var(--fmau-faint);font-size:10px;transition:transform .2s var(--fmau-ease)}
.fmau-host .fmau-fold[aria-expanded="false"] .fmau-chev{transform:rotate(-90deg)}
.fmau-host .fmau-group-head{padding:9px 14px;font-size:13px;font-weight:750;background:var(--fmau-soft)}
.fmau-host .fmau-group-head:hover{background:var(--fm-hover,#f2f4f7)}
.fmau-host .fmau-group-head .fmau-gi{color:var(--fmau-brand);width:15px;text-align:center}
.fmau-n{margin-left:auto;color:var(--fmau-muted);font-weight:600;font-size:11.5px}
.fmau-host .fmau-stage{padding:7px 14px 3px;font-size:10.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--fmau-muted)}
.fmau-host .fmau-stage.focus{color:var(--fmau-brand)}
.fmau-host .fmau-stage .fmau-n{font-size:10.5px;letter-spacing:0;text-transform:none}
.fmau-host .fmau-fold-body{display:grid;grid-template-rows:1fr;transition:grid-template-rows .24s var(--fmau-ease)}
.fmau-host .fmau-fold-body>div{min-height:0;overflow:hidden}
.fmau-group:not(.folded)>.fmau-fold-body{border-top:1px solid var(--fmau-line)}
.folded>.fmau-fold-body{grid-template-rows:0fr}
.fmau.searching .folded>.fmau-fold-body{grid-template-rows:1fr}
.fmau-item{border-top:1px solid color-mix(in srgb,var(--fmau-line) 60%,transparent)}
.fmau-host .fmau-stage+.fmau-item,.fmau-host .fmau-fold-body>div>.fmau-item:first-child,.fmau-host .fmau-stage-body>div>.fmau-item:first-child{border-top:0}
.fmau-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:start;gap:10px;padding:7px 14px;cursor:pointer;transition:background .12s;outline:none}
.fmau-row.nocheck{grid-template-columns:minmax(0,1fr) auto}
.fmau-row:hover{background:var(--fm-hover,#f8fafc)}
.fmau-row:focus-visible{box-shadow:inset 0 0 0 2px var(--fmau-brand)}
.fmau-item.open>.fmau-row{background:var(--fmau-soft);box-shadow:inset 3px 0 0 var(--primary,#d93025)}
.fmau-row.off .fmau-row-main,.fmau-row.inactive .fmau-row-main{opacity:.6}
.fmau-row-main{min-width:0;display:grid;gap:1px}
.fmau-row-top{display:flex;align-items:baseline;gap:7px;min-width:0}
.fmau-title{min-width:0;font-weight:650;font-size:13.5px;line-height:1.35;color:var(--fmau-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmau-title.none{font-weight:600;color:var(--fmau-faint);font-style:italic}
.fmau-second{margin:0;color:var(--fmau-muted);font-size:12.5px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmau-second.described{color:var(--fm-text-2,#475467)}
.fmau-item.open .fmau-title,.fmau-item.open .fmau-second{white-space:normal}
.fmau-ref{flex:0 0 auto;display:inline-flex;align-items:center;height:19px;padding:0 6px;border-radius:6px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font:700 10.5px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.02em;align-self:center}
.fmau-ref.hover{opacity:0;transition:opacity .12s}
.fmau-row:hover .fmau-ref.hover,.fmau-row:focus-within .fmau-ref.hover,.fmau-item.open .fmau-ref.hover,.fmau.searching .fmau-ref.hover{opacity:1}
.fmau-flag{flex:0 0 auto;display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:99px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708);font-size:10.5px;font-weight:650;align-self:center;white-space:nowrap}
.fmau-flag.quiet{background:var(--fm-surface-3,#f2f4f7);color:var(--fmau-muted)}
.fmau-state{flex:0 0 auto;font-size:11px;font-weight:650;color:var(--fmau-muted);padding:1px 8px;border-radius:999px;border:1px solid var(--fm-border,#e5e7eb);white-space:nowrap}.fmau-state.on{color:var(--fmau-brand)}
.fmau-row>.fmau-switch,.fmau-row>.fmau-state{margin-top:1px}
.fmau-switch{position:relative;display:inline-flex;align-items:center;flex:0 0 auto;cursor:pointer}
.fmau-switch input{position:absolute;z-index:1;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:pointer}
.fmau-switch-track{position:relative;flex:none;width:32px;height:18px;border-radius:99px;background:var(--fm-border-strong,#d0d5dd);transition:background .16s}
.fmau-switch-track::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:transform .16s}
.fmau-switch input:checked+.fmau-switch-track{background:var(--primary,#d93025)}
.fmau-switch input:checked+.fmau-switch-track::after{transform:translateX(14px)}
.fmau-switch input:focus-visible+.fmau-switch-track{outline:2px solid var(--fmau-brand);outline-offset:2px}
.fmau-check{position:relative;flex:0 0 auto;display:inline-grid;place-items:center;width:18px;height:18px;margin-top:1px;cursor:pointer}
.fmau-check input{position:absolute;z-index:1;inset:-4px;width:26px;height:26px;opacity:0;margin:0;cursor:pointer}
.fmau-check span{width:16px;height:16px;border:1.5px solid var(--fm-border-strong,#c3c9d2);border-radius:5px;background:var(--fm-surface,#fff);display:grid;place-items:center;transition:background .12s,border-color .12s}
.fmau-check input:checked+span{background:var(--primary,#d93025);border-color:var(--primary,#d93025)}
.fmau-check input:checked+span::after{content:"";width:8px;height:4px;border-left:2px solid var(--on-primary,#fff);border-bottom:2px solid var(--on-primary,#fff);transform:translateY(-1px) rotate(-45deg)}
.fmau-check input:focus-visible+span{outline:2px solid var(--fmau-brand);outline-offset:2px}
.fmau-x{display:grid;grid-template-rows:0fr;transition:grid-template-rows .26s var(--fmau-ease)}
.fmau-item.open>.fmau-x{grid-template-rows:1fr}
.fmau-x>div{min-height:0;overflow:hidden}
.fmau-x-pad{padding:4px 14px 14px 42px;opacity:0;transform:translateY(-4px);transition:opacity .2s ease,transform .26s var(--fmau-ease)}
.fmau-item.open .fmau-x-pad{opacity:1;transform:none}
.fmau-row.nocheck+.fmau-x .fmau-x-pad{padding-left:14px}
.fmau-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px 18px;align-items:start}
.fmau-sec{display:grid;gap:7px;min-width:0}
.fmau-sec>h4{margin:0;font-size:10.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--fmau-muted)}
.fmau-say{display:grid;gap:5px;margin:0;line-height:1.45;font-size:13px}
.fmau-say b{font-weight:650}
.fmau-say ol{margin:0;padding-left:19px;display:grid;gap:2px}
.fmau-field{display:grid;gap:4px}
.fmau-field>span{font-size:11.5px;font-weight:650;color:var(--fm-text-2,#344054)}
.fmau-field textarea.fmau-input{min-height:76px;resize:vertical;line-height:1.45}
.fmau-hint{margin:0;color:var(--fmau-muted);font-size:11.5px;line-height:1.45}
.fmau-btns{display:flex;gap:7px;flex-wrap:wrap;align-items:center}
.fmau-where{display:grid;gap:1px}
.fmau-where small{color:var(--fmau-muted)}
.fmau-raw{margin-top:12px;border:1px solid var(--fmau-line);border-radius:10px;overflow:hidden}
.fmau-raw summary{list-style:none;cursor:pointer;padding:7px 11px;font-size:12px;font-weight:650;color:var(--fm-text-2,#344054);display:flex;align-items:center;gap:8px}
.fmau-raw summary::-webkit-details-marker{display:none}
.fmau-raw summary i{transition:transform .15s;font-size:10px;color:var(--fmau-muted)}
.fmau-raw[open] summary i{transform:rotate(90deg)}
.fmau-raw pre{margin:0;padding:10px 11px;border-top:1px solid var(--fmau-line);background:var(--fmau-soft);font:11.5px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto}
.fmau-status{font-size:12px;color:var(--fmau-muted)}
.fmau-status.ok{color:var(--fm-success,#067647)}
.fmau-status.bad{color:var(--fm-danger,#b42318)}
.fmau-empty{padding:34px 20px;text-align:center;color:var(--fmau-muted);line-height:1.5}
.fmau-empty b{display:block;color:var(--fmau-text);font-size:14px;margin-bottom:4px}
.fmau-card{background:var(--fm-surface,#fff);border:1px solid var(--fmau-line);border-radius:12px;overflow:auto;min-height:0}
.fmau-card-head{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--fmau-line)}
.fmau-card-head h3{margin:0;flex:1;min-width:0;font-size:15px;font-weight:700;overflow-wrap:anywhere}
.fmau-card-head h3.none{color:var(--fmau-faint);font-style:italic;font-weight:600}
.fmau-card .fmau-x-pad{opacity:1;transform:none;padding:12px 14px 14px}
.fmau-pane{flex:1 1 auto;min-height:0;overflow:auto;background:var(--fm-surface,#fff);border:1px solid var(--fmau-line);border-radius:12px}
.fmau-pane[hidden]{display:none}
.fmau-pane-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--fm-surface,#fff);border-bottom:1px solid var(--fmau-line)}
.fmau-pane-body{padding:14px}
.fmau-menu{position:absolute;z-index:2147483000;min-width:260px;max-width:340px;padding:6px;border:1px solid var(--fmau-line);border-radius:12px;background:var(--fm-elevated,#fff);box-shadow:0 12px 34px rgba(16,24,40,.18);display:grid;gap:2px}
.fmau-menu button{appearance:none;display:grid;grid-template-columns:22px minmax(0,1fr);gap:2px 8px;align-items:start;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:var(--fmau-text);font:inherit;text-align:left;cursor:pointer}
.fmau-menu button:hover,.fmau-menu button:focus-visible{background:var(--fm-hover,#f2f4f7);outline:none}
.fmau-menu button i{grid-row:span 2;color:var(--fmau-brand);margin-top:2px}
.fmau-menu button b{font-weight:650}
.fmau-menu button small{color:var(--fmau-muted);line-height:1.35}
.fmau .fmau-crm{display:block;height:auto;min-height:0;background:transparent;overflow:visible}
.fmau-crm .fm-select-list{width:auto;min-width:0}
.fmau-chips{display:flex;flex-wrap:wrap;gap:6px;padding:6px 0 0}
.fmau-chips:empty{display:none}
.fmau-host .fmau-chip{appearance:none;display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:26px;padding:3px 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:600 11.5px/1.25 inherit;font-family:inherit;cursor:pointer;text-align:left}
.fmau-host .fmau-chip:hover{border-color:var(--fmau-brand);color:var(--fmau-brand)}
.fmau-host .fmau-chip.ref{border-color:color-mix(in srgb,var(--fmau-brand) 40%,transparent);background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.06));color:var(--fmau-brand)}
.fmau-host .fmau-chip.ref b{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.fmau-host .fmau-chip em{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmau-host .fmau-chip i{font-size:10px;opacity:.7}
.fmau-host .fmau-pane-switch{display:none}
.fmau-shell{container:fmau-shell/inline-size;display:flex;flex-direction:column;height:100%;min-height:0}
/* The conversation is the page's assistant on the page's own background: just its messages and its composer. */
.fma-ws.fmau-ws{flex:1 1 auto;min-height:0;--fma-ws-gap:18px;--fma-ws-chat-min:260px;--fma-ws-chat-max:42%}
.fmau-ws>.fma-ws-chat{background:transparent}
.fmau-ws .fma-ws-agent{padding:0}
.fmau-ws .fma-ws-compose{padding:0}
.fmau-ws .fma-msgs{padding:2px 4px 10px}
.fmau-ws .fma-welcome{margin-top:auto;padding:0;text-align:left}
.fmau-ws .fma-welcome .fma-logo,.fmau-ws .fma-welcome .hi,.fmau-ws .fma-welcome .hint{display:none}
.fmau-ws .fma-suggests{margin-top:0;gap:6px}
.fmau-ws .fma-suggest{padding:7px 11px;font-size:12px}
/* A narrow shell (Settings at 1280, beside its nav): the conversation narrows first so the list keeps its room. */
@container fmau-shell (max-width:1100px){.fma-ws.fmau-ws{--fma-ws-chat-col:clamp(230px,var(--fma-ws-chat),280px);--fma-ws-gap:14px}}
/* Narrower: the header's buttons keep their icons, and the switch stays where it is. */
@container fmau (max-width:1300px){.fmau-bar h2{display:none}.fmau-bar .fmau-toggle .fmau-label,.fmau-bar [data-fmau-chat-toggle] .fmau-label{display:none}}
@container fmau (max-width:1000px){.fmau-bar [data-fmau-new] .fmau-label{display:none}.fmau-bar [data-fmau-new]{width:34px;padding:0}}
@container fmau (max-width:900px){.fmau-search{max-width:none}}
/* Narrow: the four lists fold behind Filters, opening as a row of their own under the header. */
@container fmau (max-width:960px){
  .fmau-host .fmau-filters-btn{display:inline-flex}
  .fmau-filters-btn .fmau-label{display:none}
  .fmau-filterset{display:none;flex:1 1 100%;order:10;flex-wrap:wrap;gap:7px}
  .fmau.filters-open .fmau-filterset{display:flex}
  .fmau-bar .fmau-grow{display:none}
  .fmau-search{flex:1 1 120px;max-width:none}
}
@container fmau (max-width:460px){
  .fmau-search{flex-basis:100%}
  .fmau-bar>.fmau-btn{flex:1 1 0}
  .fmau.filters-open .fmau-filterset{display:grid;grid-template-columns:1fr 1fr}
  .fmau-filter .fm-select-list,.fmau-filter .fm-select-list .fm-select-list-trigger{width:100%;max-width:none}
  .fmau-x-pad{padding-left:14px}
  .fmau-second{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
}
@media(max-width:900px){.fmau-host .fmau-pane-switch{display:inline-flex}.fmau-wide-only{display:none!important}}
@media(prefers-reduced-motion:reduce){.fmau-x,.fmau-x-pad,.fmau-fold-body,.fmau-fold .fmau-chev{transition:none}}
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
  const groupLabel = (group) => (group.kind === 'new_leads' ? term('crm.new_leads', group.label) : group.label);
  const stageLabel = (stage) => stage.id ? (stage.title || stage.id) : L('all_stages', 'All {stages}', { stages: term('work.stages', 'stages').toLowerCase() });
  /** A styled FirstMateSelectList over a hidden select; without the library the select stays (it is still styled). */
  function selectList(select, items, label, compact = false){
    select.innerHTML = items.map((item) => `<option value="${esc(item.value)}">${esc(item.label)}</option>`).join('');
    const list = root.FirstMateSelectList?.attach?.(select, { items, label, compact, floating: true, sheet: true }) || null;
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
  const files = (list) => root.FirstMateEmbeddableApps?.ensureFiles ? root.FirstMateEmbeddableApps.ensureFiles(list) : Promise.reject(new Error(L('crm_editor_missing', 'The CRM automation editor could not be loaded.')));
  /** Choosing conditions, as everywhere in the settings (settings-kit/conditions.js). */
  const conditionsLibrary = () => files(['/libraries/settings-kit/kit.js']).then(() => Promise.all([root.FirstMateSettingsKit.styled(), files(['/libraries/settings-kit/conditions.js'])]));
  const viewsSettings = () => files(['/libraries/apps/crm/settings.js']).then(() => root.FirstMateViewsSettingsLoad());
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
      // A row of Views' Who gets leads; without a rule it is Everyone else.
      lead_routing: { tab: 'company_settings', sub: 'views', settingsView: 'leads', settingsEntity: text(edit.rule_id) || '*' },
      flows: { tab: 'documents_studio', studioSection: 'workflows', studioFolder: null, studioDocument: null },
      connections: { tab: 'company_settings', sub: 'connections' }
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
    const foldKey = `fmau:folded:${orgId}`;
    const state = {
      entries: [], counts: {}, loaded: false, error: '', filters: { where: '', topic: '', origin: '', state: '', text: '', missing: false, inactive: false, ...obj(options.filters) },
      selected: new Set(), openRef: '', details: new Map(), detailError: '', saving: false, editor: null, destroyed: false, signature: '',
      folded: new Set((() => { try { return arr(JSON.parse(localStorage.getItem(foldKey) || '[]')).map(text); } catch { return []; } })())
    };
    const assistantOn = options.chat !== false && options.only !== 'list' && options.only !== 'detail' && typeof root.PlatformAssistant?.workspace === 'function'
      && (() => { const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags; return !flags?.current?.() || flags.has?.('apps', 'assistant') === true; })();
    const standalone = options.only === 'detail';
    const listOn = !standalone;

    host.classList.add('fmau-host');
    const shell = document.createElement('div');
    shell.className = 'fmau-shell';
    host.replaceChildren(shell);
    const app = document.createElement('div');
    app.className = 'fmau';
    app.dataset.fmau = '';
    if (options.only) app.dataset.only = options.only;
    let workspace = null, surface = null, chips = null, releaseDock = null;
    if (assistantOn) {
      workspace = root.PlatformAssistant.workspace(shell, { side: 'left', content: app, chatWidth: 28, widthKey: 'automations', className: 'fmau-ws', label: L('assistant_label', 'Automations assistant') });
      chips = document.createElement('div');
      chips.className = 'fmau-chips';
      chips.dataset.fmauChips = '';
      workspace.compose.parentElement.insertBefore(chips, workspace.compose);
      // On a phone the list shows first; the conversation is a tap away and comes forward when something is sent.
      workspace.showChat(false);
    } else shell.append(app);

    const full = listOn && !options.compact;
    const label = (icon, words, cls = '') => `<i class="fas ${icon}" aria-hidden="true"></i><span class="fmau-label ${cls}">${esc(words)}</span>`;
    app.innerHTML = listOn ? `<div class="fmau-bar" role="search">
        ${full ? `<h2><i class="fas fa-bolt" aria-hidden="true"></i>${esc(L('title', 'Automations'))}</h2>` : ''}
        <label class="fmau-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" class="fmau-input" data-fmau-text placeholder="${esc(L('search_ph', 'Search automations'))}" aria-label="${esc(L('search_ph', 'Search automations'))}"></label>
        <button type="button" class="fmau-btn fmau-toggle fmau-filters-btn" data-fmau-filters aria-pressed="false" aria-expanded="false" title="${esc(L('filters', 'Filters'))}">${label('fa-sliders', L('filters', 'Filters'))}<span class="fmau-count" data-fmau-filters-count hidden>0</span></button>
        <div class="fmau-filterset" data-fmau-filterset>
          <div class="fmau-filter where"><select data-fmau-filter="where" hidden></select></div>
          <div class="fmau-filter"><select data-fmau-filter="topic" hidden></select></div>
          <div class="fmau-filter"><select data-fmau-filter="origin" hidden></select></div>
          <div class="fmau-filter"><select data-fmau-filter="state" hidden></select></div>
        </div>
        <button type="button" class="fmau-btn fmau-toggle fmau-missing" data-fmau-missing aria-pressed="false" title="${esc(L('missing_description', 'Missing a description'))}">${label('fa-circle-exclamation', L('missing_short', 'No description'))}<span class="fmau-count" data-fmau-missing-count>0</span></button>
        <button type="button" class="fmau-btn fmau-toggle" data-fmau-inactive aria-pressed="false" hidden title="${esc(L('inactive_hint', 'Automations for work your company does not run. They are left out unless you show them.'))}">${label('fa-eye-slash', L('inactive', 'Inactive'))}<span class="fmau-count" data-fmau-inactive-count>0</span></button>
        ${full ? `<span class="fmau-grow"></span>
          ${assistantOn ? `<button type="button" class="fmau-btn fmau-pane-switch" data-fmau-chat-show>${label('fa-wand-magic-sparkles', L('ask_assistant', 'Ask the assistant'))}</button>
          <button type="button" class="fmau-btn fmau-wide-only" data-fmau-chat-toggle aria-pressed="true" title="${esc(L('hide_conversation', 'Hide conversation'))}">${label('fa-comments', L('hide_conversation', 'Hide conversation'), 'fmau-chat-label')}</button>` : ''}
          <button type="button" class="fmau-btn primary" data-fmau-new aria-haspopup="menu" title="${esc(L('new', 'New automation'))}">${label('fa-plus', L('new', 'New automation'))}</button>` : ''}
      </div>
      <div class="fmau-body" data-fmau-body>
        <div class="fmau-list" data-fmau-list aria-live="polite"><div class="fmau-empty">${esc(L('loading', 'Loading automations…'))}</div></div>
        <section class="fmau-pane" data-fmau-pane hidden></section>
      </div>` : `<div class="fmau-card" data-fmau-detail><div class="fmau-empty">${esc(L('loading_one', 'Loading…'))}</div></div>`;
    const $ = (selector) => app.querySelector(selector);
    const list = $('[data-fmau-list]'), pane = $('[data-fmau-pane]'), card = $('[data-fmau-detail]');

    // Filters: our select lists.
    const filterLists = {};
    const whereItems = () => {
      const items = [{ value: '', label: L('all_places', 'Everywhere') }];
      for (const group of groupEntries(scoped())) {
        items.push({ value: `g:${group.id}`, label: groupLabel(group) });
        if (group.kind === 'pipeline') for (const stage of group.stages) if (stage.id) items.push({ value: `s:${group.id}|${stage.id}`, label: `${groupLabel(group)} › ${stageLabel(stage)}` });
      }
      return items;
    };
    function syncWhere(){
      const select = $('[data-fmau-filter="where"]'); if (!select) return;
      const items = whereItems();
      if (state.filters.where && !items.some((item) => item.value === state.filters.where)) state.filters.where = '';
      select.innerHTML = items.map((item) => `<option value="${esc(item.value)}">${esc(item.label)}</option>`).join('');
      select.value = state.filters.where;
      filterLists.where?.setItems?.(items);
      filterLists.where?.sync?.();
    }
    if (listOn) {
      filterLists.where = selectList($('[data-fmau-filter="where"]'), [{ value: '', label: L('all_places', 'Everywhere') }], L('where', 'Where'), true);
      filterLists.topic = selectList($('[data-fmau-filter="topic"]'), [{ value: '', label: L('all_topics', 'Every topic') }, ...TOPICS().map(([value, label]) => ({ value, label }))], L('topic', 'Topic'), true);
      filterLists.origin = selectList($('[data-fmau-filter="origin"]'), [{ value: '', label: L('all_origins', 'Made anywhere') }, ...ORIGINS().map(([value, label]) => ({ value, label }))], L('origin', 'Made by'), true);
      filterLists.state = selectList($('[data-fmau-filter="state"]'), [{ value: '', label: L('all_states', 'On and off') }, { value: 'on', label: L('only_on', 'On') }, { value: 'off', label: L('only_off', 'Off') }], L('on_off', 'On or off'), true);
      for (const [key, handle] of Object.entries(filterLists)) { const select = $(`[data-fmau-filter="${key}"]`); select.value = state.filters[key] || ''; handle?.sync?.(); }
      $('[data-fmau-text]').value = state.filters.text || '';
      $('[data-fmau-missing]').setAttribute('aria-pressed', String(!!state.filters.missing));
      $('[data-fmau-inactive]').setAttribute('aria-pressed', String(!!state.filters.inactive));
      app.querySelectorAll('[data-fmau-filter]').forEach((select) => select.addEventListener('change', () => { state.filters[select.dataset.fmauFilter] = select.value; renderList(); }));
      let typing = 0;
      $('[data-fmau-text]').addEventListener('input', (event) => { clearTimeout(typing); typing = setTimeout(() => { state.filters.text = event.target.value; renderList(); }, 120); });
      $('[data-fmau-missing]').addEventListener('click', (event) => { state.filters.missing = !state.filters.missing; event.currentTarget.setAttribute('aria-pressed', String(state.filters.missing)); renderList(); });
      $('[data-fmau-filters]').addEventListener('click', (event) => { const open = !app.classList.contains('filters-open'); app.classList.toggle('filters-open', open); event.currentTarget.setAttribute('aria-expanded', String(open)); });
      $('[data-fmau-inactive]').addEventListener('click', (event) => { state.filters.inactive = !state.filters.inactive; event.currentTarget.setAttribute('aria-pressed', String(state.filters.inactive)); renderList(); });
    }

    const scoped = () => state.entries.filter((entry) => inScope(entry, scope));
    const entryByRef = (ref) => state.entries.find((entry) => entry.ref === ref) || null;
    /** What is known of an entry: the list's copy with the one read for its expanded view (raw, catalog) over it. */
    const fullEntry = (ref) => { const known = entryByRef(ref), read = state.details.get(ref); return known || read ? { ...(read || {}), ...(known || {}), raw: read?.raw ?? known?.raw } : null; };

    // ---- A row and its expanded view ----
    function rowHtml(entry){
      const { title, second, described } = rowLines(entry), on = entry.enabled !== false, off = inactive(entry);
      const check = assistantOn || options.selectable;
      return `<div class="fmau-row${on ? '' : ' off'}${off ? ' inactive' : ''}${check ? '' : ' nocheck'}" data-ref="${esc(entry.ref)}" tabindex="0" role="button" aria-expanded="${state.openRef === entry.ref}" aria-label="${esc(title || `${entry.ref} ${L('no_title', 'No title')}`)}">
        ${check ? checkHtml(state.selected.has(entry.ref), 'data-fmau-select', assistantOn ? L('select_for_chat', 'Bring into the conversation') : L('select', 'Select')) : ''}
        <div class="fmau-row-main">
          <div class="fmau-row-top">${title ? `<span class="fmau-title">${esc(title)}</span>` : `<span class="fmau-ref">${esc(entry.ref)}</span><span class="fmau-title none">${esc(L('no_title', 'No title'))}</span>`}${described ? '' : `<span class="fmau-flag" data-fmau-no-description>${esc(L('no_description', 'No description'))}</span>`}${off ? `<span class="fmau-flag quiet">${esc(L('inactive_one', 'Inactive'))}</span>` : ''}${title ? `<span class="fmau-ref hover">${esc(entry.ref)}</span>` : ''}</div>
          ${second ? `<p class="fmau-second${described ? ' described' : ''}">${esc(second)}</p>` : ''}
        </div>
        ${stateHtml(entry, 'data-fmau-toggle')}
      </div>`;
    }
    /** What it does, its title and description, where it lives and asking about it, in columns; what is stored folded below. */
    function expandHtml(entry, typed = null){
      const words = obj(entry.words), edit = obj(entry.edit), group = obj(entry.group), where = WHERE()[edit.where] || '';
      const location = [groupLabel(group), group.stage_title].filter(Boolean).join(' › ');
      const canEdit = edit.where && edit.where !== 'rules';
      return `<div class="fmau-x-pad" data-fmau-expanded="${esc(entry.ref)}">
        <div class="fmau-cols">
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
            ${entry.description_source === 'explainer' ? `<p class="fmau-hint">${esc(L('from_explainer', 'This is the text customers see. Saving a description here gives it its own.'))}</p>` : ''}
            <div class="fmau-btns"><button type="button" class="fmau-btn primary small" data-fmau-save>${esc(L('save', 'Save'))}</button>${surface ? `<button type="button" class="fmau-btn small" data-fmau-write><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(L('write_for_me', 'Write it for me'))}</button>` : ''}<span class="fmau-status" data-fmau-status role="status"></span></div>
          </section>
          <section class="fmau-sec"><h4>${esc(L('where_it_lives', 'Where it lives'))}</h4>
            <div class="fmau-where"><b>${esc(location || '—')}</b><small>${esc([where ? L('edited_in', 'Changed in {place}', { place: where }) : '', `${L('code', 'Code')} ${entry.ref}`].filter(Boolean).join(' · '))}</small></div>
            ${edit.where === 'rules' && surface ? `<p class="fmau-hint">${esc(L('rules_hint', 'Organization rules are changed by asking the assistant.'))}</p>` : ''}
            <div class="fmau-btns">
              ${canEdit ? `<button type="button" class="fmau-btn small" data-fmau-edit><i class="fas fa-pen" aria-hidden="true"></i>${esc(L('open_editor', 'Open its editor'))}</button>` : ''}
              ${surface ? `<button type="button" class="fmau-btn small" data-fmau-ask-this><i class="fas fa-comment-dots" aria-hidden="true"></i>${esc(L('ask_about_this', 'Ask about this'))}</button>` : ''}
              ${standalone ? '' : `<button type="button" class="fmau-btn ghost small" data-fmau-collapse-row><i class="fas fa-chevron-up" aria-hidden="true"></i>${esc(L('collapse', 'Close'))}</button>`}
            </div>
          </section>
        </div>
        <details class="fmau-raw" data-fmau-raw><summary><i class="fas fa-chevron-right" aria-hidden="true"></i>${esc(L('raw', 'Declaration as stored'))}</summary><pre>${esc(entry.raw ? JSON.stringify(entry.raw, null, 2) : L('raw_loading', 'Loading…'))}</pre></details>
      </div>`;
    }
    const itemHtml = (entry) => `<div class="fmau-item${state.openRef === entry.ref ? ' open' : ''}" data-item="${esc(entry.ref)}">${rowHtml(entry)}<div class="fmau-x" data-fmau-x><div>${state.openRef === entry.ref ? expandHtml(fullEntry(entry.ref) || entry) : ''}</div></div></div>`;
    const rowKey = (entry) => JSON.stringify([entry.ref, entry.revision, entry.enabled, entry.active, entry.title, entry.description, wordsLine(entry), state.selected.has(entry.ref), state.openRef === entry.ref]);
    /** The typed title and description in an open entry, so drawing it again keeps them (a refresh, a toggle). */
    function typedIn(scopeEl, ref){
      const draft = scopeEl?.querySelector('[data-fmau-describe]');
      if (!draft || draft.dataset.ref !== ref) return null;
      return { title: scopeEl.querySelector('[data-fmau-title-input]')?.value, description: scopeEl.querySelector('[data-fmau-desc-input]')?.value, focus: document.activeElement?.dataset?.fmauField };
    }
    /** An item drawn again in place: its row, and its expanded view only while open (keeping what is being typed). */
    function patchItem(item, entry){
      const row = item.querySelector(':scope>.fmau-row');
      if (row && row.dataset.key !== rowKey(entry)) {
        const fresh = document.createElement('div'); fresh.innerHTML = rowHtml(entry);
        const next = fresh.firstElementChild; next.dataset.key = rowKey(entry);
        const hadFocus = row === document.activeElement;
        row.replaceWith(next);
        if (hadFocus) next.focus({ preventScroll: true });
      }
      item.classList.toggle('open', state.openRef === entry.ref);
      const slot = item.querySelector(':scope>.fmau-x>div');
      if (state.openRef !== entry.ref || !slot) return;
      const shown = fullEntry(entry.ref) || entry;
      const key = JSON.stringify([shown.revision, shown.title, shown.description, shown.enabled, !!shown.raw, !!surface]);
      if (slot.dataset.key === key && slot.firstElementChild) return;
      const typed = typedIn(slot, entry.ref);
      slot.innerHTML = expandHtml(shown, typed); slot.dataset.key = key;
      if (typed?.focus) slot.querySelector(`[data-fmau-field="${typed.focus}"]`)?.focus({ preventScroll: true });
    }

    // ---- The list ----
    const foldHtml = (key, inner, cls) => `<button type="button" class="fmau-fold ${cls}" data-fmau-fold="${esc(key)}" aria-expanded="${!state.folded.has(key)}"><i class="fas fa-chevron-down fmau-chev" aria-hidden="true"></i>${inner}</button>`;
    function renderList(){
      if (!list || !state.loaded || state.destroyed) return;
      app.classList.toggle('searching', !!text(state.filters.text));
      if (state.error) { list.innerHTML = `<div class="fmau-empty"><b>${esc(L('load_failed', 'Automations could not be loaded'))}</b>${esc(state.error)}<div style="margin-top:12px"><button type="button" class="fmau-btn" data-fmau-retry>${esc(L('retry', 'Try again'))}</button></div></div>`; return; }
      const all = scoped();
      const visible = all.filter((entry) => state.filters.inactive || !inactive(entry));
      const setCount = (selector, n) => { const el = $(selector); if (el) el.textContent = String(n); };
      setCount('[data-fmau-missing-count]', visible.filter(missingDescription).length);
      const inactiveCount = all.filter(inactive).length;
      setCount('[data-fmau-inactive-count]', inactiveCount);
      const inactiveButton = $('[data-fmau-inactive]'); if (inactiveButton) inactiveButton.hidden = !inactiveCount;
      const chosen = ['where', 'topic', 'origin', 'state'].filter((key) => state.filters[key]).length;
      const filtersCount = $('[data-fmau-filters-count]'); if (filtersCount) { filtersCount.hidden = !chosen; filtersCount.textContent = String(chosen); }
      $('[data-fmau-filters]')?.setAttribute('aria-pressed', String(!!chosen));
      const shown = filterEntries(all, state.filters);
      const groups = groupEntries(shown);
      const signature = JSON.stringify(groups.map((group) => [group.id, group.stages.map((stage) => [stage.id, stage.entries.map((entry) => entry.ref)])]));
      // Same rows in the same places: only items that changed are drawn again (a refresh never redraws the list).
      if (signature === state.signature && list.querySelector('.fmau-item, .fmau-empty')) {
        for (const entry of shown) { const item = list.querySelector(`.fmau-item[data-item="${CSS.escape(entry.ref)}"]`); if (item) patchItem(item, entry); }
        return;
      }
      state.signature = signature;
      if (!all.length) { list.innerHTML = `<div class="fmau-empty"><b>${esc(L('none_yet', 'No automations yet'))}</b>${esc(L('none_yet_hint', 'Ask the assistant to set one up, or make one with New automation.'))}</div>`; return; }
      if (!shown.length) { list.innerHTML = `<div class="fmau-empty"><b>${esc(L('none_match', 'Nothing matches these filters'))}</b><button type="button" class="fmau-btn small" data-fmau-clear>${esc(L('clear_filters', 'Clear filters'))}</button></div>`; return; }
      const scrollTop = list.scrollTop;
      list.innerHTML = groups.map((group) => {
        const key = `g:${group.id}`, pipeline = group.kind === 'pipeline';
        return `<section class="fmau-group${state.folded.has(key) ? ' folded' : ''}" data-group="${esc(group.id)}" data-kind="${esc(group.kind)}">
          ${foldHtml(key, `<i class="fas ${GROUP_ICONS[group.kind] || 'fa-bolt'} fmau-gi" aria-hidden="true"></i><span>${esc(groupLabel(group))}</span><span class="fmau-n">${esc(group.count === 1 ? L('count_one', '1 automation') : L('count', '{n} automations', { n: group.count }))}</span>`, 'fmau-group-head')}
          <div class="fmau-fold-body"><div>
            ${group.stages.map((stage) => {
              if (!pipeline) return stage.entries.map(itemHtml).join('');
              const stageKey = `s:${group.id}|${stage.id}`;
              return `<div class="fmau-stage-wrap${state.folded.has(stageKey) ? ' folded' : ''}" data-stage-wrap="${esc(stage.id)}">${foldHtml(stageKey, `<span>${esc(stageLabel(stage))}</span><span class="fmau-n">${esc(String(stage.entries.length))}</span>`, 'fmau-stage')}<div class="fmau-fold-body fmau-stage-body"><div>${stage.entries.map(itemHtml).join('')}</div></div></div>`;
            }).join('')}
          </div></div>
        </section>`;
      }).join('');
      list.querySelectorAll('.fmau-stage').forEach((head) => { head.dataset.stage = head.closest('[data-stage-wrap]').dataset.stageWrap; });
      list.querySelectorAll('.fmau-row').forEach((row) => { row.dataset.key = rowKey(entryByRef(row.dataset.ref) || {}); });
      list.scrollTop = scrollTop;
    }
    function setFolded(key, folded){
      if (folded) state.folded.add(key); else state.folded.delete(key);
      try { localStorage.setItem(foldKey, JSON.stringify([...state.folded].slice(-200))); } catch (_) {}
      const button = list?.querySelector(`[data-fmau-fold="${CSS.escape(key)}"]`);
      button?.setAttribute('aria-expanded', String(!folded));
      button?.parentElement?.classList.toggle('folded', folded);
    }
    /** Unfolds whatever holds a ref (its group, its stage) so it can be shown. */
    function unfoldFor(ref){
      const entry = entryByRef(ref); if (!entry) return;
      const groupId = groupIdOf(entry), stageId = text(obj(entry.group).stage_id);
      for (const key of [`g:${groupId}`, `s:${groupId}|${stageId}`]) if (state.folded.has(key)) setFolded(key, false);
    }
    function scrollToFocus(){
      if (!list || !focus.template_id) return;
      const groupKey = `g:pipeline:${focus.template_id}`;
      if (state.folded.has(groupKey)) setFolded(groupKey, false);
      if (focus.stage_id && state.folded.has(`s:pipeline:${focus.template_id}|${focus.stage_id}`)) setFolded(`s:pipeline:${focus.template_id}|${focus.stage_id}`, false);
      const group = list.querySelector(`[data-group="pipeline:${CSS.escape(focus.template_id)}"]`);
      if (!group) return;
      group.classList.add('focus');
      const stage = focus.stage_id ? group.querySelector(`.fmau-stage[data-stage="${CSS.escape(focus.stage_id)}"]`) : null;
      stage?.classList.add('focus');
      (stage || group).scrollIntoView({ block: 'start' });
    }
    /**
     * Scrolls the list's own scroller so an opened item is wholly in view, roughly centred. When it is
     * taller than the list, its head stays at the top. It measures the height the item opens to (its
     * content), not the height it has reached, so it does not depend on how far the animation has got.
     * A `follow`-up (the full entry arrived, the opening ended) re-centres only while the person has not
     * scrolled the list since it opened.
     */
    let revealing = { ref: '', scrolled: false };
    const userScrolled = () => { revealing.scrolled = true; };
    for (const type of ['wheel', 'touchmove', 'keydown']) list?.addEventListener(type, userScrolled, { passive: true });
    function reveal(ref, { follow = false } = {}){
      const item = list?.querySelector(`.fmau-item[data-item="${CSS.escape(ref)}"]`);
      if (!item || state.openRef !== ref || !list.clientHeight) return;
      if (!follow) revealing = { ref, scrolled: false };
      else if (revealing.ref !== ref || revealing.scrolled) return;
      const slot = item.querySelector(':scope>.fmau-x>div');
      const grow = slot ? Math.max(0, slot.scrollHeight - slot.clientHeight) : 0;
      const listBox = list.getBoundingClientRect(), box = item.getBoundingClientRect();
      const room = list.clientHeight, pad = 8, height = box.height + grow;
      const top = box.top - listBox.top + list.scrollTop;
      const target = height + pad * 2 <= room ? top - (room - height) / 2 : top - pad;
      const max = list.scrollHeight + grow - room;
      const to = Math.max(0, Math.min(max, Math.round(target)));
      if (follow && Math.abs(to - list.scrollTop) < 4) return;
      list.scrollTo({ top: to, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
    /**
     * Reveals an item as it opens, then again once its opening has ended: until then the list may not
     * yet be long enough to scroll as far as it needs.
     */
    function revealWhenOpen(ref, options = {}){
      requestAnimationFrame(() => reveal(ref, options));
      const x = list?.querySelector(`.fmau-item[data-item="${CSS.escape(ref)}"]>.fmau-x`);
      if (!x || reducedMotion()) return;
      let done = false;
      const finish = () => { if (done) return; done = true; x.removeEventListener('transitionend', onEnd); reveal(ref, { follow: true }); };
      const onEnd = (event) => { if (event.target === x) finish(); };
      x.addEventListener('transitionend', onEnd);
      setTimeout(finish, 1200);
    }

    list?.addEventListener('click', (event) => {
      if (event.target.closest('[data-fmau-retry]')) { void load(); return; }
      if (event.target.closest('[data-fmau-clear]')) { clearFilters(); return; }
      const fold = event.target.closest('[data-fmau-fold]');
      if (fold) { setFolded(fold.dataset.fmauFold, !state.folded.has(fold.dataset.fmauFold)); return; }
      const expanded = event.target.closest('[data-fmau-expanded]');
      if (expanded) { onExpandedClick(event, expanded.dataset.fmauExpanded); return; }
      const row = event.target.closest('.fmau-row'); if (!row) return;
      if (event.target.closest('.fmau-switch, .fmau-check')) return;
      if (options.only === 'list') { options.onOpen?.(row.dataset.ref); return; }
      void toggleEntry(row.dataset.ref);
    });
    list?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.openRef && event.target.closest?.(`[data-item="${CSS.escape(state.openRef)}"]`)) { event.preventDefault(); closeEntry({ focusRow: true }); return; }
      const row = event.target.closest?.('.fmau-row');
      if (!row || event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (options.only === 'list') options.onOpen?.(row.dataset.ref); else void toggleEntry(row.dataset.ref); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const rows = [...list.querySelectorAll('.fmau-row')].filter((one) => one.offsetParent), i = rows.indexOf(row);
        rows[Math.max(0, Math.min(rows.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
      }
    });
    list?.addEventListener('change', (event) => {
      const row = event.target.closest('.fmau-row'); if (!row) return;
      if (event.target.matches('[data-fmau-select]')) { toggleSelected(row.dataset.ref, event.target.checked); return; }
      if (event.target.matches('[data-fmau-toggle]')) void setEnabled(row.dataset.ref, event.target.checked);
    });
    function clearFilters(){
      state.filters = { where: '', topic: '', origin: '', state: '', text: '', missing: false, inactive: false };
      app.querySelectorAll('[data-fmau-filter]').forEach((select) => { select.value = ''; });
      Object.values(filterLists).forEach((handle) => handle?.sync?.());
      const input = $('[data-fmau-text]'); if (input) input.value = '';
      $('[data-fmau-missing]')?.setAttribute('aria-pressed', 'false');
      $('[data-fmau-inactive]')?.setAttribute('aria-pressed', 'false');
      renderList();
    }

    // ---- Opening one in place ----
    async function toggleEntry(ref){ if (state.openRef === ref) closeEntry({ focusRow: true }); else await openEntry(ref); }
    async function openEntry(ref, { quiet = false } = {}){
      ref = text(ref); if (!ref) return;
      closeEditor();
      if (state.openRef && state.openRef !== ref) closeEntry();
      state.openRef = ref; state.detailError = '';
      if (standalone) { renderCard(); }
      else {
        unfoldFor(ref);
        let item = list?.querySelector(`.fmau-item[data-item="${CSS.escape(ref)}"]`);
        if (!item && entryByRef(ref)) { clearFilters(); item = list?.querySelector(`.fmau-item[data-item="${CSS.escape(ref)}"]`); }
        if (item) {
          const entry = entryByRef(ref);
          patchItem(item, entry);
          item.querySelector(':scope>.fmau-row')?.setAttribute('aria-expanded', 'true');
          revealWhenOpen(ref);
        }
      }
      try {
        const result = await api.entry(ref);
        if (state.openRef !== ref || state.destroyed) return;
        state.details.set(ref, obj(result?.entry));
      } catch (error) {
        if (state.openRef !== ref) return;
        if (!entryByRef(ref)) state.detailError = error?.status === 404 ? L('not_found', 'There is no automation {ref}.', { ref }) : (error?.message || L('detail_failed', 'It could not be loaded.'));
      }
      if (standalone) renderCard();
      else {
        const item = list?.querySelector(`.fmau-item[data-item="${CSS.escape(ref)}"]`); const entry = entryByRef(ref);
        // The full entry can change its height; centre it again unless the person has scrolled.
        if (item && entry) { patchItem(item, entry); revealWhenOpen(ref, { follow: true }); }
      }
      if (!quiet && !standalone) list?.querySelector(`[data-fmau-expanded="${CSS.escape(ref)}"] [data-fmau-title-input]`)?.focus({ preventScroll: true });
      options.onOpen?.(ref);
    }
    function closeEntry({ focusRow = false } = {}){
      const ref = state.openRef; if (!ref) return;
      state.openRef = '';
      const item = list?.querySelector(`.fmau-item[data-item="${CSS.escape(ref)}"]`);
      if (!item) return;
      item.classList.remove('open');
      const row = item.querySelector(':scope>.fmau-row');
      row?.setAttribute('aria-expanded', 'false');
      if (row) row.dataset.key = rowKey(entryByRef(ref) || {});
      // The expanded view stays drawn while it closes, then goes.
      const slot = item.querySelector(':scope>.fmau-x>div');
      setTimeout(() => { if (state.openRef !== ref && slot) { slot.innerHTML = ''; slot.dataset.key = ''; } }, reducedMotion() ? 0 : 300);
      if (focusRow) row?.focus({ preventScroll: true });
    }
    function onExpandedClick(event, ref){
      const b = event.target.closest('button'); if (!b) return;
      const entry = fullEntry(ref); if (!entry) return;
      if (b.dataset.fmauCollapseRow !== undefined) return closeEntry({ focusRow: true });
      if (b.dataset.fmauSave !== undefined) return void saveDescription(entry, b.closest('[data-fmau-expanded]'));
      if (b.dataset.fmauWrite !== undefined) { state.selected.add(entry.ref); renderList(); renderChips(); return void askAssistant(L('ask_write_msg', 'Write a short title and a plain-English description for {ref}, then save them.', { ref: entry.ref })); }
      if (b.dataset.fmauAskThis !== undefined) { state.selected.add(entry.ref); renderList(); renderChips(); return void askAssistant(L('ask_this_msg', 'What does {ref} do, exactly? When does it run and what would happen if I turned it off?', { ref: entry.ref })); }
      if (b.dataset.fmauEdit !== undefined) return void editEntry(entry);
    }

    // ---- One entry alone (the widget automations.detail) ----
    function renderCard(){
      if (!card) return;
      const entry = fullEntry(state.openRef);
      if (!entry) { card.innerHTML = `<div class="fmau-empty">${esc(state.detailError || (state.openRef ? L('loading_one', 'Loading…') : L('pick_one', 'No automation chosen.')))}</div>`; return; }
      const typed = typedIn(card, entry.ref), title = titleOf(entry);
      card.innerHTML = `<div class="fmau-card-head"><span class="fmau-ref">${esc(entry.ref)}</span><h3 class="${title ? '' : 'none'}">${esc(title || L('no_title', 'No title'))}</h3>${stateHtml(entry, 'data-fmau-detail-toggle')}</div>${expandHtml(entry, typed)}`;
      card.querySelector('[data-fmau-words]')?.closest('.fmau-x-pad')?.setAttribute('data-fmau-card', '');
      if (typed?.focus) card.querySelector(`[data-fmau-field="${typed.focus}"]`)?.focus({ preventScroll: true });
    }
    card?.addEventListener('click', (event) => { const expanded = event.target.closest('[data-fmau-expanded]'); if (expanded) onExpandedClick(event, expanded.dataset.fmauExpanded); });
    card?.addEventListener('change', (event) => { if (event.target.matches('[data-fmau-detail-toggle]') && state.openRef) void setEnabled(state.openRef, event.target.checked); });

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
        filters: Object.fromEntries(Object.entries(state.filters).filter(([, value]) => value).map(([key, value]) => [key, String(value)]))
      };
    }
    async function askAssistant(message, { send = true } = {}){
      if (!surface) return;
      setChatOpen(true);
      workspace?.showChat(true);
      await Promise.resolve(surface.ready).catch(() => null);
      if (send && surface.sendWithFiles) return surface.sendWithFiles(message, []);
      surface.setDraft?.(message);
    }

    // ---- On and off, title and description ----
    async function setEnabled(ref, on){
      const entry = entryByRef(ref) || (standalone ? fullEntry(ref) : null);
      if (!entry || !switchable(entry)) { renderList(); renderCard(); return; }
      const before = entry.enabled;
      entry.enabled = on; renderList(); renderCard();
      try { applySaved(await api.patch(ref, { enabled: on, revision: entry.revision })); toast(on ? L('turned_on', '{ref} is on.', { ref }) : L('turned_off', '{ref} is off.', { ref }), true); }
      catch (error) { entry.enabled = before; await failed(error); }
    }
    function applySaved(result){
      const saved = obj(result?.entry);
      if (!saved.ref) return;
      const i = state.entries.findIndex((entry) => entry.ref === saved.ref);
      if (i >= 0) state.entries[i] = { ...state.entries[i], ...saved };
      if (state.details.has(saved.ref)) state.details.set(saved.ref, { ...state.details.get(saved.ref), ...saved });
      renderList(); renderCard(); renderChips();
    }
    async function failed(error){
      const conflict = error?.status === 409;
      const unsupported = error?.code === 'automation_switch_unsupported' || error?.data?.error === 'automation_switch_unsupported' || /automation_switch_unsupported/.test(text(error?.message));
      toast(conflict ? L('conflict', 'Someone else changed this. It was reloaded; make the change again.') : (unsupported ? L('no_switch', 'This one has no switch here: change it where it lives.') : error?.message || L('save_failed', 'That could not be saved.')), false);
      if (conflict) { await load(); if (state.openRef) await openEntry(state.openRef, { quiet: true }); }
      else { renderList(); renderCard(); }
    }
    async function saveDescription(entry, scopeEl){
      if (state.saving || !scopeEl) return;
      const title = text(scopeEl.querySelector('[data-fmau-title-input]')?.value), description = text(scopeEl.querySelector('[data-fmau-desc-input]')?.value);
      const status = scopeEl.querySelector('[data-fmau-status]');
      state.saving = true; if (status) { status.className = 'fmau-status'; status.textContent = L('saving', 'Saving…'); }
      try {
        const result = await api.patch(entry.ref, { title, description, revision: entry.revision });
        const draft = scopeEl.querySelector('[data-fmau-describe]'); if (draft) draft.dataset.ref = '';
        applySaved(result?.entry ? result : { entry: { ...entry, title, description, missing: [!title && 'title', !description && 'description'].filter(Boolean), revision: Number(entry.revision || 0) + 1 } });
        const after = (standalone ? card : list)?.querySelector(`[data-fmau-expanded="${CSS.escape(entry.ref)}"] [data-fmau-status]`); if (after) { after.className = 'fmau-status ok'; after.textContent = L('saved', 'Saved.'); }
      } catch (error) { if (status) { status.className = 'fmau-status bad'; status.textContent = error?.status === 409 ? L('conflict_short', 'Changed elsewhere; reloaded.') : (error?.message || L('save_failed', 'That could not be saved.')); } await failed(error); }
      finally { state.saving = false; }
    }

    // ---- Editors: the CRM's for its kinds, in place of the list; everything else where it lives, or the assistant ----
    function closeEditor(){
      if (!state.editor) return;
      state.editor = null;
      if (pane) { pane.hidden = true; pane.innerHTML = ''; }
      if (list) list.hidden = false;
    }
    async function openCrmEditor(editor){
      if (!pane) return;
      state.editor = editor;
      list.hidden = true; pane.hidden = false;
      pane.innerHTML = `<div class="fmau-pane-head"><button type="button" class="fmau-btn ghost small" data-fmau-editor-back><i class="fas fa-arrow-left" aria-hidden="true"></i><span>${esc(L('back', 'All automations'))}</span></button></div><div class="fmau-pane-body" data-fmau-editor-host><div class="fmau-empty">${esc(L('loading_one', 'Loading…'))}</div></div>`;
      pane.querySelector('[data-fmau-editor-back]').addEventListener('click', () => closeEditor());
      try {
        const [crm] = await Promise.all([crmEditorLibrary(), conditionsLibrary().catch(() => null)]);
        if (state.editor !== editor) return;
        const slot = pane.querySelector('[data-fmau-editor-host]');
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
          conditionEditor: root.FirstMateSettingsKit?.conditions ? (anchor, { fields, filter, title, onApply }) => root.FirstMateSettingsKit.conditions.open(anchor, { fields, value: filter, title, onApply }) : null,
          onClose: ({ saved } = {}) => { if (state.editor !== editor) return; closeEditor(); if (saved) void load().then(() => { if (editor.ref) void openEntry(editor.ref, { quiet: true }); }); }
        });
      } catch (error) {
        const target = pane.querySelector('[data-fmau-editor-host]');
        if (target) target.innerHTML = `<div class="fmau-empty">${esc(error?.message || '')}</div>`;
      }
    }
    /** A contact automation, in place of the list too (apps/crm/settings-contacts.js, a page of the settings kit). It saves itself. */
    async function openContactEditor(ref, ruleId){
      if (!pane) return;
      const editor = state.editor = { ref, where: 'contact' };
      let saved = false, page = null;
      const back = () => { if (state.editor !== editor) return; const wait = page?.flush(); closeEditor(); void Promise.resolve(wait).then(() => { page?.destroy(); return saved ? load() : null; }).then(() => { if (saved && ref) void openEntry(ref, { quiet: true }); }); };
      list.hidden = true; pane.hidden = false;
      pane.innerHTML = `<div class="fmau-pane-head"><button type="button" class="fmau-btn ghost small" data-fmau-editor-back><i class="fas fa-arrow-left" aria-hidden="true"></i><span>${esc(L('back', 'All automations'))}</span></button></div><div class="fmau-pane-body" data-fmau-editor-host></div>`;
      pane.querySelector('[data-fmau-editor-back]').addEventListener('click', back);
      const slot = pane.querySelector('[data-fmau-editor-host]');
      try {
        const settings = await viewsSettings();
        if (state.editor === editor) page = settings.mount(slot, { orgId, branchId, only: 'contact_automation', section: 'contact_automation', page: ruleId || 'new', onSaved: () => { saved = true; }, onClosed: () => { saved = true; ref = ''; back(); } });
      } catch (error) { slot.innerHTML = `<div class="fmau-empty">${esc(error?.message || '')}</div>`; }
    }
    function editEntry(entry){
      const edit = obj(entry.edit);
      if (edit.where === 'contact_automations' && pane) return openContactEditor(entry.ref, text(edit.rule_id).replace(/^contact_rule_/, ''));
      if (edit.where === 'crm_automation' && pane) return openCrmEditor({ ref: entry.ref, where: edit.rule_id ? 'new_leads' : 'stage', template_id: edit.template_id, stage_id: obj(entry.group).stage_id || '', automation_id: edit.crm_automation_id || edit.automation_id, rule_id: edit.rule_id });
      if (typeof options.openEditor === 'function' && options.openEditor(entry) !== false) return;
      if (defaultOpenEditor(entry)) return;
      if (surface) void askAssistant(L('ask_change_msg', 'I want to change {ref}. What can I change, and how?', { ref: entry.ref }), { send: false });
    }
    function newAutomation(anchor){
      const crm = options.crm !== false;
      const items = [
        ...(crm ? [
          { id: 'stage', icon: 'fa-diagram-next', label: L('new_stage', 'In a {stage}', { stage: term('work.stage', 'stage').toLowerCase() }), hint: L('new_stage_hint', 'Text, email, call or a to-do when a {lead} enters a {stage}, or a follow-up over days.', { lead: term('crm.lead', 'lead').toLowerCase(), stage: term('work.stage', 'stage').toLowerCase() }) },
          { id: 'new_leads', icon: 'fa-inbox', label: L('new_lead_arrives', 'When a new {lead} arrives', { lead: term('crm.lead', 'lead').toLowerCase() }), hint: L('new_lead_arrives_hint', 'Before any {pipeline}: greet them, tell someone.', { pipeline: term('crm.pipeline', 'pipeline').toLowerCase() }) },
          { id: 'contact', icon: 'fa-address-book', label: L('new_contact', 'For a contact'), hint: L('new_contact_hint', 'When one is added, changed or tagged, or on a date such as a birthday.') }
        ] : []),
        ...(surface ? [{ id: 'assistant', icon: 'fa-wand-magic-sparkles', label: L('new_other', 'Something else'), hint: L('new_other_hint', 'Tell the assistant what should happen and when.') }] : [])
      ];
      if (items.length === 1 && items[0].id === 'assistant') return void askAssistant(L('new_draft', 'I want a new automation: '), { send: false });
      popMenu(anchor, items, (item) => {
        if (item.id === 'assistant') return void askAssistant(L('new_draft', 'I want a new automation: '), { send: false });
        closeEntry();
        if (item.id === 'contact') return void openContactEditor('', 'new');
        void openCrmEditor({ where: item.id, template_id: focus.template_id || arr(scope.template_ids)[0] || '', stage_id: focus.stage_id || '' });
      });
    }
    $('[data-fmau-new]')?.addEventListener('click', (event) => newAutomation(event.currentTarget));

    // ---- The conversation: the page's assistant while the app is open ----
    const chatOpen = () => !!workspace && workspace.element.dataset.chat !== 'hidden';
    function setChatOpen(open, { remember = false } = {}){
      if (!workspace) return;
      workspace.setChatHidden(!open);
      const button = $('[data-fmau-chat-toggle]');
      if (button) {
        button.setAttribute('aria-pressed', String(open));
        const words = open ? L('hide_conversation', 'Hide conversation') : L('show_conversation', 'Show conversation');
        button.title = words; const span = button.querySelector('.fmau-chat-label'); if (span) span.textContent = words;
      }
      if (remember) { try { localStorage.setItem('fmau:chat', open ? 'open' : 'closed'); } catch (_) {} }
      root.PlatformAssistant?.dock?.syncButton?.();
    }
    $('[data-fmau-chat-toggle]')?.addEventListener('click', () => setChatOpen(!chatOpen(), { remember: true }));
    $('[data-fmau-chat-show]')?.addEventListener('click', () => { setChatOpen(true); workspace.showChat(true); });
    function mountAssistant(){
      if (!workspace) return;
      let closed = false; try { closed = localStorage.getItem('fmau:chat') === 'closed'; } catch (_) {}
      setChatOpen(!closed);
      // The top bar's assistant button is this conversation while the app is open (as in Stats and the price book).
      try { releaseDock = root.PlatformAssistant.dock?.host?.(app, { isOpen: chatOpen, toggle: () => setChatOpen(!chatOpen(), { remember: true }), setSide: () => {}, tray: true }) || null; } catch (_) { releaseDock = null; }
      // A back button above the conversation on a phone.
      const back = document.createElement('button');
      back.type = 'button'; back.className = 'fmau-btn small fmau-pane-switch'; back.dataset.fmauChatBack = '';
      back.innerHTML = `<i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('back_to_list', 'Automations'))}`;
      back.style.margin = '0 0 6px'; back.style.alignSelf = 'flex-start';
      back.addEventListener('click', () => workspace.showChat(false));
      workspace.chat.parentElement.insertBefore(back, workspace.chat);
      try {
        surface = workspace.mount({
          orgId, conversations: false, intro: true,
          welcome: L('welcome_short', 'Ask about any automation.'),
          suggestions: [L('ask_missing_msg', 'Which automations have no description? Suggest one for each.'), L('ask_new_lead_msg', 'Walk me through everything that happens automatically when a new lead arrives.'), L('ask_messages_msg', 'Which automations text or email customers?')],
          getContext: context,
          loadContext: async () => {
            try {
              const { thread } = await api.conversation({ branch_id: branchId, ...(scope.template_id ? { template_id: scope.template_id } : {}) });
              if (thread?.id) return { main_thread: thread, threads: [thread], agents: [], dashboard: [] };
            } catch (error) { if (error?.status !== 404) throw error; }
            // Without the inventory's conversation route, the person's own conversation holds it.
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
      syncWhere();
      renderList(); renderCard(); renderChips();
    }

    mountAssistant();
    const ready = load().then(() => {
      scrollToFocus();
      if (focus.ref) return openEntry(focus.ref, { quiet: true });
    });
    const handle = {
      ready,
      element: app,
      reload: () => load({ background: true }),
      open: (ref) => openEntry(text(ref)),
      close: () => closeEntry(),
      focus(target = {}){ Object.assign(focus, obj(target)); app.querySelectorAll('.focus').forEach((one) => one.classList.remove('focus')); scrollToFocus(); if (target.ref) void openEntry(text(target.ref)); },
      select(refs = []){ state.selected = new Set(arr(refs).map(text).filter(Boolean)); renderList(); renderChips(); notifySelection(); },
      selection: () => [...state.selected],
      context,
      setSize(){},
      destroy(){ state.destroyed = true; try { releaseDock?.(); } catch (_) {} try { workspace?.destroy?.(); } catch (_) {} document.querySelectorAll('.fmau-menu').forEach((menu) => menu.remove()); host.replaceChildren(); host.classList.remove('fmau-host'); root.PlatformAssistant?.dock?.syncButton?.(); }
    };
    return handle;
  }

  const mountInventory = (el, options = {}) => mount(el, { compact: true, selectable: true, ...options, chat: false, only: 'list' });
  const mountDetail = (el, options = {}) => mount(el, { ...options, chat: false, only: 'detail', focus: { ref: options.ref } });

  root.FirstMateAutomations = { mount, mountInventory, mountDetail, model };
})(window);

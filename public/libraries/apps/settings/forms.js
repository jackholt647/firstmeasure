/* Forms and Workflows: the one library of an organization's flows (docs/architecture/flows.md), and the form builder.
 *
 * The same component is mounted in Templates' Forms section (documents/studio.js, GP-728: `look: 'templates'`, the
 * library as Templates' tiles, New in Templates' header, the builder in Templates' workspace through `ctx.workspace`)
 * and in CRM settings' Forms and Workflows tab (crm/app.js); each place keeps its own gate, and the server checks every read and write
 * (website forms need manage_company_settings, call scripts and workflows the flows API's can_edit). The list holds
 * website forms (embeddable: a website or a link) and call scripts and staff workflows (staff only), each with its
 * kind; website forms open the builder below, the others the flow editor (libraries/flows), loaded when first opened.
 *
 * A form is steps of blocks. The library is one title and a grid of starting points ("Create your own" first); a pick
 * creates the form and opens its builder. The builder (GP-584, docs/architecture/forms.md "The form builder") fills the
 * Settings app full screen (FirstMateSettingsFullScreen, below: a back button, rounded corners, a grey margin, the
 * settings navigation hidden) and is the agentic flow `form_build` about the form (libraries/flows/agentic.js): the
 * conversation on the left and the form's own widgets beside it, drawn here as the flow's host widgets: the preview
 * (the real public embed running the unsaved draft, one instance moved into whichever widget shows), and Build, Style,
 * Pricing and Settings each beside the preview, and the submissions. The agent edits the saved draft with the shared
 * assistant's forms_* tools, so the builder saves first and reads the form again after every reply. Without the agent
 * (the assistant off, or the flow unavailable) the same widgets are tabs. The editor autosaves the draft through
 * FormsAPI; publishing snapshots it as a document module version; see v1/forms/README.md.
 */
(function(root){
  'use strict';

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const clean = (value) => String(value ?? '').trim();
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const controllers = new WeakMap();
  const QUESTION_KINDS = new Set(['text', 'paragraph', 'number', 'select', 'multi_select', 'boolean', 'date']);
  const STATUS = { live: ['Live', 'ok'], draft: ['Draft', 'muted'], paused: ['Paused', 'warn'] };
  const OPS = [['eq', 'is'], ['neq', 'is not'], ['in', 'is any of'], ['answered', 'is answered / yes'], ['empty', 'is empty / no'], ['gt', 'is more than'], ['gte', 'is at least'], ['lt', 'is less than'], ['lte', 'is at most']];
  const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte'];
  /** Copy in the library list goes through the language catalog (settings namespace); new wording needs a new key. */
  const T = (key, english, values) => {
    const text = root.PlatformLanguage?.text?.('settings', key, english, values) ?? english;
    return values && text === english ? english.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : text;
  };

  function injectCss(){
    if (document.getElementById('fmFormsSettingsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmFormsSettingsCss';
    style.textContent = `
      .fms-root{height:100%;min-height:0;display:flex;flex-direction:column;color:#17212b}.fms-root *{box-sizing:border-box}
      .fms-scroll{flex:1;min-height:0;overflow-y:auto;padding:2px 2px 24px}
      .fms-loading{display:grid;place-items:center;min-height:320px;color:#667085;font-size:12.5px;font-weight:800}
      .fms-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:16px}
      .fms-head h3{margin:0;font-size:20px;letter-spacing:-.01em}.fms-head p{margin:5px 0 0;color:#667085;font-size:12.5px;line-height:1.5;max-width:620px}
      .fms-btn{appearance:none;border:1px solid #d0d5dd;background:#fff;color:#344054;border-radius:10px;height:36px;padding:0 13px;font:850 12px/1 inherit;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;white-space:nowrap}
      .fms-btn:hover{background:#f9fafb}.fms-btn.primary{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--primary-readable,var(--primary,#d93025));color:#fff}.fms-btn.primary:hover{filter:brightness(.95)}
      .fms-btn[hidden]{display:none}.fms-btn.danger{color:#b42318;border-color:#fecdca}.fms-btn.small{height:30px;padding:0 10px;font-size:11.5px}.fms-btn[disabled]{opacity:.55;cursor:not-allowed}
      .fms-icon-btn{appearance:none;border:0;background:transparent;color:#667085;width:28px;height:28px;border-radius:8px;display:inline-grid;place-items:center;cursor:pointer;font-size:12px}.fms-icon-btn:hover{background:#f2f4f7;color:#101828}.fms-icon-btn[disabled]{opacity:.35;cursor:default}
      .fms-list{display:grid;gap:10px}
      .fms-row{display:grid;grid-template-columns:44px minmax(0,1fr) auto auto;gap:14px;align-items:center;padding:14px 16px;border:1px solid #e4e7ec;border-radius:14px;background:#fff;cursor:pointer;text-align:left;width:100%;font:inherit;color:inherit}
      .fms-row:hover{border-color:#c7cdd6;box-shadow:0 2px 10px rgba(16,24,40,.06)}
      .fms-row-icon{width:44px;height:44px;border-radius:12px;display:grid;place-items:center;background:#f2f4f7;color:#475467;font-size:17px}
      .fms-row b{display:block;font-size:14px}.fms-row small{display:block;margin-top:3px;color:#667085;font-size:12px}
      .fms-row-stat{text-align:right;font-size:12px;color:#667085;white-space:nowrap}.fms-row-stat strong{display:block;font-size:15px;color:#101828}
      .fms-row-actions{display:flex;gap:2px}
      .fms-row.archived{opacity:.6}.fms-row .fms-row-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
      .fms-row-icon.tone{background:var(--tone,#2563eb);color:#fff}
      .fms-head-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.fms-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:750;color:#475467;cursor:pointer}
      .fms-start-tabs{display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap}
      @media(max-width:640px){.fms-row{grid-template-columns:40px minmax(0,1fr);row-gap:8px}.fms-row>:nth-child(n+3){grid-column:2}.fms-row-stat{text-align:left}}
      .fms-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;font-size:11px;font-weight:850;white-space:nowrap}
      .fms-pill.ok{background:#ecfdf3;color:#067647}.fms-pill.muted{background:#f2f4f7;color:#475467}.fms-pill.warn{background:#fffaeb;color:#b54708}.fms-pill.info{background:#eff8ff;color:#175cd3}
      .fms-empty{border:1px dashed #d0d5dd;border-radius:16px;padding:28px;text-align:center;background:#fcfcfd}.fms-empty h4{margin:0 0 6px;font-size:16px}.fms-empty p{margin:0 0 18px;color:#667085;font-size:13px}
      .fms-templates{display:grid;grid-template-columns:repeat(auto-fill,minmax(164px,1fr));gap:10px;text-align:left}
      .fms-template{--tone:#475467;appearance:none;border:1px solid color-mix(in srgb,var(--tone) 22%,var(--fm-border,#e4e7ec));border-radius:14px;background:color-mix(in srgb,var(--tone) 7%,var(--fm-surface,#fff));padding:12px;text-align:left;cursor:pointer;font:inherit;color:inherit;display:flex;flex-direction:column;gap:9px;min-height:112px}
      .fms-template:hover{border-color:var(--tone);box-shadow:0 4px 14px rgba(16,24,40,.08)}
      .fms-template i.ico{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:var(--tone);color:#fff;font-size:15px;flex:none}
      .fms-template b{font-size:13.5px;line-height:1.25;color:var(--fm-text,#101828)}
      .fms-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:auto}
      .fms-tag{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;background:color-mix(in srgb,var(--tone) 14%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--tone) 80%,#101828);font-size:10.5px;font-weight:800;white-space:nowrap}.fms-tag i{font-size:9px}
      .fms-template.own{--tone:var(--primary-readable,var(--primary,#d93025));background:var(--fm-surface,#fff);border:1px dashed var(--fm-border-strong,#d0d5dd)}
      .fms-template.own i.ico{background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025))}.fms-template.own .fms-tag{background:var(--fm-hover,rgba(16,24,40,.05));color:var(--fm-text-2,#344054)}
      .fms-start{margin-top:22px}.fms-start h4{margin:0 0 10px;font-size:13px;font-weight:850;color:var(--fm-text-muted,#475467)}
      .fms-tiles-tools{display:flex;justify-content:flex-end;align-items:center;gap:10px;min-height:20px;margin:0 0 10px}
      .fms-tiles-empty{max-width:980px}.fms-tiles-empty h3{margin:4px 0 14px;font-size:17px}
      .fm-settings-fullscreen{position:relative}.fm-settings-fullscreen>:not(.fms-fs-layer){visibility:hidden}
      .fms-fs-layer{position:absolute;inset:0;z-index:30;display:flex;padding:10px;background:var(--fm-surface-muted,var(--fm-bg,#eef0f3));box-sizing:border-box;animation:fms-fs-in .2s ease both}.fms-fs-layer.is-fixed{position:fixed}
      @keyframes fms-fs-in{from{opacity:0;transform:scale(.99)}to{opacity:1;transform:none}}
      .fms-fs{flex:1;min-width:0;min-height:0;height:auto;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;box-shadow:0 10px 28px rgba(15,23,42,.06);overflow:hidden}
      .fms-fs-bar{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--fm-border,#eef0f3);flex:none;min-width:0}
      .fms-fs-bar .fms-name{flex:0 1 300px;min-width:120px;height:34px;font-size:15px}
      .fms-wtabs{display:flex;gap:2px;margin-left:auto;overflow-x:auto;scrollbar-width:none;min-width:0}.fms-wtabs::-webkit-scrollbar{display:none}
      .fms-wtab{appearance:none;border:0;background:transparent;height:32px;padding:0 11px;border-radius:9px;font:800 12px/1 inherit;color:var(--fm-text-muted,#667085);display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap}
      .fms-wtab:hover{background:var(--fm-surface-muted,#f2f4f7);color:var(--fm-text,#101828)}.fms-wtab.active{background:var(--fm-text,#101828);color:var(--fm-surface,#fff)}
      .fms-fs-work{flex:1;min-height:0;min-width:0;position:relative;display:flex}.fms-fs-work>*{flex:1;min-width:0}
      .fms-w{height:100%;min-height:0;display:grid;grid-template-columns:minmax(320px,420px) minmax(0,1fr);gap:14px}.fms-w.solo{grid-template-columns:minmax(0,1fr)}
      .fms-w>.fms-pane{min-height:0;overflow-y:auto}.fms-w>.fms-side{min-height:0;min-width:0;display:flex;flex-direction:column}.fms-w>.fms-side>*{flex:1;min-height:0}
      .fms-w.solo>[data-submissions]{min-height:0;overflow-y:auto}
      .fms-nochat{height:100%;padding:14px}.fms-nochat>.fms-w[hidden]{display:none}
      .fms-fs-shell,.fms-fs-agent{flex:1;min-width:0;min-height:0;display:flex}.fms-fs-shell>*,.fms-fs-agent>*{flex:1;min-width:0}
      .fms-formbar{display:flex;align-items:center;gap:10px;flex:1;min-width:0}.fms-formbar .fms-name{flex:0 1 300px;min-width:110px;height:34px;font-size:15px;color:var(--fm-text,#101828)}
      .fms-formbar .fms-save{overflow:hidden;text-overflow:ellipsis}
      .fms-fs-agent .fmaf-cardhead .fmaf-chips{flex:none}
      @media(max-width:1600px){.fms-fs-agent .fms-formbar .fms-save.ok{display:none}}
      @media(max-width:1100px){.fms-w{grid-template-columns:minmax(0,1fr)}.fms-w>.fms-side{display:none}.fms-w.solo>.fms-side{display:flex}}
      .fms-group-title{margin:18px 0 8px;font-size:11px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;color:#667085;text-align:left}
      .fms-dialog{border:0;border-radius:18px;padding:0;width:min(880px,calc(100vw - 32px));max-height:calc(100vh - 48px);box-shadow:0 30px 80px rgba(16,24,40,.3)}.fms-dialog::backdrop{background:rgba(16,24,40,.45)}
      .fms-dialog-head{display:flex;align-items:center;justify-content:space-between;padding:18px 22px;border-bottom:1px solid #eef0f3}.fms-dialog-head h3{margin:0;font-size:17px}.fms-dialog-body{padding:4px 22px 24px;overflow-y:auto;max-height:calc(100vh - 140px)}
      .fms-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
      .fms-name{flex:1;min-width:180px;height:38px;border:1px solid transparent;border-radius:10px;padding:0 10px;font:800 17px/1 inherit;color:#101828;background:transparent}.fms-name:hover{border-color:#e4e7ec}.fms-name:focus{border-color:#98a2b3;outline:none;background:#fff}
      .fms-save{font-size:11.5px;font-weight:800;color:#667085;white-space:nowrap}.fms-save.err{color:#b42318}
      .fms-pane{min-height:0;overflow-y:auto;padding:2px 4px 30px 2px}
      .fms-preview{min-height:0;display:flex;flex-direction:column;border:1px solid #e4e7ec;border-radius:16px;background:#f3f5f8;overflow:hidden}
      .fms-preview-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;background:#fff;border-bottom:1px solid #e4e7ec;font-size:11.5px;font-weight:850;color:#475467}
      .fms-seg{display:inline-flex;border:1px solid #e4e7ec;border-radius:9px;overflow:hidden}.fms-seg button{appearance:none;border:0;background:#fff;padding:6px 11px;font:850 11.5px/1 inherit;color:#667085;cursor:pointer}.fms-seg button.on{background:#101828;color:#fff}
      .fms-preview-stage{flex:1;min-height:0;overflow-y:auto;padding:20px 16px 32px}.fms-preview-stage.phone>div{max-width:390px;margin:0 auto}
      .fms-card{border:1px solid #e4e7ec;border-radius:14px;background:#fff;margin-bottom:12px}
      .fms-card-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #f0f2f5}
      .fms-card-head .n{width:24px;height:24px;border-radius:99px;background:#101828;color:#fff;font-size:11px;font-weight:900;display:grid;place-items:center;flex:0 0 auto}
      .fms-card-head input{flex:1;min-width:0;height:32px;border:1px solid transparent;border-radius:8px;padding:0 8px;font:800 13.5px/1 inherit;background:transparent}.fms-card-head input:hover{border-color:#e4e7ec}.fms-card-head input:focus{border-color:#98a2b3;outline:none}
      .fms-card-body{padding:10px 12px 12px;display:grid;gap:8px}
      .fms-block{border:1px solid #eaecf0;border-radius:11px;background:#fff}.fms-block.open{border-color:#98a2b3;box-shadow:0 2px 10px rgba(16,24,40,.06)}
      .fms-block-row{display:flex;align-items:center;gap:10px;width:100%;padding:9px 10px;cursor:pointer;border:0;background:transparent;font:inherit;text-align:left;color:inherit}
      .fms-block-row i.k{width:28px;height:28px;border-radius:8px;background:#f2f4f7;color:#475467;display:grid;place-items:center;font-size:12px;flex:0 0 auto}
      .fms-block-row b{font-size:13px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fms-block-row small{font-size:11.5px;color:#667085}
      .fms-block-row .t{flex:1;min-width:0}
      .fms-block-edit{padding:4px 12px 14px;display:grid;gap:12px;border-top:1px solid #f0f2f5}
      .fms-field{display:grid;gap:5px;min-width:0}.fms-field>span{font-size:11.5px;font-weight:850;color:#344054}.fms-field>small{font-size:11.5px;color:#667085;line-height:1.4}
      .fms-in{width:100%;height:36px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:0 10px;font:inherit;font-size:13px;color:#101828;outline:none}.fms-in:focus{border-color:#667085;box-shadow:0 0 0 3px rgba(102,112,133,.14)}
      textarea.fms-in{height:auto;min-height:68px;padding:8px 10px;resize:vertical;line-height:1.45}textarea.fms-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;min-height:220px}
      .fms-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}.fms-three{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
      .fms-check{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;color:#344054;cursor:pointer}.fms-check input{width:16px;height:16px;accent-color:var(--primary-readable,var(--primary,#d93025))}
      .fms-opt{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr) 28px;gap:6px;align-items:center}
      .fms-price{display:grid;grid-template-columns:minmax(0,1.5fr) 82px 82px 28px;gap:6px;align-items:center}.fms-price.head,.fms-opt.head{font-size:10.5px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;color:#667085}
      .fms-cond{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,.9fr) minmax(0,1fr);gap:6px}
      .fms-section{border:1px solid #e4e7ec;border-radius:14px;background:#fff;padding:16px;margin-bottom:12px;display:grid;gap:12px}.fms-section h4{margin:0;font-size:13.5px}.fms-section>p{margin:-6px 0 0;font-size:12px;color:#667085;line-height:1.5}
      .fms-add{display:flex;gap:8px;flex-wrap:wrap}
      .fms-palette{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;padding:10px;border:1px solid #e4e7ec;border-radius:11px;background:#f9fafb}
      .fms-palette h5{grid-column:1/-1;margin:4px 0 0;font-size:10.5px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;color:#667085}
      .fms-palette button{appearance:none;border:1px solid #e4e7ec;background:#fff;border-radius:9px;padding:8px 9px;font:750 12px/1.2 inherit;color:#344054;display:flex;align-items:center;gap:8px;cursor:pointer;text-align:left}.fms-palette button:hover:not([disabled]){border-color:#98a2b3}.fms-palette button[disabled]{opacity:.5;cursor:not-allowed}
      .fms-note{font-size:12px;color:#667085;line-height:1.5}.fms-note.warn{color:#b54708}.fms-note a{color:inherit;font-weight:800}
      .fms-issues{border:1px solid #fecdca;background:#fffbfa;border-radius:12px;padding:12px 14px;margin-bottom:12px;font-size:12.5px;color:#b42318}.fms-issues b{display:block;margin-bottom:4px}.fms-issues ul{margin:0;padding-left:18px;line-height:1.6}
      .fms-code-box{display:flex;gap:8px;align-items:stretch}.fms-code-box textarea,.fms-code-box input{flex:1;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
      .fms-table{width:100%;border-collapse:collapse;font-size:12.5px}.fms-table th{font-size:10.5px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;color:#667085;text-align:left;padding:8px 10px;border-bottom:1px solid #e4e7ec}.fms-table td{padding:10px;border-bottom:1px solid #f0f2f5;vertical-align:top}
      .fms-table td small{display:block;color:#667085;margin-top:2px}
      .fms-reveal{display:grid;grid-template-rows:1fr;opacity:1;transition:grid-template-rows .24s cubic-bezier(.2,.8,.2,1),opacity .2s ease}
      .fms-reveal>div{overflow:hidden;min-height:0}
      .fms-reveal[data-reveal=pending],.fms-reveal[data-reveal=out]{grid-template-rows:0fr;opacity:0}
      .fms-chev{color:#98a2b3;font-size:11px;transition:transform .22s ease}.fms-block.open .fms-chev{transform:rotate(180deg)}
      .fms-block{transition:border-color .18s ease,box-shadow .18s ease}.fms-block-row:hover .k{background:#e4e7ec}
      .fms-block-row .k{transition:background .15s ease}
      @keyframes fms-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
      .fms-pane.fms-enter>*{animation:fms-rise .22s ease both}.fms-pane.fms-enter>*:nth-child(2){animation-delay:.03s}.fms-pane.fms-enter>*:nth-child(3){animation-delay:.06s}.fms-pane.fms-enter>*:nth-child(n+4){animation-delay:.09s}
      .fms-palette,.fms-list>.fms-row,.fms-templates>.fms-template{animation:fms-rise .2s ease both}
      .fms-row,.fms-template,.fms-btn{transition:border-color .15s ease,box-shadow .15s ease,transform .15s ease,background .15s ease,filter .15s ease}
      .fms-template:hover:not([disabled]),.fms-row:hover{transform:translateY(-1px)}
      .fms-dialog[open]{animation:fms-rise .2s ease both}
      @media (prefers-reduced-motion:reduce){.fms-root *,.fms-dialog{animation:none!important;transition:none!important}}
      a.fms-btn{text-decoration:none}
      .fms-color{display:flex;gap:8px;align-items:center}.fms-color input[type=color]{width:36px;height:36px;border:1px solid #d0d5dd;border-radius:9px;padding:2px;background:#fff}
      @media(max-width:1200px){.fms-root:not(.fms-fs){height:auto}}
      @media(max-width:640px){.fms-row{grid-template-columns:44px minmax(0,1fr)}.fms-row-stat{display:none}.fms-two,.fms-three,.fms-cond{grid-template-columns:1fr}}
    `;
    document.head.appendChild(style);
  }

  // --- small helpers ---------------------------------------------------------
  function getPath(target, path){
    return path.split('.').reduce((value, key) => value == null ? undefined : value[key], target);
  }
  function setPath(target, path, value){
    const keys = path.split('.');
    const last = keys.pop();
    const parent = keys.reduce((node, key) => node[key], target);
    if (value === undefined) delete parent[last]; else parent[last] = value;
  }
  const slug = (value, fallback) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([0-9])/, 'q_$1').slice(0, 40) || fallback;
  const uid = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
  const relative = (iso) => {
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return '';
    const minutes = Math.round((Date.now() - time) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.round(minutes / 60)}h ago`;
    if (minutes < 43200) return `${Math.round(minutes / 1440)}d ago`;
    return new Date(iso).toLocaleDateString();
  };
  const scripts = new Map();
  function loadScript(src, ready){
    if (ready()) return Promise.resolve();
    if (!scripts.has(src)) scripts.set(src, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = src;
      tag.onload = () => (ready() ? resolve() : reject(new Error(`Could not load ${src}`)));
      tag.onerror = () => { scripts.delete(src); reject(new Error(`Could not load ${src}`)); };
      document.head.append(tag);
    }));
    return scripts.get(src);
  }

  /**
   * Settings full screen (GP-584): something opened from a settings page fills the Settings app's whole space, over its
   * title, categories and sub-tabs (as a project window's tab can close its left column), in a rounded card with a grey
   * margin, so it still reads as part of the tab. The opener draws its own back button in `body`.
   *   FirstMateSettingsFullScreen.open(fromElement) -> { body, close() }
   */
  const fullScreen = root.FirstMateSettingsFullScreen || {
    open(from){
      // Settings' own space, or a host that names one (CRM settings' Forms and Workflows tab: `data-fms-space`).
      const space = from?.closest?.('.cs-wrap')?.parentElement || from?.closest?.('[data-fms-space]') || null;
      const layer = document.createElement('div');
      layer.className = `fms-fs-layer${space ? '' : ' is-fixed'}`;
      const body = document.createElement('div');
      layer.append(body);
      (space || document.body).append(layer);
      space?.classList.add('fm-settings-fullscreen');
      return { body, close(){ layer.remove(); if (space && !space.querySelector(':scope>.fms-fs-layer')) space.classList.remove('fm-settings-fullscreen'); } };
    }
  };
  root.FirstMateSettingsFullScreen = fullScreen;

  function mount(host, ctx){
    injectCss();
    controllers.get(host)?.destroy();
    const api = root.FormsAPI;
    const orgId = ctx.orgId;
    const toast = (title, body, ok = true) => ctx.showToast?.(title, body, ok);
    const state = { context: null, forms: [], formsAllowed: false, flows: [], flowsCanEdit: false, flowTemplates: [], flowsAllowed: false, flowsArchived: false, creating: '', view: 'library', form: null, draft: null, name: '', tab: 'build', openItem: '', animate: '', palette: '', save: 'saved', saveError: '', issues: [] };
    let saveTimer = 0;
    let saving = null;
    let dirty = false;
    let preview = null;
    let submissions = null;
    let destroyed = false;
    let loaded = Promise.resolve();
    const autoKeys = new Set();
    host.innerHTML = '<div class="fms-root"><div class="fms-loading">Loading forms\u2026</div></div>';
    const rootEl = host.firstElementChild;

    const kindMeta = (kind) => state.context.blocks.find((block) => block.kind === kind) || { label: kind, icon: 'fa-square' };
    const formKind = (form) => form.features?.appointment ? ['fa-calendar-check', 'Appointment booking'] : form.features?.estimate ? ['fa-calculator', 'Instant estimate'] : ['fa-address-card', 'Lead form'];
    const items = () => state.draft.steps.flatMap((step) => step.items);

    const companyFont = () => [ctx.branding?.font, state.context?.brand?.font].map(clean).find((value) => /^[A-Za-z0-9 ]+$/.test(value)) || 'Inter';
    const companyColor = () => [ctx.branding?.primary, state.context?.brand?.primary].map(clean).find((value) => /^#[0-9a-f]{6}$/i.test(value)) || '';
    /** What is saved and previewed: the draft with the company's current brand applied wherever the form follows it. */
    function effectiveDraft(){
      const draft = clone(state.draft);
      const style = draft.presentation.style;
      if (style.use_company_colors && companyColor()) style.primary_color = companyColor();
      if (style.use_company_font !== false) style.font_family = companyFont();
      style.logo_url = style.logo_enabled ? clean(ctx.branding?.logo) || clean(state.context?.brand?.logo) : '';
      return draft;
    }

    // --- Library -------------------------------------------------------------
    // GP-584: one title and a dense grid of starting points, each a color by what it is for and tags saying where it goes
    // (Embed: on a website or by link; Staff: the New menu), no descriptions. "Create your own" comes first: an empty
    // form the builder's agent builds from what the person says (it never says AI). GP-597: it is a plain card (surface,
    // dashed border, brand-tinted icon), never filled with the brand colour.
    const TONES = { General: '#1570ef', Scheduling: '#7a5af8', Estimates: '#079455', Staff: '#e04f16' };
    const tag = (icon, label) => `<span class="fms-tag"><i aria-hidden="true" class="fas ${icon}"></i>${esc(label)}</span>`;
    function templateTags(template){
      if (template.category === 'Staff') return tag('fa-user-tie', 'Staff');
      const feature = template.category === 'Scheduling' ? tag('fa-calendar-check', 'Booking') : template.category === 'Estimates' ? tag('fa-dollar-sign', 'Estimate') : tag('fa-address-card', 'Lead');
      return tag('fa-code', 'Embed') + feature;
    }
    function templateGallery(){
      const own = `<button type="button" class="fms-template own" data-act="create" data-template="blank">
          <i aria-hidden="true" class="ico fas fa-wand-magic-sparkles"></i><b>Create your own</b><span class="fms-tags">${tag('fa-code', 'Embed')}${tag('fa-pen', 'Any form')}</span>
        </button>`;
      // GP-597: a template the organization cannot use is not offered at all.
      const cards = state.context.templates.filter((template) => template.id !== 'blank' && template.available).map((template) => `
        <button type="button" class="fms-template" style="--tone:${TONES[template.category] || '#475467'}" data-act="create" data-template="${esc(template.id)}">
          <i aria-hidden="true" class="ico fas ${esc(template.icon)}"></i><b>${esc(template.name)}</b>
          <span class="fms-tags">${templateTags(template)}</span>
        </button>`).join('');
      return `<div class="fms-templates">${own}${cards}</div>`;
    }
    // --- The library: website forms, call scripts and staff workflows in one list ------------------------------------
    const FLOW_KINDS = { call: ['fa-phone-volume', () => T('fw_kind_call', 'Call script')], workflow: ['fa-list-check', () => T('fw_kind_workflow', 'Staff workflow')], agentic: ['fa-wand-magic-sparkles', () => T('fw_kind_agentic', 'Guided setup')] };
    const flowKind = (flow) => FLOW_KINDS[flow.kind] || FLOW_KINDS.workflow;
    const where = (embeddable) => embeddable
      ? `<span class="fms-pill info" title="${esc(T('fw_embeddable_hint', 'Goes on a website with its embed code, or by its link'))}"><i aria-hidden="true" class="fas fa-code"></i>${esc(T('fw_embeddable', 'Embeddable'))}</span>`
      : `<span class="fms-pill muted" title="${esc(T('fw_staff_only_hint', 'Played by your team, beside a call or from the New menu'))}"><i aria-hidden="true" class="fas fa-user-tie"></i>${esc(T('fw_staff_only', 'Staff only'))}</span>`;
    const dateOf = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString(root.PlatformLanguage?.formatLocale?.(), { month: 'short', day: 'numeric', year: 'numeric' }) : ''; };
    function formRow(form){
      const [icon, kind] = formKind(form);
      const [label, tone] = STATUS[form.status] || STATUS.draft;
      const steps = form.definition.steps.length;
      return `<div class="fms-row" role="button" tabindex="0" data-act="open" data-id="${esc(form.id)}">
          <span class="fms-row-icon"><i aria-hidden="true" class="fas ${icon}"></i></span>
          <span><b>${esc(form.name)}</b><small>${esc(T('fw_kind_form', 'Website form'))} \u00b7 ${esc(kind)} \u00b7 ${steps} step${steps === 1 ? '' : 's'} \u00b7 Edited ${esc(relative(form.updated_at))}</small></span>
          <span class="fms-row-stat"><strong>${Number(form.submissions?.count || 0).toLocaleString()}</strong>${form.submissions?.count ? `last ${esc(relative(form.submissions.last_at))}` : 'submissions'}</span>
          <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${where(true)}<span class="fms-pill ${tone}">${label}</span>${form.has_unpublished_changes ? '<span class="fms-pill info">Unpublished changes</span>' : ''}
            <span class="fms-row-actions">
              <button type="button" class="fms-icon-btn" data-act="embed" data-id="${esc(form.id)}" title="${esc(T('fw_embed_settings', 'Embed code, link and allowed websites'))}"><i aria-hidden="true" class="fas fa-code"></i></button>
              <button type="button" class="fms-icon-btn" data-act="duplicate" data-id="${esc(form.id)}" title="Duplicate"><i aria-hidden="true" class="fas fa-copy"></i></button>
              <button type="button" class="fms-icon-btn" data-act="delete" data-id="${esc(form.id)}" title="Delete"><i aria-hidden="true" class="fas fa-trash"></i></button>
            </span></span>
        </div>`;
    }
    function flowRow(flow){
      const [icon, kind] = flowKind(flow);
      const inMenu = flow.entry?.new_menu?.enabled;
      return `<div class="fms-row${flow.archived ? ' archived' : ''}" role="button" tabindex="0" data-act="flow-open" data-id="${esc(flow.id)}">
          <span class="fms-row-icon tone" style="--tone:${esc(/^#[0-9a-f]{3,8}$/i.test(flow.color || '') ? flow.color : '#2563eb')}"><i aria-hidden="true" class="fas ${esc(flow.icon || icon)}"></i></span>
          <span><b>${esc(flow.name || flow.id)}</b><small>${esc(kind())}${flow.description ? ` \u00b7 ${esc(flow.description)}` : ''}</small></span>
          <span class="fms-row-stat"><strong>v${Number(flow.latest_version || 1)}</strong>${esc(dateOf(flow.updated_at))}</span>
          <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${where(false)}${inMenu ? `<span class="fms-pill muted"><i aria-hidden="true" class="fas fa-plus"></i>${esc(T('fw_new_menu', 'New menu'))}</span>` : ''}${flow.archived ? `<span class="fms-pill warn">${esc(T('fw_archived', 'Archived'))}</span>` : ''}
            <span class="fms-row-actions">${state.flowsCanEdit ? `<button type="button" class="fms-icon-btn" data-act="flow-archive" data-id="${esc(flow.id)}" data-archived="${flow.archived ? '1' : ''}" title="${esc(flow.archived ? T('fw_restore', 'Restore') : T('fw_archive', 'Archive'))}"><i aria-hidden="true" class="fas ${flow.archived ? 'fa-rotate-left' : 'fa-box-archive'}"></i></button>` : ''}</span></span>
        </div>`;
    }
    function flowStarts(){
      const card = (attrs, icon, title, tone) => `<button type="button" class="fms-template" style="--tone:${tone}" ${attrs}><i aria-hidden="true" class="ico fas ${esc(icon)}"></i><b>${esc(title)}</b><span class="fms-tags">${tag('fa-user-tie', T('fw_staff_only', 'Staff only'))}</span></button>`;
      return `<div class="fms-templates">${card('data-act="flow-blank" data-kind="call"', 'fa-phone-volume', T('fw_blank_call', 'Blank call script'), '#e04f16')}${card('data-act="flow-blank" data-kind="workflow"', 'fa-list-check', T('fw_blank_workflow', 'Blank staff workflow'), '#475467')}${state.flowTemplates.map((template) => card(`data-act="flow-template" data-id="${esc(template.id)}"`, template.definition?.icon || 'fa-diagram-project', template.title || template.id, template.definition?.kind === 'call' ? '#e04f16' : '#475467')).join('')}</div>`;
    }
    // --- Templates' look (GP-728): Templates › Forms draws the library as its own sections do -------------------------
    // Templates' icon tiles (documents.css .fmdx-tile-compact, as its Workflows): the kind's icon, the name, one short
    // line, and the "…" menu (ctx.menu, Templates' own). Templates' header has the title and New (makeOptions below);
    // with nothing made yet the starting points are the page.
    const templatesLook = ctx.look === 'templates';
    function formTile(form){
      const [icon, kind] = formKind(form);
      const [status] = STATUS[form.status] || STATUS.draft;
      const count = Number(form.submissions?.count || 0);
      const line = [kind, status, form.has_unpublished_changes ? T('fw_unpublished', 'Unpublished changes') : '', count ? T('fw_submissions_count', '{count} submissions', { count: count.toLocaleString() }) : ''];
      return tileHtml('form', form.id, 'open', icon, form.name, line);
    }
    function flowTile(flow){
      const [icon, kind] = flowKind(flow);
      return tileHtml('flow', flow.id, 'flow-open', /^fa-[a-z0-9-]{1,60}$/.test(flow.icon || '') ? flow.icon : icon, flow.name || flow.id, [kind(), flow.archived ? T('fw_archived', 'Archived') : ''], flow.archived);
    }
    function tileHtml(kind, id, open, icon, name, line, archived = false){
      const actions = T('fw_actions', 'Actions');
      return `<div class="fmdx-tile fmdx-tile-compact" data-fms-tile="${kind}" data-id="${esc(id)}"${archived ? ' data-archived' : ''}>
          <button type="button" class="fmdx-tile-open" data-act="${open}" data-id="${esc(id)}">
            <span class="fmdx-thumb fmdx-thumb-icon"><i class="fas ${esc(icon)}" aria-hidden="true"></i></span>
            <span class="fmdx-tile-info"><strong>${esc(name)}</strong><small><span>${esc(line.filter(Boolean).join(' \u00b7 '))}</span></small></span>
          </button>
          <button type="button" class="fmdx-icon-btn" data-card-menu data-act="menu" data-kind="${kind}" data-id="${esc(id)}" aria-label="${esc(actions)}" data-fm-tooltip="${esc(actions)}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>
        </div>`;
    }
    /** The "…" menu of a tile: what the list's row buttons did. */
    function tileMenu(trigger){
      const id = trigger.dataset.id;
      const run = (action, extra = {}) => () => void act({ dataset: { act: action, id, ...extra } });
      let items = [];
      if (trigger.dataset.kind === 'form') {
        items = [
          { icon: 'fa-pen', label: T('fw_edit', 'Edit'), onSelect: run('open') },
          { icon: 'fa-code', label: T('fw_embed_settings', 'Embed code, link and allowed websites'), onSelect: run('embed') },
          { icon: 'fa-copy', label: T('fw_duplicate', 'Duplicate'), onSelect: run('duplicate') },
          { icon: 'fa-trash', label: T('fw_delete', 'Delete'), danger: true, onSelect: run('delete') }
        ];
      } else {
        const flow = state.flows.find((entry) => entry.id === id);
        items = [{ icon: 'fa-pen', label: state.flowsCanEdit ? T('fw_edit', 'Edit') : T('fw_view', 'View'), onSelect: run('flow-open') }];
        if (flow && state.flowsCanEdit) items.push({ icon: flow.archived ? 'fa-rotate-left' : 'fa-box-archive', label: flow.archived ? T('fw_restore', 'Restore') : T('fw_archive', 'Archive'), danger: !flow.archived, onSelect: run('flow-archive', { archived: flow.archived ? '1' : '' }) });
      }
      if (typeof ctx.menu === 'function') ctx.menu(trigger, items);
      else items[0].onSelect();
    }
    function renderTiles(){
      const forms = state.formsAllowed ? state.forms : [];
      const tiles = [...forms.map(formTile), ...state.flows.map(flowTile)].join('');
      const archived = state.flowsAllowed ? `<label class="fms-check"><input type="checkbox" data-flows-archived ${state.flowsArchived ? 'checked' : ''}>${esc(T('fw_show_archived', 'Show archived'))}</label>` : '';
      rootEl.innerHTML = tiles
        ? `<div class="fms-scroll"><div class="fms-tiles-tools">${archived}</div><div class="fmdx-tile-grid fmdx-tile-grid-compact" role="list">${tiles}</div></div>`
        : `<div class="fms-scroll fms-tiles-empty"><div class="fms-tiles-tools">${archived}</div><h3>${esc(T('fw_first', 'Create your first form or workflow'))}</h3>${startsHtml().replace('<div class="fms-start">', '<div>')}</div>`;
    }
    /** "Create new": the starting points, website forms or call scripts and staff workflows, as tabs where both are offered. */
    function startsHtml(){
      const canNewForm = state.formsAllowed;
      const canNewFlow = state.flowsAllowed && state.flowsCanEdit;
      const creating = state.creating || (canNewForm ? 'form' : 'flow');
      const startTabs = canNewForm && canNewFlow ? `<div class="fms-start-tabs" role="tablist">
          <button type="button" class="fms-btn small${creating === 'form' ? ' primary' : ''}" data-act="start-tab" data-start="form" aria-selected="${creating === 'form'}"><i aria-hidden="true" class="fas fa-code"></i>${esc(T('fw_start_form', 'Website form'))}</button>
          <button type="button" class="fms-btn small${creating === 'flow' ? ' primary' : ''}" data-act="start-tab" data-start="flow" aria-selected="${creating === 'flow'}"><i aria-hidden="true" class="fas fa-user-tie"></i>${esc(T('fw_start_flow', 'Call script or staff workflow'))}</button></div>` : '';
      return canNewForm || canNewFlow ? `<div class="fms-start"><h4>${esc(T('fw_create', 'Create new'))}</h4>${startTabs}${creating === 'form' && canNewForm ? templateGallery() : canNewFlow ? flowStarts() : templateGallery()}</div>` : '';
    }
    /** New without the agent (Templates' header): the starting points in a dialog. */
    function openStartsDialog(){
      if (!state.formsAllowed && !(state.flowsAllowed && state.flowsCanEdit)) return false;
      rootEl.querySelector(':scope > .fms-dialog')?.remove();
      const dialog = document.createElement('dialog');
      dialog.className = 'fms-dialog';
      const draw = () => {
        dialog.innerHTML = `<div class="fms-dialog-head"><h3>${esc(T('fw_create', 'Create new'))}</h3><button type="button" class="fms-icon-btn" data-dialog-close aria-label="${esc(T('fw_close', 'Close'))}"><i aria-hidden="true" class="fas fa-xmark"></i></button></div><div class="fms-dialog-body">${startsHtml().replace('<div class="fms-start"><h4>' + esc(T('fw_create', 'Create new')) + '</h4>', '<div class="fms-start">')}</div>`;
      };
      draw();
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog || event.target.closest('[data-dialog-close]')) { dialog.close(); return; }
        const target = event.target.closest('[data-act]');
        if (!target) return;
        event.stopPropagation();
        if (target.dataset.act === 'start-tab') { state.creating = target.dataset.start; draw(); return; }
        dialog.close();
        void act(target);
      });
      dialog.addEventListener('close', () => dialog.remove());
      rootEl.append(dialog);
      dialog.showModal();
      return true;
    }
    /**
     * What New makes here, for Templates' New workspace (studio.js openMaker): every starting point as
     * { id, label, note, icon, make(name) -> opener }. Making one creates it (a form) or starts it (a flow); the opener
     * opens its editor.
     */
    async function makeOptions(){
      await loaded;
      const options = [];
      if (state.formsAllowed) {
        options.push({ id: 'form:blank', label: T('fw_own', 'Create your own'), note: T('fw_start_form', 'Website form'), icon: 'fa-wand-magic-sparkles', make: async (name) => {
          const form = await api.create(orgId, { template: 'blank', name: clean(name) || 'New form' });
          state.forms.unshift(form);
          return () => openEditor(form);
        } });
        for (const template of state.context.templates.filter((entry) => entry.id !== 'blank' && entry.available)) {
          options.push({ id: `form:${template.id}`, label: template.name, note: template.category === 'Staff' ? T('fw_staff_only', 'Staff only') : T('fw_start_form', 'Website form'), icon: template.icon, make: async (name) => {
            const form = await api.create(orgId, { template: template.id, ...(clean(name) ? { name: clean(name) } : {}) });
            state.forms.unshift(form);
            return () => openEditor(form);
          } });
        }
      }
      if (state.flowsAllowed && state.flowsCanEdit) {
        // A flow opens the flow editor's own window (`window`), not the host's workspace.
        const blank = (kind, label, icon) => ({ id: `flow:blank:${kind}`, label, note: T('fw_staff_only', 'Staff only'), icon, window: true, make: async (name) => {
          const editor = await flowEditor();
          const definition = editor.blankFlow(kind);
          if (clean(name)) definition.name = clean(name);
          return () => void editFlow(null, { definition });
        } });
        options.push(blank('call', T('fw_blank_call', 'Blank call script'), 'fa-phone-volume'), blank('workflow', T('fw_blank_workflow', 'Blank staff workflow'), 'fa-list-check'));
        for (const template of state.flowTemplates) {
          options.push({ id: `flow:${template.id}`, label: template.title || template.id, note: T('fw_staff_only', 'Staff only'), icon: template.definition?.icon || 'fa-diagram-project', window: true, make: async (name) => {
            const definition = clone(template.definition || {});
            definition.metadata = { ...(definition.metadata || {}), template_id: template.id, created_from: template.id };
            if (clean(name)) definition.name = clean(name);
            return () => void editFlow(null, { definition });
          } });
        }
      }
      return options;
    }

    function renderLibrary(){
      state.view = 'library';
      closeBuilder();
      if (!state.formsAllowed && !state.flowsAllowed) { rootEl.innerHTML = `<div class="fms-loading">${esc(T('fw_unavailable', 'Forms and workflows are unavailable here.'))}</div>`; return; }
      if (templatesLook) { renderTiles(); return; }
      const forms = state.formsAllowed ? state.forms : [];
      const rows = [...forms.map(formRow), ...state.flows.map(flowRow)].join('');
      const canNewForm = state.formsAllowed;
      const canNewFlow = state.flowsAllowed && state.flowsCanEdit;
      const creating = state.creating || (canNewForm ? 'form' : 'flow');
      const startTabs = canNewForm && canNewFlow ? `<div class="fms-start-tabs" role="tablist">
          <button type="button" class="fms-btn small${creating === 'form' ? ' primary' : ''}" data-act="start-tab" data-start="form" aria-selected="${creating === 'form'}"><i aria-hidden="true" class="fas fa-code"></i>${esc(T('fw_start_form', 'Website form'))}</button>
          <button type="button" class="fms-btn small${creating === 'flow' ? ' primary' : ''}" data-act="start-tab" data-start="flow" aria-selected="${creating === 'flow'}"><i aria-hidden="true" class="fas fa-user-tie"></i>${esc(T('fw_start_flow', 'Call script or staff workflow'))}</button></div>` : '';
      const starts = canNewForm || canNewFlow ? `<div class="fms-start"><h4>${esc(T('fw_create', 'Create new'))}</h4>${startTabs}${creating === 'form' && canNewForm ? templateGallery() : canNewFlow ? flowStarts() : templateGallery()}</div>` : '';
      const archived = state.flowsAllowed ? `<label class="fms-check"><input type="checkbox" data-flows-archived ${state.flowsArchived ? 'checked' : ''}>${esc(T('fw_show_archived', 'Show archived'))}</label>` : '';
      rootEl.innerHTML = rows
        ? `<div class="fms-scroll"><div class="fms-head"><div><h3>${esc(T('fw_title', 'Forms and Workflows'))}</h3></div><div class="fms-head-actions">${archived}</div></div><div class="fms-list" role="list">${rows}</div>${starts}</div>`
        : `<div class="fms-scroll"><div class="fms-head"><div><h3>${esc(T('fw_first', 'Create your first form or workflow'))}</h3></div><div class="fms-head-actions">${archived}</div></div>${starts.replace('<div class="fms-start">', '<div>')}</div>`;
    }

    // --- Call scripts and staff workflows: the flows API and the flow editor ----------------------------------------
    const flowsBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
    const flowsApi = (path, options) => {
      const url = `${flowsBase()}/organizations/${encodeURIComponent(orgId)}${path}`;
      if (root.PlatformAPI?.request) return root.PlatformAPI.request(url, options);
      return fetch(url, { method: options?.method || 'GET', credentials: 'include', headers: options?.body ? { 'Content-Type': 'application/json' } : {}, body: options?.body ? JSON.stringify(options.body) : undefined })
        .then(async (response) => { const data = await response.json().catch(() => ({})); if (!response.ok) { const error = new Error(data?.message || data?.error || `HTTP ${response.status}`); error.status = response.status; throw error; } return data; });
    };
    let flowEditorPending = null;
    function flowEditor(){
      if (root.FirstMateFlowEditor && root.FirstMateFlowScriptEditor) return Promise.resolve(root.FirstMateFlowEditor);
      if (!flowEditorPending) {
        // On the portal page both editors wait until one opens (docs/architecture/lazy-apps.md); elsewhere they load from /libraries.
        const apps = root.FirstMateEmbeddableApps;
        const needed = typeof apps?.need === 'function' ? Promise.all([apps.need('FirstMateFlowEditor'), apps.need('FirstMateFlowScriptEditor')]).catch(() => null) : Promise.resolve();
        flowEditorPending = needed
          .then(() => loadScript('/libraries/flows/flow-player.js', () => !!root.FirstMateFlows))
          .then(() => loadScript('/libraries/flows/flow-editor.js', () => !!root.FirstMateFlowEditor))
          .then(() => loadScript('/libraries/flows/flow-script-editor.js', () => !!root.FirstMateFlowScriptEditor))
          .then(() => root.FirstMateFlowEditor)
          .catch((error) => { flowEditorPending = null; throw new Error(T('fw_editor_missing', 'The flow editor could not be loaded.')); });
      }
      return flowEditorPending;
    }
    async function loadFlows(){
      if (ctx.flows === false) { state.flowsAllowed = false; return; }
      try {
        const data = await flowsApi(`/flows${state.flowsArchived ? '?archived=1' : ''}`);
        state.flowsAllowed = true;
        state.flowsCanEdit = data.can_edit === true;
        state.flows = Array.isArray(data.flows) ? data.flows : [];
        state.flowTemplates = Array.isArray(data.templates) ? data.templates : [];
      } catch (_) { state.flowsAllowed = false; state.flows = []; }
    }
    async function editFlow(flowId, options = {}){
      const reload = async () => { await loadFlows(); if (state.view === 'library' && !destroyed) renderLibrary(); };
      try {
        const map = await flowEditor();
        const script = root.FirstMateFlowScriptEditor;
        const readOnly = !state.flowsCanEdit;
        // The script editor first (docs/architecture/flows.md); its Map view opens the flowchart editor.
        if (!script) return void map.open(flowId, { readOnly, ...options, onSave: reload });
        script.open(flowId, { readOnly, ...options, orgId, onSave: reload,
          onSwitchToMap: (definition, editorState) => map.open(editorState?.flowId || flowId, { readOnly, ...(editorState?.flowId || flowId ? {} : { definition }), onSave: reload }) });
      } catch (error) { toast(T('fw_failed', 'That did not work.'), error.message, false); }
    }
    async function createFrom(templateId){
      try {
        // "Create your own" is the blank template, named for what it is until the agent names it.
        const form = await api.create(orgId, { template: templateId, ...(templateId === 'blank' ? { name: 'New form' } : {}) });
        state.forms.unshift(form);
        openEditor(form);
      } catch (error) { toast('Could not create form', error.message, false); }
    }

    // --- Editor: persistence -------------------------------------------------
    function setSave(status, message = ''){
      state.save = status; state.saveError = message;
      const el = $e('[data-save]');
      if (!el) return;
      el.className = `fms-save ${status === 'error' ? 'err' : status === 'saved' ? 'ok' : ''}`;
      el.textContent = status === 'saving' ? 'Saving\u2026' : status === 'dirty' ? 'Unsaved changes' : status === 'error' ? `Not saved: ${message}` : 'All changes saved';
      const publish = $e('[data-act=publish]');
      if (publish) { const label = publishLabel(); publish.textContent = label[0]; publish.disabled = label[1]; }
    }
    const publishLabel = () => {
      if (!state.form.published) return ['Publish', false];
      if (dirty || state.save !== 'saved' || state.form.has_unpublished_changes) return ['Publish changes', false];
      return ['Published', true];
    };
    function touch({ structure = false } = {}){
      dirty = true;
      setSave('dirty');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { void flush(); }, 700);
      preview?.update(effectiveDraft(), state.name);
      if (structure) renderTab();
    }
    /** One write to the form at a time: saves, publishing and key changes all queue behind each other. */
    function track(work){
      const tracked = work.finally(() => { if (saving === tracked) saving = null; });
      saving = tracked;
      return tracked;
    }
    async function flush(){
      clearTimeout(saveTimer);
      while (saving) await saving.catch(() => undefined);
      if (!dirty || !state.form) return state.save !== 'error';
      dirty = false;
      setSave('saving');
      return track((async () => {
        try {
          const saved = { ...(await api.update(orgId, state.form.id, { name: state.name, definition: effectiveDraft(), expected_revision: state.form.revision })), submissions: state.form.submissions };
          state.form = saved;
          const index = state.forms.findIndex((form) => form.id === saved.id);
          if (index >= 0) state.forms[index] = saved;
          setSave(dirty ? 'dirty' : 'saved');
          refreshStatus();
          return true;
        } catch (error) {
          dirty = true;
          setSave('error', error.code === 'validation_error' ? 'a field is empty or invalid' : error.message);
          return false;
        }
      })());
    }
    function refreshStatus(){
      const el = $e('[data-status]');
      if (!el) return;
      const [label, tone] = STATUS[state.form.status] || STATUS.draft;
      el.innerHTML = `<span class="fms-pill ${tone}">${label}</span>`;
    }

    // --- Editor: the builder (GP-584, GP-599) ------------------------------------
    // Full screen over the Settings app, the agentic flow `form_build` about the form on the page's assistant: the agent
    // on the left with the way back and the flow's pill over it, and the form's widgets in a card on the right, tabbed,
    // with the form's name, its save state and Publish beside the tabs (FirstMateAgenticFlow's card). The top bar's
    // assistant button opens and closes this conversation (PlatformAssistant.dock.host, `tray`), so there is one agent
    // here, not a second one beside the page's. Each widget is drawn once (`widgetEls`) and kept; the one preview moves
    // into the widget shown. Without the agent the same widgets are tabs in a card of their own.
    const WIDGETS = [['preview', 'Preview', 'fa-eye'], ['build', 'Build', 'fa-layer-group'], ['style', 'Style', 'fa-palette'], ['pricing', 'Pricing', 'fa-calculator'], ['settings', 'Settings', 'fa-sliders'], ['submissions', 'Submissions', 'fa-inbox']];
    const BUILDER_FLOW = 'form_build';
    const widgetEls = new Map();
    let screen = null;
    let flowHandle = null;
    let releaseDock = null;
    let previewEl = null;
    let builderToken = 0;
    /** Ask the builder first: what it shows lives in the full-screen layer, the library in the settings page. */
    const $e = (selector) => (editorEl()?.querySelector(selector)) || rootEl.querySelector(selector);
    const editorEl = () => screen?.body || null;
    const paneEl = (id = state.tab) => widgetEls.get(id)?.querySelector('[data-pane]') || null;
    /** The tabs offered: Pricing only where the company prices forms, or this one already has a price. */
    const offeredWidgets = () => WIDGETS.filter(([id]) => id !== 'pricing' || state.context.capabilities.instant_estimate || state.draft.calculation);
    const widgetLabel = (id) => {
      const [, label] = WIDGETS.find(([key]) => key === id) || [id, id];
      const count = state.form?.submissions?.count;
      return id === 'submissions' && count ? `${label} (${count})` : label;
    };

    /** The agentic flow player and the builder flow, when the assistant is on here; null otherwise (tabs without chat). */
    async function builderPlayer(){
      try {
        // The assistant's switch as the flow player reads it (supplier-columns.js does the same): flags not read yet count as on.
        const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
        if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return null;
      } catch (_) {}
      try {
        // The assistant's file waits until something needs it (docs/architecture/lazy-apps.md).
        if (!root.PlatformAssistant?.workspace) await root.FirstMateEmbeddableApps?.need?.('PlatformAssistant');
        if (!root.PlatformAssistant?.workspace) return null;
        if (!root.FirstMateAgenticFlow?.open) await loadScript('/libraries/flows/agentic.js', () => !!root.FirstMateAgenticFlow?.open);
        const base = (clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows');
        const url = `${base}/organizations/${encodeURIComponent(orgId)}/flows/${BUILDER_FLOW}`;
        const answer = root.PlatformAPI?.request ? await root.PlatformAPI.request(url) : await fetch(url, { credentials: 'include' }).then((response) => response.ok ? response.json() : null);
        return answer?.flow?.definition?.kind === 'agentic' ? root.FirstMateAgenticFlow : null;
      } catch (_) { return null; }
    }
    function openEditor(form, tab = 'preview'){
      state.view = 'editor';
      state.form = form;
      state.draft = clone(form.definition);
      state.name = form.name;
      state.tab = tab;
      state.openItem = '';
      state.animate = '';
      state.palette = '';
      state.issues = [];
      dirty = false;
      ctx.onNavigate?.(form.id);
      closeBuilder();
      const token = ++builderToken;
      // The host's own workspace where it gives one (Templates: its editor space, as a template's), else Settings' full screen.
      screen = (typeof ctx.workspace === 'function' && ctx.workspace()) || root.FirstMateSettingsFullScreen.open(host);
      screen.body.className = 'fms-root fms-fs-shell';
      screen.body.innerHTML = '<div class="fms-loading">Opening…</div>';
      for (const type of ['click', 'keydown', 'input', 'change', 'focusin']) screen.body.addEventListener(type, LISTENERS[type]);
      // The form's name, its save state and Publish: beside the tabs, in the agent's card or the bar without it.
      const formBar = document.createElement('div');
      formBar.className = 'fms-formbar';
      formBar.innerHTML = `<input class="fms-name" data-name value="${esc(state.name)}" aria-label="Form name" maxlength="120"><span class="fms-save" data-save>All changes saved</span><span data-status></span>`;
      const publishButton = document.createElement('button');
      publishButton.type = 'button'; publishButton.className = 'fms-btn primary'; publishButton.dataset.act = 'publish'; publishButton.textContent = 'Publish';
      // The company brand is part of what gets published, so store it even if nothing else is edited, before the agent
      // reads the draft.
      if (JSON.stringify(effectiveDraft()) !== JSON.stringify(form.definition)) touch();
      // The same preview widget the assistant shows in a conversation, driven here by the open draft; moved into the
      // widget shown.
      previewEl = document.createElement('div');
      previewEl.className = 'fms-preview-host';
      if (root.FirstMateFormsWidgets) preview = root.FirstMateFormsWidgets.mountPreview(previewEl, { orgId, definition: effectiveDraft(), name: state.name });
      else previewEl.innerHTML = '<div class="fms-loading">The preview is unavailable in this session.</div>';
      void (async () => {
        const player = await builderPlayer();
        await flush();
        if (token !== builderToken || destroyed) return;
        if (player) {
          try { return openWithAgent(player, form, formBar, publishButton, token); }
          catch (error) { console.warn('[forms] the builder agent could not open; tabs without it', error); closeFlow(); }
        }
        openWithoutAgent(formBar, publishButton);
      })();
    }
    /** The agent on the left and the widgets in the flow's card on the right (FirstMateAgenticFlow, `card`). */
    function openWithAgent(player, form, formBar, publishButton, token){
      screen.body.className = 'fms-root fms-fs-agent';
      screen.body.replaceChildren();
      flowHandle = player.open(screen.body, {
        orgId, flowId: BUILDER_FLOW, subject: { form_id: form.id }, open: state.tab, card: true, style: { chat_side: 'left', chat_width: 30 },
        back: { label: 'Forms', run: () => void act({ dataset: { act: 'back' } }) },
        bar: { before: formBar, after: publishButton },
        tabs: () => offeredWidgets().map(([id]) => id),
        widgets: Object.fromEntries(WIDGETS.map(([id]) => [id, { mount: (el) => mountWidget(id, el), label: () => widgetLabel(id) }])),
        // A tab, the agent or the builder showed a widget.
        onShow: (id) => widgetShown(id),
        onTurn: (phase) => { if (phase === 'sent') void flush(); },
        // After every reply: what the agent saved.
        onReply: () => { void syncFromServer(); },
        onClose: () => { if (flowHandle && token === builderToken) void act({ dataset: { act: 'back' } }); }
      });
      // The top bar's assistant button is this conversation while the builder is open, docked or not.
      const handle = flowHandle;
      releaseDock = root.PlatformAssistant?.dock?.host?.(handle.element, {
        tray: true,
        isOpen: () => !handle.chatHidden,
        toggle: () => handle.setChatHidden(!handle.chatHidden)
      }) || null;
      refreshStatus();
      setSave(state.save, state.saveError);
    }
    /** No agent here: the same widgets as tabs, with the way back, the form's bar and Publish above them. */
    function openWithoutAgent(formBar, publishButton){
      screen.body.className = 'fms-root fms-fs';
      screen.body.innerHTML = `<div class="fms-fs-bar">
          <button type="button" class="fms-btn small" data-act="back"><i aria-hidden="true" class="fas fa-arrow-left"></i> Forms</button>
          <nav class="fms-wtabs" role="tablist" data-tabs></nav>
        </div>
        <div class="fms-fs-work"><div class="fms-nochat" data-nochat></div></div>`;
      const bar = screen.body.querySelector('.fms-fs-bar');
      bar.firstElementChild.after(formBar);
      bar.append(publishButton);
      refreshStatus();
      setSave(state.save, state.saveError);
      showWidget(state.tab);
    }
    /** A widget's own element: the panel beside the preview, the preview alone, or the submissions. */
    function mountWidget(id, el){
      const widget = document.createElement('div');
      widget.className = `fms-w${['preview', 'submissions'].includes(id) ? ' solo' : ''}`;
      widget.dataset.widget = id;
      widget.innerHTML = id === 'preview' ? '<div class="fms-side" data-preview-slot></div>'
        : id === 'submissions' ? '<div data-submissions></div>'
        : '<div class="fms-pane" data-pane></div><div class="fms-side" data-preview-slot></div>';
      el.append(widget);
      widgetEls.set(id, widget);
      if (id === 'submissions' && root.FirstMateFormsWidgets) submissions = root.FirstMateFormsWidgets.mountSubmissions(widget.firstElementChild, { orgId, formId: state.form.id, heading: false, openProject: ctx.openProject });
      // Its panel is drawn as it is shown (widgetShown).
      return { refresh(){ if (id !== 'preview' && id !== 'submissions') renderTab(false, id); }, destroy(){ widgetEls.delete(id); if (id === 'submissions') { submissions?.destroy(); submissions = null; } } };
    }
    /** The one preview goes to the widget shown, beside its panel. */
    function placePreview(){
      if (!previewEl) return;
      const slotOf = (id) => widgetEls.get(id)?.querySelector('[data-preview-slot]');
      let slot = slotOf(state.tab);
      // Beside a panel only where both fit; else it stays in its own widget (a phone shows that in the conversation).
      if (slot && state.tab !== 'preview' && (!slot.isConnected || getComputedStyle(slot).display === 'none')) slot = slotOf('preview') || null;
      if (slot && previewEl.parentElement !== slot) slot.append(previewEl);
    }
    /** Shows a widget: through the flow when the agent is here (it calls widgetShown), else as a tab. */
    function showWidget(id){
      if (flowHandle) { if (!flowHandle.show(id)) widgetShown(id); return; }
      const holder = editorEl()?.querySelector('[data-nochat]');
      if (holder && !widgetEls.has(id)) mountWidget(id, holder);
      for (const [key, widget] of widgetEls) widget.hidden = key !== id;
      widgetShown(id);
    }
    /** A widget is the one shown now: its panel drawn, the tabs marked, the preview beside it. */
    function widgetShown(id){
      state.tab = id;
      state.palette = '';
      renderTabs();
      if (id !== 'preview' && id !== 'submissions') renderTab(true, id);
      placePreview();
    }
    function closeFlow(){
      const handle = flowHandle; flowHandle = null;
      releaseDock?.(); releaseDock = null;
      try { handle?.close(); } catch (_) {}
      root.PlatformAssistant?.dock?.syncButton?.();
    }
    function closeBuilder(){
      builderToken += 1;
      closeFlow();
      preview?.destroy(); preview = null;
      submissions?.destroy(); submissions = null;
      widgetEls.clear();
      previewEl = null;
      screen?.close(); screen = null;
    }
    function renderTabs(){
      if (!state.form) return;
      if (flowHandle) { flowHandle.refreshTabs?.(); return; }
      const tabsEl = editorEl()?.querySelector('[data-tabs]');
      if (!tabsEl) return;
      tabsEl.innerHTML = offeredWidgets().map(([id, , icon]) => `<button type="button" role="tab" aria-selected="${state.tab === id}" class="fms-wtab ${state.tab === id ? 'active' : ''}" data-fms-tab="${id}"><i aria-hidden="true" class="fas ${icon}"></i> ${esc(widgetLabel(id))}</button>`).join('');
    }
    function renderTab(entering = false, id = state.tab){
      const pane = paneEl(id);
      if (!pane) return;
      const scroll = pane.scrollTop;
      const issues = state.issues.length ? `<div class="fms-issues"><b>Finish these before publishing</b><ul>${state.issues.map((issue) => `<li>${esc(issue.message)}</li>`).join('')}</ul></div>` : '';
      pane.innerHTML = issues + ({ build: buildTab, style: styleTab, pricing: pricingTab, settings: settingsTab }[id] || buildTab)();
      pane.scrollTop = entering ? 0 : scroll;
      if (entering) { pane.classList.remove('fms-enter'); void pane.offsetWidth; pane.classList.add('fms-enter'); }
      // A block opened by this render starts collapsed and eases open on the next frame.
      const opening = pane.querySelector('[data-reveal=pending]');
      state.animate = '';
      if (opening) requestAnimationFrame(() => requestAnimationFrame(() => { opening.dataset.reveal = 'in'; }));
    }

    /** After an agent turn: pick up whatever it saved, unless a manual edit is still on its way out. */
    async function syncFromServer(){
      while (saving) await saving.catch(() => undefined);
      if (dirty) return;
      try {
        const fresh = await api.get(orgId, state.form.id);
        if (destroyed || state.view !== 'editor' || fresh.id !== state.form.id || fresh.revision === state.form.revision || dirty) return;
        state.form = fresh;
        state.draft = clone(fresh.definition);
        state.name = fresh.name;
        const index = state.forms.findIndex((form) => form.id === fresh.id);
        if (index >= 0) state.forms[index] = fresh;
        const nameInput = $e('[data-name]');
        if (nameInput && document.activeElement !== nameInput) nameInput.value = fresh.name;
        state.issues = [];
        preview?.update(effectiveDraft(), state.name);
        refreshStatus();
        setSave('saved');
        renderTabs();
        for (const id of widgetEls.keys()) if (id !== 'preview' && id !== 'submissions') renderTab(false, id);
      } catch (error) { /* the next turn or edit will reconcile */ }
    }

    // --- Field builders ------------------------------------------------------
    const field = (label, control, help = '') => `<label class="fms-field"><span>${esc(label)}</span>${control}${help ? `<small>${help}</small>` : ''}</label>`;
    const input = (path, attrs = '') => `<input class="fms-in" data-path="${path}" value="${esc(getPath(state.draft, path) ?? '')}" ${attrs}>`;
    const number = (path, attrs = '') => `<input class="fms-in" type="number" data-path="${path}" data-type="number" value="${esc(getPath(state.draft, path) ?? '')}" ${attrs}>`;
    const area = (path, attrs = '') => `<textarea class="fms-in" data-path="${path}" ${attrs}>${esc(getPath(state.draft, path) ?? '')}</textarea>`;
    const check = (path, label, rerender = false) => `<label class="fms-check"><input type="checkbox" data-path="${path}" data-type="bool" ${rerender ? 'data-rerender' : ''} ${getPath(state.draft, path) ? 'checked' : ''}>${esc(label)}</label>`;
    const select = (path, options, rerender = false, attrs = '') => {
      const current = getPath(state.draft, path) ?? '';
      return `<select class="fms-in" data-path="${path}" ${rerender ? 'data-rerender' : ''} ${attrs}>${options.map(([value, label, disabled]) => `<option value="${esc(value)}" ${String(current) === String(value) ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(label)}</option>`).join('')}</select>`;
    };

    /** Answers a condition or price can depend on: questions plus measured values. */
    function answerSources(beforeItemId = ''){
      const sources = [];
      for (const step of state.draft.steps) for (const item of step.items) {
        if (item.id === beforeItemId) return sources;
        if (!item.param) continue;
        if (QUESTION_KINDS.has(item.kind)) sources.push({ param: item.param, label: item.label || item.param, kind: item.kind, options: item.options || [] });
        if (item.kind === 'property_measurement') {
          const source = state.context.measurement_sources.find((entry) => entry.id === item.source);
          for (const entry of source?.fields || []) sources.push({ param: `${item.param}.${entry.key}`, label: `${entry.label} (measured)`, kind: entry.type === 'number' ? 'number' : 'select', options: (entry.values || []).map((value) => ({ value, label: value })), unit: entry.unit });
        }
      }
      return sources;
    }
    function conditionEditor(path, sources){
      const conditions = getPath(state.draft, path) || [];
      const condition = conditions[0];
      const source = condition ? sources.find((entry) => entry.param === condition.param) : null;
      const picker = `<select class="fms-in" data-cond="${path}" data-cond-field="param"><option value="">Always</option>${sources.map((entry) => `<option value="${esc(entry.param)}" ${condition?.param === entry.param ? 'selected' : ''}>When: ${esc(entry.label)}</option>`).join('')}${condition && !source ? `<option value="${esc(condition.param)}" selected>When: ${esc(condition.param)}</option>` : ''}</select>`;
      if (!condition) return picker;
      const needsValue = !['answered', 'empty'].includes(condition.op);
      const many = condition.op === 'in';
      const chosen = (Array.isArray(condition.value) ? condition.value : [condition.value]).map(String);
      const value = !needsValue ? '<span></span>' : source?.options?.length
        ? `<select class="fms-in" data-cond="${path}" data-cond-field="value" ${many ? `multiple size="${Math.min(4, source.options.length)}" style="height:auto;padding:4px" title="Hold Ctrl or Cmd to pick several"` : ''}>${source.options.map((option) => `<option value="${esc(option.value)}" ${chosen.includes(String(option.value)) ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>`
        : `<input class="fms-in" data-cond="${path}" data-cond-field="value" value="${esc(many ? chosen.join(', ') : condition.value ?? '')}" placeholder="${many ? 'Values, separated by commas' : 'Value'}">`;
      return `<div class="fms-cond">${picker}<select class="fms-in" data-cond="${path}" data-cond-field="op">${OPS.map(([op, label]) => `<option value="${op}" ${condition.op === op ? 'selected' : ''}>${label}</option>`).join('')}</select>${value}</div>`;
    }

    // --- Build tab -----------------------------------------------------------
    function blockSummary(item){
      if (item.kind === 'contact') return ['name', 'email', 'phone'].filter((key) => item.fields?.[key]?.enabled !== false).join(', ');
      if (item.kind === 'select' || item.kind === 'multi_select') return `${item.options.length} choice${item.options.length === 1 ? '' : 's'}`;
      if (item.kind === 'appointment') return state.context.appointment_types.find((type) => type.id === item.preset_id)?.label || 'Choose an appointment type';
      if (item.kind === 'property_measurement') return state.context.measurement_sources.find((source) => source.id === item.source)?.label || '';
      return kindMeta(item.kind).label;
    }
    function blockEditor(item, base, stepIndex){
      const parts = [];
      if (item.kind === 'content') {
        parts.push(field('Heading', input(`${base}.heading`)), field('Text', area(`${base}.body`)), field('Image URL', input(`${base}.image_url`, 'placeholder="https://\u2026"')));
      } else if (item.kind === 'consent') {
        parts.push(field('Checkbox text', area(`${base}.label`), 'Visitors must check this to submit.'));
      } else if (item.kind === 'contact') {
        parts.push(`<div class="fms-field"><span>Fields</span>${['name', 'email', 'phone'].map((key) => `<div class="fms-two">${check(`${base}.fields.${key}.enabled`, `Ask for ${key}`, true)}${item.fields[key].enabled ? check(`${base}.fields.${key}.required`, 'Required') : '<span></span>'}</div>`).join('')}</div>`);
      } else {
        parts.push(field(item.kind === 'property_measurement' ? 'Title' : 'Question', input(`${base}.label`)));
        if (item.kind !== 'property_measurement') parts.push(field('Help text', input(`${base}.description`, 'placeholder="Optional"')));
      }
      if (['text', 'paragraph', 'address'].includes(item.kind)) parts.push(field('Placeholder', input(`${base}.placeholder`)));
      if (item.kind === 'number') parts.push(`<div class="fms-three">${field('Minimum', number(`${base}.min`))}${field('Maximum', number(`${base}.max`))}${field('Unit', input(`${base}.unit`, 'placeholder="sq ft"'))}</div>`);
      if (item.kind === 'select' || item.kind === 'multi_select') {
        parts.push(`<div class="fms-field"><span>Choices</span><div class="fms-opt head"><span>Label</span><span>Description</span><span></span></div>
          ${item.options.map((option, index) => `<div class="fms-opt"><input class="fms-in" data-path="${base}.options.${index}.label" data-option-label value="${esc(option.label)}"><input class="fms-in" data-path="${base}.options.${index}.description" value="${esc(option.description || '')}" placeholder="Optional"><button type="button" class="fms-icon-btn" data-act="option-remove" data-base="${base}" data-index="${index}" title="Remove"><i aria-hidden="true" class="fas fa-xmark"></i></button></div>`).join('')}
          <div><button type="button" class="fms-btn small" data-act="option-add" data-base="${base}"><i aria-hidden="true" class="fas fa-plus"></i> Add choice</button></div></div>`);
        parts.push(field('Show as', select(`${base}.style`, [['cards', 'Cards'], ['list', 'List'], ['dropdown', 'Dropdown']])));
      }
      if (item.kind === 'appointment') {
        const types = state.context.appointment_types;
        const chosen = types.find((type) => type.id === item.preset_id);
        parts.push(field('Appointment type', select(`${base}.preset_id`, [['', 'Choose\u2026'], ...types.map((type) => [type.id, type.bookable_online ? type.label : `${type.label} (multi-day or recurring)`, !type.bookable_online])], true),
          chosen ? `Books a ${chosen.duration_minutes}-minute visit${chosen.window_minutes > chosen.duration_minutes ? ` in a ${Math.round(chosen.window_minutes / 60 * 10) / 10}-hour arrival window` : ''}, staffed and scheduled by this appointment type's rules. Change those in Settings \u2192 Scheduling.`
            : 'Open times, duration, staffing and arrival windows come from the appointment type in Settings \u2192 Scheduling.'));
        parts.push(`<div class="fms-two">${field('Earliest booking', number(`${base}.min_notice_hours`, 'min="0" max="720"'), 'Hours of notice you need.')}${field('Book up to', number(`${base}.horizon_days`, 'min="1" max="365"'), 'Days ahead.')}</div>`);
      }
      if (item.kind === 'property_measurement') {
        parts.push(field('Measure', select(`${base}.source`, state.context.measurement_sources.map((source) => [source.id, source.label]), true), esc(state.context.measurement_sources.find((source) => source.id === item.source)?.description || '')));
        parts.push(field('Using the address from', select(`${base}.address_param`, [['', 'Choose\u2026'], ...items().filter((entry) => entry.kind === 'address').map((entry) => [entry.param, entry.label || 'Address'])]), 'The address block must come in an earlier step.'));
      }
      if (!['content', 'consent', 'contact', 'property_measurement'].includes(item.kind)) parts.push(check(`${base}.required`, 'Required'));
      parts.push(`<div class="fms-field"><span>Show this block</span>${conditionEditor(`${base}.visible_when`, answerSources(item.id))}</div>`);
      if (item.param && item.kind !== 'property_measurement' && item.kind !== 'appointment') {
        parts.push(`<details><summary class="fms-note" style="cursor:pointer">Advanced</summary><div class="fms-two" style="margin-top:10px">${field('Answer key', input(`${base}.param`, 'data-param pattern="[a-z][a-z0-9_]*"'), 'Used by pricing and conditions.')}${field('Save to project field', input(`${base}.maps_to`, 'placeholder="Custom field key"'), 'Optional. Writes the answer to this project custom field.')}</div></details>`);
      }
      parts.push(`<div class="fms-add"><button type="button" class="fms-btn small danger" data-act="item-remove" data-step="${stepIndex}" data-id="${esc(item.id)}"><i aria-hidden="true" class="fas fa-trash"></i> Remove block</button></div>`);
      return `<div class="fms-block-edit">${parts.join('')}</div>`;
    }
    function palette(stepIndex){
      const groups = [];
      for (const block of state.context.blocks) {
        let group = groups.find((entry) => entry.name === block.group);
        if (!group) groups.push(group = { name: block.group, blocks: [] });
        group.blocks.push(block);
      }
      const has = (kind) => items().some((item) => item.kind === kind);
      return `<div class="fms-palette">${groups.map((group) => `<h5>${esc(group.name)}</h5>${group.blocks.map((block) => {
        const taken = (block.kind === 'contact' || block.kind === 'appointment') && has(block.kind);
        return `<button type="button" data-act="item-add" data-step="${stepIndex}" data-kind="${esc(block.kind)}" ${!block.available || taken ? `disabled title="${taken ? 'A form can have one of these' : 'Not enabled for this organization'}"` : ''}><i aria-hidden="true" class="fas ${esc(block.icon)}"></i>${esc(block.label)}</button>`;
      }).join('')}`).join('')}</div>`;
    }
    /** Wording that belongs to the form as a whole lives in Build, as blocks like any other. */
    const WORDING = {
      '@intro': ['fa-heading', 'Introduction', () => state.draft.presentation.headline || 'Headline and opening line', () => `${field('Headline', input('presentation.headline'))}${field('Opening line', area('presentation.subheadline'))}${state.draft.presentation.layout === 'steps' && state.draft.steps.length > 1 ? field('First button', input('presentation.start_label', 'placeholder="Uses the Next label"'), 'What the button on the first step says.') : ''}`],
      '@buttons': ['fa-hand-pointer', 'Buttons and fine print', () => `${state.draft.presentation.submit_label || 'Submit'}${state.draft.presentation.fine_print ? ' \u00b7 fine print' : ''}`, () => `<div class="fms-three">${field('Next', input('presentation.next_label'))}${field('Back', input('presentation.back_label'))}${field('Submit', input('presentation.submit_label'))}</div>${field('Fine print', area('presentation.fine_print'), 'Shown under the submit button.')}`],
      '@done': ['fa-circle-check', 'After submitting', () => state.draft.presentation.success.title || 'Thank-you message', () => `<div class="fms-note">${state.draft.calculation ? 'The estimate appears between the title and the message.' : 'What visitors see once the form is sent.'}</div>${field('Title', input('presentation.success.title'))}${field('Message', area('presentation.success.body'))}<div class="fms-two">${field('Button label', input('presentation.success.cta_label', 'placeholder="Optional"'))}${field('Button link', input('presentation.success.cta_url', 'placeholder="https://\u2026"'))}</div>`]
    };
    const reveal = (id, html) => `<div class="fms-reveal" data-reveal="${state.animate === id ? 'pending' : 'in'}"><div>${html}</div></div>`;
    function wordingBlock(id){
      const [icon, title, summary, editor] = WORDING[id];
      const open = state.openItem === id;
      return `<div class="fms-block ${open ? 'open' : ''}">
        <div class="fms-block-row" role="button" tabindex="0" data-act="item-toggle" data-id="${id}">
          <i aria-hidden="true" class="k fas ${icon}"></i><span class="t"><b>${title}</b><small>${esc(summary())}</small></span>
          <i aria-hidden="true" class="fas fa-chevron-down fms-chev"></i>
        </div>
        ${open ? reveal(id, `<div class="fms-block-edit">${editor()}</div>`) : ''}
      </div>`;
    }
    function buildTab(){
      const steps = state.draft.steps;
      return `<div class="fms-card"><div class="fms-card-body">${wordingBlock('@intro')}</div></div>` + steps.map((step, stepIndex) => `<div class="fms-card" data-step-card="${esc(step.id)}">
        <div class="fms-card-head"><span class="n">${stepIndex + 1}</span>
          <input data-path="steps.${stepIndex}.title" data-step-focus="${esc(step.id)}" value="${esc(step.title)}" placeholder="Step title (optional)">
          <button type="button" class="fms-icon-btn" data-act="step-move" data-step="${stepIndex}" data-dir="-1" ${stepIndex === 0 ? 'disabled' : ''} title="Move up"><i aria-hidden="true" class="fas fa-arrow-up"></i></button>
          <button type="button" class="fms-icon-btn" data-act="step-move" data-step="${stepIndex}" data-dir="1" ${stepIndex === steps.length - 1 ? 'disabled' : ''} title="Move down"><i aria-hidden="true" class="fas fa-arrow-down"></i></button>
          <button type="button" class="fms-icon-btn" data-act="step-remove" data-step="${stepIndex}" ${steps.length === 1 ? 'disabled' : ''} title="Delete step"><i aria-hidden="true" class="fas fa-trash"></i></button>
        </div>
        <div class="fms-card-body">
          ${step.items.map((item, itemIndex) => {
            const meta = kindMeta(item.kind);
            const open = state.openItem === item.id;
            const title = item.kind === 'contact' ? 'Contact details' : item.kind === 'content' ? (item.heading || 'Text') : (item.label || meta.label);
            return `<div class="fms-block ${open ? 'open' : ''}">
              <div class="fms-block-row" role="button" tabindex="0" data-act="item-toggle" data-id="${esc(item.id)}" data-step-id="${esc(step.id)}">
                <i aria-hidden="true" class="k fas ${esc(meta.icon)}"></i><span class="t"><b>${esc(title)}</b><small>${esc(blockSummary(item))}${item.required ? ' \u00b7 Required' : ''}${item.visible_when?.length ? ' \u00b7 Conditional' : ''}</small></span>
                <button type="button" class="fms-icon-btn" data-act="item-move" data-step="${stepIndex}" data-index="${itemIndex}" data-dir="-1" ${itemIndex === 0 && stepIndex === 0 ? 'disabled' : ''} title="Move up"><i aria-hidden="true" class="fas fa-arrow-up"></i></button>
                <button type="button" class="fms-icon-btn" data-act="item-move" data-step="${stepIndex}" data-index="${itemIndex}" data-dir="1" ${itemIndex === step.items.length - 1 && stepIndex === steps.length - 1 ? 'disabled' : ''} title="Move down"><i aria-hidden="true" class="fas fa-arrow-down"></i></button>
                <i aria-hidden="true" class="fas fa-chevron-down fms-chev"></i>
              </div>
              ${open ? reveal(item.id, blockEditor(item, `steps.${stepIndex}.items.${itemIndex}`, stepIndex)) : ''}
            </div>`;
          }).join('') || '<div class="fms-note">This step is empty. Add a block below.</div>'}
          ${state.palette === step.id ? palette(stepIndex) : `<div class="fms-add"><button type="button" class="fms-btn small" data-act="palette" data-step-id="${esc(step.id)}"><i aria-hidden="true" class="fas fa-plus"></i> Add block</button></div>`}
        </div>
      </div>`).join('') + `<div style="margin-bottom:12px"><button type="button" class="fms-btn" data-act="step-add"><i aria-hidden="true" class="fas fa-plus"></i> Add step</button></div>
      <div class="fms-card"><div class="fms-card-body">${wordingBlock('@buttons')}${wordingBlock('@done')}</div></div>`;
    }
    function newItem(kind){
      const meta = kindMeta(kind);
      const used = new Set(items().map((item) => item.param).filter(Boolean));
      const usedIds = new Set(items().map((item) => item.id));
      let param = { contact: 'contact', address: 'address', appointment: 'appointment', property_measurement: 'measurement', consent: 'consent', paragraph: 'message' }[kind] || 'question';
      for (let index = 2; used.has(param); index += 1) param = `${param.replace(/_\d+$/, '')}_${index}`;
      let id = param;
      while (usedIds.has(id)) id = uid(kind);
      const item = { id, kind, description: '', placeholder: '', options: [], visible_when: [], maps_to: '', fields: { name: { enabled: true, required: true }, email: { enabled: true, required: false }, phone: { enabled: true, required: true } }, min_notice_hours: 2, horizon_days: 45, label: { contact: '', content: '', consent: 'I agree to be contacted about my request.', appointment: 'Choose a day and time', address: 'Address', property_measurement: 'Measurements' }[kind] ?? 'New question', required: kind === 'appointment' || kind === 'consent' };
      if (meta.writes) { item.param = param; if (QUESTION_KINDS.has(kind)) autoKeys.add(id); }
      if (kind === 'select' || kind === 'multi_select') item.options = [{ value: 'option_1', label: 'Option 1' }, { value: 'option_2', label: 'Option 2' }];
      if (kind === 'appointment') item.preset_id = state.context.appointment_types.find((type) => type.bookable_online)?.id || '';
      if (kind === 'property_measurement') { item.source = state.context.measurement_sources[0]?.id || ''; item.address_param = items().find((entry) => entry.kind === 'address')?.param; }
      if (kind === 'content') item.heading = 'Heading';
      return item;
    }

    // --- Pricing tab ---------------------------------------------------------
    function pricingTab(){
      const calculation = state.draft.calculation;
      if (!calculation) {
        return `<div class="fms-section"><h4>Instant estimate</h4><p>Show visitors a price range as soon as they submit, calculated from their answers and your price table. The lead and its estimate land on the project together.</p>
          <div><button type="button" class="fms-btn primary" data-act="pricing-on"><i aria-hidden="true" class="fas fa-plus"></i> Add an estimate</button></div></div>`;
      }
      if (calculation.mode === 'code') {
        return `<div class="fms-section"><h4>Custom calculation</h4><p>JavaScript that runs in the document-module sandbox. It receives <code>inputs</code> (the answers) and <code>parameters</code>, and returns <code>{ outputs: { estimate: { currency, low, high, options } } }</code>.</p>
          ${field('Code', `<textarea class="fms-in fms-code" data-path="calculation.source" spellcheck="false">${esc(calculation.source)}</textarea>`)}
          ${field('Parameters (JSON)', `<textarea class="fms-in fms-code" style="min-height:110px" data-json="calculation.parameters" spellcheck="false">${esc(JSON.stringify(calculation.parameters, null, 2))}</textarea>`)}
          <div class="fms-add"><button type="button" class="fms-btn small" data-act="pricing-table">Use a price table instead</button><button type="button" class="fms-btn small danger" data-act="pricing-off">Remove estimate</button></div></div>`;
      }
      const pricing = calculation.pricing;
      const sources = answerSources();
      const quantities = sources.filter((source) => source.kind === 'number');
      const base = 'calculation.pricing';
      return `<div class="fms-section"><h4>What is priced</h4><p>Pick the answer that sets the size of the job. Each option below is priced per unit of it, or leave it flat.</p>
          ${field('Priced by', select(`${base}.quantity.param`, [['', 'Nothing \u2014 flat prices'], ...quantities.map((source) => [source.param, source.label])], true))}
          ${pricing.quantity.param ? `<div class="fms-three">${field('Shown as', input(`${base}.quantity.label`))}${field('Unit', input(`${base}.quantity.unit`, 'placeholder="sq ft"'))}${field('Typical size', number(`${base}.quantity.fallback`, 'min="0"'), 'Used when it cannot be measured.')}</div>` : ''}
        </div>
        <div class="fms-section"><h4>Options and prices</h4><p>Each option is shown to the visitor with its own range${pricing.quantity.param ? `: low and high price per ${esc(pricing.quantity.unit || 'unit')}` : ''}.</p>
          <div class="fms-price head"><span>Option</span><span>Low ${pricing.quantity.param ? 'rate' : 'price'}</span><span>High ${pricing.quantity.param ? 'rate' : 'price'}</span><span></span></div>
          ${pricing.options.map((option, index) => {
            const low = pricing.quantity.param ? 'low_rate' : 'flat_low';
            const high = pricing.quantity.param ? 'high_rate' : 'flat_high';
            return `<div class="fms-price"><input class="fms-in" data-path="${base}.options.${index}.label" value="${esc(option.label)}">${number(`${base}.options.${index}.${low}`, 'min="0" step="0.01"')}${number(`${base}.options.${index}.${high}`, 'min="0" step="0.01"')}<button type="button" class="fms-icon-btn" data-act="price-remove" data-index="${index}" ${pricing.options.length === 1 ? 'disabled' : ''} title="Remove"><i aria-hidden="true" class="fas fa-xmark"></i></button></div>
              <details style="margin:-2px 0 4px"><summary class="fms-note" style="cursor:pointer">Description, minimum and when to offer it</summary><div style="display:grid;gap:8px;margin-top:8px">${input(`${base}.options.${index}.description`, 'placeholder="Short description shown to the visitor"')}<div class="fms-two">${field('Minimum price', number(`${base}.options.${index}.minimum`, 'min="0"'))}<div class="fms-field"><span>Offer this option</span>${conditionEditor(`${base}.options.${index}.visible_when`, sources)}</div></div></div></details>`;
          }).join('')}
          <div><button type="button" class="fms-btn small" data-act="price-add"><i aria-hidden="true" class="fas fa-plus"></i> Add option</button></div>
        </div>
        <div class="fms-section"><h4>Adjustments</h4><p>Raise or lower every option by a percentage when an answer or measurement matches.</p>
          ${pricing.adjustments.map((adjustment, index) => `<div style="display:grid;gap:6px;padding:10px;border:1px solid #eaecf0;border-radius:10px"><div class="fms-price" style="grid-template-columns:minmax(0,1.5fr) 110px 28px"><input class="fms-in" data-path="${base}.adjustments.${index}.label" value="${esc(adjustment.label)}">${number(`${base}.adjustments.${index}.percent`, 'step="1" title="Percent"')}<button type="button" class="fms-icon-btn" data-act="adjust-remove" data-index="${index}" title="Remove"><i aria-hidden="true" class="fas fa-xmark"></i></button></div>${conditionEditor(`${base}.adjustments.${index}.when`, sources)}</div>`).join('')}
          <div><button type="button" class="fms-btn small" data-act="adjust-add"><i aria-hidden="true" class="fas fa-plus"></i> Add adjustment</button></div>
        </div>
        <div class="fms-section"><h4>Presentation</h4>
          <div class="fms-three">${field('Currency', input(`${base}.currency`, 'maxlength="3" style="text-transform:uppercase"'))}${field('Round to', number(`${base}.round_to`, 'min="1"'))}${pricing.quantity.param ? field('Waste %', number(`${base}.quantity.waste_percent`, 'min="0" max="100"')) : '<span></span>'}</div>
          ${field('Disclaimer', area(`${base}.disclaimer`))}
          <div class="fms-note">Try it in the preview: fill the form in and submit to see the estimate. Nothing is saved or sent.</div>
          <div class="fms-add"><button type="button" class="fms-btn small" data-act="pricing-code">Advanced: write the calculation in code</button><button type="button" class="fms-btn small danger" data-act="pricing-off">Remove estimate</button></div>
        </div>`;
    }

    // --- Style, settings -------------------------------------------------------
    function styleTab(){
      const style = state.draft.presentation.style;
      const shown = effectiveDraft().presentation.style;
      const color = (path, label, value) => field(label, `<span class="fms-color"><input type="color" data-path="${path}" data-brand-color value="${esc(value)}"><input class="fms-in" data-path="${path}" data-hex data-brand-color value="${esc(value)}" maxlength="7"></span>`);
      const ownFont = style.use_company_font === false;
      return `<div class="fms-section"><h4>Colors</h4><p>${style.use_company_colors ? 'These are your company colors. Change any of them to give this form its own.' : 'This form has its own colors.'}</p>
          <div class="fms-three">${color('presentation.style.primary_color', 'Accent', shown.primary_color)}${color('presentation.style.text_color', 'Text', style.text_color)}${color('presentation.style.background_color', 'Background', style.background_color)}</div>
          ${style.use_company_colors ? '' : '<div><button type="button" class="fms-btn small" data-act="brand-colors"><i aria-hidden="true" class="fas fa-rotate-left"></i> Revert to company colors</button></div>'}
        </div>
        <div class="fms-section"><h4>Font</h4>
          ${field('Font', `<select class="fms-in" data-font><option value="" ${ownFont ? '' : 'selected'}>Company font (${esc(companyFont())})</option>${state.context.fonts.map((font) => `<option value="${esc(font)}" ${ownFont && style.font_family === font ? 'selected' : ''}>${esc(font)}</option>`).join('')}${ownFont && !state.context.fonts.includes(style.font_family) ? `<option value="${esc(style.font_family)}" selected>${esc(style.font_family)}</option>` : ''}</select>`)}
        </div>
        <div class="fms-section"><h4>Header and shape</h4>
          <div class="fms-two">${field('Header', select('presentation.style.header', [['plain', 'Simple'], ['band', 'Color band'], ['centered', 'Centered']]))}${field('Corners', select('presentation.style.corners', [['soft', 'Soft'], ['round', 'Round'], ['square', 'Square']]))}</div>
          ${check('presentation.style.logo_enabled', 'Show company logo')}
        </div>
        <div class="fms-section"><h4>Flow</h4>
          <div class="fms-two">${field('Steps', select('presentation.layout', [['steps', 'One step at a time'], ['page', 'Everything on one page']], true))}${state.draft.presentation.layout === 'steps' ? field('Progress', select('presentation.progress', [['bar', 'Progress bar'], ['dots', 'Dots'], ['none', 'Hidden']])) : '<span></span>'}</div>
        </div>`;
    }
    function settingsTab(){
      const settings = state.draft.settings;
      const roles = (ctx.roles || []).length ? ctx.roles : [{ id: 'inside_sales', label: 'Inside Sales' }, { id: 'sales_appointments', label: 'Sales Appointments' }];
      const staff = settings.staff ||= { enabled: false, only: false, label: '', role_ids: [] };
      // Staff entry: the form is offered in the New menu, for a person taking a caller's details.
      const staffSection = `<div class="fms-section"><h4>Staff entry</h4><p>Offer this form in the New menu, so your team can fill it in for a caller or walk-in. Saving it creates the lead, recorded as entered by them, and runs your intake rules.</p>
          ${check('settings.staff.enabled', 'Show in the New menu', true)}
          ${staff.enabled ? `${field('Menu label', input('settings.staff.label', `placeholder="${esc(state.name || 'Uses the form name')}"`), 'What the New menu calls it, such as Lead or Service call.')}
          ${check('settings.staff.only', 'Staff only (not on your website)', true)}
          <div class="fms-field"><span>Offered to</span><div class="fms-add">${roles.map((role) => `<label class="fms-check"><input type="checkbox" data-staff-role="${esc(role.id)}" ${staff.role_ids.includes(role.id) ? 'checked' : ''}>${esc(role.label)}</label>`).join('')}</div><small class="fms-note">None ticked: everyone who can create projects.</small></div>` : ''}
          ${state.form.published ? '' : '<div class="fms-note">Publish the form to put it in the New menu.</div>'}
        </div>`;
      return staffSection + (staff.enabled && staff.only ? '' : shareSection()) + `<div class="fms-section"><h4>When someone submits</h4><p>Every submission creates a lead with the answers attached${state.draft.calculation ? ', the estimate' : ''}${items().some((item) => item.kind === 'appointment') ? ' and a booked appointment' : ''}.</p>
          <div class="fms-field"><span>Notify these roles</span><div class="fms-add">${roles.map((role) => `<label class="fms-check"><input type="checkbox" data-role="${esc(role.id)}" ${settings.notify_role_ids.includes(role.id) ? 'checked' : ''}>${esc(role.label)}</label>`).join('')}</div></div>
        </div>
        <div class="fms-section"><h4>Confirmation email</h4><p>Sent to the visitor when they give an email address. Includes the estimate and appointment time when the form has them.</p>
          ${check('settings.customer_email.enabled', 'Send a confirmation email', true)}
          ${settings.customer_email.enabled ? `${field('Subject', input('settings.customer_email.subject', 'placeholder="Uses the success title"'))}${field('Opening line', area('settings.customer_email.intro', 'placeholder="Uses the success message"'))}<div class="fms-two">${field('Button label', input('settings.customer_email.cta_label', 'placeholder="Optional"'))}${field('Button link', input('settings.customer_email.cta_url', 'placeholder="https://\u2026"'))}</div>` : ''}
        </div>
        <div class="fms-section"><h4>Tracking</h4>${field('Tracking key', input('settings.tracking_key', 'placeholder="e.g. homepage-hero"'), 'Stored on each lead so you can report on where it came from.')}</div>
        <div class="fms-section"><h4>Danger zone</h4><div class="fms-add"><button type="button" class="fms-btn small" data-act="duplicate" data-id="${esc(state.form.id)}"><i aria-hidden="true" class="fas fa-copy"></i> Duplicate form</button><button type="button" class="fms-btn small danger" data-act="delete" data-id="${esc(state.form.id)}"><i aria-hidden="true" class="fas fa-trash"></i> Delete form</button></div></div>`;
    }
    const embedSrc = () => `${location.origin}/libraries/forms-embed/firstmate-forms-embed.js`;
    const shareLink = () => `${location.origin}/libraries/forms-embed/form.html?k=${encodeURIComponent(state.form.public_key)}`;
    function shareSection(){
      if (!state.form.published) return '<div class="fms-section"><h4>Embed and share</h4><p>Publish this form to get its embed code and a shareable link. You can keep editing afterwards; visitors only see changes once you publish them.</p></div>';
      const snippet = `<script src="${embedSrc()}" data-form="${state.form.public_key}"></script>`;
      return `${state.form.status === 'paused' ? '<div class="fms-issues"><b>This form is paused</b>Visitors see a notice that it is not accepting responses.</div>' : ''}
        ${state.form.has_unpublished_changes || dirty ? '<div class="fms-issues" style="color:#b54708;border-color:#fedf89;background:#fffcf5"><b>You have unpublished changes</b>Visitors still see the last published version until you publish.</div>' : ''}
        <div class="fms-section"><h4>Embed on any website</h4><p>Paste this where the form should appear. It adapts to the space it is given and never needs updating when you republish.</p>
          <div class="fms-code-box"><textarea class="fms-in" rows="3" readonly data-copy-source="embed">${esc(snippet)}</textarea><button type="button" class="fms-btn" data-act="copy" data-copy="embed"><i aria-hidden="true" class="fas fa-copy"></i> Copy</button></div></div>
        <div class="fms-section"><h4>Allowed websites</h4><p>Only these websites can show the form. Leave it empty to allow any website. The share link always works. Changes apply at once, without publishing.</p>
          <div class="fms-code-box"><textarea class="fms-in" rows="2" data-domains placeholder="example.com, *.example.com">${esc((state.form.embed?.allowed_domains || []).join(', '))}</textarea><button type="button" class="fms-btn" data-act="domains"><i aria-hidden="true" class="fas fa-check"></i> Save</button></div></div>
        <div class="fms-section"><h4>Share a link</h4><p>A hosted page for texts, emails, social posts and QR codes.</p>
          <div class="fms-code-box"><input class="fms-in" readonly data-copy-source="link" value="${esc(shareLink())}"><button type="button" class="fms-btn" data-act="copy" data-copy="link"><i aria-hidden="true" class="fas fa-copy"></i> Copy</button><a class="fms-btn" href="${esc(shareLink())}" target="_blank" rel="noopener"><i aria-hidden="true" class="fas fa-arrow-up-right-from-square"></i> Open</a></div></div>
        <div class="fms-section"><h4>On your FirstMate website</h4><p>In the website editor, this form appears under Elements. Drag it onto any page.</p></div>
        <div class="fms-section"><h4>Availability</h4>
          <div class="fms-add"><button type="button" class="fms-btn small" data-act="pause">${state.form.status === 'paused' ? '<i aria-hidden="true" class="fas fa-play"></i> Resume form' : '<i aria-hidden="true" class="fas fa-pause"></i> Pause form'}</button><button type="button" class="fms-btn small danger" data-act="rotate"><i aria-hidden="true" class="fas fa-key"></i> Reset embed code</button></div>
          <div class="fms-note">Resetting the embed code immediately turns off every existing embed and link for this form.</div></div>`;
    }

    // --- Events --------------------------------------------------------------
    async function publish(){
      const button = $e('[data-act=publish]');
      if (button) { button.disabled = true; button.textContent = 'Publishing\u2026'; }
      state.issues = [];
      if (!(await flush())) { setSave('error', state.saveError); return; }
      try {
        const wasLive = !!state.form.published;
        state.form = await track(api.publish(orgId, state.form.id, state.form.revision));
        const index = state.forms.findIndex((form) => form.id === state.form.id);
        if (index >= 0) state.forms[index] = state.form;
        refreshStatus();
        setSave('saved');
        toast(wasLive ? 'Changes published' : 'Form published', wasLive ? 'Visitors now see the latest version.' : 'Grab the embed code or link from the Share tab.', true);
        // Its embed code and link are in Settings once it is live.
        if (!wasLive) showWidget('settings'); else { renderTabs(); renderTab(); }
      } catch (error) {
        state.issues = Array.isArray(error.data?.details?.issues) && error.data.details.issues.length ? error.data.details.issues : [{ message: error.message }];
        const first = state.issues.find((issue) => issue.item_id);
        if (first) state.openItem = first.item_id;
        showWidget(first || !paneEl() ? 'build' : state.tab);
        if (paneEl()) paneEl().scrollTop = 0;
        setSave('saved');
      }
    }
    async function act(target){
      const action = target.dataset.act;
      const stepIndex = Number(target.dataset.step);
      const draft = state.draft;
      switch (action) {
        case 'menu': return tileMenu(target);
        case 'create': { target.disabled = true; await createFrom(target.dataset.template); target.disabled = false; return; }
        case 'open': return openEditor(state.forms.find((form) => form.id === target.dataset.id));
        case 'embed': return openEditor(state.forms.find((form) => form.id === target.dataset.id), 'settings');
        case 'start-tab': state.creating = target.dataset.start; return renderLibrary();
        case 'flow-open': return editFlow(target.dataset.id);
        case 'flow-blank': {
          try { const editor = await flowEditor(); return editFlow(null, { definition: editor.blankFlow(target.dataset.kind) }); }
          catch (error) { toast(T('fw_failed', 'That did not work.'), error.message, false); return; }
        }
        case 'flow-template': {
          const template = state.flowTemplates.find((entry) => entry.id === target.dataset.id);
          if (!template) return;
          const definition = clone(template.definition || {});
          definition.metadata = { ...(definition.metadata || {}), template_id: template.id, created_from: template.id };
          return editFlow(null, { definition });
        }
        case 'flow-archive': {
          const restoring = target.dataset.archived === '1';
          const flow = state.flows.find((entry) => entry.id === target.dataset.id);
          if (!flow) return;
          if (!restoring) {
            const question = T('fw_archive_confirm', 'Archive "{name}"? It leaves the New menu and is no longer offered; runs already made keep it.', { name: flow.name || flow.id });
            if (!(await (ctx.confirm ? ctx.confirm(question, { danger: true }) : Promise.resolve(root.confirm(question))))) return;
          }
          target.disabled = true;
          try {
            await flowsApi(`/flows/${encodeURIComponent(flow.id)}/archive`, { method: 'POST', body: { archived: !restoring } });
            root.dispatchEvent(new CustomEvent('fm:flows:changed'));
            toast(restoring ? T('fw_restored', 'Restored') : T('fw_archived_done', 'Archived'), flow.name || '', true);
            await loadFlows(); renderLibrary();
          } catch (error) { target.disabled = false; toast(T('fw_failed', 'That did not work.'), error.message, false); }
          return;
        }
        case 'back': await flush(); ctx.onNavigate?.(''); return load();
        case 'publish': return publish();
        case 'duplicate': {
          await flush();
          try { const copy = await api.duplicate(orgId, target.dataset.id); state.forms.unshift(copy); toast('Form duplicated', copy.name, true); openEditor(copy); }
          catch (error) { toast('Could not duplicate', error.message, false); }
          return;
        }
        case 'delete': {
          const form = state.forms.find((entry) => entry.id === target.dataset.id);
          if (!form || !(await ctx.confirm?.(`Delete "${form.name}"? ${form.published ? 'Every embed and link for it stops working. ' : ''}Leads it already created are kept.`, { title: 'Delete form', okLabel: 'Delete' }))) return;
          try { clearTimeout(saveTimer); dirty = false; await api.remove(orgId, form.id); state.forms = state.forms.filter((entry) => entry.id !== form.id); toast('Form deleted', form.name, true); ctx.onNavigate?.(''); renderLibrary(); }
          catch (error) { toast('Could not delete', error.message, false); }
          return;
        }
        case 'pause': {
          await flush();
          try { state.form = await track(api.update(orgId, state.form.id, { enabled: state.form.status === 'paused' })); refreshStatus(); renderTab(); }
          catch (error) { toast('Could not update', error.message, false); }
          return;
        }
        case 'domains': {
          const value = $e('[data-domains]')?.value || '';
          try { state.form = await track(api.update(orgId, state.form.id, { embed: { allowed_domains: value } })); renderTab(); toast('Allowed websites saved', (state.form.embed?.allowed_domains || []).length ? 'Only those websites can show this form.' : 'Any website can show this form.', true); }
          catch (error) { toast('Could not save', error.message, false); }
          return;
        }
        case 'rotate': {
          if (!(await ctx.confirm?.('Reset the embed code? Every existing embed and link for this form stops working until you replace it with the new one.', { title: 'Reset embed code', okLabel: 'Reset' }))) return;
          await flush();
          try { state.form = await track(api.rotateKey(orgId, state.form.id)); renderTab(); toast('Embed code reset', 'Update your website with the new code.', true); }
          catch (error) { toast('Could not reset', error.message, false); }
          return;
        }
        case 'copy': {
          const source = $e(`[data-copy-source="${target.dataset.copy}"]`);
          try { await navigator.clipboard.writeText(source.value); target.innerHTML = '<i aria-hidden="true" class="fas fa-check"></i> Copied'; setTimeout(() => { target.innerHTML = '<i aria-hidden="true" class="fas fa-copy"></i> Copy'; }, 1400); }
          catch { source.select(); }
          return;
        }
        case 'open-project': return ctx.openProject?.(target.dataset.id);
        case 'palette': state.palette = target.dataset.stepId; return renderTab();
        case 'item-toggle': {
          const closing = state.openItem === target.dataset.id;
          state.palette = '';
          if (closing) {
            // Ease the editor shut before it leaves the page.
            const block = target.closest('.fms-block');
            const open = block?.querySelector('[data-reveal]');
            if (open) { open.dataset.reveal = 'out'; block.classList.remove('open'); await new Promise((resolve) => setTimeout(resolve, 200)); }
            if (state.openItem !== target.dataset.id) return;
            state.openItem = '';
            return renderTab();
          }
          state.openItem = target.dataset.id;
          state.animate = target.dataset.id;
          renderTab();
          if (target.dataset.stepId) preview?.goToStep(target.dataset.stepId);
          return;
        }
        case 'brand-colors': {
          const style = draft.presentation.style;
          style.use_company_colors = true;
          style.text_color = '#111827';
          style.background_color = '#ffffff';
          return touch({ structure: true });
        }
        case 'item-add': {
          const item = newItem(target.dataset.kind);
          draft.steps[stepIndex].items.push(item);
          state.openItem = item.id; state.palette = '';
          touch({ structure: true });
          return preview?.goToStep(draft.steps[stepIndex].id);
        }
        case 'item-remove': {
          const step = draft.steps[stepIndex];
          step.items = step.items.filter((item) => item.id !== target.dataset.id);
          state.openItem = '';
          return touch({ structure: true });
        }
        case 'item-move': {
          const index = Number(target.dataset.index), dir = Number(target.dataset.dir);
          const step = draft.steps[stepIndex];
          const [item] = step.items.splice(index, 1);
          const next = index + dir;
          if (next < 0) draft.steps[stepIndex - 1].items.push(item);
          else if (next > step.items.length) draft.steps[stepIndex + 1].items.unshift(item);
          else step.items.splice(next, 0, item);
          return touch({ structure: true });
        }
        case 'step-add': {
          const step = { id: uid('step'), title: '', description: '', visible_when: [], items: [] };
          draft.steps.push(step);
          state.palette = step.id;
          return touch({ structure: true });
        }
        case 'step-remove': {
          if (draft.steps[stepIndex].items.length && !(await ctx.confirm?.('Delete this step and the blocks in it?', { title: 'Delete step', okLabel: 'Delete' }))) return;
          draft.steps.splice(stepIndex, 1);
          return touch({ structure: true });
        }
        case 'step-move': {
          const dir = Number(target.dataset.dir);
          const [step] = draft.steps.splice(stepIndex, 1);
          draft.steps.splice(stepIndex + dir, 0, step);
          return touch({ structure: true });
        }
        case 'option-add': {
          const options = getPath(draft, `${target.dataset.base}.options`);
          let n = options.length + 1;
          while (options.some((option) => option.value === `option_${n}`)) n += 1;
          options.push({ value: `option_${n}`, label: `Option ${n}`, description: '', image_url: '' });
          return touch({ structure: true });
        }
        case 'option-remove': getPath(draft, `${target.dataset.base}.options`).splice(Number(target.dataset.index), 1); return touch({ structure: true });
        case 'pricing-on': {
          const quantity = answerSources().find((source) => source.kind === 'number');
          draft.calculation = { mode: 'pricing', pricing: { currency: 'USD', quantity: { param: quantity?.param || '', label: quantity ? clean(quantity.label).replace(/ \(measured\)$/, '') : 'Quantity', unit: quantity?.unit || '', fallback: 0, waste_percent: 0 }, options: [{ id: 'standard', label: 'Standard', description: '', low_rate: 0, high_rate: 0, flat_low: 0, flat_high: 0, minimum: 0, visible_when: [] }], adjustments: [], round_to: 50, disclaimer: 'This is a preliminary estimate. Final pricing is confirmed after we review the details with you.' } };
          return touch({ structure: true });
        }
        case 'pricing-off': {
          if (!(await ctx.confirm?.('Remove the estimate from this form? The price table is discarded.', { title: 'Remove estimate', okLabel: 'Remove' }))) return;
          draft.calculation = null;
          renderTabs();
          return touch({ structure: true });
        }
        case 'pricing-code': {
          if (!(await ctx.confirm?.('Switch to a custom calculation? The price table is replaced by code you maintain.', { title: 'Custom calculation', okLabel: 'Switch' }))) return;
          draft.calculation = { mode: 'code', parameters: { currency: draft.calculation.pricing.currency, rate_low: 4, rate_high: 6 }, source: "// inputs: the visitor's answers. parameters: the JSON below.\nconst size = Number(inputs.size) || 0;\nif (!size) throw new Error('A size is required.');\nreturn { outputs: { estimate: {\n  currency: parameters.currency,\n  low: Math.round(size * parameters.rate_low),\n  high: Math.round(size * parameters.rate_high)\n} } };\n" };
          return touch({ structure: true });
        }
        case 'pricing-table': draft.calculation = null; return act({ dataset: { act: 'pricing-on' } });
        case 'price-add': draft.calculation.pricing.options.push({ id: uid('option'), label: 'New option', description: '', low_rate: 0, high_rate: 0, flat_low: 0, flat_high: 0, minimum: 0, visible_when: [] }); return touch({ structure: true });
        case 'price-remove': draft.calculation.pricing.options.splice(Number(target.dataset.index), 1); return touch({ structure: true });
        case 'adjust-add': draft.calculation.pricing.adjustments.push({ id: uid('adjust'), label: 'Adjustment', percent: 10, when: [] }); return touch({ structure: true });
        case 'adjust-remove': draft.calculation.pricing.adjustments.splice(Number(target.dataset.index), 1); return touch({ structure: true });
      }
    }
    function onClick(event){
      const tab = event.target.closest('[data-fms-tab]');
      if (tab) { if (tab.dataset.fmsTab !== state.tab) showWidget(tab.dataset.fmsTab); return; }
      const target = event.target.closest('[data-act]');
      if (!target || target.disabled || !event.currentTarget.contains(target)) return;
      // Controls inside a row act on their own; the row itself opens.
      if (['open', 'flow-open', 'item-toggle'].includes(target.dataset.act) && event.target.closest('button,a,input,select,textarea') && event.target.closest('button,a,input,select,textarea') !== target) return;
      event.preventDefault();
      void act(target);
    }
    function onKey(event){
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[role=button][data-act]')) { event.preventDefault(); void act(event.target); }
    }
    function onInput(event){
      const el = event.target;
      // Blurring a field fires "change" with nothing new. Skipping those keeps the preview from
      // repainting under a click the user has just made in it.
      if (el.matches('[data-flows-archived]')) { if (event.type !== 'change') return; state.flowsArchived = el.checked; void loadFlows().then(() => { if (state.view === 'library' && !destroyed) renderLibrary(); }); return; }
      if (el.matches('[data-name]')) { if (state.name === el.value) return; state.name = el.value; return touch(); }
      if (state.view !== 'editor') return;
      if (el.dataset.font !== undefined) {
        if (event.type !== 'change') return;
        const style = state.draft.presentation.style;
        style.use_company_font = !el.value;
        if (el.value) style.font_family = el.value;
        return touch();
      }
      if (el.dataset.staffRole) {
        const staff = state.draft.settings.staff ||= { enabled: false, only: false, label: '', role_ids: [] };
        const roles = new Set(staff.role_ids);
        if (roles.has(el.dataset.staffRole) === el.checked) return;
        if (el.checked) roles.add(el.dataset.staffRole); else roles.delete(el.dataset.staffRole);
        staff.role_ids = [...roles];
        return touch();
      }
      if (el.dataset.role) {
        const roles = new Set(state.draft.settings.notify_role_ids);
        if (roles.has(el.dataset.role) === el.checked) return;
        if (el.checked) roles.add(el.dataset.role); else roles.delete(el.dataset.role);
        state.draft.settings.notify_role_ids = [...roles];
        return touch();
      }
      if (el.dataset.json) {
        try { setPath(state.draft, el.dataset.json, JSON.parse(el.value || '{}')); el.style.borderColor = ''; touch(); } catch { el.style.borderColor = '#dc2626'; }
        return;
      }
      if (el.dataset.cond) {
        if (event.type !== 'change' && el.tagName === 'SELECT') return;
        const path = el.dataset.cond;
        const conditions = getPath(state.draft, path) || [];
        const key = el.dataset.condField;
        if (key === 'param') {
          if (!el.value) setPath(state.draft, path, []);
          else {
            const source = [...answerSources()].find((entry) => entry.param === el.value);
            // Only the first rule is edited here; any further rules a template or the assistant added are kept.
            setPath(state.draft, path, [{ param: el.value, op: source?.kind === 'boolean' ? 'answered' : 'eq', ...(source?.options?.length ? { value: source.options[0].value } : source?.kind === 'boolean' ? {} : { value: '' }) }, ...conditions.slice(1)]);
          }
          return touch({ structure: true });
        }
        if (!conditions[0]) return;
        if (key === 'op') {
          conditions[0].op = el.value;
          const current = conditions[0].value;
          if (['answered', 'empty'].includes(el.value)) delete conditions[0].value;
          else if (el.value === 'in') conditions[0].value = Array.isArray(current) ? current : current === undefined || current === '' ? [] : [current];
          else if (Array.isArray(current)) conditions[0].value = current[0] ?? '';
          else if (current === undefined) conditions[0].value = '';
          if (NUMERIC_OPS.includes(el.value)) conditions[0].value = Number(conditions[0].value) || 0;
          return touch({ structure: true });
        }
        const next = conditions[0].op === 'in'
          ? (el.multiple ? [...el.selectedOptions].map((option) => option.value) : el.value.split(',').map((entry) => entry.trim()).filter(Boolean))
          : NUMERIC_OPS.includes(conditions[0].op) ? Number(el.value) || 0 : el.value;
        if (JSON.stringify(conditions[0].value) === JSON.stringify(next)) return;
        conditions[0].value = next;
        return touch();
      }
      const path = el.dataset.path;
      if (!path) return;
      if (el.tagName === 'SELECT' && event.type !== 'change') return;
      let value = el.dataset.type === 'bool' ? el.checked : el.dataset.type === 'number' ? (el.value === '' ? undefined : Number(el.value)) : el.value;
      if (el.dataset.type === 'number' && value !== undefined && !Number.isFinite(value)) return;
      if (el.dataset.hex !== undefined && !/^#[0-9a-f]{6}$/i.test(value)) return;
      if (el.type === 'color') { const hex = el.parentElement.querySelector('[data-hex]'); if (hex) hex.value = value; }
      if (path.endsWith('.currency')) value = clean(value).toUpperCase();
      if (el.dataset.param !== undefined) {
        // Renaming an answer key keeps conditions and pricing that point at it working.
        const next = slug(value, '');
        const previous = getPath(state.draft, path);
        if (!next || next === previous || items().some((item) => item.param === next)) return;
        renameParam(getPath(state.draft, path.replace(/\.param$/, '')), next);
        value = next;
      }
      // Number fields with no value fall back to the schema default rather than failing validation.
      if (value === undefined && !/\.(min|max)$/.test(path)) value = 0;
      const rerender = (el.dataset.rerender !== undefined || el.dataset.brandColor !== undefined) && event.type === 'change';
      if (getPath(state.draft, path) === value && !rerender) return;
      if (el.dataset.brandColor !== undefined) {
        // The first change to any color gives the form its own palette, starting from what is on screen.
        const style = state.draft.presentation.style;
        if (style.use_company_colors) { style.primary_color = companyColor() || style.primary_color; style.use_company_colors = false; }
        const twin = el.parentElement.querySelector(el.type === 'color' ? '[data-hex]' : '[type=color]');
        if (twin) twin.value = value;
      }
      setPath(state.draft, path, value);
      if (el.dataset.optionLabel !== undefined) {
        // Choice values follow their labels until something references them.
        const optionPath = path.replace(/\.label$/, '');
        const options = getPath(state.draft, optionPath.replace(/\.\d+$/, ''));
        const option = getPath(state.draft, optionPath);
        const next = slug(value, option.value);
        const referenced = JSON.stringify([state.draft.calculation, state.draft.steps.map((step) => [step.visible_when, step.items.map((item) => item.visible_when)])]).includes(`"value":"${option.value}"`);
        if (!referenced && !options.some((entry) => entry !== option && entry.value === next)) option.value = next;
      }
      const labelMatch = /^(steps\.\d+\.items\.\d+)\.label$/.exec(path);
      if (labelMatch) {
        const item = getPath(state.draft, labelMatch[1]);
        if (autoKeys.has(item.id)) {
          const next = slug(value, item.param);
          if (next !== item.param && !items().some((entry) => entry !== item && entry.param === next)) renameParam(item, next);
        }
      }
      touch({ structure: rerender });
      if (el.dataset.stepFocus) preview?.goToStep(el.dataset.stepFocus);
    }
    /** Renames a block's answer key and everything that points at it: conditions, pricing and measurements. */
    function renameParam(item, next){
      const previous = item.param;
      const rewrite = (node) => {
        if (Array.isArray(node)) return node.forEach(rewrite);
        if (!node || typeof node !== 'object') return;
        for (const [key, child] of Object.entries(node)) {
          if (key === 'param' && typeof child === 'string' && node !== item) {
            if (child === previous) node.param = next;
            else if (child.startsWith(`${previous}.`)) node.param = next + child.slice(previous.length);
          } else if (key === 'address_param' && child === previous) node.address_param = next;
          else rewrite(child);
        }
      };
      rewrite(state.draft);
      item.param = next;
    }
    function onFocus(event){
      const card = event.target.closest?.('[data-step-card]');
      if (card && state.view === 'editor') preview?.goToStep(card.dataset.stepCard);
    }

    async function load(){
      try {
        // Website forms need manage_company_settings on the server: where the person lacks it the list has the rest.
        const formsWanted = ctx.forms !== false && !!api;
        const [formsPart] = await Promise.all([
          formsWanted ? Promise.all([state.context || api.context(orgId), api.list(orgId)]).catch((error) => (error?.status === 403 || error?.code === 'forbidden' || ctx.flows !== false ? null : Promise.reject(error))) : null,
          loadFlows()
        ]);
        if (destroyed) return;
        state.formsAllowed = !!formsPart;
        if (formsPart) { state.context = formsPart[0]; state.forms = formsPart[1]; }
        const requested = clean(ctx.initialFormId);
        ctx.initialFormId = '';
        const form = requested && state.formsAllowed && state.forms.find((entry) => entry.id === requested);
        if (form) openEditor(form); else renderLibrary();
      } catch (error) {
        rootEl.innerHTML = `<div class="fms-loading">${esc(error.message || 'Could not load forms.')}</div>`;
      }
    }

    // The library's root and the builder's full-screen layer listen the same way.
    const LISTENERS = { click: onClick, keydown: onKey, input: onInput, change: onInput, focusin: onFocus };
    for (const [type, listener] of Object.entries(LISTENERS)) rootEl.addEventListener(type, listener);
    const beforeUnload = () => { if (dirty) void flush(); };
    root.addEventListener('beforeunload', beforeUnload);
    const controller = {
      /** Templates' New: what it makes, for its New workspace; `create()` is New without it (the starting points). */
      makeOptions,
      create: openStartsDialog,
      destroy(){
        destroyed = true;
        if (dirty) void flush();
        closeBuilder();
        root.removeEventListener('beforeunload', beforeUnload);
        controllers.delete(host);
      }
    };
    controllers.set(host, controller);
    if (!api && ctx.flows === false) rootEl.innerHTML = '<div class="fms-loading">Forms are unavailable in this session.</div>';
    else loaded = load();
    return controller;
  }

  root.FirstMateFormsSettings = { mount };
  root.FirstMateFormsAndWorkflows = root.FirstMateFormsSettings;
})(window);

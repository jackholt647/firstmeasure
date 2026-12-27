/* public/libraries/apps/invoices/app.js
 * Global Invoices tab: org-wide outstanding invoices with aging, projects that
 * still need billing, quick invoice send, and payment/production-hold controls.
 * Data comes entirely from the payments module; every status shown here is
 * derived server-side from payment obligations — nothing is persisted per-view.
 */
(function(){
  const Portal = window.Portal;
  const runtime = window.FirstMateEmbeddableApps;
  if (!Portal || !runtime?.registerApp) return;
  // The portal page also loads this file by itself, without its manifest bundles: the document viewer (GP-69) is
  // loaded on first use when it is not already on the page.
  const SCRIPT_URL = document.currentScript?.src || '';
  const VIEWER_SRC = '../../doc-viewer/firstmate-doc-viewer.js?v=20261119-gp69';
  let viewerLoading = null;
  // Generate Invoice's player (GP-531), loaded on first use.
  const AGENTIC_SRC = '../../flows/agentic.js?v=20261205-gp531';
  let agenticLoading = null;
  // Batch invoicing (docs/architecture/batch-invoicing.md), loaded on first use.
  const BATCH_SRC = './batch.js?v=20261204-batch1';
  let batchLoading = null;
  function ensureBatchLibrary(){
    if (window.FirstMateInvoiceBatch?.open) return Promise.resolve(true);
    batchLoading ||= new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = SCRIPT_URL ? new URL(BATCH_SRC, SCRIPT_URL).href : '/libraries/apps/invoices/batch.js?v=20261204-batch1';
      script.onload = () => resolve(!!window.FirstMateInvoiceBatch?.open);
      script.onerror = () => { batchLoading = null; resolve(false); };
      document.head.appendChild(script);
    });
    return batchLoading;
  }
  // The batch words this file draws itself (the rest are in batch.js), namespace `invoices-batch`.
  const BT = (key, fallback, values) => {
    try { const text = globalThis.PlatformLanguage?.text?.('invoices-batch', key, fallback, values || {}); if (text != null) return String(text); } catch (_) { /* English */ }
    return String(fallback).replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? '');
  };
  function ensureViewerLibrary(){
    if (window.FMDocViewer?.open) return Promise.resolve(true);
    if (viewerLoading) return viewerLoading;
    viewerLoading = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = SCRIPT_URL ? new URL(VIEWER_SRC, SCRIPT_URL).href : '/libraries/doc-viewer/firstmate-doc-viewer.js?v=20261119-gp69';
      script.onload = () => resolve(!!window.FMDocViewer?.open);
      script.onerror = () => { viewerLoading = null; resolve(false); };
      document.head.appendChild(script);
    });
    return viewerLoading;
  }

  const util = Portal.util || {};
  const esc = util.escapeHtml || ((value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  }[match])));
  const injectCSS = util.injectCSS || (() => {});
  const showToast = Portal.ui?.showToast || (() => {});

  function clean(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  }
  function object(value){ return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function array(value){ return Array.isArray(value) ? value : []; }
  function money(cents){
    return new Intl.NumberFormat((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { style:'currency', currency:'USD', maximumFractionDigits:(Number(cents) || 0) % 100 === 0 ? 0 : 2 }).format((Number(cents) || 0) / 100);
  }
  function shortDate(value){
    const text = clean(value);
    if (!text) return '—';
    const date = new Date(text.length === 10 ? `${text}T12:00:00` : text);
    return Number.isNaN(date.getTime()) ? text : date.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' });
  }
  function statusLabel(status){
    const text = clean(status, 'draft');
    return text === 'partially_paid' ? 'Partial' : text.charAt(0).toUpperCase() + text.slice(1).replace(/_/g, ' ');
  }
  function daysPast(dueDate){
    const due = Date.parse(`${clean(dueDate)}T00:00:00`);
    if (!Number.isFinite(due)) return 0;
    return Math.floor((Date.now() - due) / 86400000);
  }

  const VIEWS = ['outstanding', 'needs_invoicing', 'history'];
  const OUTSTANDING_STATUSES = ['draft', 'due', 'overdue', 'partially_paid'];

  function injectStyles(){
    injectCSS('invoices-tab-css', `
      .inv-shell{box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;background:transparent;color:#101828}
      .inv-shell *{box-sizing:border-box}
      .inv-top{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:18px 22px 0}
      .inv-heading{display:flex;align-items:center;gap:11px;min-width:0}
      .inv-heading>i{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:0 0 auto;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .inv-heading h1{margin:0;font-size:26px;line-height:36px;font-weight:1000;letter-spacing:-.3px}
      .inv-mobile-title{display:none}
      .inv-embedded .inv-heading{display:none}
      .inv-actions{display:flex;align-items:center;gap:10px;margin-left:auto;flex-wrap:wrap;justify-content:flex-end}
      /* GP-60: the view switch is My Projects' (.v-view-switch): one bordered group, the chosen view tinted in the primary colour. */
      .inv-switch{flex-shrink:0;display:flex;border:1px solid #d0d5dd;border-radius:10px;overflow:hidden;background:#fff}
      .inv-switch button{height:36px;border:0;border-radius:0;background:#fff;color:#667085;padding:0 12px;font:inherit;font-size:12px;font-weight:900;white-space:nowrap;cursor:pointer;display:inline-flex;align-items:center;gap:8px;transition:background .16s ease,color .16s ease}
      .inv-switch button+button{border-left:1px solid #eaecf0}
      .inv-switch button:hover{background:#f8fafc;color:var(--primary-readable,var(--primary,#d93025))}
      .inv-switch button.active{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .inv-count{min-width:18px;padding:1px 6px;border-radius:999px;background:#eef2f6;color:#344054;font-size:10px;font-weight:1000;line-height:16px;text-align:center}
      .inv-switch button.active .inv-count{background:rgba(var(--primary-rgb,217,48,37),.14);color:var(--primary-readable,var(--primary,#d93025))}
      .inv-new{height:38px;padding:0 13px;border-radius:10px}
      .inv-setup{flex:0 0 auto;display:flex;align-items:center;gap:12px;margin:14px 22px 0;padding:10px 12px 10px 14px;border:1px solid #f2ca72;border-radius:12px;background:#fffaeb;color:#794c00}
      .inv-setup>i{flex:0 0 auto;font-size:15px}
      .inv-setup span{flex:1;min-width:0;font-size:12.5px;font-weight:700;line-height:1.4}
      .inv-setup span strong{display:block;color:#101828;font-size:13px;font-weight:900}
      .inv-setup span small{display:block;font-size:inherit}
      .inv-setup .inv-btn{flex:0 0 auto}
      .inv-modal .inv-setup{margin:0}
      .inv-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:7px 13px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#344054;font-size:12px;font-weight:900;cursor:pointer}
      .inv-btn:disabled{opacity:.55;cursor:default}
      .inv-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .inv-btn.subtle{border-color:transparent;background:transparent}
      .inv-cards{flex:0 0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;padding:14px 22px 0}
      .inv-card{border:1px solid #e4e7ec;border-radius:13px;background:#fff;padding:13px 15px}
      .inv-card span{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em}
      .inv-card-n{flex:0 0 auto;min-width:18px;padding:1px 6px;border-radius:999px;background:#eef2f6;color:#344054;font-size:10px;font-weight:1000;line-height:16px;letter-spacing:0;text-align:center}
      .inv-card strong{display:block;margin-top:6px;font-size:21px}
      .inv-card.alert strong{color:#b42318}
      .inv-card.hold strong{color:#93370d}
      .inv-filters-row{flex:0 0 auto;display:flex;align-items:center;gap:14px;padding:14px 22px 0}
      .inv-filters{display:inline-flex;gap:6px;flex-wrap:wrap}
      .inv-chip{border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;padding:6px 12px;font-size:11px;font-weight:900;cursor:pointer}
      .inv-chip:hover{border-color:rgba(var(--primary-rgb,217,48,37),.35);color:var(--primary-readable,var(--primary,#d93025))}
      .inv-chip.active{border-color:rgba(var(--primary-rgb,217,48,37),.35);background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .inv-body{flex:1;min-height:0;overflow:auto;padding:14px 22px 24px}
      .inv-table{width:100%;border-collapse:separate;border-spacing:0;background:#fff;border:1px solid #e4e7ec;border-radius:13px;overflow:hidden}
      .inv-table th{position:sticky;top:0;background:#f9fafb;color:#475467;text-align:left;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;padding:11px 12px;border-bottom:1px solid #e4e7ec}
      .inv-table td{padding:12px;border-bottom:1px solid #f2f4f7;font-size:12.5px;vertical-align:middle}
      .inv-table tr:last-child td{border-bottom:0}
      .inv-table tr[data-invoice]{cursor:pointer}
      .inv-table tr[data-invoice]:hover td{background:#f9fafb}
      .inv-table .num{text-align:right;font-variant-numeric:tabular-nums}
      .inv-proj strong{display:block}
      .inv-proj span{display:block;margin-top:2px;color:#667085;font-size:11px;font-weight:700}
      .inv-pill{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:4px 9px;background:#f2f4f7;color:#475467;font-size:10.5px;font-weight:1000;text-transform:capitalize;white-space:nowrap}
      .inv-pill.due{background:#eff8ff;color:#175cd3}
      .inv-pill.overdue{background:#fef3f2;color:#b42318}
      .inv-pill.partially_paid{background:#fffaeb;color:#93370d}
      .inv-pill.paid{background:#ecfdf3;color:#067647}
      .inv-pill.void{background:#f2f4f7;color:#98a2b3;text-decoration:line-through}
      .inv-hold-flag{color:#93370d;font-size:13px}
      .inv-late{display:block;margin-top:2px;color:#b42318;font-size:10px;font-weight:900}
      .inv-empty{border:1px dashed #d0d5dd;border-radius:13px;background:#fff;padding:44px 20px;text-align:center;color:#667085}
      .inv-empty i{font-size:30px;margin-bottom:10px;color:#98a2b3}
      .inv-empty strong{display:block;color:#101828;font-size:15px;margin-bottom:4px}
      .inv-groups{display:grid;gap:12px}
      .inv-group{border:1px solid #e4e7ec;border-radius:13px;background:#fff;overflow:hidden}
      .inv-group-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:14px 16px;border-bottom:1px solid #f2f4f7}
      .inv-group-head strong{font-size:14px}
      .inv-group-head .inv-proj span{margin-top:2px}
      .inv-group-head aside{display:flex;align-items:center;gap:16px}
      .inv-group-head aside div span{display:block;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase}
      .inv-group-head aside div strong{display:block;margin-top:2px;font-size:16px}
      .inv-obls{display:grid}
      .inv-obl{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid #f6f7f9;font-size:12.5px}
      .inv-obl:last-child{border-bottom:0}
      .inv-obl label{display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer}
      .inv-obl input{width:15px;height:15px;accent-color:var(--primary,#d93025)}
      .inv-obl .inv-obl-due{color:#667085;font-size:11px;font-weight:800;white-space:nowrap}
      .inv-obl .num{margin-left:auto;font-weight:900;font-variant-numeric:tabular-nums}
      .inv-shade{position:fixed;inset:0;z-index:2147483200;background:rgba(15,23,42,.55);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:18px}
      .inv-modal{width:min(560px,96vw);max-height:92vh;overflow:auto;border-radius:15px;background:#fff;box-shadow:0 28px 80px rgba(15,23,42,.4)}
      .inv-modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px;border-bottom:1px solid #eaecf0}
      .inv-modal-head strong{font-size:15px}
      .inv-modal-head button{width:32px;height:32px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;cursor:pointer}
      .inv-modal-body{padding:16px 18px;display:grid;gap:13px}
      .inv-modal-body label{display:grid;gap:5px;font-size:11px;font-weight:1000;color:#475467;text-transform:uppercase;letter-spacing:.04em}
      .inv-modal-body input[type=text],.inv-modal-body input[type=email],.inv-modal-body input[type=date],.inv-modal-body input[type=number],.inv-modal-body select,.inv-modal-body textarea{border:1px solid #d0d5dd;border-radius:9px;padding:9px 11px;font:inherit;font-size:13px}
      .inv-modal-body textarea{min-height:70px;resize:vertical}
      .inv-modal-lines{border:1px solid #eaecf0;border-radius:11px;overflow:hidden}
      .inv-modal-lines>div{display:flex;justify-content:space-between;gap:12px;padding:9px 12px;border-bottom:1px solid #f2f4f7;font-size:12.5px}
      .inv-modal-lines>div:last-child{border-bottom:0}
      .inv-modal-lines .total{background:#f9fafb;font-weight:1000}
      .inv-modal-check{display:flex !important;flex-direction:row;align-items:center;gap:9px;text-transform:none !important;font-size:12.5px !important;font-weight:800 !important;color:#344054 !important}
      .inv-modal-check input{width:15px;height:15px;accent-color:var(--primary,#d93025)}
      .inv-modal-foot{display:flex;justify-content:flex-end;gap:9px;padding:14px 18px;border-top:1px solid #eaecf0}
      .inv-detail-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
      .inv-detail-grid>div span{display:block;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase}
      .inv-detail-grid>div strong{display:block;margin-top:3px;font-size:13px}
      .inv-detail-actions{display:flex;flex-wrap:wrap;gap:8px}
      .inv-hold-note{border:1px solid #fedf89;background:#fffaeb;color:#93370d;border-radius:11px;padding:10px 12px;font-size:12px;font-weight:800;display:flex;gap:9px;align-items:flex-start}
      .inv-state{flex:1;display:flex;align-items:center;justify-content:center;color:#667085;font-weight:800;gap:10px}
      /* GP-60 phone: the portal's mobile top bar already carries the app's title and icon, so the content starts with
         one compact control row (what is shown, the view switch as icons, New invoice), the summary is one row that
         scrolls sideways, and each invoice is a card. */
      @media(max-width:820px){
        .inv-top{gap:8px;padding:12px 12px 0}
        .inv-heading{display:none}
        .inv-mobile-title{display:block;min-width:0;margin-right:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#667085;font-size:13px;font-weight:800}
        .inv-actions{flex-wrap:nowrap;gap:6px;margin-left:0}
        .inv-switch{border-radius:11px}
        .inv-switch button{position:relative;width:42px;height:38px;padding:0;justify-content:center;font-size:14px}
        .inv-switch .btn-label{display:none}
        .inv-switch .inv-count{position:absolute;top:3px;right:2px;min-width:15px;padding:0 4px;font-size:9px;line-height:14px}
        .inv-switch .inv-count[data-zero]{display:none}
        .inv-new{width:40px;height:40px;padding:0;border-radius:12px;font-size:15px}
        .inv-new .btn-label{display:none}
        .inv-setup{margin:10px 12px 0;padding:9px 10px 9px 12px;gap:10px}
        .inv-setup span small{display:none}
        .inv-setup span strong{font-size:12.5px;line-height:1.3}
        .inv-setup .inv-btn{min-height:34px;padding:6px 11px}
        .inv-cards{display:flex;gap:8px;padding:10px 12px 2px;overflow-x:auto;scroll-snap-type:x proximity;scroll-padding-inline:12px;scrollbar-width:none}
        .inv-cards::-webkit-scrollbar{display:none}
        .inv-card{flex:0 0 auto;min-width:118px;max-width:62%;padding:9px 11px;border-radius:12px;scroll-snap-align:start}
        .inv-card span{font-size:9.5px;letter-spacing:.04em;white-space:nowrap}
        .inv-card strong{margin-top:3px;font-size:17px;white-space:nowrap}
        .inv-card-n{min-width:16px;padding:0 5px;font-size:9.5px;line-height:15px}
        .inv-filters-row{padding:10px 12px 0}
        .inv-filters{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -12px;padding:0 12px}
        .inv-filters::-webkit-scrollbar{display:none}
        .inv-chip{flex:0 0 auto;white-space:nowrap}
        .inv-body{padding:10px 12px 20px}
        .inv-table,.inv-table tbody{display:block;border:0;background:transparent;border-radius:0;overflow:visible}
        .inv-table thead{display:none}
        .inv-table tr[data-invoice]{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;margin-bottom:8px;padding:11px 12px;border:1px solid #e4e7ec;border-radius:12px;background:#fff}
        .inv-table tr[data-invoice]:hover td{background:transparent}
        .inv-table td{display:block;padding:0;border:0;min-width:0}
        .inv-table td:nth-child(1){grid-column:1;grid-row:1}
        .inv-table td:nth-child(6){grid-column:2;grid-row:1;justify-self:end}
        .inv-table td:nth-child(2){grid-column:1 / -1;grid-row:2}
        .inv-table td:nth-child(5){grid-column:1;grid-row:3;align-self:end;color:#667085;font-size:11.5px;font-weight:700}
        .inv-table td:nth-child(8){grid-column:2;grid-row:3;align-self:end;font-size:14px}
        .inv-table td:is(:nth-child(3),:nth-child(4),:nth-child(7)){display:none}
        .inv-table td:nth-child(5)::before{content:attr(data-label) ' '}
        .inv-proj span{overflow-wrap:anywhere}
        .inv-group-head{padding:12px}
        .inv-group-head aside{width:100%;gap:12px}
        .inv-group-head aside .inv-btn{margin-left:auto}
        .inv-obl{flex-wrap:wrap;padding:10px 12px;row-gap:4px}
        .inv-obl label{flex:1 1 100%}
        .inv-obl .inv-obl-due{padding-left:25px}
        .inv-shade{align-items:flex-end;padding:0}
        .inv-modal{width:100%;max-height:calc(var(--fm-visual-vh,100vh) - 28px);border-radius:18px 18px 0 0;padding-bottom:env(safe-area-inset-bottom,0px);animation:invTrayUp .28s cubic-bezier(.2,.8,.2,1)}
        .inv-detail-grid{grid-template-columns:1fr 1fr}
      }
      @keyframes invTrayUp{from{transform:translateY(100%)}to{transform:none}}
      @media(prefers-reduced-motion:reduce){.inv-modal{animation:none}}
      .inv-pick-search{width:100%;border:1px solid #d0d5dd;border-radius:10px;padding:10px 12px;font:inherit;font-size:14px}
      .inv-pick-list{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;max-height:min(52vh,420px);overflow:auto;margin:0 -2px;padding:0 2px}
      .inv-pick-list h3{margin:6px 0 0;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em}
      .inv-pick{display:flex;align-items:center;gap:10px;width:100%;min-height:46px;padding:9px 12px;border:1px solid #e4e7ec;border-radius:11px;background:#fff;color:#101828;font:inherit;font-size:13px;text-align:left;cursor:pointer}
      .inv-pick .inv-proj strong{font-weight:800}
      .inv-pick:hover,.inv-pick:focus-visible{border-color:rgba(var(--primary-rgb,217,48,37),.35);background:#f8fafc;outline:none}
      .inv-pick .inv-proj{flex:1;min-width:0}
      .inv-pick .inv-proj strong,.inv-pick .inv-proj span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .inv-pick em{flex:0 0 auto;color:#067647;font-size:12px;font-style:normal;font-weight:900}
      .inv-pick>i{flex:0 0 auto;color:#98a2b3;font-size:12px}
      .inv-pick-note{margin:0;color:#667085;font-size:12px;font-weight:700;text-align:center;padding:14px 0}
      .inv-batchbar{display:flex;align-items:center;gap:12px;margin-bottom:12px;padding:12px 14px;border:1px solid rgba(var(--primary-rgb,217,48,37),.25);border-radius:13px;background:rgba(var(--primary-rgb,217,48,37),.05)}
      .inv-batchbar>i{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:0 0 auto;background:rgba(var(--primary-rgb,217,48,37),.12);color:var(--primary-readable,var(--primary,#d93025))}
      .inv-batchbar div{flex:1;min-width:0}
      .inv-batchbar strong{display:block;font-size:13.5px}
      .inv-batchbar span{display:block;margin-top:2px;color:#475467;font-size:12px;font-weight:700}
      .inv-batch-filter{flex:0 0 auto;display:flex;align-items:center;gap:10px;margin:14px 22px 0;padding:9px 10px 9px 14px;border:1px solid #d0d5dd;border-radius:12px;background:#fff;font-size:12.5px;font-weight:800;color:#344054}
      .inv-batch-filter>i{color:var(--primary-readable,var(--primary,#d93025))}
      .inv-batch-filter span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .inv-batch-filter span small{color:#667085;font-size:inherit;font-weight:700}
      @media(max-width:820px){
        .inv-batchbar{flex-wrap:wrap}
        .inv-batchbar .inv-btn{width:100%}
        .inv-batch-filter{margin:10px 12px 0}
        .inv-actions .inv-batch{width:40px;height:40px;padding:0;border-radius:12px;font-size:15px}
        .inv-actions .inv-batch .btn-label{display:none}
      }
    `);
  }

  function createApp(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    injectStyles();

    // GP-532: Financials hosts this app as its Invoices view. params.routeHome is where its route lives there
    // ({ tab:'financials', financialView:'invoices' }); params.embedded leaves out the title, under Financials' header.
    const routeHome = Object.keys(object(context.params?.routeHome)).length ? object(context.params.routeHome) : { tab:'invoices' };
    const atHome = (value) => Object.entries(routeHome).every(([key, expected]) => clean(value?.[key]) === clean(expected));
    const route = Portal.navigation?.read?.() || {};
    const state = {
      orgId:clean(context.orgId, context.currentUser?.organization_id, window.__APP?.userOrgId, window.__APP?.orgId),
      view:VIEWS.includes(clean(route.invoicesView)) ? clean(route.invoicesView) : 'outstanding',
      statusFilter:clean(route.invoicesStatus),
      invoices:[],
      summary:{},
      settings:{},
      uninvoiced:[],
      loading:true,
      error:null,
      destroyed:false,
      loadToken:0,
      loadedAt:0,
      active:false,
      paymentsReadiness:null,
      projects:null,
      openInvoiceId:atHome(route) ? clean(route.invoice) : '',
      // The batch the list is filtered to (route invoicesBatch), and the batch sheet when it is open.
      batchFilter:atHome(route) ? clean(route.invoicesBatch) : '',
      batchSheet:null
    };
    let shade = null;
    // The invoice open in the document viewer (GP-69), with the id it shows.
    let viewer = null;
    let viewerInvoiceId = '';

    const api = () => window.PaymentsAPI;
    try { globalThis.PlatformLanguage?.ensure?.(['invoices-batch']); } catch (_) { /* English */ }

    function routePatch(patch, history = 'replace'){
      if (Portal.navigation?.applying) return;
      Portal.navigation?.[history === 'push' ? 'push' : 'replace']?.({ ...routeHome, ...patch }, {
        source:'invoices-tab', ownedKeys:['invoicesView', 'invoicesStatus', 'invoice', 'invoicesBatch']
      });
    }

    async function load(options = {}){
      const token = ++state.loadToken;
      if (!options.silent) { state.loading = true; render(); }
      state.error = null;
      try {
        const [listResult, uninvoicedResult] = await Promise.all([
          api()?.invoices?.listAll?.(state.orgId),
          api()?.invoices?.uninvoiced?.(state.orgId)
        ]);
        if (state.destroyed || token !== state.loadToken) return;
        state.invoices = array(listResult?.invoices);
        state.summary = object(listResult?.summary);
        state.settings = object(listResult?.settings);
        state.uninvoiced = array(uninvoicedResult?.projects);
        state.loadedAt = Date.now();
        void loadPaymentsReadiness();
      } catch (error) {
        if (state.destroyed || token !== state.loadToken) return;
        state.error = error;
      } finally {
        if (!state.destroyed && token === state.loadToken) {
          state.loading = false;
          // A silent read patches what changed (GP-404); one that fails keeps what is drawn.
          if (options.silent && state.error && state.loadedAt) state.error = null;
          if (options.silent) refreshInPlace(); else render();
          // What the open invoice says (status, balance, which actions) follows what was just done to it.
          if (viewer && viewerInvoiceId && options.silent) viewer.refresh();
          if (state.loadedAt) void loadQuickBooksMarks(token);
        }
      }
    }

    // Which invoices are in QuickBooks: an extra read once the list is drawn, which only adds the mark to its rows.
    async function loadQuickBooksMarks(token){
      const marks = window.FirstMateQuickBooksMarks;
      if (!marks) return;
      const found = await marks.load(state.orgId, state.invoices.flatMap((invoice) => marks.keys('invoice', invoice)));
      if (state.destroyed || token !== state.loadToken || JSON.stringify(found) === JSON.stringify(state.quickBooksMarks || {})) return;
      state.quickBooksMarks = found;
      refreshInPlace();
      if (viewer && viewerInvoiceId) viewer.refresh();
    }
    const quickBooksMark = (invoice) => window.FirstMateQuickBooksMarks?.of(state.quickBooksMarks, 'invoice', invoice) || null;

    function invoiceById(id){
      return state.invoices.find((invoice) => clean(invoice.id) === clean(id)) || null;
    }
    function readyCents(){
      return state.uninvoiced.reduce((sum, group) => sum + (Number(group.ready_cents) || 0), 0);
    }
    function readyProjects(){
      return state.uninvoiced.filter((group) => (Number(group.ready_cents) || 0) > 0).length;
    }

    /* ---------- payments setup + new invoice (GP-60) ---------- */

    const hasPerm = (permission) => Portal.util?.hasPerm?.(permission) === true;
    function canCreateInvoices(){ return hasPerm('manage_projects'); }
    function canSetUpPayments(){ return hasPerm('manage_company_settings'); }

    // Online payments are not set up yet (off, no merchant account, or the application not approved), by the
    // server's readiness answer: the same reasons the Finance tab's Setup pill uses. Paused processing or a provider
    // outage is not setup, and an unknown answer is not "not set up".
    function paymentsSetupPending(){
      const readiness = state.paymentsReadiness;
      return !!readiness && readiness.ready !== true && ['online_processing_off', 'no_merchant_account', 'not_approved'].includes(clean(readiness.reason));
    }
    async function loadPaymentsReadiness(){
      if (!canSetUpPayments() || !api()?.intake?.readiness) return;
      const before = paymentsSetupPending();
      try {
        const result = await api().intake.readiness(state.orgId);
        if (state.destroyed) return;
        state.paymentsReadiness = result?.readiness && typeof result.readiness.ready === 'boolean' ? result.readiness : null;
      } catch (_) {
        return;
      }
      if (paymentsSetupPending() !== before && !state.loading) refreshInPlace();
    }
    // Only opens the payment setup (Portal.appSetup / payments-setup.js); nothing is charged from here.
    function startPaymentsSetup(){
      closeModal();
      const setup = Portal.appSetup?.has?.('platform.money')
        ? Portal.appSetup.run('platform.money')
        : window.FirstMatePaymentsSetup?.open?.({ orgId:state.orgId });
      if (!setup) {
        Portal.navigation?.navigate?.(
          { tab:'company_settings', sub:'money', settingsView:'payments', settingsEntity:'' },
          { source:'invoices-payment-setup', ownedKeys:['tab', 'sub', 'settingsView', 'settingsEntity'] }
        );
        return;
      }
      Promise.resolve(setup).finally(() => { void loadPaymentsReadiness(); });
    }
    function paymentsSetupHtml(){
      if (!canSetUpPayments() || !paymentsSetupPending()) return '';
      return `<div class="inv-setup" role="status" data-inv-setup-note><i class="fas fa-credit-card" aria-hidden="true"></i><span><strong>${(globalThis.PlatformLanguage?.htmlText("invoices","m_de6ee4c6322778","Let customers pay invoices online") ?? "Let customers pay invoices online")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("invoices","m_9970407359bd63","Set up payments so every invoice you send has a Pay button for card or bank.") ?? "Set up payments so every invoice you send has a Pay button for card or bank.")}</small></span><button type="button" class="inv-btn primary" data-inv-setup>${(globalThis.PlatformLanguage?.htmlText("invoices","m_95c81d9a92d972","Set up payments") ?? "Set up payments")}</button></div>`;
    }

    // New invoice: pick the project, then Generate Invoice (the agentic flow, flows.md "Generate Invoice") opens over
    // this tab about that project, with no project window (GP-531). A company with the assistant off gets the project's
    // Finance tab and its Generate invoice dialog (moneyView=new_invoice), so there is still one invoice editor.
    function projectRow(document){
      const data = object(document?.data);
      const id = clean(data.platform_project_id, data.base_project_id, data.id, document?.id);
      if (!id) return null;
      const contacts = array(data.contacts);
      const contact = object(contacts.find((entry) => object(entry).primary === true) || contacts[0]);
      return {
        id,
        title:clean(data.title, data.project_title, data.project_name, data.name, data.address, 'Project'),
        address:clean(data.address),
        customer:clean(object(data.customer).name, contact.name),
        updated:Date.parse(clean(data.updated_at, document?.updated_at, data.created_at)) || 0
      };
    }
    async function loadProjects(){
      if (state.projects) return state.projects;
      const result = await window.PlatformAPI?.projects?.list?.(state.orgId);
      const seen = new Set();
      state.projects = array(result?.documents).map(projectRow).filter((row) => row && !seen.has(row.id) && seen.add(row.id))
        .sort((a, b) => b.updated - a.updated);
      return state.projects;
    }
    function assistantOn(){
      // As the flow player reads it (flows/agentic.js): flags not read yet count as on.
      try {
        const flags = Portal.appFlags || window.PlatformAPI?.appFlags;
        if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return false;
      } catch (_) { /* the player says when the assistant is off */ }
      return true;
    }
    function loadAgenticPlayer(){
      if (window.FirstMateAgenticFlow?.open) return Promise.resolve(true);
      agenticLoading ||= new Promise((resolve) => {
        const tag = document.createElement('script');
        tag.src = SCRIPT_URL ? new URL(AGENTIC_SRC, SCRIPT_URL).href : '/libraries/flows/agentic.js?v=20261205-gp531';
        tag.onload = () => resolve(!!window.FirstMateAgenticFlow?.open);
        tag.onerror = () => { agenticLoading = null; resolve(false); };
        document.head.appendChild(tag);
      });
      return agenticLoading;
    }
    function openProjectInvoiceDialog(projectId){
      Portal.navigation?.navigate?.({ project:clean(projectId), projectTab:'money', moneyView:'new_invoice' }, { source:'invoices-tab-new-invoice', ownedKeys:['project', 'projectTab', 'moneyView'] });
    }
    async function openInvoiceForProject(projectId){
      closeModal();
      const id = clean(projectId);
      if (!id || state.agenticInvoice) return;
      if (!assistantOn()) { openProjectInvoiceDialog(id); return; }
      state.agenticInvoice = { opening:true };
      try {
        if (!(await loadAgenticPlayer())) throw new Error('The agentic flow player did not load.');
        state.agenticInvoice = window.FirstMateAgenticFlow.open(null, {
          orgId:state.orgId,
          flowId:'invoice_generate',
          subject:{ project_id:id },
          getContext:() => ({ projectId:id }),
          onClose:() => { state.agenticInvoice = null; if (!state.destroyed) load({ silent:true }); }
        });
      } catch (error) {
        console.warn('Generate Invoice could not open; opening the project\'s invoice dialog', error);
        state.agenticInvoice = null;
        openProjectInvoiceDialog(id);
      }
    }
    function openNewInvoice(){
      if (!canCreateInvoices()) return;
      const ready = state.uninvoiced.filter((group) => (Number(group.ready_cents) || 0) > 0);
      const modal = openModal((globalThis.PlatformLanguage?.text("invoices","m_037eec2bba8822","New invoice") ?? "New invoice"), `
        ${String(paymentsSetupHtml())}
        <input type="search" class="inv-pick-search" data-inv-pick-search placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_bb1cabbe06f3b9","Search projects, addresses or customers") ?? "Search projects, addresses or customers")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("invoices","m_a7a980ff5c5a8f","Find a project") ?? "Find a project")}" autocomplete="off">
        <div class="inv-pick-list" data-inv-pick-list><p class="inv-pick-note"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_8a6e4a83bbdc2b"," Loading projects…") ?? " Loading projects…")}</p></div>
      `, '');
      const list = modal.querySelector('[data-inv-pick-list]');
      const search = modal.querySelector('[data-inv-pick-search]');
      const row = (item, amount = '') => {
        const detail = [item.customer, item.address !== item.title ? item.address : ''].filter(Boolean).join(' · ');
        return `<button type="button" class="inv-pick" data-inv-pick="${esc(item.id)}"><span class="inv-proj"><strong>${esc(item.title)}</strong>${detail ? `<span>${esc(detail)}</span>` : ''}</span>${amount ? `<em>${esc(amount)}</em>` : ''}<i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
      };
      const draw = () => {
        const query = clean(search.value).toLowerCase();
        const matches = (item) => !query || [item.title, item.address, item.customer].some((text) => clean(text).toLowerCase().includes(query));
        const readyRows = ready.map((group) => ({ id:clean(group.project_id), title:clean(group.project_title, 'Project'), address:clean(group.project_address), customer:clean(object(group.customer).name), ready:Number(group.ready_cents) || 0 })).filter(matches);
        const readyIds = new Set(readyRows.map((item) => item.id));
        const others = (state.projects || []).filter((item) => !readyIds.has(item.id) && matches(item)).slice(0, 60);
        const parts = [];
        if (readyRows.length) parts.push(`<h3>${(globalThis.PlatformLanguage?.htmlText("invoices","m_54cfffd37995ce","Ready to bill") ?? "Ready to bill")}</h3>${readyRows.map((item) => row(item, money(item.ready))).join('')}`);
        if (others.length) parts.push(`${readyRows.length ? `<h3>${(globalThis.PlatformLanguage?.htmlText("invoices","m_cb65e06a640330","All projects") ?? "All projects")}</h3>` : ''}${others.map((item) => row(item)).join('')}`);
        if (!parts.length && state.projects) parts.push(`<p class="inv-pick-note">${(globalThis.PlatformLanguage?.htmlText("invoices","m_0e31fa9fe147f8","No matching projects.") ?? "No matching projects.")}</p>`);
        if (parts.length) list.innerHTML = parts.join('');
        list.querySelectorAll('[data-inv-pick]').forEach((button) => button.addEventListener('click', () => openInvoiceForProject(button.dataset.invPick)));
      };
      search.addEventListener('input', draw);
      modal.querySelector('[data-inv-setup]')?.addEventListener('click', () => startPaymentsSetup());
      if (ready.length) draw();
      loadProjects().then(() => { if (shade === modal) draw(); }, (error) => {
        if (shade !== modal) return;
        state.projects = null;
        if (!ready.length) list.innerHTML = `<p class="inv-pick-note">${esc(error?.message || 'Projects could not load.')}</p>`;
      });
      if (!window.matchMedia?.('(pointer: coarse)')?.matches) search.focus();
    }

    /* ---------- batch invoicing (docs/architecture/batch-invoicing.md) ---------- */

    // The sheet fills this app's panel and reads the server through PaymentsAPI; nothing here sends anything itself.
    async function openBatch(options = {}){
      if (!canCreateInvoices() || state.batchSheet?.isOpen?.()) return;
      closeModal();
      state.batchSheet = { isOpen:() => true, close(){} };
      if (!(await ensureBatchLibrary()) || state.destroyed) {
        state.batchSheet = null;
        showToast((globalThis.PlatformLanguage?.text("invoices","m_a8f5c20e1ab081","That did not work") ?? "That did not work"), 'Try again shortly.', false);
        return;
      }
      state.batchSheet = window.FirstMateInvoiceBatch.open({
        orgId:state.orgId,
        host:root,
        view:options.view,
        preselect:options.preselect,
        api:{
          candidates:(orgId) => api().invoices.batchCandidates(orgId),
          sendItem:(orgId, batchId, body) => api().invoices.batchItem(orgId, batchId, body),
          batches:(orgId) => api().invoices.batches(orgId)
        },
        canSetUpPayments:canSetUpPayments(),
        startPaymentsSetup:() => startPaymentsSetup(),
        onSent:() => { window.dispatchEvent(new CustomEvent('fm:money:updated', { detail:{ source:'invoice-batch' } })); },
        onShowBatch:(batchId) => showBatch(batchId),
        onClose:(result) => {
          state.batchSheet = null;
          if (result?.started && !state.destroyed) load({ silent:true });
        }
      });
    }
    function showBatch(batchId){
      state.batchFilter = clean(batchId);
      state.statusFilter = '';
      if (state.view === 'needs_invoicing') state.view = 'outstanding';
      routePatch({ invoicesView:state.view, invoicesStatus:null, invoicesBatch:state.batchFilter || null }, 'push');
      load({ silent:true }).then(() => render());
      render();
    }
    function batchFilterHtml(){
      if (!state.batchFilter) return '';
      const rows = state.invoices.filter((invoice) => clean(object(invoice.batch).id) === state.batchFilter);
      const first = rows.map((invoice) => clean(invoice.created_at)).filter(Boolean).sort()[0];
      const when = first ? new Date(first).toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) : '';
      const total = rows.filter((invoice) => clean(invoice.status) !== 'void').reduce((sum, invoice) => sum + (Number(invoice.total_cents) || 0), 0);
      return `<div class="inv-batch-filter" role="status" data-inv-batch-filter><i class="fas fa-layer-group" aria-hidden="true"></i><span>${esc(BT('list_batch', 'Batch'))}${when ? ` · ${esc(when)}` : ''} <small>· ${esc(BT('list_batch_count', '{count} invoices · {amount}', { count:rows.length, amount:money(total) }))}</small></span><button type="button" class="inv-btn subtle" data-inv-batches>${esc(BT('past_batches', 'Past batches'))}</button><button type="button" class="inv-btn" data-inv-batch-clear aria-label="${esc(BT('list_batch_clear', 'Show all invoices'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>`;
    }

    /* ---------- header + summary ---------- */

    function summaryCardsHtml(){
      const summary = state.summary;
      // GP-133: each card is its label with a count beside it and the dollar value; no explanatory third line.
      const card = (label, cents, count, tone) => `<div class="inv-card ${tone || ''}"><span>${label}<b class="inv-card-n">${String(Number(count) || 0)}</b></span><strong>${esc(money(cents))}</strong></div>`;
      return `<div class="inv-cards">
        ${card((globalThis.PlatformLanguage?.htmlText("invoices","m_4dbdd1ef75b232","Outstanding") ?? "Outstanding"), summary.outstanding_cents, summary.outstanding_count)}
        ${card((globalThis.PlatformLanguage?.htmlText("invoices","m_cda60f7c71e465","Overdue") ?? "Overdue"), summary.overdue_cents, summary.overdue_count, Number(summary.overdue_cents) > 0 ? 'alert' : '')}
        ${card((globalThis.PlatformLanguage?.htmlText("invoices","m_2d68d3be56a5d5","Needs invoicing") ?? "Needs invoicing"), readyCents(), readyProjects())}
        ${card((globalThis.PlatformLanguage?.htmlText("invoices","m_e342ad7e70d797","Drafts") ?? "Drafts"), summary.draft_cents, summary.draft_count)}
        ${card((globalThis.PlatformLanguage?.htmlText("invoices","m_4dd806ab820ee7","Production holds") ?? "Production holds"), summary.production_hold_cents, summary.production_hold_count, Number(summary.production_hold_count) > 0 ? 'hold' : '')}
      </div>`;
    }

    function agingChipsHtml(){
      const aging = object(state.summary.aging);
      const buckets = [
        ['', 'All'],
        ['current', `Current · ${money(object(aging.current).cents)}`],
        ['1-30', `1–30 days · ${money(object(aging.days_1_30).cents)}`],
        ['31-60', `31–60 · ${money(object(aging.days_31_60).cents)}`],
        ['61-90', `61–90 · ${money(object(aging.days_61_90).cents)}`],
        ['90+', `90+ · ${money(object(aging.days_over_90).cents)}`]
      ];
      return ("<div class=\"inv-filters\" role=\"group\" aria-label=\"" + (globalThis.PlatformLanguage?.text("invoices","m_efef896c588723","Aging filter") ?? "Aging filter") + "\">" + String(buckets.map(([key, label]) =>
        `<button type="button" class="inv-chip ${state.statusFilter === key ? 'active' : ''}" data-inv-aging="${esc(key)}">${esc(label)}</button>`).join('')) + "</div>");
    }

    function agingBucket(invoice){
      const days = daysPast(invoice.due_date);
      if (days <= 0) return 'current';
      if (days <= 30) return '1-30';
      if (days <= 60) return '31-60';
      if (days <= 90) return '61-90';
      return '90+';
    }

    /* ---------- outstanding + history tables ---------- */

    function invoiceRowsHtml(invoices){
      if (!invoices.length) {
        return `<div class="inv-empty"><i class="fas fa-file-invoice-dollar"></i><strong>${(globalThis.PlatformLanguage?.htmlText("invoices","m_68dbf82a534e40","No invoices here") ?? "No invoices here")}</strong><div>${String(state.view === 'history' ? 'Paid and voided invoices will appear here.' : 'Invoices you create or quick-send will appear here.')}</div></div>`;
      }
      return `<table class="inv-table"><thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("invoices","m_1d5ea39cc421fc","Invoice") ?? "Invoice")}</th><th>${(globalThis.PlatformLanguage?.htmlText("invoices","m_aaebd7ccba0b30","Project") ?? "Project")}</th><th>${(globalThis.PlatformLanguage?.htmlText("invoices","m_ae8e4953e07d70","Customer") ?? "Customer")}</th><th>${(globalThis.PlatformLanguage?.htmlText("invoices","m_103d1f897eea51","Issued") ?? "Issued")}</th><th>${(globalThis.PlatformLanguage?.htmlText("invoices","m_3dac4d5769efeb","Due") ?? "Due")}</th><th>${(globalThis.PlatformLanguage?.htmlText("invoices","m_1352cafa75b8da","Status") ?? "Status")}</th><th class="num">${(globalThis.PlatformLanguage?.htmlText("invoices","m_9403c7637d4905","Total") ?? "Total")}</th><th class="num">${(globalThis.PlatformLanguage?.htmlText("invoices","m_4c3d3abe22cc64","Balance") ?? "Balance")}</th></tr></thead><tbody>
        ${String(invoices.map((invoice) => {
          const project = object(invoice.project_ref);
          const customer = object(invoice.customer);
          const status = clean(invoice.status, 'draft');
          const late = status === 'overdue' ? daysPast(invoice.due_date) : 0;
          const hold = object(invoice.production_hold).enabled === true;
          return `<tr data-invoice="${esc(invoice.id)}" tabindex="0">
            <td><strong>${esc(invoice.invoice_number)}</strong>${quickBooksMark(invoice) ? ` ${window.FirstMateQuickBooksMarks.badge(quickBooksMark(invoice))}` : ''}${hold ? ` <i class="fas fa-hand inv-hold-flag" title="${(globalThis.PlatformLanguage?.htmlText("invoices","m_377b9133edb7df","Production hold") ?? "Production hold")}"></i>` : ''}</td>
            <td class="inv-proj"><strong>${esc(clean(project.title, 'Project'))}</strong><span>${esc(clean(project.address))}</span></td>
            <td>${esc(clean(customer.name, '—'))}</td>
            <td>${esc(shortDate(invoice.issue_date))}</td>
            <td data-label="${(globalThis.PlatformLanguage?.htmlText("invoices","m_3dac4d5769efeb","Due") ?? "Due")}">${esc(shortDate(invoice.due_date))}${late > 0 ? `<span class="inv-late">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("invoices","m_3102505341c544",`${v0} day${v1} late`,{v0,v1}) ?? `${v0} day${v1} late`)(late,late === 1 ? '' : 's')}</span>` : ''}</td>
            <td><span class="inv-pill ${esc(status)}">${esc(statusLabel(status))}</span></td>
            <td class="num">${esc(money(invoice.total_cents))}</td>
            <td class="num"><strong>${esc(money(invoice.balance_due_cents))}</strong></td>
          </tr>`;
        }).join(''))}
      </tbody></table>`;
    }

    function visibleInvoices(){
      // A batch shows all of its invoices, whatever their status.
      if (state.batchFilter) return state.invoices.filter((invoice) => clean(object(invoice.batch).id) === state.batchFilter);
      if (state.view === 'history') {
        return state.invoices.filter((invoice) => ['paid', 'void'].includes(clean(invoice.status)));
      }
      let rows = state.invoices.filter((invoice) => OUTSTANDING_STATUSES.includes(clean(invoice.status, 'draft')));
      if (state.statusFilter) rows = rows.filter((invoice) => agingBucket(invoice) === state.statusFilter);
      return rows;
    }

    /* ---------- needs invoicing ---------- */

    function needsInvoicingHtml(){
      if (!state.uninvoiced.length) {
        return `<div class="inv-empty"><i class="fas fa-circle-check"></i><strong>${(globalThis.PlatformLanguage?.htmlText("invoices","m_a3887b226f7a26","Everything is invoiced") ?? "Everything is invoiced")}</strong><div>${(globalThis.PlatformLanguage?.htmlText("invoices","m_aa808e0784bc06","Payments from signed proposal schedules that have not been invoiced yet will show up here.") ?? "Payments from signed proposal schedules that have not been invoiced yet will show up here.")}</div></div>`;
      }
      const readyGroups = state.uninvoiced.filter((group) => (Number(group.ready_cents) || 0) > 0);
      const batchBar = canCreateInvoices() && readyGroups.length > 1
        ? `<div class="inv-batchbar" data-inv-group="__batch"><i class="fas fa-layer-group" aria-hidden="true"></i><div><strong>${esc(BT('needs_title', '{count} projects are ready to bill · {amount}', { count:readyGroups.length, amount:money(readyCents()) }))}</strong><span>${esc(BT('needs_body', 'Check the ones to invoice, review, and send them in one go.'))}</span></div><button type="button" class="inv-btn primary" data-inv-batch><i class="fas fa-paper-plane" aria-hidden="true"></i>${esc(BT('needs_button', 'Invoice them together'))}</button></div>`
        : '';
      return `${batchBar}<div class="inv-groups">${state.uninvoiced.map((group) => {
        const customer = object(group.customer);
        const obligations = array(group.obligations);
        const ready = Number(group.ready_cents) || 0;
        return `<section class="inv-group" data-inv-group="${String(esc(group.project_id))}">
          <div class="inv-group-head">
            <div class="inv-proj"><strong>${String(esc(clean(group.project_title, 'Project')))}</strong><span>${String(esc(clean(customer.name)))}${String(clean(group.project_address) ? ` · ${esc(group.project_address)}` : '')}</span></div>
            <aside>
              <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_54cfffd37995ce","Ready to bill") ?? "Ready to bill")}</span><strong>${String(esc(money(ready)))}</strong></div>
              <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_b5ac06a4625965","Uninvoiced") ?? "Uninvoiced")}</span><strong>${String(esc(money(group.uninvoiced_cents)))}</strong></div>
              <button type="button" class="inv-btn primary" data-inv-quick="${String(esc(group.project_id))}" ${String(obligations.length ? '' : 'disabled')}><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_afe97af27aaf04"," Quick send") ?? " Quick send")}</button>
            </aside>
          </div>
          <div class="inv-obls">${String(obligations.map((obligation) => {
            const readyRow = ['due', 'overdue', 'partially_paid'].includes(clean(obligation.status));
            return `<div class="inv-obl">
              <label><input type="checkbox" data-inv-obligation="${esc(obligation.id)}" ${readyRow ? 'checked' : ''}><span>${esc(clean(obligation.label, 'Payment'))}</span></label>
              <span class="inv-obl-due">${clean(obligation.due_at) ? `Due ${esc(shortDate(obligation.due_at))}` : esc(statusLabel(clean(obligation.due_rule, 'scheduled')).replace(/_/g, ' '))}</span>
              <span class="inv-pill ${esc(clean(obligation.status))}">${esc(statusLabel(obligation.status))}</span>
              <span class="num">${esc(money(obligation.open_cents))}</span>
            </div>`;
          }).join(''))}</div>
        </section>`;
      }).join('')}</div>`;
    }

    /* ---------- modals ---------- */

    function closeModal(){
      shade?.remove();
      shade = null;
    }
    function openModal(title, bodyHtml, footHtml){
      closeModal();
      shade = document.createElement('div');
      shade.className = 'inv-shade';
      shade.innerHTML = `<div class="inv-modal" role="dialog" aria-modal="true" aria-label="${String(esc(title))}">
        <div class="inv-modal-head"><strong>${String(esc(title))}</strong><button type="button" data-inv-close aria-label="${(globalThis.PlatformLanguage?.htmlText("invoices","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button></div>
        <div class="inv-modal-body">${String(bodyHtml)}</div>
        ${String(footHtml ? `<div class="inv-modal-foot">${footHtml}</div>` : '')}
      </div>`;
      shade.addEventListener('click', (event) => { if (event.target === shade) closeModal(); });
      shade.querySelector('[data-inv-close]')?.addEventListener('click', closeModal);
      document.body.appendChild(shade);
      return shade;
    }

    async function run(button, work, successTitle, successMessage){
      if (button) button.disabled = true;
      try {
        await work();
        closeModal();
        showToast(successTitle, successMessage, true);
        await load({ silent:true });
      } catch (error) {
        if (button) button.disabled = false;
        showToast((globalThis.PlatformLanguage?.text("invoices","m_a8f5c20e1ab081","That did not work") ?? "That did not work"), error?.message || 'Try again shortly.', false);
      }
    }

    function openQuickSend(projectId){
      const group = state.uninvoiced.find((item) => clean(item.project_id) === clean(projectId));
      if (!group) return;
      const groupRoot = root.querySelector(`[data-inv-group="${CSS.escape(clean(projectId))}"]`);
      const checkedIds = Array.from(groupRoot?.querySelectorAll('[data-inv-obligation]:checked') || [])
        .map((input) => clean(input.dataset.invObligation));
      const obligations = array(group.obligations).filter((obligation) => checkedIds.includes(clean(obligation.id)));
      if (!obligations.length) { showToast((globalThis.PlatformLanguage?.text("invoices","m_d0dd7cc24f327a","Nothing selected") ?? "Nothing selected"), (globalThis.PlatformLanguage?.text("invoices","m_f32fe1266e8de8","Check at least one payment to invoice.") ?? "Check at least one payment to invoice."), false); return; }
      const total = obligations.reduce((sum, obligation) => sum + (Number(obligation.open_cents) || 0), 0);
      const customer = object(group.customer);
      const dueDays = Number(state.settings.default_due_days) || 0;
      const modal = openModal(`Invoice ${clean(group.project_title, 'project')}`, `
        <div class="inv-modal-lines">
          ${String(obligations.map((obligation) => `<div><span>${esc(clean(obligation.label, 'Payment'))}</span><strong>${esc(money(obligation.open_cents))}</strong></div>`).join(''))}
          <div class="total"><span>${((v1) => globalThis.PlatformLanguage?.htmlText("invoices","m_12a7cf8be65a45",`Invoice total${v1}`,{v1}) ?? `Invoice total${v1}`)(dueDays ? ` · due ${dueDays} day${dueDays === 1 ? '' : 's'} after issue` : ' · due on receipt')}</span><strong>${String(esc(money(total)))}</strong></div>
        </div>
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_8ea15c3c9b6b15","Send to") ?? "Send to")}<input type="email" data-inv-field="recipient" value="${String(esc(clean(customer.email)))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_f4baf1974f472e","customer@email.com") ?? "customer@email.com")}"></label>
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_1cc093ae43d736","Message (optional)") ?? "Message (optional)")}<textarea data-inv-field="message" placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_0a914652da199e","Added to the invoice email.") ?? "Added to the invoice email.")}"></textarea></label>
        <label class="inv-modal-check"><input type="checkbox" data-inv-field="portal" checked>${(globalThis.PlatformLanguage?.htmlText("invoices","m_41d5592457592e","Include a customer portal payment link") ?? "Include a customer portal payment link")}</label>
      `, `
        <button type="button" class="inv-btn" data-inv-run="draft"><i class="fas fa-file-lines"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_41345d62fd1e26"," Create draft") ?? " Create draft")}</button>
        <button type="button" class="inv-btn primary" data-inv-run="send"><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_0e86e0e0285518"," Send invoice") ?? " Send invoice")}</button>
      `);
      modal.querySelectorAll('[data-inv-run]').forEach((button) => button.addEventListener('click', () => {
        const send = button.dataset.invRun === 'send';
        const recipient = clean(modal.querySelector('[data-inv-field="recipient"]')?.value);
        if (send && !recipient) { showToast((globalThis.PlatformLanguage?.text("invoices","m_642dd51b07acb4","Recipient required") ?? "Recipient required"), (globalThis.PlatformLanguage?.text("invoices","m_6194e45b3022dc","Add a customer email address to send this invoice.") ?? "Add a customer email address to send this invoice."), false); return; }
        run(button, () => api().invoices.quick(state.orgId, projectId, {
          obligation_ids:checkedIds,
          send,
          ...(send ? { recipient } : {}),
          include_portal_link:modal.querySelector('[data-inv-field="portal"]')?.checked !== false,
          ...(clean(modal.querySelector('[data-inv-field="message"]')?.value) ? { message:clean(modal.querySelector('[data-inv-field="message"]').value) } : {})
        }), send ? 'Invoice sent' : 'Draft created', send ? `${money(total)} invoice emailed to ${recipient}.` : `${money(total)} draft invoice created.`);
      }));
    }

    function openSend(invoice, { reminder = false } = {}){
      const customer = object(invoice.customer);
      const modal = openModal(reminder ? `Payment reminder · ${clean(invoice.invoice_number)}` : `Send ${clean(invoice.invoice_number)}`, `
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_8ea15c3c9b6b15","Send to") ?? "Send to")}<input type="email" data-inv-field="recipient" value="${String(esc(clean(customer.email)))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_f4baf1974f472e","customer@email.com") ?? "customer@email.com")}"></label>
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_1cc093ae43d736","Message (optional)") ?? "Message (optional)")}<textarea data-inv-field="message">${String(reminder ? esc(`Friendly reminder: invoice ${clean(invoice.invoice_number)} for ${money(invoice.balance_due_cents)} is ${clean(invoice.status) === 'overdue' ? 'past due' : 'outstanding'}.`) : '')}</textarea></label>
        <label class="inv-modal-check"><input type="checkbox" data-inv-field="portal" checked>${(globalThis.PlatformLanguage?.htmlText("invoices","m_41d5592457592e","Include a customer portal payment link") ?? "Include a customer portal payment link")}</label>
      `, `<button type="button" class="inv-btn primary" data-inv-run="send"><i class="fas fa-paper-plane"></i> ${reminder ? 'Send reminder' : 'Send invoice'}</button>`);
      modal.querySelector('[data-inv-run="send"]')?.addEventListener('click', (event) => {
        const recipient = clean(modal.querySelector('[data-inv-field="recipient"]')?.value);
        if (!recipient) { showToast((globalThis.PlatformLanguage?.text("invoices","m_642dd51b07acb4","Recipient required") ?? "Recipient required"), (globalThis.PlatformLanguage?.text("invoices","m_60d5a9767bf392","Add a customer email address.") ?? "Add a customer email address."), false); return; }
        run(event.currentTarget, () => api().invoices.email(state.orgId, invoice.id, {
          recipient,
          include_portal_link:modal.querySelector('[data-inv-field="portal"]')?.checked !== false,
          ...(clean(modal.querySelector('[data-inv-field="message"]')?.value) ? { message:clean(modal.querySelector('[data-inv-field="message"]').value) } : {})
        }), reminder ? 'Reminder sent' : 'Invoice sent', `Emailed to ${recipient}.`);
      });
    }

    function openRecordPayment(invoice){
      const balance = Number(invoice.balance_due_cents) || 0;
      const modal = openModal(`Record payment · ${clean(invoice.invoice_number)}`, `
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_2b8c3448fa87a1","Amount") ?? "Amount")}<input type="number" data-inv-field="amount" min="0.01" step="0.01" value="${String((balance / 100).toFixed(2))}"></label>
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_6952fe71f8dc85","Method") ?? "Method")}<select data-inv-field="method"><option value="check">${(globalThis.PlatformLanguage?.htmlText("invoices","m_cc74e4e6c905ec","Check") ?? "Check")}</option><option value="cash">${(globalThis.PlatformLanguage?.htmlText("invoices","m_f758b041cf8d5c","Cash") ?? "Cash")}</option><option value="ach">${(globalThis.PlatformLanguage?.htmlText("invoices","m_cbee52f472a222","Bank transfer") ?? "Bank transfer")}</option><option value="card">${(globalThis.PlatformLanguage?.htmlText("invoices","m_1c7d0d61ca4acd","Card (offline)") ?? "Card (offline)")}</option><option value="other">${(globalThis.PlatformLanguage?.htmlText("invoices","m_4a04382820d2e1","Other") ?? "Other")}</option></select></label>
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_cc60ed0361b690","Reference / note (optional)") ?? "Reference / note (optional)")}<input type="text" data-inv-field="note" placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_486e0e4a6f4872","Check #, confirmation, etc.") ?? "Check #, confirmation, etc.")}"></label>
      `, `<button type="button" class="inv-btn primary" data-inv-run="record"><i class="fas fa-money-check-dollar"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_a7ed489b9d2e04"," Record payment") ?? " Record payment")}</button>`);
      modal.querySelector('[data-inv-run="record"]')?.addEventListener('click', (event) => {
        const amountCents = Math.round(Number(modal.querySelector('[data-inv-field="amount"]')?.value || 0) * 100);
        if (!(amountCents > 0)) { showToast((globalThis.PlatformLanguage?.text("invoices","m_8c6b93a6f46da8","Amount required") ?? "Amount required"), (globalThis.PlatformLanguage?.text("invoices","m_25db752992dcde","Enter a payment amount greater than zero.") ?? "Enter a payment amount greater than zero."), false); return; }
        run(event.currentTarget, async () => {
          // Allocate explicitly across this invoice's open obligations (in due
          // order) so the payment cannot drift to other receivables on the job.
          const open = array(invoice.obligations)
            .filter((obligation) => !['paid', 'void'].includes(clean(obligation.status)))
            .map((obligation) => ({ id:clean(obligation.id), open:Math.max(0, (Number(obligation.amount_cents) || 0) - (Number(obligation.allocated_cents) || 0)) }))
            .filter((obligation) => obligation.open > 0);
          const result = await api().payments.create(state.orgId, {
            project_id:clean(invoice.project_id),
            amount_cents:amountCents,
            kind:'customer_payment',
            allocate:false,
            method:{ type:clean(modal.querySelector('[data-inv-field="method"]')?.value, 'other') },
            notes:clean(modal.querySelector('[data-inv-field="note"]')?.value),
            metadata:{ invoice_id:clean(invoice.id) }
          });
          let remaining = amountCents;
          const allocations = [];
          for (const obligation of open) {
            if (remaining <= 0) break;
            const slice = Math.min(remaining, obligation.open);
            allocations.push({ obligation_id:obligation.id, amount_cents:slice });
            remaining -= slice;
          }
          if (allocations.length) {
            await api().payments.reallocate(state.orgId, clean(result?.payment?.id), { allocations });
          }
        }, 'Payment recorded', `${money(amountCents)} applied to ${clean(invoice.invoice_number)}.`);
      });
    }

    function openVoid(invoice){
      const modal = openModal(`Void ${clean(invoice.invoice_number)}`, `
        <p style="margin:0;color:#475467;font-size:13px;line-height:1.5">${(globalThis.PlatformLanguage?.htmlText("invoices","m_c054461f0239b3","Voiding removes this invoice from outstanding balances. Payments from the proposal schedule stay collectible and return to the needs-invoicing list.") ?? "Voiding removes this invoice from outstanding balances. Payments from the proposal schedule stay collectible and return to the needs-invoicing list.")}</p>
        <label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_da81805c527616","Reason (optional)") ?? "Reason (optional)")}<input type="text" data-inv-field="reason" placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_746208a72bcd7d","Why is this invoice being voided?") ?? "Why is this invoice being voided?")}"></label>
      `, `<button type="button" class="inv-btn primary" data-inv-run="void"><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_589d10fd2ddd52"," Void invoice") ?? " Void invoice")}</button>`);
      modal.querySelector('[data-inv-run="void"]')?.addEventListener('click', (event) => {
        run(event.currentTarget, () => api().invoices.voidInvoice(state.orgId, invoice.id, {
          reason:clean(modal.querySelector('[data-inv-field="reason"]')?.value)
        }), 'Invoice voided', `${clean(invoice.invoice_number)} was voided.`);
      });
    }

    function openHold(invoice){
      const hold = object(invoice.production_hold);
      const enabled = hold.enabled === true;
      const modal = openModal(`Production hold · ${clean(invoice.invoice_number)}`, `
        <p style="margin:0;color:#475467;font-size:13px;line-height:1.5">${enabled
          ? 'This invoice is currently holding production. Clearing the hold lets scheduled work continue.'
          : 'Flag this invoice as blocking production. The hold shows on the project and is visible to work automations until the balance clears.'}</p>
        ${enabled ? '' : `<label>${(globalThis.PlatformLanguage?.htmlText("invoices","m_63b99552978591","Note (optional)") ?? "Note (optional)")}<input type="text" data-inv-field="note" placeholder="${(globalThis.PlatformLanguage?.htmlText("invoices","m_4f27abc0733ecb","e.g. Deposit required before install") ?? "e.g. Deposit required before install")}" value="${String(esc(clean(hold.note)))}"></label>`}
      `, `<button type="button" class="inv-btn primary" data-inv-run="hold"><i class="fas fa-hand"></i> ${enabled ? 'Clear hold' : 'Hold production'}</button>`);
      modal.querySelector('[data-inv-run="hold"]')?.addEventListener('click', (event) => {
        run(event.currentTarget, () => api().invoices.setProductionHold(state.orgId, invoice.id, {
          enabled:!enabled,
          ...(enabled ? {} : { note:clean(modal.querySelector('[data-inv-field="note"]')?.value) })
        }), enabled ? 'Hold cleared' : 'Production held', enabled ? 'Work can continue on this project.' : `${clean(invoice.invoice_number)} now blocks production until paid.`);
      });
    }

    /* ---------- the invoice in the document viewer (GP-69) ---------- */
    // The invoice as a document in the shared viewer (libraries/doc-viewer, the project Documents viewer in a modal),
    // with what it says and the invoice's actions in the column on the right. Without the viewer, the detail dialog.

    function invoiceFacts(invoice){
      const customer = object(invoice.customer);
      const project = object(invoice.project_ref);
      const deliveries = array(invoice.email_deliveries);
      const last = object(deliveries[deliveries.length - 1]);
      const paid = Number(invoice.amount_paid_cents) || 0;
      return [
        { label:(globalThis.PlatformLanguage?.text("invoices","m_74667921211303","Balance due") ?? "Balance due"), value:`${money(invoice.balance_due_cents)}${paid > 0 ? ` (${money(paid)} paid)` : ''}` },
        { label:(globalThis.PlatformLanguage?.text("invoices","m_9403c7637d4905","Total") ?? "Total"), value:money(invoice.total_cents) },
        { label:(globalThis.PlatformLanguage?.text("invoices","m_aaebd7ccba0b30","Project") ?? "Project"), value:clean(project.title, project.address) },
        { label:(globalThis.PlatformLanguage?.text("invoices","m_ae8e4953e07d70","Customer") ?? "Customer"), value:clean(customer.name, customer.email) },
        { label:(globalThis.PlatformLanguage?.text("invoices","m_103d1f897eea51","Issued") ?? "Issued"), value:clean(invoice.issue_date) ? shortDate(invoice.issue_date) : '' },
        { label:(globalThis.PlatformLanguage?.text("invoices","m_3dac4d5769efeb","Due") ?? "Due"), value:clean(invoice.due_date) ? shortDate(invoice.due_date) : '' },
        { label:(globalThis.PlatformLanguage?.text("invoices","m_f827be7b7c38f3","Last sent") ?? "Last sent"), value:clean(last.recipient) ? `${clean(last.recipient)} · ${shortDate(last.attempted_at)}` : '' },
        { label:'QuickBooks', value:window.FirstMateQuickBooksMarks?.words(quickBooksMark(invoice)) || '', href:quickBooksMark(invoice)?.url || '' }
      ];
    }

    function invoiceActions(invoice){
      const status = clean(invoice.status, 'draft');
      const hold = object(invoice.production_hold);
      const deliveries = array(invoice.email_deliveries);
      const canSend = !['paid', 'void'].includes(status);
      const actions = [];
      if (canSend) actions.push({ id:'send', label:deliveries.length ? 'Resend' : 'Send', icon:'fa-paper-plane', primary:true, run:() => openSend(invoice) });
      if (canSend && deliveries.length) actions.push({ id:'remind', label:(globalThis.PlatformLanguage?.text("invoices","m_2c8181c49f3f53","Reminder") ?? "Reminder"), icon:'fa-bell', run:() => openSend(invoice, { reminder:true }) });
      if (canSend) actions.push({ id:'payment', label:(globalThis.PlatformLanguage?.text("invoices","m_6c304f124c6ef5","Record payment") ?? "Record payment"), icon:'fa-money-check-dollar', run:() => openRecordPayment(invoice) });
      actions.push({ id:'pdf', label:(globalThis.PlatformLanguage?.text("invoices","m_2440c46d7ac5f3","PDF") ?? "PDF"), icon:'fa-file-pdf', href:api()?.invoices?.pdfUrl?.(state.orgId, invoice.id) || '' });
      if (status !== 'void') actions.push({ id:'hold', label:hold.enabled === true ? 'Clear hold' : 'Hold production', icon:'fa-hand', run:() => openHold(invoice) });
      if (canSend) actions.push({ id:'void', label:(globalThis.PlatformLanguage?.text("invoices","m_ce16922c5208b8","Void") ?? "Void"), icon:'fa-ban', danger:true, run:() => openVoid(invoice) });
      actions.push({ id:'project', label:(globalThis.PlatformLanguage?.text("invoices","m_27136d1254783a","Open project") ?? "Open project"), icon:'fa-arrow-up-right-from-square', run:() => {
        closeViewer();
        Portal.navigation?.navigate?.({ project:clean(invoice.project_id), projectTab:'money', moneyView:'invoices' }, { source:'invoices-tab-project', ownedKeys:['project', 'projectTab', 'moneyView'] });
      } });
      return actions.filter((action) => action.id !== 'pdf' || action.href);
    }

    function invoiceView(invoice){
      const hold = object(invoice.production_hold);
      const status = clean(invoice.status, 'draft');
      return {
        title:`${clean(invoice.invoice_number)} · ${money(invoice.total_cents)}`,
        subtitle:clean(object(invoice.project_ref).title, object(invoice.customer).name),
        icon:'fa-file-invoice-dollar',
        status:{ key:status, label:statusLabel(status) },
        notice:hold.enabled === true ? { icon:'fa-hand', text:`Production hold${clean(hold.note) ? ` — ${clean(hold.note)}` : ''}. Work is blocked until this invoice is paid.` } : null,
        facts:invoiceFacts(invoice),
        actions:invoiceActions(invoice)
      };
    }

    function closeViewer(){
      const open = viewer;
      viewer = null;
      viewerInvoiceId = '';
      open?.close?.();
    }

    let viewerPending = '';
    async function openDetail(invoiceId, { fromRoute = false } = {}){
      const invoice = invoiceById(invoiceId);
      if (!invoice) return;
      if (viewer && viewerInvoiceId === clean(invoice.id)) return;
      if (!window.FMDocViewer?.open) {
        if (viewerPending === clean(invoice.id)) return;
        viewerPending = clean(invoice.id);
        state.openInvoiceId = clean(invoice.id);
        const loaded = await ensureViewerLibrary();
        viewerPending = '';
        if (state.destroyed || state.openInvoiceId !== clean(invoice.id)) return;
        if (!loaded) { openDetailDialog(invoice, { fromRoute }); return; }
      }
      closeViewer();
      if (!fromRoute) routePatch({ invoice:clean(invoice.id) }, 'push');
      state.openInvoiceId = clean(invoice.id);
      const id = clean(invoice.id);
      viewerInvoiceId = id;
      viewer = window.FMDocViewer.open({
        orgId:state.orgId,
        ...invoiceView(invoice),
        actionsTitle:'Invoice',
        // The invoice's document is written from the invoice (its lines, balance and style), so it is not edited,
        // sent or voided as a document here: the invoice's own Send, Void and PDF do that.
        documentActions:{ edit:false, send:false, pdf:false, project:false, void:false },
        load:async () => {
          const result = object(await api().invoices.document(state.orgId, id));
          const fresh = { ...(invoiceById(id) || invoice), ...object(result.invoice) };
          return { ...invoiceView(fresh), document:object(result.document) };
        },
        onClose:(reason) => {
          if (viewerInvoiceId === id) { viewer = null; viewerInvoiceId = ''; }
          state.openInvoiceId = '';
          if (reason === 'person' && clean((Portal.navigation?.read?.() || {}).invoice) === id) {
            Portal.navigation?.backOrClose?.(['invoice'], { invoice:null }, { source:'invoices-detail-close' });
          }
        }
      });
    }

    function openDetailDialog(invoice, { fromRoute = false } = {}){
      if (!fromRoute) routePatch({ invoice:clean(invoice.id) }, 'push');
      state.openInvoiceId = clean(invoice.id);
      const customer = object(invoice.customer);
      const project = object(invoice.project_ref);
      const hold = object(invoice.production_hold);
      const status = clean(invoice.status, 'draft');
      const deliveries = array(invoice.email_deliveries);
      const lastDelivery = deliveries[deliveries.length - 1];
      const canSend = !['paid', 'void'].includes(status);
      const modal = openModal(`${clean(invoice.invoice_number)} · ${money(invoice.total_cents)}`, `
        ${String(hold.enabled === true ? `<div class="inv-hold-note"><i class="fas fa-hand"></i><span>${((v0) => globalThis.PlatformLanguage?.htmlText("invoices","m_3295375618ae5e",`Production hold${v0}. Work is blocked until this invoice is paid.`,{v0}) ?? `Production hold${v0}. Work is blocked until this invoice is paid.`)(clean(hold.note) ? ` — ${esc(hold.note)}` : '')}</span></div>` : '')}
        <div class="inv-detail-grid">
          <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_1352cafa75b8da","Status") ?? "Status")}</span><strong><span class="inv-pill ${String(esc(status))}">${String(esc(statusLabel(status)))}</span></strong></div>
          <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_74667921211303","Balance due") ?? "Balance due")}</span><strong>${String(esc(money(invoice.balance_due_cents)))}${String(Number(invoice.amount_paid_cents) > 0 ? ` <em style="color:#067647;font-style:normal;font-size:11px">${((v0) => globalThis.PlatformLanguage?.htmlText("invoices","m_b86224ec4ecf12",`(${v0} paid)`,{v0}) ?? `(${v0} paid)`)(esc(money(invoice.amount_paid_cents)))}</em>` : '')}</strong></div>
          <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_aaebd7ccba0b30","Project") ?? "Project")}</span><strong>${String(esc(clean(project.title, '—')))}</strong></div>
          <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_ae8e4953e07d70","Customer") ?? "Customer")}</span><strong>${String(esc(clean(customer.name, '—')))}</strong></div>
          <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_103d1f897eea51","Issued") ?? "Issued")}</span><strong>${String(esc(shortDate(invoice.issue_date)))}</strong></div>
          <div><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_3dac4d5769efeb","Due") ?? "Due")}</span><strong>${String(esc(shortDate(invoice.due_date)))}</strong></div>
        </div>
        <div class="inv-modal-lines">
          ${String(array(invoice.line_items).map((line) => `<div><span>${esc(clean(object(line).description, 'Item'))}</span><strong>${esc(money(object(line).amount_cents))}</strong></div>`).join(''))}
          ${String(Number(invoice.tax_cents) > 0 ? `<div><span>${((v0) => globalThis.PlatformLanguage?.htmlText("invoices","m_3cbef3959281c7",`Sales tax (${v0}%)`,{v0}) ?? `Sales tax (${v0}%)`)(esc(String(Number(invoice.tax_percent) || 0)))}</span><strong>${esc(money(invoice.tax_cents))}</strong></div>` : '')}
          <div class="total"><span>${(globalThis.PlatformLanguage?.htmlText("invoices","m_9403c7637d4905","Total") ?? "Total")}</span><strong>${String(esc(money(invoice.total_cents)))}</strong></div>
        </div>
        ${String(lastDelivery ? `<p style="margin:0;color:#667085;font-size:12px;font-weight:700"><i class="fas fa-envelope"></i>${((v0,v1,v2) => globalThis.PlatformLanguage?.htmlText("invoices","m_6fb905a7568bab",` Last ${v0} to ${v1} · ${v2}`,{v0,v1,v2}) ?? ` Last ${v0} to ${v1} · ${v2}`)(object(lastDelivery).sent === true ? 'sent' : 'attempted',esc(clean(object(lastDelivery).recipient)),esc(shortDate(object(lastDelivery).attempted_at)))}</p>` : '')}
        <div class="inv-detail-actions">
          ${String(canSend ? `<button type="button" class="inv-btn primary" data-inv-action="send"><i class="fas fa-paper-plane"></i> ${deliveries.length ? 'Resend' : 'Send'}</button>` : '')}
          ${String(canSend && deliveries.length ? `<button type="button" class="inv-btn" data-inv-action="remind"><i class="fas fa-bell"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_b994bd2b738d8c"," Reminder") ?? " Reminder")}</button>` : '')}
          ${String(canSend ? `<button type="button" class="inv-btn" data-inv-action="payment"><i class="fas fa-money-check-dollar"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_a7ed489b9d2e04"," Record payment") ?? " Record payment")}</button>` : '')}
          <a class="inv-btn" href="${String(esc(api()?.invoices?.pdfUrl?.(state.orgId, invoice.id) || '#'))}" target="_blank" rel="noopener"><i class="fas fa-file-pdf"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_ff8d3e1189f812"," PDF") ?? " PDF")}</a>
          ${String(status !== 'void' ? `<button type="button" class="inv-btn" data-inv-action="hold"><i class="fas fa-hand"></i> ${hold.enabled === true ? 'Clear hold' : 'Hold production'}</button>` : '')}
          ${String(canSend ? `<button type="button" class="inv-btn" data-inv-action="void"><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_fdb7ef8e6fc7a5"," Void") ?? " Void")}</button>` : '')}
          <button type="button" class="inv-btn subtle" data-inv-action="project"><i class="fas fa-arrow-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_53787840db7d1c"," Open project") ?? " Open project")}</button>
        </div>
      `, '');
      const closeDetailRoute = () => {
        if (clean((Portal.navigation?.read?.() || {}).invoice) === clean(invoice.id)) {
          Portal.navigation?.backOrClose?.(['invoice'], { invoice:null }, { source:'invoices-detail-close' });
        }
        state.openInvoiceId = '';
      };
      shade.addEventListener('click', (event) => { if (event.target === shade) closeDetailRoute(); });
      modal.querySelector('[data-inv-close]')?.addEventListener('click', closeDetailRoute);
      modal.querySelectorAll('[data-inv-action]').forEach((button) => button.addEventListener('click', () => {
        const action = button.dataset.invAction;
        if (action === 'project') {
          closeModal();
          Portal.navigation?.navigate?.({ project:clean(invoice.project_id), projectTab:'money', moneyView:'invoices' }, { source:'invoices-tab-project', ownedKeys:['project', 'projectTab', 'moneyView'] });
          return;
        }
        state.openInvoiceId = '';
        routePatch({ invoice:null }, 'replace');
        if (action === 'send') openSend(invoice);
        if (action === 'remind') openSend(invoice, { reminder:true });
        if (action === 'payment') openRecordPayment(invoice);
        if (action === 'void') openVoid(invoice);
        if (action === 'hold') openHold(invoice);
      }));
    }

    /* ---------- render ---------- */

    function render(){
      if (state.destroyed) return;
      // The batch sheet lives in this app's root over the list: a redraw keeps it.
      const sheetEl = root.querySelector(':scope > .ib-sheet');
      try { drawShell(); } finally { if (sheetEl && sheetEl.parentNode !== root) root.appendChild(sheetEl); }
    }
    function drawShell(){
      if (state.loading && !state.invoices.length) {
        root.innerHTML = `<div class="inv-shell"><div class="inv-state"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_6a61f184648ac2"," Loading invoices...") ?? " Loading invoices...")}</div></div>`;
        return;
      }
      if (state.error) {
        root.innerHTML = `<div class="inv-shell"><div class="inv-state" style="flex-direction:column"><i class="fas fa-triangle-exclamation" style="font-size:26px"></i><div>${String(esc(state.error?.message || 'Invoices could not load.'))}</div><button type="button" class="inv-btn" data-inv-refresh><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("invoices","m_cbfbb44ff35f0f"," Try again") ?? " Try again")}</button></div></div>`;
        root.querySelector('[data-inv-refresh]')?.addEventListener('click', () => load());
        return;
      }
      root.innerHTML = shellHtml();
      state.drawnKey = drawnKey();
      bindShell(root);

      if (state.openInvoiceId && !shade && !viewer) openDetail(state.openInvoiceId, { fromRoute:true });
    }

    // GP-404: a background refresh (fm:money/projects/dashboard events, coming back to the tab, the readiness answer)
    // compares what it read with what is drawn and patches only the rows and figures that changed; it never redraws
    // the app (docs/architecture/incremental-refresh.md). Link signatures are new on every read, so they are left out.
    const drawnKey = () => JSON.stringify([state.invoices, state.summary, state.settings, state.uninvoiced, paymentsSetupPending(), state.quickBooksMarks || null],
      (key, value) => typeof value === 'string' && /^https?:\/\//.test(value) ? value.split('?')[0] : value);
    const patchKey = (node) => node.dataset?.invoice || node.dataset?.invGroup || null;
    const bindingRoot = (node) => ({ querySelectorAll:(selector) => [...(node.matches?.(selector) ? [node] : []), ...node.querySelectorAll(selector)], querySelector:(selector) => node.matches?.(selector) ? node : node.querySelector(selector) });
    function refreshInPlace(){
      if (state.destroyed) return;
      // Under the open batch sheet nothing is redrawn; closing it reads again.
      if (state.batchSheet) return;
      const patch = window.PlatformUI?.patchChildren;
      if (!patch || state.error || !root.querySelector('.inv-shell > .inv-top')) { render(); return; }
      if (drawnKey() === state.drawnKey) return;
      patch(root, shellHtml(), { key:patchKey, added:(node) => { if (node.nodeType === 1) bindShell(bindingRoot(node)); } });
      state.drawnKey = drawnKey();
    }

    function shellHtml(){
      const needsCount = readyProjects();
      const views = [
        ['outstanding', 'fa-hourglass-half', (globalThis.PlatformLanguage?.text("invoices","m_4dbdd1ef75b232","Outstanding") ?? "Outstanding"), null],
        ['needs_invoicing', 'fa-bolt', (globalThis.PlatformLanguage?.text("invoices","m_2d68d3be56a5d5","Needs invoicing") ?? "Needs invoicing"), needsCount],
        ['history', 'fa-clock-rotate-left', (globalThis.PlatformLanguage?.text("invoices","m_3fe33cd11f8a29","History") ?? "History"), null]
      ];
      const current = views.find(([key]) => key === state.view) || views[0];
      const shownCount = state.view === 'needs_invoicing' ? state.uninvoiced.length : visibleInvoices().length;
      const canCreate = canCreateInvoices();
      return `<div class="inv-shell${context.params?.embedded ? ' inv-embedded' : ''}">
        <header class="inv-top" data-app-header>
          <div class="inv-heading"><i class="fas fa-file-invoice-dollar" aria-hidden="true"></i><h1>${String(esc(Portal.terminology?.get?.('invoices.portal_tab', 'Invoices') || 'Invoices'))}</h1></div>
          <span class="inv-mobile-title">${String(esc(current[2]))} · ${String(shownCount)}</span>
          <div class="inv-actions">
            <div class="inv-switch" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("invoices","m_fae86dba7fee35","Invoice views") ?? "Invoice views")}">
              ${String(views.map(([key, icon, label, count]) => `<button type="button" role="tab" data-inv-view="${key}" class="${state.view === key ? 'active' : ''}" aria-selected="${String(state.view === key)}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i><span class="btn-label">${esc(label)}</span>${count === null ? '' : `<span class="inv-count"${count ? '' : ' data-zero'}>${String(count)}</span>`}</button>`).join(''))}
            </div>
            ${String(canCreate ? `<button type="button" class="inv-btn inv-batch" data-inv-batch aria-label="${esc(BT('header_button', 'Batch invoice'))}" data-fm-tooltip="${esc(BT('header_button', 'Batch invoice'))}"><i class="fas fa-layer-group" aria-hidden="true"></i><span class="btn-label">${esc(BT('header_button', 'Batch invoice'))}</span></button>` : '')}
            ${String(canCreate ? `<button type="button" class="inv-btn primary inv-new" data-inv-new aria-label="${(globalThis.PlatformLanguage?.htmlText("invoices","m_037eec2bba8822","New invoice") ?? "New invoice")}"><i class="fas fa-plus" aria-hidden="true"></i><span class="btn-label">${(globalThis.PlatformLanguage?.htmlText("invoices","m_037eec2bba8822","New invoice") ?? "New invoice")}</span></button>` : '')}
          </div>
        </header>
        ${String(paymentsSetupHtml())}
        ${String(summaryCardsHtml())}
        ${String(batchFilterHtml())}
        ${String(state.view === 'outstanding' && !state.batchFilter ? `<div class="inv-filters-row">${agingChipsHtml()}</div>` : '')}
        <div class="inv-body">
          ${String(state.view === 'needs_invoicing' && !state.batchFilter ? needsInvoicingHtml() : invoiceRowsHtml(visibleInvoices()))}
        </div>
      </div>`;
    }

    function bindShell(scope){
      scope.querySelector('[data-inv-new]')?.addEventListener('click', () => openNewInvoice());
      scope.querySelectorAll('[data-inv-batch]').forEach((button) => button.addEventListener('click', () => openBatch()));
      scope.querySelector('[data-inv-batches]')?.addEventListener('click', () => openBatch({ view:'past' }));
      scope.querySelector('[data-inv-batch-clear]')?.addEventListener('click', () => {
        state.batchFilter = '';
        routePatch({ invoicesBatch:null }, 'replace');
        render();
      });
      scope.querySelector('[data-inv-setup]')?.addEventListener('click', () => startPaymentsSetup());
      scope.querySelectorAll('[data-inv-view]').forEach((button) => button.addEventListener('click', () => {
        if (state.view === button.dataset.invView) return;
        state.view = button.dataset.invView;
        state.batchFilter = '';
        routePatch({ invoicesView:state.view, invoicesStatus:null, invoicesBatch:null }, 'push');
        state.statusFilter = '';
        render();
      }));
      scope.querySelectorAll('[data-inv-aging]').forEach((button) => button.addEventListener('click', () => {
        state.statusFilter = clean(button.dataset.invAging);
        routePatch({ invoicesStatus:state.statusFilter || null }, 'replace');
        render();
      }));
      scope.querySelectorAll('tr[data-invoice]').forEach((row) => {
        row.addEventListener('click', () => openDetail(row.dataset.invoice));
        row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openDetail(row.dataset.invoice); });
      });
      scope.querySelectorAll('[data-inv-quick]').forEach((button) => button.addEventListener('click', () => openQuickSend(button.dataset.invQuick)));
    }

    const unregisterRoute = Portal.navigation?.registerHandler?.(`invoices-route:${context.instanceId || 'main'}`, {
      priority:415,
      immediate:true,
      apply(nextRoute){
        if (!atHome(nextRoute)) return;
        const nextView = VIEWS.includes(clean(nextRoute.invoicesView)) ? clean(nextRoute.invoicesView) : 'outstanding';
        const nextFilter = clean(nextRoute.invoicesStatus);
        const nextInvoice = clean(nextRoute.invoice);
        const nextBatch = clean(nextRoute.invoicesBatch);
        const changed = state.view !== nextView || state.statusFilter !== nextFilter || state.batchFilter !== nextBatch;
        state.view = nextView;
        state.statusFilter = nextFilter;
        state.batchFilter = nextBatch;
        if (!nextInvoice && state.openInvoiceId) { state.openInvoiceId = ''; closeModal(); closeViewer(); }
        // Asked for before the list has loaded (a link, a search result): it opens once the list is there.
        if (nextInvoice && nextInvoice !== state.openInvoiceId) {
          if (state.invoices.length) openDetail(nextInvoice, { fromRoute:true });
          else state.openInvoiceId = nextInvoice;
        }
        if (changed && !state.loading) render();
      }
    });

    // An invoice Generate Invoice made (fm:money:invoice-made) is in the list at once.
    const refreshEvents = ['fm:money:updated', 'fm:money:invoice-made', 'fm:projects:refresh', 'fm:dashboard:refresh'];
    const scheduleRefresh = () => { if (state.active && !state.loading) load({ silent:true }); };
    refreshEvents.forEach((name) => window.addEventListener(name, scheduleRefresh));
    load();

    return {
      destroy(){
        state.destroyed = true;
        state.loadToken++;
        closeModal();
        closeViewer();
        state.batchSheet?.close?.();
        unregisterRoute?.();
        refreshEvents.forEach((name) => window.removeEventListener(name, scheduleRefresh));
        root.innerHTML = '';
      },
      setActive(active){
        state.active = !!active;
        if (active && Date.now() - state.loadedAt > 60000 && !state.loading) load({ silent:!!state.invoices.length });
      },
      update(nextContext = {}){
        const nextOrg = clean(nextContext.orgId, nextContext.currentUser?.organization_id);
        if (nextOrg && nextOrg !== state.orgId) { state.orgId = nextOrg; state.invoices = []; load(); }
      },
      refresh(){ return load(); }
    };
  }

  runtime.registerApp({
    id:'portal.invoices',
    package:'invoices',
    kind:'portal_tab',
    title:(globalThis.PlatformLanguage?.text("invoices","m_74b68c454b06a0","Invoices") ?? "Invoices"),
    label:(globalThis.PlatformLanguage?.text("invoices","m_74b68c454b06a0","Invoices") ?? "Invoices"),
    icon:'fa-file-invoice-dollar',
    order:51,
    surfaces:['portal_tab'],
    regions:['main'],
    visible:true,
    fullBleed:true,
    mount:createApp
  });
})();

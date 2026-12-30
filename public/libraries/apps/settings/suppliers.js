/* Settings > Price Book > Suppliers (GP-246).
 * A supplier is an external connection with a supplier role. It owns a catalogue of price book items (carried, SKU,
 * cost), how it takes orders and what it charges for delivery. A location stores only how it differs from its
 * supplier, so nothing is copied and a supplier-level change reaches every location that has not overridden it.
 *
 * Settings shows the suppliers as a list; opening one shows it with three tabs:
 *   Products and costs     what it carries from the price book, its SKU and what each costs you (per price book unit),
 *                          added from the price book, as a new price book item, or from its price sheet: the server
 *                          reads the sheet (materials/supplier-price-sheet.ts) and every row is reviewed here before
 *                          anything is kept
 *   Ordering and delivery  the order email Order Materials sends to, the delivery fee and free delivery, locations
 *   Details                name, logo, phone and address
 * Every change saves by itself a moment later through the supplier writer (MaterialsAPI.suppliers).
 *
 *   FirstMateSupplierSettings.mount(host, { orgId, pricebook, toast, layout, supplierIds, tabs, selectedId })
 *     layout 'settings' (default): the list, then one supplier. layout 'setup': only `supplierIds`, as pills to switch
 *     between, showing only `tabs` (the supplier setup, guided-experiences/supplier-setup.js, shows the same tabs).
 *     `selectedId` opens that supplier first.
 *   -> { reload(), flush(): Promise, select(id), destroy() }
 * Costs are what the company pays. A supplier cost lower than the price book's base cost is offered as the new base
 * cost, never written by itself. Copy goes through PlatformLanguage (`materials` namespace, materials_sup_* keys).
 */
(function(root){
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const t = (key, fallback, values) => { let out = root.PlatformLanguage?.text?.('materials', key, fallback) ?? fallback; for (const [name, value] of Object.entries(values || {})) out = out.split(`{${name}}`).join(String(value)); return out; };
  const dollars = (cents) => (cents == null || cents === '' || !Number.isFinite(Number(cents)) ? '' : (Number(cents) / 100).toFixed(2).replace(/\.00$/, ''));
  const money = (cents) => { try { return new Intl.NumberFormat(undefined, { style:'currency', currency:'USD', maximumFractionDigits:2 }).format(Number(cents) / 100); } catch (_) { return `$${dollars(cents)}`; } };
  const toCents = (value) => { const cleaned = text(value).replace(/[^0-9.]/g, ''); return cleaned === '' || !Number.isFinite(Number(cleaned)) ? null : Math.round(Number(cleaned) * 100); };
  const label = (value) => text(value).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const has = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
  // A sheet's unit, as the price book writes it.
  const UNIT_WORDS = { sq:'sq', sqs:'sq', square:'sq', squares:'sq', bdl:'bundle', bd:'bundle', bundle:'bundle', bundles:'bundle', ea:'ea', each:'ea', pc:'ea', pcs:'ea', piece:'ea', pieces:'ea', lf:'lf', ft:'lf', 'lin ft':'lf', rl:'roll', roll:'roll', rolls:'roll', bx:'box', box:'box', pl:'pail', pail:'pail', hr:'hour', hour:'hour' };
  const unitOf = (value) => UNIT_WORDS[text(value).toLowerCase().replace(/\.$/, '')] || text(value).toLowerCase().slice(0, 20) || 'ea';

  function injectStyles(){
    if (document.getElementById('fm-supplier-settings-style-v2')) return;
    document.getElementById('fm-supplier-settings-style')?.remove();
    const style = document.createElement('style');
    style.id = 'fm-supplier-settings-style-v2';
    style.textContent = `
      .sup{--sup-accent:var(--primary,#d93025);display:flex;flex-direction:column;min-height:0;height:100%;box-sizing:border-box;font-size:13px;color:var(--fm-text-2,#344054)}
      .sup *{box-sizing:border-box}
      .sup-btn{height:34px;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:0 13px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:650;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s}
      .sup-btn:hover:not(:disabled){background:var(--fm-surface-2,#f9fafb);border-color:var(--fm-border-strong,#98a2b3)}.sup-btn:disabled{opacity:.5;cursor:default}
      .sup-btn.primary{border-color:var(--sup-accent);background:var(--sup-accent);color:var(--on-primary,#fff)}.sup-btn.primary:hover:not(:disabled){filter:brightness(.95);background:var(--sup-accent)}
      .sup-btn.ghost{border-color:transparent;background:transparent}.sup-btn.ghost:hover:not(:disabled){background:var(--fm-surface-3,#f2f4f7);border-color:transparent}
      .sup-btn.danger:hover:not(:disabled){color:var(--fm-danger,#b42318);border-color:var(--fm-danger-line,#fda29b);background:var(--fm-danger-soft,#fef3f2)}
      .sup-btn:focus-visible,.sup-row:focus-visible,.sup-tab:focus-visible,.sup-pill:focus-visible{outline:2px solid var(--sup-accent);outline-offset:2px}
      .sup-link{border:0;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12px;font-weight:600;text-decoration:underline;cursor:pointer;padding:0}
      .sup-input{height:36px;width:100%;min-width:0;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);font:inherit;font-size:13px;color:var(--fm-text,#101828);outline:none;transition:border-color .15s,box-shadow .15s}
      .sup-input:focus{border-color:var(--sup-accent);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}.sup-input::placeholder{color:var(--fm-text-4,#98a2b3)}
      .sup-input[aria-invalid=true]{border-color:#f04438}
      .sup-mark{flex:none;width:40px;height:40px;border-radius:10px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);display:grid;place-items:center;font-size:14px;font-weight:750;color:var(--fm-text-2,#475467);overflow:hidden}
      .sup-mark img{width:100%;height:100%;object-fit:contain}
      .sup-state{margin:auto;display:flex;flex-direction:column;align-items:center;gap:10px;padding:40px 20px;text-align:center;color:var(--fm-text-3,#667085);max-width:420px}
      .sup-state i.sup-state-icon{width:52px;height:52px;border-radius:15px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--sup-accent);font-size:20px}
      .sup-state strong{font-size:15px;color:var(--fm-text,#101828)}.sup-state p{margin:0;line-height:1.5}.sup-state .sup-actions{justify-content:center}
      .sup-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
      .sup-spin{animation:sup-spin 1s linear infinite}@keyframes sup-spin{to{transform:rotate(360deg)}}

      /* The list */
      .sup-listview{display:flex;flex-direction:column;gap:12px;padding:16px;width:min(980px,100%);margin:0 auto}
      .sup-listhead{display:flex;align-items:center;gap:10px}.sup-listhead h3{margin:0;font-size:16px;font-weight:700;color:var(--fm-text,#101828)}.sup-listhead span{color:var(--fm-text-3,#667085);font-size:12.5px}
      .sup-listhead .sup-btn.primary{margin-left:auto}
      .sup-newform{display:flex;gap:8px;padding:12px;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff)}
      .sup-rows{display:flex;flex-direction:column;gap:8px}
      .sup-row{display:flex;align-items:center;gap:14px;width:100%;padding:12px 14px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);text-align:left;font:inherit;color:inherit;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.04);transition:border-color .15s,box-shadow .15s,transform .15s}
      .sup-row:hover{border-color:var(--fm-border-strong,#d0d5dd);box-shadow:0 4px 14px rgba(16,24,40,.07)}
      .sup-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
      .sup-row-main strong{font-size:14px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .sup-row-facts{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:var(--fm-text-3,#667085)}
      .sup-row-facts span{display:inline-flex;align-items:center;gap:5px}.sup-row-facts i{font-size:11px;color:var(--fm-text-4,#98a2b3)}
      .sup-row-facts .warn{color:var(--fm-warning,#b54708)}.sup-row-facts .warn i{color:#f79009}
      .sup-row>.fa-chevron-right{color:var(--fm-text-4,#98a2b3);font-size:12px}

      /* One supplier */
      .sup-detail{display:flex;flex-direction:column;min-height:0;flex:1}
      .sup-dhead{display:flex;align-items:center;gap:10px;padding:14px 16px 10px}
      .sup-dhead .sup-name{flex:1;min-width:0;height:40px;padding:0 10px;border:1px solid transparent;border-radius:9px;background:transparent;font:inherit;font-size:18px;font-weight:700;color:var(--fm-text,#101828);outline:none}
      .sup-dhead .sup-name:hover{background:var(--fm-surface-2,#f9fafb)}.sup-dhead .sup-name:focus{border-color:var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff)}
      .sup-logo{position:relative;cursor:pointer}.sup-logo.empty{border-style:dashed;color:var(--fm-text-4,#98a2b3);font-size:15px}.sup-logo:hover{border-color:var(--fm-border-strong,#98a2b3)}
      .sup-logo input{position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0}
      .sup-status{flex:none;font-size:12px;color:var(--fm-text-3,#667085);display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.sup-status.err{color:var(--fm-danger,#b42318)}
      .sup-tabs{display:flex;align-items:flex-end;gap:2px;padding:0 16px;border-bottom:1px solid var(--fm-border,#eaecf0)}
      .sup-tab{position:relative;height:40px;display:inline-flex;align-items:center;gap:7px;padding:0 12px;border:0;background:transparent;font:inherit;font-size:13px;font-weight:650;color:var(--fm-text-3,#667085);cursor:pointer}
      .sup-tab:hover{color:var(--fm-text-2,#344054)}.sup-tab[aria-selected=true]{color:var(--fm-text,#101828)}
      .sup-tab[aria-selected=true]::after{content:'';position:absolute;left:8px;right:8px;bottom:-1px;height:2px;border-radius:2px;background:var(--sup-accent)}
      .sup-tab small{min-width:20px;height:18px;padding:0 6px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);font-size:11px;display:inline-grid;place-items:center}
      .sup-scope{margin-left:auto;align-self:center;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--fm-text-3,#667085)}
      .sup-scope select{height:30px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);font:inherit;font-size:12.5px;color:var(--fm-text,#101828);padding:0 8px}
      .sup-body{flex:1;min-height:0;overflow:auto;padding:14px 16px 18px;display:flex;flex-direction:column;gap:12px}
      .sup-switch{display:flex;flex-wrap:wrap;gap:8px;padding:2px 0 12px}
      .sup-pill{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 14px 0 6px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);font:inherit;font-size:13px;font-weight:650;color:var(--fm-text-2,#344054);cursor:pointer}
      .sup-pill .sup-mark{width:26px;height:26px;border-radius:999px;font-size:11px}
      .sup-pill[aria-pressed=true]{border-color:var(--sup-accent);background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary-readable,var(--sup-accent))}
      .sup-pill small{font-weight:500;color:var(--fm-text-4,#98a2b3)}

      /* Products and costs */
      .sup-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
      .sup-tools .sup-input{flex:1 1 220px;width:auto}
      .sup-seg{display:inline-flex;padding:3px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7)}
      .sup-seg button{height:28px;padding:0 11px;border:0;border-radius:8px;background:transparent;font:inherit;font-size:12px;font-weight:650;color:var(--fm-text-3,#667085);cursor:pointer}
      .sup-seg button[aria-pressed=true]{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 1px 2px rgba(16,24,40,.08)}
      .sup-items{border:1px solid var(--fm-border,#eaecf0);border-radius:10px;overflow:hidden;background:var(--fm-surface,#fff)}
      .sup-items table{width:100%;border-collapse:collapse}.sup-items th,.sup-items td{padding:6px 10px;border-bottom:1px solid var(--fm-border,#f2f4f7);text-align:left;font-size:12.5px;vertical-align:middle}
      .sup-items thead th{position:sticky;top:0;z-index:1;background:var(--fm-surface-2,#f9fafb);font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fm-text-3,#667085)}
      .sup-items tr.sup-cat th{background:var(--fm-surface-2,#fcfcfd);font-size:12px;font-weight:700;color:var(--fm-text-2,#344054);text-transform:none;letter-spacing:0}.sup-items tr.sup-cat th span{font-weight:500;color:var(--fm-text-3,#667085);margin-left:6px}
      .sup-items tr.sup-cat .sup-link{margin-left:10px;font-size:11.5px}
      .sup-items td.sup-iname{min-width:180px}.sup-items td.sup-iname small{display:block;margin-top:1px;font-size:11px;color:var(--fm-text-4,#98a2b3)}
      .sup-items tr.off td.sup-iname{color:var(--fm-text-4,#98a2b3)}.sup-items tr.own td{background:rgba(var(--primary-rgb,217,48,37),.035)}
      .sup-items td.sup-check{width:34px}.sup-items td.sup-sku{width:150px}.sup-items td.sup-cost{width:170px}.sup-items td.sup-reset{width:34px}
      .sup-items input[type=checkbox]{accent-color:var(--sup-accent)}
      .sup-cell{display:flex;align-items:center;height:30px;border:1px solid transparent;border-radius:7px;background:var(--fm-surface-2,#f6f7f9);padding:0 7px;gap:2px;color:var(--fm-text-3,#667085)}
      .sup-cell:hover,.sup-cell:focus-within{border-color:var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff)}
      .sup-cell input{flex:1;min-width:0;width:100%;height:100%;border:0;background:transparent;font:inherit;font-size:12.5px;color:var(--fm-text,#101828);outline:none;padding:0}
      .sup-cell input::placeholder{color:var(--fm-text-4,#98a2b3)}.sup-cell small{font-size:11px;color:var(--fm-text-4,#98a2b3);white-space:nowrap}
      .sup-cell.cost input{text-align:right}
      tr.off .sup-cell{visibility:hidden}
      .sup-reset button{width:26px;height:26px;border:0;border-radius:7px;background:transparent;color:var(--fm-text-4,#98a2b3);cursor:pointer}.sup-reset button:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
      .sup-note{font-size:12px;color:var(--fm-text-3,#667085);line-height:1.45}
      .sup-banner{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--fm-success-line,#abefc6);border-radius:10px;background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#05603a);font-size:12.5px}
      .sup-banner>span{flex:1;min-width:200px}.sup-banner i{color:#12b76a}
      .sup-panel{display:flex;flex-direction:column;gap:12px;padding:14px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface-2,#fcfcfd)}
      .sup-panel h4{margin:0;font-size:13.5px;font-weight:700;color:var(--fm-text,#101828);display:flex;align-items:center;gap:8px}
      .sup-panel h4 .sup-btn{margin-left:auto}
      .sup-add-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px}
      .sup-add-col{display:flex;flex-direction:column;gap:8px;min-width:0}.sup-add-col>strong{font-size:12px;color:var(--fm-text-2,#475467)}
      .sup-found{display:flex;flex-direction:column;gap:2px;max-height:220px;overflow:auto}
      .sup-found button{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:0;border-radius:8px;background:transparent;font:inherit;font-size:12.5px;text-align:left;color:var(--fm-text-2,#344054);cursor:pointer}
      .sup-found button:hover{background:var(--fm-surface-3,#f2f4f7)}.sup-found button small{margin-left:auto;color:var(--fm-text-4,#98a2b3);font-size:11px;white-space:nowrap}.sup-found button i{color:var(--fm-text-4,#98a2b3);font-size:11px}
      .sup-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .sup-form .wide{grid-column:1 / -1}
      .sup-field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;font-weight:650;color:var(--fm-text-2,#475467);min-width:0}
      .sup-field select{height:36px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);font:inherit;font-size:13px;color:var(--fm-text,#101828);padding:0 8px;min-width:0}
      .sup-field small{font-weight:500;color:var(--fm-text-4,#98a2b3)}
      .sup-review table td.sup-rsheet{min-width:200px}.sup-review td.sup-rsheet small{display:block;color:var(--fm-text-4,#98a2b3);font-size:11px}
      .sup-review td.sup-rmatch select{width:100%;min-width:180px;height:30px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:7px;background:var(--fm-surface,#fff);font:inherit;font-size:12.5px;padding:0 6px}
      .sup-review td.sup-rmatch small{display:block;margin-top:2px;font-size:11px;color:var(--fm-warning,#b54708)}
      .sup-review tr.skip td{opacity:.5}
      .sup-tag{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708);font-size:10.5px;font-weight:700}
      .sup-tag.new{background:var(--fm-info-soft,#eff8ff);color:var(--fm-info,#175cd3)}

      /* Ordering, delivery and details */
      .sup-card{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff)}
      .sup-card h4{margin:0;font-size:13.5px;font-weight:700;color:var(--fm-text,#101828);display:flex;align-items:center;gap:8px}.sup-card h4 i{color:var(--fm-text-4,#98a2b3);font-size:12px}
      .sup-card>p{margin:-6px 0 0;font-size:12.5px;color:var(--fm-text-3,#667085);line-height:1.45}
      .sup-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
      .sup-money{position:relative}.sup-money>span{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--fm-text-4,#98a2b3);font-size:13px;pointer-events:none}.sup-money .sup-input{padding-left:22px}
      .sup-locs{display:flex;flex-direction:column;gap:6px}
      .sup-loc{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;background:var(--fm-surface,#fff);font:inherit;text-align:left;cursor:pointer;color:inherit}
      .sup-loc:hover{border-color:var(--fm-border-strong,#d0d5dd)}.sup-loc[aria-current=true]{border-color:var(--sup-accent);background:rgba(var(--primary-rgb,217,48,37),.04)}
      .sup-loc strong{font-size:13px;color:var(--fm-text,#101828)}.sup-loc small{margin-left:auto;color:var(--fm-text-3,#667085);font-size:12px}.sup-loc i{color:var(--fm-text-4,#98a2b3)}

      /* In a settings page (settings/pricebook.js), which has the title, Back and the saved line. */
      .sup[data-layout=page]{font-size:13.5px}
      .sup[data-layout=page] .sup-tabs{padding:0 26px}.sup[data-layout=page] .sup-tab:first-child{margin-left:-12px}.sup[data-layout=page] .sup-tab{font-weight:550}
      .sup[data-layout=page] .sup-body{padding:18px 26px 34px}.sup[data-layout=page] .sup-body>*{max-width:860px}
      .sup[data-layout=page] .sup-items thead th{font-size:12.5px;font-weight:550;letter-spacing:0;text-transform:none}
      .sup[data-layout=page] .sup-card{box-shadow:none}.sup[data-layout=page] :is(.sup-card,.sup-panel) h4{font-weight:650}
      .sup[data-layout=page] .sup-card>p{display:none}
      .sup[data-layout=page] .sup-field{font-size:12.5px;font-weight:550;color:var(--fm-text-3,#667085)}
      .fmst[data-size=small] .sup-tabs{padding:0 14px;overflow-x:auto;scrollbar-width:none}.fmst[data-size=small] .sup-body{padding:14px 14px 32px}.fmst[data-size=small] .sup-input{font-size:16px}
      .sup[data-layout=setup] .sup-dhead{padding:0 0 8px}.sup[data-layout=setup] .sup-tabs{padding:0}.sup[data-layout=setup] .sup-body{padding:14px 0 4px;overflow:visible}
      @media(max-width:760px){.sup-add-grid{grid-template-columns:1fr}.sup-items td.sup-sku{display:none}.sup-items thead th:nth-child(3){display:none}.sup-dhead{flex-wrap:wrap}.sup-tabs{overflow-x:auto}.sup-scope{margin-left:8px}}
    `;
    document.head.append(style);
  }

  function mount(host, options = {}){
    injectStyles();
    const api = () => root.MaterialsAPI?.suppliers;
    const orgId = () => text(typeof options.orgId === 'function' ? options.orgId() : options.orgId);
    const toast = options.toast || (() => {});
    const setup = options.layout === 'setup';
    // One supplier in a settings page, which has the list, the title, Back and "Saved" (settings/pricebook.js).
    const page = options.layout === 'page';
    const TABS = [
      { id:'products', icon:'fa-boxes-stacked', label:() => t('materials_sup_tab_products', 'Products and costs') },
      { id:'ordering', icon:'fa-truck-fast', label:() => t('materials_sup_tab_ordering', 'Ordering and delivery') },
      { id:'details', icon:'fa-address-card', label:() => t('materials_sup_tab_details', 'Details') }
    ].filter((tab) => !Array.isArray(options.tabs) || options.tabs.includes(tab.id));
    const state = { suppliers: [], view: setup || page ? 'detail' : 'list', selectedId: '', tab: TABS[0]?.id || 'products', locationId: '', draft: null, loading: true, error: '', filter: 'carried', search: '', adding: null, review: null, newSupplier: null, cheaper: null, status: '', statusError: '', saveTimer: 0, saving: null, again: false, destroyed: false };
    const pricebook = () => options.pricebook || root.FirstMatePricebook || null;
    const items = () => { const list = pricebook()?.getState?.().items; return Array.isArray(list) ? list : []; };
    const itemById = () => new Map(items().map((item) => [String(item.id), item]));
    const visibleSuppliers = () => setup && Array.isArray(options.supplierIds) ? options.supplierIds.map((id) => state.suppliers.find((row) => row.id === id)).filter(Boolean) : state.suppliers;

    const draftFrom = (supplier) => ({
      id: supplier.id || '', revision: supplier.revision || 0, name: supplier.name || '', logo: supplier.logo || '', order_email: supplier.order_email || '', phone: supplier.phone || '', address: supplier.address || '',
      fee: dollars(supplier.delivery_fee?.amount_cents), freeAbove: dollars(supplier.delivery_fee?.free_above_cents), dirty: false,
      offerings: new Map((supplier.offerings || []).map((row) => [row.item_id, { sku: row.sku || '', price_cents: row.price_cents ?? null }])),
      locations: (supplier.locations || []).map(locationDraft)
    });
    const locationDraft = (location) => ({
      id: location.id, revision: location.revision || 0, name: location.name || '', order_email: location.order_email || '', phone: location.phone || '', address: location.address || '',
      fee: dollars(location.delivery_fee?.amount_cents), freeAbove: dollars(location.delivery_fee?.free_above_cents), dirty: false,
      overrides: new Map((location.overrides || []).map((row) => [row.item_id, { ...row }]))
    });
    const initials = (name) => text(name).split(/\s+/).filter((word) => /^[A-Za-z0-9]/.test(word)).slice(0, 2).map((word) => word[0].toUpperCase()).join('') || '?';
    const logoMark = (supplier, extra = '') => `<span class="sup-mark${extra}" aria-hidden="true">${supplier.logo ? `<img src="${esc(supplier.logo)}" alt="">` : esc(initials(supplier.name))}</span>`;
    const currentLocation = () => state.draft?.locations.find((location) => location.id === state.locationId) || null;
    const offer = (itemId) => {
      const base = state.draft.offerings.get(itemId) || null, location = currentLocation(), override = location?.overrides.get(itemId) || null;
      const carried = override?.carried ?? !!base;
      return { base, override, carried, sku: override?.sku !== undefined ? override.sku : base?.sku || '', price_cents: override && has(override, 'price_cents') ? override.price_cents : base?.price_cents ?? null };
    };

    // ── Loading and saving ────────────────────────────────────────────────
    async function load(keep = ''){
      state.loading = true; state.error = ''; render();
      try {
        if (!api()) throw Error(t('materials_sup_unavailable', 'The supplier service is unavailable.'));
        await pricebook()?.loadState?.();
        state.suppliers = (await api().list(orgId())).suppliers || [];
        const want = keep || state.selectedId || text(options.selectedId) || (setup ? visibleSuppliers()[0]?.id : '');
        const selected = state.suppliers.find((row) => row.id === want && (!setup || visibleSuppliers().includes(row))) || (setup ? visibleSuppliers()[0] : null) || null;
        state.selectedId = selected?.id || ''; state.draft = selected ? draftFrom(selected) : null;
        if (!selected && page) { options.onGone?.(); return; }
        if (!selected && !setup) state.view = 'list';
        if (!currentLocation()) state.locationId = '';
      } catch (error) { state.error = error?.message || t('materials_sup_load_failed', 'Suppliers could not be loaded.'); }
      state.loading = false; render();
    }
    const feeInput = (draft) => { const amount = toCents(draft.fee); return amount == null ? null : { amount_cents: amount, free_above_cents: toCents(draft.freeAbove) }; };
    const emailOk = (value) => !text(value) || EMAIL.test(text(value));
    function setStatus(status, error = ''){
      state.status = status; state.statusError = error;
      options.onStatus?.(status, error);
      const node = host.querySelector('[data-sup-status]');
      if (node) { node.className = `sup-status${error ? ' err' : ''}`; node.innerHTML = statusHtml(); }
    }
    const statusHtml = () => state.statusError ? `<i class="fas fa-circle-exclamation" aria-hidden="true"></i>${esc(state.statusError)}` : state.status === 'saving' ? `<i class="fas fa-circle-notch sup-spin" aria-hidden="true"></i>${esc(t('materials_sup_saving', 'Saving…'))}` : state.status === 'saved' ? `<i class="fas fa-check" aria-hidden="true"></i>${esc(t('materials_sup_saved', 'Saved'))}` : '';
    function markDirty(location = currentLocation()){
      if (!state.draft) return;
      if (location) location.dirty = true; else state.draft.dirty = true;
      clearTimeout(state.saveTimer);
      state.saveTimer = setTimeout(() => save(), 700);
      setStatus('pending');
    }
    /** Saves what changed: the supplier, then each changed location. One save at a time; edits during it save after. */
    async function save(){
      clearTimeout(state.saveTimer); state.saveTimer = 0;
      if (state.saving) { state.again = true; return state.saving; }
      const draft = state.draft; if (!draft?.id) return;
      const locations = draft.locations.filter((entry) => entry.dirty);
      if (!draft.dirty && !locations.length) return;
      if (!text(draft.name)) { setStatus('', t('materials_sup_name_needed', 'Give the supplier a name to save.')); return; }
      if (![draft, ...draft.locations].every((entry) => emailOk(entry.order_email))) { setStatus('', t('materials_sup_email_invalid', 'Not saved: the order email isn’t an email address.')); return; }
      setStatus('saving');
      const run = (async () => {
        let priced = null;
        try {
          if (draft.dirty) {
            draft.dirty = false;
            const offerings = [...draft.offerings].map(([item_id, row]) => ({ item_id, sku: text(row.sku), price_cents: row.price_cents ?? null }));
            const body = { name: text(draft.name), logo: text(draft.logo), order_email: text(draft.order_email), phone: text(draft.phone), address: text(draft.address), delivery_fee: feeInput(draft), offerings, expected_revision: draft.revision };
            const before = state.suppliers.find((row) => row.id === draft.id);
            const saved = (await api().save(orgId(), draft.id, body)).supplier;
            draft.revision = saved.revision;
            const changed = offerings.filter((row) => row.price_cents != null && before?.offerings?.find((entry) => entry.item_id === row.item_id)?.price_cents !== row.price_cents);
            if (changed.length) priced = changed;
            replaceSupplier(saved);
          }
          for (const location of locations) {
            location.dirty = false;
            const input = { name: text(location.name) || t('materials_sup_location', 'Location'), order_email: text(location.order_email), phone: text(location.phone), address: text(location.address), delivery_fee: feeInput(location), overrides: [...location.overrides.values()] };
            const fresh = String(location.id).startsWith('new:');
            const saved = (fresh ? await api().createLocation(orgId(), draft.id, input) : await api().saveLocation(orgId(), draft.id, location.id, { ...input, expected_revision: location.revision })).location;
            if (fresh && state.locationId === location.id) state.locationId = saved.id;
            if (fresh) host.querySelectorAll(`[data-sup-loc="${CSS.escape(location.id)}"], option[value="${CSS.escape(location.id)}"]`).forEach((node) => { if (node.tagName === 'OPTION') node.value = saved.id; else node.dataset.supLoc = saved.id; });
            location.id = saved.id; location.revision = saved.revision;
          }
          const supplier = state.suppliers.find((row) => row.id === draft.id);
          if (supplier) supplier.locations = draft.locations.map((location) => ({ id: location.id, supplier_id: draft.id, name: location.name, order_email: location.order_email, phone: location.phone, address: location.address, delivery_fee: feeInput(location), overrides: [...location.overrides.values()], revision: location.revision }));
          setStatus('saved');
          if (priced) offerCheaper(priced);
          options.onSaved?.(supplier);
        } catch (error) {
          if (error?.status === 409 || /revision|changed/i.test(String(error?.message || ''))) { toast(t('materials_sup_conflict', 'Someone else changed this supplier'), t('materials_sup_conflict_body', 'Their changes are shown now. Make yours again.'), false); state.saving = null; await load(draft.id); return; }
          draft.dirty = true; locations.forEach((location) => { location.dirty = true; });
          setStatus('', error?.message || t('materials_sup_save_failed', 'Not saved. Try again.'));
        }
      })();
      state.saving = run;
      await run;
      state.saving = null;
      if (state.again) { state.again = false; return save(); }
    }
    function replaceSupplier(saved){
      const at = state.suppliers.findIndex((row) => row.id === saved.id);
      if (at >= 0) state.suppliers[at] = saved; else state.suppliers.push(saved);
      const tab = host.querySelector('[data-sup-tab="products"] small'); if (tab) tab.textContent = String(saved.offerings.length);
    }
    async function flush(){ if (state.saveTimer || state.draft?.dirty || state.draft?.locations.some((entry) => entry.dirty)) await save(); else if (state.saving) await state.saving; }

    // ── Base costs ────────────────────────────────────────────────────────
    // Supplier prices are costs, so they are compared with and written to the price book's base cost, never its sell price.
    function applyBaseCosts(costs){
      const changed = items().filter((item) => costs.has(item.id)).map((item) => ({ ...item, internalCost: costs.get(item.id) / 100, internal_cost: costs.get(item.id) / 100 }));
      if (changed.length) pricebook().importItems(changed, { mode: 'merge' });
      return changed.length;
    }
    const baseCents = (item) => Number(item?.internalCost) > 0 ? Math.round(Number(item.internalCost) * 100) : null;
    function offerCheaper(rows){
      if (!pricebook()?.importItems) return;
      const book = itemById();
      const lower = new Map(rows.filter((row) => book.has(row.item_id) && (baseCents(book.get(row.item_id)) == null || row.price_cents < baseCents(book.get(row.item_id)))).map((row) => [row.item_id, row.price_cents]));
      state.cheaper = lower.size ? lower : null;
      const slot = host.querySelector('[data-sup-cheaper]'); if (slot) slot.innerHTML = cheaperHtml();
    }
    const cheaperHtml = () => !state.cheaper ? '' : `<div class="sup-banner" role="status"><i class="fas fa-arrow-trend-down" aria-hidden="true"></i><span>${esc(t('materials_sup_cheaper', '{n} of these costs are lower than (or missing from) your price book’s base cost.', { n: state.cheaper.size }))}</span><button type="button" class="sup-btn" data-sup-cheaper-apply>${esc(t('materials_sup_cheaper_apply', 'Use them as base costs'))}</button><button type="button" class="sup-btn ghost" data-sup-cheaper-dismiss>${esc(t('materials_sup_dismiss', 'Not now'))}</button></div>`;
    async function setLowestEverywhere(){
      const lowest = new Map();
      const consider = (id, cents) => { if (cents != null && (!lowest.has(id) || cents < lowest.get(id))) lowest.set(id, cents); };
      state.suppliers.forEach((supplier) => (supplier.id === state.draft?.id ? [] : supplier.offerings).forEach((row) => consider(row.item_id, row.price_cents)));
      state.draft?.offerings.forEach((row, id) => consider(id, row.price_cents));
      const book = itemById();
      const changes = new Map([...lowest].filter(([id, cents]) => book.has(id) && baseCents(book.get(id)) !== cents));
      if (!changes.size) { toast(t('materials_sup_lowest_none', 'Nothing to update'), t('materials_sup_lowest_none_body', 'Every priced item already matches its lowest supplier cost.'), true); return; }
      const down = [...changes].filter(([id, cents]) => baseCents(book.get(id)) == null || cents < baseCents(book.get(id))).length;
      if (await root.confirm(t('materials_sup_lowest_confirm', 'Set the price book base cost of {n} items to their lowest supplier cost? {down} will go down or be filled in and {up} will go up.', { n: changes.size, down, up: changes.size - down }))) toast(t('materials_sup_book_updated', 'Price book updated'), t('materials_sup_base_updated', '{n} base costs updated.', { n: applyBaseCosts(changes) }), true);
    }

    // ── The list ──────────────────────────────────────────────────────────
    function rowFacts(supplier){
      const priced = supplier.offerings.filter((row) => row.price_cents != null).length;
      const fee = supplier.delivery_fee;
      const facts = [
        `<span><i class="fas fa-boxes-stacked" aria-hidden="true"></i>${esc(supplier.offerings.length ? t('materials_sup_n_products', '{n} products, {p} with a cost', { n: supplier.offerings.length, p: priced }) : t('materials_sup_no_products', 'No products yet'))}</span>`,
        supplier.order_email ? `<span><i class="fas fa-envelope" aria-hidden="true"></i>${esc(supplier.order_email)}</span>` : `<span class="warn"><i class="fas fa-envelope" aria-hidden="true"></i>${esc(t('materials_sup_no_email', 'No order email'))}</span>`,
        `<span><i class="fas fa-truck" aria-hidden="true"></i>${esc(fee ? (fee.free_above_cents != null ? t('materials_sup_fee_free', 'Delivery {fee}, free over {above}', { fee: money(fee.amount_cents), above: money(fee.free_above_cents) }) : t('materials_sup_fee', 'Delivery {fee}', { fee: money(fee.amount_cents) })) : t('materials_sup_no_fee', 'No delivery fee'))}</span>`,
        supplier.locations.length ? `<span><i class="fas fa-location-dot" aria-hidden="true"></i>${esc(t('materials_sup_n_locations', '{n} locations', { n: supplier.locations.length + 1 }))}</span>` : ''
      ];
      return facts.join('');
    }
    function listHtml(){
      const rows = state.suppliers;
      const form = state.newSupplier ? `<form class="sup-newform" data-sup-newform><input class="sup-input" name="name" maxlength="200" autocomplete="off" value="${esc(state.newSupplier.name)}" placeholder="${esc(t('materials_sup_new_placeholder', 'Supplier name, for example ABC Supply'))}" aria-label="${esc(t('materials_sup_name', 'Supplier name'))}"><button type="submit" class="sup-btn primary" ${state.newSupplier.busy ? 'disabled' : ''}>${esc(t('materials_sup_add', 'Add'))}</button><button type="button" class="sup-btn ghost" data-sup-newcancel>${esc(t('materials_sup_cancel', 'Cancel'))}</button></form>` : '';
      return `<div class="sup-listview">
        <div class="sup-listhead"><h3>${esc(t('materials_sup_title', 'Suppliers'))}</h3>${rows.length ? `<span>${esc(String(rows.length))}</span>` : ''}<button type="button" class="sup-btn primary" data-sup-new><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_add_supplier', 'Add supplier'))}</button></div>
        ${form}
        ${rows.length ? `<div class="sup-rows">${rows.map((supplier) => `<button type="button" class="sup-row" data-sup-open="${esc(supplier.id)}">${logoMark(supplier)}<span class="sup-row-main"><strong>${esc(supplier.name)}</strong><span class="sup-row-facts">${rowFacts(supplier)}</span></span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`).join('')}</div>`
          : state.newSupplier ? '' : `<div class="sup-state"><i class="fas fa-truck sup-state-icon" aria-hidden="true"></i><strong>${esc(t('materials_sup_empty_title', 'No suppliers yet'))}</strong><p>${esc(t('materials_sup_empty_body', 'Add the companies you buy materials from. For each one you set what it carries and what it costs you, where orders are emailed and what it charges for delivery.'))}</p><div class="sup-actions"><button type="button" class="sup-btn primary" data-sup-new><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_add_supplier', 'Add supplier'))}</button></div></div>`}
      </div>`;
    }

    // ── Products and costs ────────────────────────────────────────────────
    const groupOf = (item) => text(item.type || item.category) || 'Other';
    function productRows(){
      const needle = state.search.toLowerCase(), location = currentLocation(), groups = new Map();
      const all = state.filter === 'all' || !!needle;
      items().forEach((item) => {
        if (needle && !`${item.name} ${item.code || ''} ${item.category || ''} ${item.manufacturer || ''} ${offer(item.id).sku}`.toLowerCase().includes(needle)) return;
        if (!all && !offer(item.id).carried) return;
        const key = groupOf(item);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      });
      if (!groups.size) return '';
      return [...groups].map(([group, rows]) => {
        const carried = rows.filter((item) => offer(item.id).carried).length;
        return `<tr class="sup-cat"><th colspan="5">${esc(label(group))}<span>${esc(t('materials_sup_n_of_carried', '{n} of {total} carried', { n: carried, total: rows.length }))}</span>${all ? `<button type="button" class="sup-link" data-sup-all="${esc(group)}">${esc(t('materials_sup_carries_all', 'Carries all'))}</button><button type="button" class="sup-link" data-sup-none="${esc(group)}">${esc(t('materials_sup_carries_none', 'None'))}</button>` : ''}</th></tr>${rows.map((item) => {
          const current = offer(item.id), own = !!current.override, unit = text(item.unit);
          const skuValue = location ? (current.override?.sku ?? '') : current.sku;
          const costValue = location ? (current.override && has(current.override, 'price_cents') ? dollars(current.override.price_cents) : '') : dollars(current.price_cents);
          const base = baseCents(item);
          return `<tr class="${current.carried ? '' : 'off'}${own ? ' own' : ''}" data-sup-item="${esc(item.id)}"><td class="sup-check"><input type="checkbox" data-sup-carried ${current.carried ? 'checked' : ''} aria-label="${esc(t('materials_sup_carries', 'Carries {name}', { name: item.name }))}"></td><td class="sup-iname">${esc(item.name)}<small>${esc([item.code ? t('materials_sup_book_sku', 'Price book SKU {sku}', { sku: item.code }) : '', base != null ? t('materials_sup_base_cost', 'base cost {cost}', { cost: money(base) }) : t('materials_sup_base_unset', 'no base cost yet')].filter(Boolean).join(' · '))}</small></td><td class="sup-sku"><label class="sup-cell"><input type="text" data-sup-sku value="${esc(skuValue)}" maxlength="120" placeholder="${esc(location ? current.base?.sku || t('materials_sup_sku', 'Supplier SKU') : t('materials_sup_sku', 'Supplier SKU'))}" aria-label="${esc(t('materials_sup_sku_for', 'Supplier SKU for {name}', { name: item.name }))}"></label></td><td class="sup-cost"><label class="sup-cell cost"><span aria-hidden="true">$</span><input type="text" inputmode="decimal" data-sup-price value="${esc(costValue)}" placeholder="${esc(location && current.base?.price_cents != null ? dollars(current.base.price_cents) : '—')}" title="${esc(t('materials_sup_cost_blank', 'Blank: the cost isn’t known yet'))}" aria-label="${esc(t('materials_sup_cost_for', 'Cost per {unit} for {name}', { unit: unit || t('materials_sup_unit', 'unit'), name: item.name }))}">${unit ? `<small>/ ${esc(unit)}</small>` : ''}</label></td><td class="sup-reset">${location && own ? `<button type="button" data-sup-reset title="${esc(t('materials_sup_reset', 'Use the supplier’s own values again'))}" aria-label="${esc(t('materials_sup_reset', 'Use the supplier’s own values again'))}"><i class="fas fa-rotate-left"></i></button>` : ''}</td></tr>`;
        }).join('')}`;
      }).join('');
    }
    function addPanelHtml(){
      const adding = state.adding, needle = text(adding.query).toLowerCase();
      const found = needle ? items().filter((item) => !offer(item.id).carried && `${item.name} ${item.code || ''} ${item.manufacturer || ''}`.toLowerCase().includes(needle)).slice(0, 12) : [];
      const units = [...new Set(['sq', 'bundle', 'lf', 'ea', 'roll', 'box', 'pail', 'hour', ...items().map((item) => text(item.unit)).filter(Boolean)])];
      const categories = [...new Map(items().map((item) => [text(item.category), groupOf(item)]).filter(([key]) => key)).entries()];
      if (!categories.some(([key]) => key === 'misc')) categories.push(['misc', t('materials_sup_misc', 'Miscellaneous')]);
      const item = adding.item;
      return `<section class="sup-panel" data-sup-addpanel><h4><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_add_product', 'Add a product'))}<button type="button" class="sup-btn ghost" data-sup-addclose>${esc(t('materials_sup_close', 'Close'))}</button></h4>
        <div class="sup-add-grid">
          <div class="sup-add-col"><strong>${esc(t('materials_sup_from_book', 'From your price book'))}</strong><input class="sup-input" data-sup-addsearch value="${esc(adding.query)}" placeholder="${esc(t('materials_sup_find', 'Find an item it carries…'))}" aria-label="${esc(t('materials_sup_find', 'Find an item it carries…'))}">
            <div class="sup-found" data-sup-found>${needle ? (found.length ? found.map((entry) => `<button type="button" data-sup-carry="${esc(entry.id)}"><i class="fas fa-plus" aria-hidden="true"></i>${esc(entry.name)}<small>${esc([entry.unit, label(groupOf(entry))].filter(Boolean).join(' · '))}</small></button>`).join('') : `<p class="sup-note">${esc(t('materials_sup_find_none', 'Nothing in your price book matches. Add it as a new item.'))}</p>`) : `<p class="sup-note">${esc(t('materials_sup_find_hint', 'Type part of a name or SKU.'))}</p>`}</div></div>
          <form class="sup-add-col" data-sup-newitem><strong>${esc(t('materials_sup_new_item', 'Or a new item'))}</strong>
            <div class="sup-form">
              <label class="sup-field wide">${esc(t('materials_sup_item_name', 'Name'))}<input class="sup-input" name="name" maxlength="200" required value="${esc(item.name)}" placeholder="${esc(t('materials_sup_item_name_ph', 'GAF Timberline HDZ'))}"></label>
              <label class="sup-field">${esc(t('materials_sup_item_cost', 'Cost'))}<span class="sup-money"><span aria-hidden="true">$</span><input class="sup-input" name="cost" inputmode="decimal" value="${esc(item.cost)}" placeholder="0.00"></span></label>
              <label class="sup-field">${esc(t('materials_sup_item_unit', 'Per'))}<select name="unit">${units.map((unit) => `<option value="${esc(unit)}" ${unit === (item.unit || 'ea') ? 'selected' : ''}>${esc(unit)}</option>`).join('')}</select></label>
              <label class="sup-field">${esc(t('materials_sup_item_sku', 'Supplier SKU'))} <small>${esc(t('materials_sup_optional', 'optional'))}</small><input class="sup-input" name="sku" maxlength="120" value="${esc(item.sku)}"></label>
              <label class="sup-field">${esc(t('materials_sup_item_category', 'Category'))}<select name="category">${categories.map(([key, name]) => `<option value="${esc(key)}" ${key === (item.category || 'misc') ? 'selected' : ''}>${esc(label(name))}</option>`).join('')}</select></label>
            </div>
            <div class="sup-actions"><button type="submit" class="sup-btn primary"><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_item_add', 'Add to price book and this supplier'))}</button></div>
          </form>
        </div></section>`;
    }
    function reviewHtml(){
      const review = state.review, book = items();
      if (review.loading) return `<section class="sup-panel"><h4><i class="fas fa-file-invoice-dollar" aria-hidden="true"></i>${esc(review.file)}<button type="button" class="sup-btn ghost" data-sup-reviewcancel>${esc(t('materials_sup_cancel', 'Cancel'))}</button></h4><div class="sup-state" role="status"><i class="fas fa-circle-notch sup-spin sup-state-icon" aria-hidden="true"></i><strong>${esc(t('materials_sup_reading', 'Reading the price sheet…'))}</strong><p>${esc(t('materials_sup_reading_body', 'Every row is matched to your price book. This takes up to a minute; nothing changes until you apply it.'))}</p></div></section>`;
      if (review.error) return `<section class="sup-panel"><h4><i class="fas fa-file-invoice-dollar" aria-hidden="true"></i>${esc(review.file)}<button type="button" class="sup-btn ghost" data-sup-reviewcancel>${esc(t('materials_sup_close', 'Close'))}</button></h4><p class="sup-note" role="alert">${esc(review.error)}</p><div class="sup-actions"><button type="button" class="sup-btn" data-sup-sheet><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${esc(t('materials_sup_sheet_again', 'Try another file'))}</button></div></section>`;
      const take = review.rows.filter((row) => row.use !== 'skip');
      const options = (row) => `<option value="skip" ${row.use === 'skip' ? 'selected' : ''}>${esc(t('materials_sup_review_skip', 'Skip this row'))}</option><option value="new" ${row.use === 'new' ? 'selected' : ''}>${esc(t('materials_sup_review_new', '+ Add as a new price book item'))}</option><optgroup label="${esc(t('materials_sup_review_book', 'Your price book'))}">${book.map((item) => `<option value="${esc(item.id)}" ${row.use === item.id ? 'selected' : ''}>${esc(item.name)}${item.unit ? ` (${esc(item.unit)})` : ''}</option>`).join('')}</optgroup>`;
      return `<section class="sup-panel sup-review"><h4><i class="fas fa-file-invoice-dollar" aria-hidden="true"></i>${esc(t('materials_sup_review_title', 'Review {file}', { file: review.file }))}<button type="button" class="sup-btn ghost" data-sup-reviewcancel>${esc(t('materials_sup_cancel', 'Cancel'))}</button></h4>
        <p class="sup-note">${esc(t('materials_sup_review_body', '{n} rows. Check what each one is in your price book and its cost, then apply. Costs are what you pay this supplier; nothing is marked up.', { n: review.rows.length }))}${review.warnings.length ? ` ${esc(review.warnings.join(' '))}` : ''}</p>
        ${review.rows.length ? `<div class="sup-items"><table><thead><tr><th>${esc(t('materials_sup_review_sheet', 'On the sheet'))}</th><th>${esc(t('materials_sup_review_item', 'In your price book'))}</th><th>${esc(t('materials_sup_review_cost', 'Cost'))}</th></tr></thead><tbody>${review.rows.map((row, index) => {
          const item = row.use && row.use !== 'new' && row.use !== 'skip' ? book.find((entry) => entry.id === row.use) : null;
          const unsure = row.use === row.item_id && row.item_id && row.confidence < 0.6;
          const unitDiffers = item && row.unit && text(item.unit) && unitOf(row.unit) !== unitOf(item.unit);
          return `<tr data-sup-rrow="${index}" class="${row.use === 'skip' ? 'skip' : ''}"><td class="sup-rsheet">${esc(row.name)}<small>${esc([row.sku ? `SKU ${row.sku}` : '', row.unit ? t('materials_sup_per', 'per {unit}', { unit: row.unit }) : ''].filter(Boolean).join(' · '))}</small></td><td class="sup-rmatch"><select data-sup-ruse aria-label="${esc(t('materials_sup_review_item_for', 'Price book item for {name}', { name: row.name }))}">${options(row)}</select>${row.use === 'new' ? `<span class="sup-tag new">${esc(t('materials_sup_tag_new', 'New item'))}</span>` : ''}${unsure ? `<span class="sup-tag">${esc(t('materials_sup_tag_check', 'Check'))}</span>` : ''}${unitDiffers ? `<small>${esc(t('materials_sup_unit_differs', 'The sheet prices per {sheet}; your price book counts per {book}. Enter the cost per {book}.', { sheet: row.unit, book: item.unit }))}</small>` : row.note && row.use !== 'skip' && !(item && /\bunit\b/i.test(row.note)) ? `<small>${esc(row.note)}</small>` : ''}</td><td class="sup-cost"><label class="sup-cell cost"><span aria-hidden="true">$</span><input type="text" inputmode="decimal" data-sup-rcost value="${esc(dollars(row.price_cents))}" placeholder="${esc(t('materials_sup_cost_unknown', 'Unknown'))}" aria-label="${esc(t('materials_sup_cost_for', 'Cost per {unit} for {name}', { unit: item?.unit || row.unit || t('materials_sup_unit', 'unit'), name: row.name }))}"></label></td></tr>`;
        }).join('')}</tbody></table></div>` : ''}
        <div class="sup-actions"><span class="sup-note">${esc(t('materials_sup_review_count', '{n} to apply, {k} new price book items', { n: take.length, k: take.filter((row) => row.use === 'new').length }))}</span><span style="flex:1"></span><button type="button" class="sup-btn" data-sup-reviewcancel>${esc(t('materials_sup_cancel', 'Cancel'))}</button><button type="button" class="sup-btn primary" data-sup-reviewapply ${take.length ? '' : 'disabled'}>${esc(t('materials_sup_review_apply', 'Apply {n}', { n: take.length }))}</button></div>
      </section>`;
    }
    function productsHtml(){
      const location = currentLocation(), draft = state.draft;
      if (!pricebook()?.getState) return `<div class="sup-state"><strong>${esc(t('materials_sup_no_book', 'The price book isn’t available here.'))}</strong></div>`;
      if (state.review) return reviewHtml();
      const carriedCount = items().filter((item) => offer(item.id).carried).length;
      const rows = productRows();
      const empty = !carriedCount && state.filter === 'carried' && !state.search && !state.adding;
      return `<div data-sup-cheaper>${cheaperHtml()}</div>
        <div class="sup-tools"><input class="sup-input" data-sup-search value="${esc(state.search)}" placeholder="${esc(t('materials_sup_search', 'Search products'))}" aria-label="${esc(t('materials_sup_search', 'Search products'))}"><div class="sup-seg" role="group" aria-label="${esc(t('materials_sup_show', 'Show'))}"><button type="button" data-sup-filter="carried" aria-pressed="${state.filter === 'carried'}">${esc(t('materials_sup_filter_carried', 'Carried ({n})', { n: carriedCount }))}</button><button type="button" data-sup-filter="all" aria-pressed="${state.filter === 'all'}">${esc(t('materials_sup_filter_all', 'Whole price book'))}</button></div><button type="button" class="sup-btn" data-sup-addopen><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_add_product', 'Add a product'))}</button><button type="button" class="sup-btn" data-sup-sheet><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${esc(t('materials_sup_upload_sheet', 'Upload price sheet'))}</button></div>
        ${state.adding ? addPanelHtml() : ''}
        ${location ? `<p class="sup-note">${esc(t('materials_sup_location_note', 'Showing {name}. Grey values come from the supplier; type over one to give this location its own.', { name: location.name || t('materials_sup_location', 'Location') }))}</p>` : ''}
        ${empty ? `<div class="sup-state"><i class="fas fa-boxes-stacked sup-state-icon" aria-hidden="true"></i><strong>${esc(t('materials_sup_products_empty', 'No products yet'))}</strong><p>${esc(t('materials_sup_products_empty_body', 'Add what {name} sells you and what it costs: upload its price sheet, pick items from your price book, or add new ones.', { name: draft.name || t('materials_sup_this', 'this supplier') }))}</p><div class="sup-actions"><button type="button" class="sup-btn primary" data-sup-sheet><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${esc(t('materials_sup_upload_sheet', 'Upload price sheet'))}</button><button type="button" class="sup-btn" data-sup-addopen><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_add_product', 'Add a product'))}</button><button type="button" class="sup-btn" data-sup-filter="all">${esc(t('materials_sup_pick_book', 'Pick from the price book'))}</button></div></div>`
          : !rows && state.adding && !state.search ? ''
          : rows ? `<div class="sup-items"><table><thead><tr><th></th><th>${esc(t('materials_sup_col_item', 'Product'))}</th><th>${esc(t('materials_sup_col_sku', 'Supplier SKU'))}</th><th>${esc(t('materials_sup_col_cost', 'Your cost'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
          : `<p class="sup-note" style="padding:14px 2px">${esc(items().length ? t('materials_sup_no_match', 'No products match.') : t('materials_sup_book_empty', 'Your price book has no items yet. Add a new item above.'))}</p>`}
        <div class="sup-actions"><span class="sup-note" style="flex:1">${esc(t('materials_sup_products_note', 'Costs are per price book unit. Leave a cost blank when the supplier carries an item but you don’t know the price.'))}</span>${carriedCount && !setup ? `<button type="button" class="sup-btn ghost" data-sup-lowest title="${esc(t('materials_sup_lowest_tip', 'Set each item’s price book base cost to its lowest cost from any supplier'))}"><i class="fas fa-arrow-down-short-wide" aria-hidden="true"></i>${esc(t('materials_sup_lowest', 'Base costs from lowest supplier cost'))}</button>` : ''}</div>`;
    }

    // ── Ordering, delivery and details ────────────────────────────────────
    const field = (name, value, { label: title, placeholder = '', type = 'text', money: isMoney = false, invalid = false, wide = false, owner = '' } = {}) => `<label class="sup-field${wide ? ' wide' : ''}">${esc(title)}${isMoney ? `<span class="sup-money"><span aria-hidden="true">$</span>` : ''}<input class="sup-input" type="${type}" ${isMoney ? 'inputmode="decimal"' : ''} data-sup-field="${name}" ${owner ? `data-sup-owner="${owner}"` : ''} value="${esc(value)}" placeholder="${esc(placeholder)}" ${invalid ? 'aria-invalid="true"' : ''}>${isMoney ? '</span>' : ''}</label>`;
    function orderingHtml(){
      const draft = state.draft, location = currentLocation(), target = location || draft;
      const inherit = (value, fallback) => location ? (text(value) ? t('materials_sup_inherit', '{value} (supplier)', { value }) : fallback) : fallback;
      return `<section class="sup-card"><h4><i class="fas fa-envelope" aria-hidden="true"></i>${esc(t('materials_sup_ordering', 'Ordering'))}</h4><p>${esc(t('materials_sup_ordering_body', 'Order Materials emails your purchase orders to this address.'))}</p>
          <div class="sup-fields">${field('order_email', target.order_email, { label: t('materials_sup_order_email', 'Order email'), type: 'email', placeholder: location ? inherit(draft.order_email, 'orders@supplier.com') : 'orders@supplier.com', invalid: !emailOk(target.order_email) })}${field('phone', target.phone, { label: t('materials_sup_phone', 'Phone'), type: 'tel', placeholder: location ? inherit(draft.phone, '') : '' })}</div></section>
        <section class="sup-card"><h4><i class="fas fa-truck" aria-hidden="true"></i>${esc(t('materials_sup_delivery', 'Delivery'))}</h4><p>${esc(t('materials_sup_delivery_body', 'Added to an order’s cost when the supplier delivers. Leave the fee blank if delivery is free.'))}</p>
          <div class="sup-fields">${field('fee', target.fee, { label: t('materials_sup_fee_label', 'Delivery fee'), money: true, placeholder: location ? inherit(draft.fee, t('materials_sup_none', 'None')) : t('materials_sup_none', 'None') })}${field('freeAbove', target.freeAbove, { label: t('materials_sup_free_above', 'Free delivery on orders over'), money: true, placeholder: location ? inherit(draft.freeAbove, t('materials_sup_never', 'Never')) : t('materials_sup_never', 'Never') })}</div></section>
        <section class="sup-card"><h4><i class="fas fa-location-dot" aria-hidden="true"></i>${esc(t('materials_sup_locations', 'Locations'))}</h4><p>${esc(t('materials_sup_locations_body', 'A branch that takes its own orders or charges different prices or delivery. It keeps everything else from the supplier.'))}</p>
          ${locationsHtml()}</section>`;
    }
    function locationsHtml(){
      const draft = state.draft, location = currentLocation();
      const differs = (entry) => entry.overrides.size + (text(entry.fee) ? 1 : 0) + (text(entry.order_email) ? 1 : 0);
      return `<div class="sup-locs">${draft.locations.length ? `<button type="button" class="sup-loc" data-sup-loc="" aria-current="${!location}"><i class="fas fa-building" aria-hidden="true"></i><strong>${esc(t('materials_sup_all_locations', 'The supplier (every location)'))}</strong></button>${draft.locations.map((entry) => `<button type="button" class="sup-loc" data-sup-loc="${esc(entry.id)}" aria-current="${entry === location}"><i class="fas fa-location-dot" aria-hidden="true"></i><strong>${esc(entry.name || t('materials_sup_location', 'Location'))}</strong><small>${esc(differs(entry) ? t('materials_sup_n_different', '{n} different', { n: differs(entry) }) : t('materials_sup_same', 'same as the supplier'))}</small></button>`).join('')}` : `<p class="sup-note">${esc(t('materials_sup_one_location', 'One location.'))}</p>`}</div>
        ${location ? `<div class="sup-fields">${field('name', location.name, { label: t('materials_sup_location_name', 'Location name') })}</div>` : ''}
        <div class="sup-actions"><button type="button" class="sup-btn" data-sup-addloc><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('materials_sup_add_location', 'Add a location'))}</button>${location ? `<button type="button" class="sup-btn danger" data-sup-removeloc><i class="fas fa-trash" aria-hidden="true"></i>${esc(t('materials_sup_remove_location', 'Remove this location'))}</button>` : ''}</div>`;
    }
    function detailsHtml(){
      const draft = state.draft, location = currentLocation(), target = location || draft;
      return `<section class="sup-card"><h4><i class="fas fa-address-card" aria-hidden="true"></i>${esc(location ? t('materials_sup_location_details', '{name} details', { name: location.name || t('materials_sup_location', 'Location') }) : t('materials_sup_details', 'Supplier details'))}</h4>
          <div class="sup-fields">${location ? field('name', location.name, { label: t('materials_sup_location_name', 'Location name') }) : field('name', draft.name, { label: t('materials_sup_name', 'Supplier name'), owner: 'supplier' })}${field('phone', target.phone, { label: t('materials_sup_phone', 'Phone'), type: 'tel', placeholder: location ? draft.phone : '' })}${field('address', target.address, { label: t('materials_sup_address', 'Address'), wide: true })}</div></section>
        ${location ? '' : `<section class="sup-card"><h4><i class="fas fa-image" aria-hidden="true"></i>${esc(t('materials_sup_logo', 'Logo'))}</h4><p>${esc(t('materials_sup_logo_body', 'Shown beside the supplier in orders and lists.'))}</p><div class="sup-actions"><label class="sup-mark sup-logo${draft.logo ? '' : ' empty'}" style="width:56px;height:56px">${draft.logo ? `<img src="${esc(draft.logo)}" alt="">` : '<i class="fas fa-image" aria-hidden="true"></i>'}<input type="file" accept="image/png,image/jpeg,image/webp" data-sup-logo aria-label="${esc(t('materials_sup_logo', 'Logo'))}"></label>${draft.logo ? `<button type="button" class="sup-link" data-sup-logoclear>${esc(t('materials_sup_logo_remove', 'Remove logo'))}</button>` : `<span class="sup-note">${esc(t('materials_sup_logo_add', 'Click the box to add one.'))}</span>`}</div></section>`}
        ${setup ? '' : `<div class="sup-actions"><button type="button" class="sup-btn danger" data-sup-delete><i class="fas fa-trash" aria-hidden="true"></i>${esc(t('materials_sup_delete', 'Remove this supplier'))}</button></div>`}`;
    }

    // ── One supplier ──────────────────────────────────────────────────────
    function detailHtml(){
      const draft = state.draft, location = currentLocation();
      const switcher = setup && visibleSuppliers().length > 1 ? `<div class="sup-switch" role="group" aria-label="${esc(t('materials_sup_title', 'Suppliers'))}">${visibleSuppliers().map((supplier) => `<button type="button" class="sup-pill" data-sup-open="${esc(supplier.id)}" aria-pressed="${supplier.id === draft.id}">${logoMark(supplier)}${esc(supplier.name)}<small>${esc(String(supplier.offerings.length))}</small></button>`).join('')}</div>` : '';
      const head = page ? '' : setup ? `<div class="sup-dhead"><span class="sup-status" data-sup-status>${statusHtml()}</span></div>`
        : `<div class="sup-dhead"><button type="button" class="sup-btn ghost" data-sup-back aria-label="${esc(t('materials_sup_back', 'All suppliers'))}"><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(t('materials_sup_title', 'Suppliers'))}</button><label class="sup-mark sup-logo${draft.logo ? '' : ' empty'}" title="${esc(draft.logo ? t('materials_sup_logo_change', 'Change the logo') : t('materials_sup_logo_add_title', 'Add a logo'))}">${draft.logo ? `<img src="${esc(draft.logo)}" alt="">` : '<i class="fas fa-image" aria-hidden="true"></i>'}<input type="file" accept="image/png,image/jpeg,image/webp" data-sup-logo aria-label="${esc(t('materials_sup_logo', 'Logo'))}"></label><input class="sup-name" data-sup-field="name" data-sup-owner="supplier" value="${esc(draft.name)}" maxlength="200" placeholder="${esc(t('materials_sup_name', 'Supplier name'))}" aria-label="${esc(t('materials_sup_name', 'Supplier name'))}"><span class="sup-status${state.statusError ? ' err' : ''}" data-sup-status>${statusHtml()}</span></div>`;
      const tabs = TABS.length > 1 || draft.locations.length ? `<div class="sup-tabs" role="tablist">${TABS.length > 1 ? TABS.map((tab) => `<button type="button" class="sup-tab" role="tab" data-sup-tab="${tab.id}" aria-selected="${state.tab === tab.id}"><i class="fas ${tab.icon}" aria-hidden="true"></i>${esc(tab.label())}${tab.id === 'products' ? `<small>${esc(String(draft.offerings.size))}</small>` : ''}</button>`).join('') : ''}${draft.locations.length ? `<label class="sup-scope">${esc(t('materials_sup_showing', 'Showing'))}<select data-sup-scope><option value="">${esc(t('materials_sup_all_locations_short', 'All locations'))}</option>${draft.locations.map((entry) => `<option value="${esc(entry.id)}" ${entry === location ? 'selected' : ''}>${esc(entry.name || t('materials_sup_location', 'Location'))}</option>`).join('')}</select></label>` : ''}</div>` : '';
      const body = state.tab === 'ordering' ? orderingHtml() : state.tab === 'details' ? detailsHtml() : productsHtml();
      return `<div class="sup-detail">${switcher}${head}${tabs}<div class="sup-body" role="tabpanel">${body}</div></div>`;
    }

    function render(){
      if (state.destroyed) return;
      let html;
      if (state.loading && !state.suppliers.length) html = `<div class="sup-state" role="status"><i class="fas fa-circle-notch sup-spin" aria-hidden="true"></i>${esc(t('materials_sup_loading', 'Loading suppliers…'))}</div>`;
      else if (state.error) html = `<div class="sup-state" role="alert"><i class="fas fa-triangle-exclamation sup-state-icon" aria-hidden="true"></i><p>${esc(state.error)}</p><div class="sup-actions"><button type="button" class="sup-btn" data-sup-retry>${esc(t('materials_sup_retry', 'Try again'))}</button></div></div>`;
      else if (state.view === 'detail' && state.draft) html = detailHtml();
      else if (setup) html = `<div class="sup-state"><p>${esc(t('materials_sup_setup_none', 'Add a supplier first.'))}</p></div>`;
      else html = listHtml();
      const scroll = host.querySelector('.sup-body')?.scrollTop || 0;
      host.innerHTML = `<div class="sup" data-layout="${setup ? 'setup' : page ? 'page' : 'settings'}">${html}</div>`;
      const body = host.querySelector('.sup-body'); if (body && scroll) body.scrollTop = scroll;
    }
    const redrawBody = () => { const body = host.querySelector('.sup-body'); if (!body) return render(); const scroll = body.scrollTop; body.innerHTML = state.tab === 'ordering' ? orderingHtml() : state.tab === 'details' ? detailsHtml() : productsHtml(); body.scrollTop = scroll; };

    async function open(id){
      await flush();
      const supplier = state.suppliers.find((row) => row.id === id); if (!supplier) return;
      state.selectedId = id; state.draft = draftFrom(supplier); state.view = 'detail'; state.locationId = ''; state.adding = null; state.review = null; state.cheaper = null; state.search = '';
      state.filter = supplier.offerings.length ? 'carried' : state.filter; setStatus(''); render();
    }
    async function createSupplier(name){
      if (!text(name)) return;
      if (state.suppliers.some((row) => row.name.toLowerCase() === text(name).toLowerCase())) { const match = state.suppliers.find((row) => row.name.toLowerCase() === text(name).toLowerCase()); state.newSupplier = null; return open(match.id); }
      state.newSupplier = { name, busy: true }; render();
      try {
        const saved = (await api().create(orgId(), { name: text(name) })).supplier;
        state.newSupplier = null; replaceSupplier(saved);
        toast(t('materials_sup_added', 'Supplier added'), saved.name, true);
        await open(saved.id);
      } catch (error) { state.newSupplier = { name, busy: false }; render(); toast(t('materials_sup_add_failed', 'Could not add the supplier'), error?.message || '', false); }
    }
    function setCarried(itemId, carry){
      const location = currentLocation(), draft = state.draft;
      if (!location) { if (carry) { if (!draft.offerings.has(itemId)) draft.offerings.set(itemId, { sku: '', price_cents: null }); } else draft.offerings.delete(itemId); return; }
      const inherited = draft.offerings.has(itemId), override = { ...(location.overrides.get(itemId) || { item_id: itemId }) };
      if (carry === inherited) delete override.carried; else override.carried = carry;
      if (Object.keys(override).length > 1) location.overrides.set(itemId, override); else location.overrides.delete(itemId);
    }

    // ── Price sheets ──────────────────────────────────────────────────────
    function pickSheet(){
      const picker = document.createElement('input'); picker.type = 'file'; picker.accept = '.csv,.tsv,.txt,.xlsx,.xls,.pdf,.png,.jpg,.jpeg,.webp';
      picker.addEventListener('change', () => { const file = picker.files?.[0]; if (file) readSheet(file); }, { once: true });
      picker.click();
    }
    async function readSheet(file){
      const draft = state.draft; if (!draft?.id) return;
      state.adding = null;
      if (file.size > 10 * 1024 * 1024) { state.review = { file: file.name, error: t('materials_sup_sheet_big', 'A price sheet must be 10 MB or smaller.') }; redrawBody(); return; }
      const ticket = {}; state.review = { file: file.name, loading: true, ticket }; redrawBody();
      try {
        const textual = /\.(csv|tsv|txt)$/i.test(file.name) || /^text\//.test(file.type);
        const payload = textual ? { name: file.name, content_type: file.type || 'text/plain', text: await file.text() } : { name: file.name, content_type: file.type || '', data_base64: await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || '').split(',')[1] || ''); reader.onerror = () => reject(reader.error || new Error(t('materials_sup_sheet_unreadable', 'That file could not be read.'))); reader.readAsDataURL(file); }) };
        const body = { file: payload, items: items().slice(0, 3000).map((item) => ({ id: String(item.id), name: String(item.name || '').slice(0, 300), code: text(item.code).slice(0, 120), unit: text(item.unit).slice(0, 40), manufacturer: text(item.manufacturer).slice(0, 120) })) };
        const read = api().readPriceSheet ? api().readPriceSheet(orgId(), draft.id, body) : root.MaterialsAPI.request(`/organizations/${encodeURIComponent(orgId())}/suppliers/${encodeURIComponent(draft.id)}/price-sheet`, { method: 'POST', body });
        const sheet = (await read).sheet || {};
        if (state.review?.ticket !== ticket) return;
        state.review = { file: file.name, warnings: Array.isArray(sheet.warnings) ? sheet.warnings : [], rows: (sheet.rows || []).map((row) => ({ ...row, use: row.item_id || (row.price_cents != null ? 'new' : 'skip') })) };
      } catch (error) {
        if (state.review?.ticket !== ticket) return;
        state.review = { file: file.name, error: error?.message || t('materials_sup_sheet_failed', 'The price sheet could not be read.') };
      }
      if (state.draft === draft) redrawBody();
    }
    function applyReview(){
      const review = state.review, draft = state.draft, book = itemById();
      const take = review.rows.filter((row) => row.use !== 'skip');
      const fresh = [], priced = [];
      // A row matched to an item twice keeps the last one.
      for (const row of take) {
        let itemId = row.use;
        if (itemId === 'new') {
          itemId = `sup_${text(row.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item'}_${Math.random().toString(36).slice(2, 7)}`;
          fresh.push({ id: itemId, name: row.name, code: '', category: 'misc', unit: unitOf(row.unit), internal_cost: row.price_cents != null ? row.price_cents / 100 : 0, unit_price: 0, autoAdd: false, description: '' });
        } else if (!book.has(itemId)) continue;
        draft.offerings.set(itemId, { sku: text(row.sku) || draft.offerings.get(itemId)?.sku || '', price_cents: row.price_cents ?? draft.offerings.get(itemId)?.price_cents ?? null });
        if (row.price_cents != null) priced.push({ item_id: itemId, price_cents: row.price_cents });
      }
      if (fresh.length) pricebook().importItems(fresh, { mode: 'merge' });
      state.review = null; state.filter = 'carried';
      markDirty(null);
      toast(t('materials_sup_sheet_applied', 'Price sheet applied'), t('materials_sup_sheet_applied_body', '{n} products updated{k}.', { n: take.length, k: fresh.length ? t('materials_sup_sheet_new', ', {k} added to your price book', { k: fresh.length }) : '' }), true);
      redrawBody();
    }

    // ── Events ────────────────────────────────────────────────────────────
    host.addEventListener('click', async (event) => {
      const button = event.target.closest('button'); if (!button || !host.contains(button)) return;
      const data = button.dataset, draft = state.draft;
      if ('supRetry' in data) load();
      else if ('supNew' in data) { state.newSupplier = { name: '', busy: false }; render(); host.querySelector('[data-sup-newform] input')?.focus(); }
      else if ('supNewcancel' in data) { state.newSupplier = null; render(); }
      else if (data.supOpen) open(data.supOpen);
      else if ('supBack' in data) { await flush(); state.view = 'list'; state.draft = null; state.selectedId = ''; render(); }
      else if (data.supTab) { state.tab = data.supTab; state.adding = null; render(); }
      else if (data.supFilter) { state.filter = data.supFilter; redrawBody(); }
      else if ('supAddopen' in data) { state.adding = state.adding || { query: '', item: { name: '', cost: '', unit: 'ea', sku: '', category: 'misc' } }; redrawBody(); host.querySelector('[data-sup-addsearch]')?.focus(); }
      else if ('supAddclose' in data) { state.adding = null; redrawBody(); }
      else if (data.supCarry) {
        setCarried(data.supCarry, true); markDirty();
        const found = host.querySelector('[data-sup-found]'); button.remove();
        if (found && !found.querySelector('button')) state.adding.query = '';
        const tbody = host.querySelector('.sup-items tbody'); if (tbody) tbody.innerHTML = productRows(); else redrawBody();
        const tab = host.querySelector('[data-sup-tab="products"] small'); if (tab) tab.textContent = String(draft.offerings.size);
        host.querySelector(`[data-sup-item="${CSS.escape(data.supCarry)}"] [data-sup-price]`)?.focus();
      }
      else if ('supSheet' in data) pickSheet();
      else if ('supReviewcancel' in data) { state.review = null; redrawBody(); }
      else if ('supReviewapply' in data) applyReview();
      else if ('supCheaperApply' in data && state.cheaper) { const n = applyBaseCosts(state.cheaper); state.cheaper = null; redrawBody(); toast(t('materials_sup_book_updated', 'Price book updated'), t('materials_sup_base_updated', '{n} base costs updated.', { n }), true); }
      else if ('supCheaperDismiss' in data) { state.cheaper = null; const slot = host.querySelector('[data-sup-cheaper]'); if (slot) slot.innerHTML = ''; }
      else if ('supLowest' in data) setLowestEverywhere();
      else if (data.supAll || data.supNone) {
        const group = data.supAll || data.supNone, carry = !!data.supAll;
        items().filter((item) => groupOf(item) === group).forEach((item) => setCarried(item.id, carry));
        markDirty(); redrawBody();
      }
      else if ('supReset' in data) { const location = currentLocation(); if (!location) return; location.overrides.delete(button.closest('[data-sup-item]').dataset.supItem); markDirty(location); redrawBody(); }
      else if ('supLoc' in data) { state.locationId = data.supLoc; render(); }
      else if ('supAddloc' in data) {
        const id = `new:${Date.now()}`;
        draft.locations.push({ id, revision: 0, name: t('materials_sup_location_n', 'Location {n}', { n: draft.locations.length + 2 }), order_email: '', phone: '', address: '', fee: '', freeAbove: '', dirty: true, overrides: new Map() });
        state.locationId = id; markDirty(draft.locations[draft.locations.length - 1]); render();
        host.querySelector('.sup-locs ~ .sup-fields [data-sup-field="name"]')?.select();
      }
      else if ('supRemoveloc' in data) {
        const location = currentLocation(); if (!location || !await root.confirm(t('materials_sup_remove_location_confirm', 'Remove {name}?', { name: location.name || t('materials_sup_location', 'this location') }))) return;
        try { await flush(); if (!String(location.id).startsWith('new:')) await api().archiveLocation(orgId(), draft.id, location.id); draft.locations = draft.locations.filter((entry) => entry !== location); state.locationId = ''; render(); }
        catch (error) { toast(t('materials_sup_remove_location_failed', 'Could not remove the location'), error?.message || '', false); }
      }
      else if ('supLogoclear' in data) { draft.logo = ''; markDirty(null); render(); }
      else if ('supDelete' in data) {
        if (!await root.confirm(t('materials_sup_delete_confirm', 'Remove {name}? Its products, costs and locations are removed with it.', { name: draft.name }))) return;
        try { clearTimeout(state.saveTimer); await api().archive(orgId(), draft.id); toast(t('materials_sup_removed', 'Supplier removed'), draft.name, true); if (page) { options.onGone?.(); return; } state.view = 'list'; state.draft = null; state.selectedId = ''; await load(); }
        catch (error) { toast(t('materials_sup_remove_failed', 'Could not remove the supplier'), error?.message || '', false); }
      }
    });
    host.addEventListener('submit', (event) => {
      const form = event.target;
      if (form.matches('[data-sup-newform]')) { event.preventDefault(); createSupplier(form.elements.name.value); return; }
      if (form.matches('[data-sup-newitem]')) {
        event.preventDefault();
        const name = text(form.elements.name.value); if (!name) { form.elements.name.focus(); return; }
        if (!pricebook()?.importItems) return;
        const cost = toCents(form.elements.cost.value), id = `sup_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item'}_${Math.random().toString(36).slice(2, 7)}`;
        pricebook().importItems([{ id, name, code: '', category: form.elements.category.value || 'misc', unit: form.elements.unit.value || 'ea', internal_cost: cost != null ? cost / 100 : 0, unit_price: 0, autoAdd: false, description: '' }], { mode: 'merge' });
        state.draft.offerings.set(id, { sku: text(form.elements.sku.value), price_cents: cost });
        state.adding = { query: '', item: { name: '', cost: '', unit: form.elements.unit.value, sku: '', category: form.elements.category.value } };
        state.filter = 'carried'; state.search = '';
        markDirty(null); redrawBody();
        toast(t('materials_sup_item_added', 'Product added'), t('materials_sup_item_added_body', '{name} is in your price book and carried by {supplier}.', { name, supplier: state.draft.name }), true);
        host.querySelector('[data-sup-newitem] [name="name"]')?.focus();
      }
    });
    // Logos are stored with the supplier, so they are scaled to fit a 128px box before saving.
    function readLogo(file){
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file), image = new Image();
        image.onload = () => {
          URL.revokeObjectURL(url);
          const scale = Math.min(1, 128 / Math.max(image.naturalWidth || 128, image.naturalHeight || 128));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round((image.naturalWidth || 128) * scale)); canvas.height = Math.max(1, Math.round((image.naturalHeight || 128) * scale));
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/png'));
        };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error(t('materials_sup_logo_unreadable', 'That file could not be read as an image.'))); };
        image.src = url;
      });
    }
    host.addEventListener('change', (event) => {
      const input = event.target;
      if (input.matches('[data-sup-logo]')) {
        const file = input.files?.[0]; if (!file) return;
        readLogo(file).then((logo) => { state.draft.logo = logo; markDirty(null); render(); }).catch((error) => toast(t('materials_sup_logo_failed', 'Could not use that logo'), error?.message || '', false));
        return;
      }
      if (input.matches('[data-sup-scope]')) { state.locationId = input.value; render(); return; }
      if (input.matches('[data-sup-carried]')) {
        const row = input.closest('[data-sup-item]'); setCarried(row.dataset.supItem, input.checked); markDirty();
        row.classList.toggle('off', !input.checked);
        const tab = host.querySelector('[data-sup-tab="products"] small'); if (tab) tab.textContent = String(state.draft.offerings.size);
        return;
      }
      if (input.matches('[data-sup-ruse]')) { state.review.rows[Number(input.closest('[data-sup-rrow]').dataset.supRrow)].use = input.value; redrawBody(); return; }
      if (input.matches('[data-sup-field="order_email"]')) input.setAttribute('aria-invalid', String(!emailOk(input.value)));
    });
    host.addEventListener('input', (event) => {
      const input = event.target, draft = state.draft, location = currentLocation();
      if (input.matches('[data-sup-search]')) { state.search = input.value; const box = host.querySelector('.sup-items tbody'); if (box && productRows()) box.innerHTML = productRows(); else { redrawBody(); const again = host.querySelector('[data-sup-search]'); again?.focus(); again?.setSelectionRange(again.value.length, again.value.length); } return; }
      if (input.matches('[data-sup-addsearch]')) { state.adding.query = input.value; const found = host.querySelector('[data-sup-found]'); const fresh = document.createElement('div'); fresh.innerHTML = addPanelHtml(); const next = fresh.querySelector('[data-sup-found]'); if (found && next) found.innerHTML = next.innerHTML; return; }
      if (input.matches('[data-sup-rcost]')) { state.review.rows[Number(input.closest('[data-sup-rrow]').dataset.supRrow)].price_cents = toCents(input.value); return; }
      if (input.closest('[data-sup-newitem]')) { const form = input.closest('form'); state.adding.item = { name: form.elements.name.value, cost: form.elements.cost.value, unit: form.elements.unit.value, sku: form.elements.sku.value, category: form.elements.category.value }; return; }
      if (input.closest('[data-sup-newform]')) { state.newSupplier.name = input.value; return; }
      if (input.dataset.supField) {
        const owner = input.dataset.supOwner === 'supplier' ? draft : location || draft;
        owner[input.dataset.supField] = input.value;
        if (input.dataset.supField === 'order_email' && emailOk(input.value)) input.removeAttribute('aria-invalid');
        markDirty(owner === draft ? null : owner);
        return;
      }
      const row = input.closest('[data-sup-item]'); if (!row) return;
      const itemId = row.dataset.supItem, key = input.matches('[data-sup-sku]') ? 'sku' : input.matches('[data-sup-price]') ? 'price_cents' : '';
      if (!key) return;
      const value = key === 'sku' ? input.value.trim() : toCents(input.value);
      if (!location) { const entry = draft.offerings.get(itemId) || { sku: '', price_cents: null }; entry[key] = value; draft.offerings.set(itemId, entry); }
      else {
        const override = { ...(location.overrides.get(itemId) || { item_id: itemId }) };
        if (input.value.trim() === '') delete override[key]; else override[key] = value;
        if (Object.keys(override).length > 1) location.overrides.set(itemId, override); else location.overrides.delete(itemId);
        row.classList.toggle('own', location.overrides.has(itemId));
      }
      markDirty();
    });
    const flushOnLeave = () => { if (state.saveTimer) save(); };
    root.addEventListener('pagehide', flushOnLeave);
    load();
    return {
      reload: () => flush().then(() => load()),
      flush,
      select: (id) => open(id),
      destroy(){ flushOnLeave(); state.destroyed = true; root.removeEventListener('pagehide', flushOnLeave); host.innerHTML = ''; }
    };
  }

  root.FirstMateSupplierSettings = { mount };
})(window);

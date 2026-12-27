/* QuickBooks widgets (docs/architecture/quickbooks.md, "The widgets"): what is in QuickBooks, and whose customers match.
 *
 *   FirstMateQuickBooks.mountRecords(host, { orgId, config, onChanged? })     widget quickbooks.records
 *   FirstMateQuickBooks.mountCustomers(host, { orgId, config, onChanged? })   widget quickbooks.customers
 *     -> { ready, refresh(), show(config), destroy() }
 *
 * `config` is the filters of the published data of the same name, so the assistant shows exactly what it read:
 *   records    { kind, state, text, project_id, contact_id, record_id, from, to, title }
 *   customers  { state, text, contact_id, title }
 * The person can change every filter from there. The server pages, searches and counts; this draws one page, and a
 * refresh in the background patches the rows that changed. The same two views are tabs of Settings › Connections ›
 * QuickBooks Online (apps/settings/connections.js). Loaded by connection-widgets.js the first time one is shown.
 */
(function(root){
  'use strict';
  if (root.FirstMateQuickBooks) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const enc = encodeURIComponent;
  const KINDS = {
    invoice:['Invoices', 'fa-file-invoice-dollar'], payment:['Payments', 'fa-money-check-dollar'], payment_in:['From QuickBooks', 'fa-arrow-right-to-bracket'], refund:['Refunds', 'fa-rotate-left'], deposit:['Card payouts', 'fa-building-columns'],
    estimate:['Estimates', 'fa-file-signature'], purchase_order:['Purchase orders', 'fa-cart-shopping'], bill:['Bills', 'fa-receipt'], bill_payment:['Bill payments', 'fa-money-bill-transfer'], bill_payment_in:['Bills paid in QuickBooks', 'fa-arrow-right-to-bracket'], receipt:['Receipts', 'fa-receipt'], expense:['Expenses', 'fa-wallet'], customer:['Customers', 'fa-user'], project:['Projects', 'fa-house'], vendor:['Suppliers', 'fa-truck']
  };
  const STATES = { synced:['ok', 'In QuickBooks'], failed:['bad', 'Not accepted'], waiting:['wait', 'Waiting'], not_sent:['off', 'Not sent'], removed:['off', 'Removed'] };
  const STATE_FILTERS = [['', 'Any status', 'all'], ['connected', 'In QuickBooks', 'connected'], ['attention', 'Needs attention', 'attention'], ['waiting', 'Waiting', 'waiting'], ['not_sent', 'Not sent', 'not_sent'], ['removed', 'Removed', 'removed']];
  const CUSTOMER_FILTERS = [['to_match', 'To match'], ['matched', 'Matched'], ['here_only', 'Only in FirstMate'], ['', 'All']];

  const money = (cents) => cents == null ? '' : (cents / 100).toLocaleString([], { style:'currency', currency:'USD' });
  const dateText = (value) => { if (!value) return ''; const [y, m, d] = value.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString([], { month:'short', day:'numeric', ...(y === new Date().getFullYear() ? {} : { year:'numeric' }) }); };
  const ago = (value) => { if (!value) return ''; const s = Math.round((Date.now() - Date.parse(value)) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(value).toLocaleDateString([], { month:'short', day:'numeric' }); };
  const csrf = () => { const name = `${root.__APP?.platformSessionCookieName || 'fm_platform_session'}_csrf=`, cookie = document.cookie.split(';').map((v) => v.trim()).find((v) => v.startsWith(name)); return cookie ? decodeURIComponent(cookie.slice(name.length)) : ''; };
  async function call(orgId, method, path, body){
    const response = await (root.PlatformAPI?.fetch || root.fetch)(`/v1/integrations/organizations/${enc(orgId)}/quickbooks${path}`, { method, credentials:'same-origin',
      headers:{ ...(body ? { 'Content-Type':'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token':csrf() } : {}) }, ...(body ? { body:JSON.stringify(body) } : {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(result.message || 'Could not reach QuickBooks. Try again.'); error.code = result.code || result.error || ''; throw error; }
    return result;
  }
  const query = (values) => { const q = new URLSearchParams(); for (const [key, value] of Object.entries(values)) if (clean(value)) q.set(key, value); return q.toString(); };

  function styles(){
    if (document.getElementById('fm-qbw-styles')) return;
    const tag = document.createElement('style'); tag.id = 'fm-qbw-styles';
    tag.textContent = `
    .qbw{container:qbw/inline-size;display:flex;flex-direction:column;gap:12px;min-width:0;color:var(--fm-text,#101828);font-size:14px;line-height:1.4;text-align:left}
    .qbw *{box-sizing:border-box}.qbw [hidden]{display:none!important}.qbw p,.qbw h3{margin:0;font-family:inherit}
    .qbw-top{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:34px}.qbw-top h3{font-size:16px;font-weight:650;line-height:1.3;overflow-wrap:anywhere}.qbw-top p{font-size:12.5px;color:var(--fm-text-3,#667085)}
    .qbw button{font:inherit;cursor:pointer}
    .qbw .qbw-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;margin:0;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font-size:13px;font-weight:600;line-height:1;white-space:nowrap;text-decoration:none;width:auto;flex:none}
    .qbw .qbw-btn:hover:not(:disabled){background:var(--fm-surface-2,#f8fafc)}.qbw .qbw-btn:disabled{opacity:.55;cursor:default}
    .qbw .qbw-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.qbw .qbw-btn.primary:hover:not(:disabled){filter:brightness(.94);background:var(--primary,#d93025)}
    .qbw .qbw-btn.quiet{border-color:transparent;background:transparent;color:var(--fm-text-3,#667085);padding:0 8px}.qbw .qbw-btn.quiet:hover{color:var(--fm-text,#101828);background:var(--fm-hover,rgba(16,24,40,.05))}
    .qbw :is(button,input,a):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    .qbw-cats{display:flex;flex-wrap:wrap;gap:6px}
    .qbw .qbw-cat{display:inline-flex;align-items:center;gap:6px;height:32px;margin:0;padding:0 11px;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font-size:13px;font-weight:550;white-space:nowrap;width:auto}
    .qbw .qbw-cat:hover{background:var(--fm-surface-2,#f8fafc)}.qbw .qbw-cat b{font-weight:600;font-variant-numeric:tabular-nums;color:var(--fm-text-3,#667085)}
    .qbw .qbw-cat[aria-pressed=true]{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025))}.qbw .qbw-cat[aria-pressed=true] b{color:inherit}
    .qbw-cat i.qbw-dot{width:7px;height:7px;border-radius:50%;background:var(--fm-danger,#b42318)}
    .qbw-tools{display:flex;gap:8px;min-width:0}
    .qbw-find{position:relative;flex:1 1 auto;min-width:0;margin:0}.qbw-find>i{position:absolute;left:12px;top:50%;transform:translateY(-50%);font-size:13px;color:var(--fm-text-3,#667085);pointer-events:none}
    .qbw .qbw-find input{display:block;width:100%;height:38px;margin:0;padding:0 12px 0 34px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:14px}
    .qbw-state{flex:0 0 200px;min-width:0}.qbw-state select{width:100%;height:38px;margin:0;padding:0 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:14px}.qbw-state .fm-select-list{height:38px}
    .qbw .qbw-state .fm-select-list-trigger{min-height:38px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border-color:var(--fm-border-strong,#d0d5dd)}
    .qbw-on{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12.5px;color:var(--fm-text-3,#667085)}
    .qbw .qbw-x{display:inline-flex;align-items:center;gap:6px;height:26px;margin:0;padding:0 9px;border:0;border-radius:7px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font-size:12.5px;font-weight:550;width:auto}
    .qbw-list{border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);overflow:hidden}
    .qbw-row+.qbw-row{border-top:1px solid var(--fm-border,#e4e7ec)}
    .qbw .qbw-line{display:grid;grid-template-columns:20px minmax(0,1fr) 72px 104px 118px 14px;align-items:center;gap:12px;width:100%;min-height:58px;margin:0;padding:9px 14px;border:0;border-radius:0;background:transparent;color:inherit;text-align:left;font-size:14px}
    .qbw .qbw-line:hover{background:var(--fm-surface-2,#f8fafc)}.qbw .qbw-line:focus-visible{outline-offset:-2px}
    .qbw-ico{color:var(--fm-text-4,#98a2b3);font-size:14px;text-align:center}
    .qbw-main{min-width:0}.qbw-main strong{display:block;font-weight:600;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qbw-main span{display:block;font-size:12.5px;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .qbw-when{font-size:13px;color:var(--fm-text-3,#667085);white-space:nowrap}.qbw-money{font-size:13.5px;font-weight:550;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
    .qbw-tag{justify-self:start;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085)}
    .qbw-tag[data-tone=ok]{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}.qbw-tag[data-tone=bad]{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}.qbw-tag[data-tone=wait]{background:var(--fm-info-soft,#eff8ff);color:var(--fm-info,#175cd3)}.qbw-tag[data-tone=check]{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
    .qbw-chev{font-size:11px;color:var(--fm-text-4,#98a2b3);transition:transform .15s}.qbw-line[aria-expanded=true] .qbw-chev{transform:rotate(180deg)}
    .qbw-more{padding:2px 14px 14px 46px;display:flex;flex-direction:column;gap:10px}.qbw-why{font-size:13.5px;line-height:1.5;color:var(--fm-text-2,#344054);overflow-wrap:anywhere}.qbw-why[data-tone=bad]{color:var(--fm-danger,#b42318)}
    .qbw-facts{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:12.5px;color:var(--fm-text-3,#667085)}.qbw-facts b{font-weight:600;color:var(--fm-text-2,#344054)}
    .qbw-acts{display:flex;flex-wrap:wrap;gap:8px}
    .qbw-none{padding:30px 20px;text-align:center;color:var(--fm-text-3,#667085);font-size:13.5px;line-height:1.5}.qbw-none strong{display:block;margin-bottom:2px;color:var(--fm-text,#101828);font-size:14.5px;font-weight:600}.qbw-none .qbw-acts{justify-content:center;margin-top:12px}
    .qbw-page{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12.5px;color:var(--fm-text-3,#667085)}.qbw-page>span:last-child{display:flex;gap:6px}
    .qbw-note{font-size:13px;color:var(--fm-text-2,#344054)}.qbw-note:empty{display:none}.qbw-note[data-tone=bad]{color:var(--fm-danger,#b42318)}
    .qbw-offerbox:empty{display:none}.qbw-offer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;padding:10px 14px;border-radius:10px;background:var(--fm-surface-2,#f8fafc);font-size:13.5px}
    .qbw-pair{display:grid;grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr) 224px;align-items:center;gap:10px 12px;min-height:62px;padding:10px 14px}
    .qbw-pairhead{display:grid;grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr) 224px;gap:12px;padding:8px 14px;border-bottom:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface-2,#f8fafc);font-size:12px;font-weight:600;color:var(--fm-text-3,#667085)}
    .qbw-join{font-size:12px;color:var(--fm-text-4,#98a2b3);text-align:center}.qbw-pair[data-state=matched] .qbw-join{color:var(--fm-success,#067647)}
    .qbw-side{min-width:0}.qbw-side strong{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qbw-side span{display:block;font-size:12.5px;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qbw-side.empty{font-size:13px;color:var(--fm-text-4,#98a2b3)}
    .qbw-side .qbw-why{white-space:normal;font-size:12.5px}
    .qbw-pair .qbw-acts{justify-content:flex-end;gap:6px;flex-wrap:nowrap}
    .qbw-pick{margin:0 14px 12px;padding:10px;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface-2,#f8fafc);display:flex;flex-direction:column;gap:8px}.qbw-pick-head{display:flex;gap:8px;align-items:center}
    .qbw-options{display:flex;flex-direction:column;max-height:230px;overflow:auto;border-radius:8px;background:var(--fm-surface,#fff)}
    .qbw .qbw-option{display:block;flex:none;width:100%;margin:0;padding:8px 10px;border:0;border-radius:0;background:transparent;color:inherit;text-align:left;font-size:13.5px}.qbw .qbw-option+.qbw-option{border-top:1px solid var(--fm-border,#e4e7ec)}.qbw .qbw-option:hover{background:var(--fm-hover,rgba(16,24,40,.05))}.qbw-option span{color:var(--fm-text-3,#667085);font-size:12.5px;margin-left:6px}
    .qbw-options p{padding:10px;font-size:13px;color:var(--fm-text-3,#667085)}
    .qbw[data-busy=true] .qbw-list{opacity:.6;transition:opacity .15s .2s}
    @container qbw (max-width:660px){
      .qbw .qbw-line{grid-template-columns:minmax(0,1fr) auto 12px;gap:3px 10px;padding:11px 12px}.qbw-line>.qbw-ico,.qbw-line>.qbw-when{display:none}.qbw-line>.qbw-main{grid-column:1;grid-row:1/3}.qbw-line>.qbw-money{grid-column:2;grid-row:1}.qbw-line>.qbw-money:empty{display:none}.qbw-line>.qbw-tag{grid-column:2;grid-row:2;justify-self:end}.qbw-line>.qbw-money:empty+.qbw-tag{grid-row:1/3}.qbw-line>.qbw-chev{grid-column:3;grid-row:1/3}
      .qbw-more{padding-left:12px}.qbw-state{flex-basis:196px}
      .qbw-pairhead{display:none}.qbw-pair{grid-template-columns:18px minmax(0,1fr);gap:4px 10px;padding:12px}.qbw-pair>.qbw-side:first-child{grid-column:2}.qbw-pair>.qbw-join{grid-column:1;grid-row:2}.qbw-pair>.qbw-side:nth-child(3){grid-column:2;grid-row:2}.qbw-pair>.qbw-acts{grid-column:2;justify-content:flex-start;flex-wrap:wrap;margin-top:6px}
    }
    @container qbw (min-width:440px) and (max-width:660px){.qbw-pair{grid-template-columns:18px minmax(0,1fr) auto}.qbw-pair>.qbw-acts{grid-column:3;grid-row:1/3;flex-wrap:nowrap;justify-content:flex-end;margin:0}}
    @container qbw (max-width:440px){.qbw-cats{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -2px;padding:2px}.qbw-cats::-webkit-scrollbar{display:none}.qbw .qbw-cat{flex:none}}
    @container qbw (max-width:400px){.qbw-tools{flex-direction:column}.qbw-state,.qbw-find{flex:none}}`;
    document.head.append(tag);
  }
  // The app's own menu in place of the browser's (libraries/select-list), loaded once where the page has not.
  let listLoading = null;
  function selectList(){
    if (root.FirstMateSelectList) return Promise.resolve(root.FirstMateSelectList);
    listLoading ||= new Promise((resolve) => { const tag = document.createElement('script'); tag.src = '/libraries/select-list/select-list.js?v=20261201-gp422'; tag.onload = () => resolve(root.FirstMateSelectList || null); tag.onerror = () => { listLoading = null; resolve(null); }; document.head.append(tag); });
    return listLoading;
  }
  const btn = (label, attrs, tone = '') => `<button type="button" class="qbw-btn ${tone}" ${attrs}>${esc(label)}</button>`;
  const link = (url, label, tone = '') => url ? `<a class="qbw-btn ${tone}" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>` : '';
  const patch = (el, html) => { if (root.PlatformUI?.patchChildren) root.PlatformUI.patchChildren(el, html, { key:(node) => node.dataset?.key || null }); else el.innerHTML = html; };
  const pager = (data, noun) => data.total > data.limit
    ? `<span>${((data.page - 1) * data.limit + 1).toLocaleString()} to ${Math.min(data.total, data.page * data.limit).toLocaleString()} of ${data.total.toLocaleString()}</span><span>${btn('Previous', `data-page="${data.page - 1}"${data.page <= 1 ? ' disabled' : ''}`)}${btn('Next', `data-page="${data.page + 1}"${data.page >= data.pages ? ' disabled' : ''}`)}</span>`
    : `<span>${data.total.toLocaleString()} ${data.total === 1 ? noun : `${noun}s`}</span><span></span>`;

  /* What the two lists share: the filters, one request at a time (the latest wins), searching as you type, paging and a
     quiet refresh each minute while it is seen. `read(filters)` answers a page, `draw(data)` draws it. */
  function list(host, { config, keys, read, draw, placeholder, extra = '' }){
    styles();
    host.innerHTML = `<section class="qbw"><header class="qbw-top"><div><h3 data-title></h3><p data-sub></p></div><div class="qbw-acts" data-head></div></header><div class="qbw-cats" data-cats role="group" aria-label="Show"></div>
      <div class="qbw-tools"><label class="qbw-find"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-find placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off"></label>${extra}</div>
      <div class="qbw-on" data-on hidden></div><p class="qbw-note" data-note role="status" aria-live="polite"></p><div class="qbw-offerbox" data-offer></div><div class="qbw-list" data-list><div class="qbw-none">Loading…</div></div><footer class="qbw-page" data-page-bar></footer></section>`;
    const box = host.firstElementChild, q = (selector) => box.querySelector(selector), find = q('[data-find]');
    const pick = (from) => Object.fromEntries(keys.map((key) => [key, clean(from?.[key])]).filter(([, value]) => value));
    let request = 0, typing = 0;
    const view = { box, q, filters:pick(config), title:clean(config?.title), page:1, data:null, gone:false,
      note(message, bad = false){ const el = q('[data-note]'); el.textContent = message || ''; el.dataset.tone = bad ? 'bad' : ''; },
      async load({ quiet = false, fresh = false } = {}){
        const turn = ++request;
        if (!quiet) box.dataset.busy = 'true';
        try {
          const data = await read({ ...view.filters, page:view.page, ...(fresh ? { refresh:'true' } : {}) });
          if (view.gone || turn !== request) return;
          view.data = data; view.page = data.page; draw(data);
        } catch (error) {
          if (view.gone || turn !== request) return;
          const missing = /not connected|connect quickbooks/i.test(error.message);
          if (!view.data) q('[data-list]').innerHTML = `<div class="qbw-none"><strong>${missing ? 'QuickBooks isn\'t connected' : 'This couldn\'t be loaded'}</strong>${esc(missing ? 'Connect it in Settings › Connections.' : error.message)}</div>`;
          else if (!quiet) view.note(error.message, true);
        } finally { if (turn === request) box.dataset.busy = 'false'; }
      },
      set(changes){ for (const [key, value] of Object.entries(changes)) { if (clean(value)) view.filters[key] = clean(value); else delete view.filters[key]; } view.page = 1; view.note(''); return view.load(); },
      /** A button's work: it says what it is doing, and any refusal lands in the note. */
      async act(button, label, work){
        if (button.disabled) return;
        const html = button.innerHTML; button.disabled = true; button.textContent = label; view.note('');
        try { await work(); } catch (error) { if (!view.gone) view.note(error.message, true); }
        // A patch may have turned this very button into another one: only put back what is still ours.
        finally { if (button.isConnected && button.textContent === label) { button.disabled = false; button.innerHTML = html; } }
      }
    };
    find.value = view.filters.text || '';
    find.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => view.set({ text:find.value }), 250); });
    box.addEventListener('click', (event) => { const button = event.target.closest('[data-page]'); if (button && !button.disabled) { view.page = Number(button.dataset.page); view.reset?.(); void view.load(); box.scrollIntoView({ block:'start' }); } });
    const poll = root.PlatformAttention?.every?.(60000, () => { if (box.getClientRects().length && !view.busy?.()) return view.load({ quiet:true }); });
    view.handle = {
      ready:view.load(),
      refresh:() => view.load({ quiet:true }),
      show(next){ view.filters = pick(next); view.title = clean(next?.title); view.page = 1; find.value = view.filters.text || ''; view.reset?.(); view.note(''); return view.load(); },
      destroy(){ view.gone = true; clearTimeout(typing); poll?.stop?.(); host.replaceChildren(); }
    };
    return view;
  }

  function mountRecords(host, { orgId, config = {}, onChanged } = {}){
    let open = clean(config.record_id);
    const row = (r) => {
      const key = `${r.kind}:${r.id}`, shown = !!open && (open === r.id || open === key);
      const [tone, label] = r.warning && r.state === 'synced' ? ['check', 'Check'] : STATES[r.state] || ['off', r.state];
      const sub = [r.contactName && r.contactName !== r.title ? r.contactName : '', r.projectName && r.projectName !== r.title ? r.projectName : '', r.state === 'not_sent' && r.reason && !shown ? r.reason : r.detail].filter(Boolean).join(' · ');
      const facts = [r.kind === 'invoice' && r.qbBalance != null && r.state === 'synced' ? ['Still owed in QuickBooks', money(Math.round(r.qbBalance * 100))] : null, r.qbId ? [r.matched ? 'Matched' : 'Last sent', ago(r.at)] : null, r.state === 'failed' && r.retryAt ? ['Tries again', new Date(r.retryAt).toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })] : null].filter((f) => f && f[1]);
      const why = r.error || r.warning || r.reason;
      const acts = [link(r.qbUrl, 'Open in QuickBooks'), r.state === 'failed' ? btn('Try again', `data-retry="${esc(key)}"`) : r.gone ? btn('Send it again', `data-retry="${esc(key)}"`) : '', r.projectId && root.FirstMateProjectWindows?.open ? btn('Open project', `data-project="${esc(r.projectId)}"`) : ''].join('');
      return `<div class="qbw-row" data-key="${esc(key)}"><button type="button" class="qbw-line" data-open="${esc(key)}" aria-expanded="${shown}"><i class="fas ${(KINDS[r.kind] || ['', 'fa-file'])[1]} qbw-ico" aria-hidden="true"></i><span class="qbw-main"><strong>${esc(r.title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ''}</span><span class="qbw-when">${esc(dateText(r.date || r.at))}</span><span class="qbw-money">${esc(money(r.amountCents))}</span><span class="qbw-tag" data-tone="${tone}">${esc(label)}</span><i class="fas fa-chevron-down qbw-chev" aria-hidden="true"></i></button>${shown ? `<div class="qbw-more">${why ? `<p class="qbw-why" data-tone="${r.error ? 'bad' : ''}">${esc(why)}</p>` : ''}${facts.length ? `<div class="qbw-facts">${facts.map(([name, value]) => `<span>${esc(name)} <b>${esc(value)}</b></span>`).join('')}</div>` : ''}${acts ? `<div class="qbw-acts">${acts}</div>` : ''}</div>` : ''}</div>`;
    };
    const draw = (data) => {
      const f = view.filters, states = data.counts.states, kinds = data.counts.kinds;
      view.q('[data-title]').textContent = view.title || 'Synced with QuickBooks';
      view.q('[data-sub]').textContent = !data.enabled ? 'Sending is off' : data.lastSyncAt ? `Last synced ${ago(data.lastSyncAt)}` : 'Not synced yet';
      patch(view.q('[data-head]'), data.enabled ? btn('Sync now', 'data-sync') : '');
      const all = Object.values(kinds).reduce((sum, k) => sum + k.total, 0);
      const cat = (id, name, count, bad) => `<button type="button" class="qbw-cat" data-kind="${id}" data-key="${id || 'all'}" aria-pressed="${(f.kind || '') === id}">${esc(name)}<b>${count.toLocaleString()}</b>${bad ? '<i class="qbw-dot" title="Some need attention"></i>' : ''}</button>`;
      patch(view.q('[data-cats]'), cat('', 'Everything', all, false) + Object.keys(KINDS).filter((k) => kinds[k]?.total || f.kind === k).map((k) => cat(k, KINDS[k][0], kinds[k]?.total || 0, kinds[k]?.attention)).join(''));
      stateList(states);
      const narrowed = [['project_id', data.records[0]?.projectName || 'One project'], ['contact_id', data.records[0]?.contactName || 'One customer'], ['record_id', 'One record']].filter(([key]) => f[key]);
      if (f.from || f.to) narrowed.push(['dates', f.from && f.to ? `${dateText(f.from)} to ${dateText(f.to)}` : f.from ? `From ${dateText(f.from)}` : `Until ${dateText(f.to)}`]);
      const on = view.q('[data-on]'); on.hidden = !narrowed.length;
      patch(on, narrowed.map(([key, label]) => `<button type="button" class="qbw-x" data-clear="${key}" data-key="${key}" aria-label="Show more than ${esc(label)}">${esc(label)}<i class="fas fa-xmark" aria-hidden="true"></i></button>`).join(''));
      const filtered = Object.keys(f).length > 0;
      patch(view.q('[data-list]'), data.records.map(row).join('') || `<div class="qbw-none" data-key="none"><strong>${filtered ? 'Nothing matches' : 'Nothing to sync yet'}</strong>${filtered ? 'Try another search or status.' : 'Invoices, payments and costs show up here as you make them.'}${filtered ? `<div class="qbw-acts">${btn('Show everything', 'data-clear="all"')}</div>` : ''}</div>`);
      patch(view.q('[data-page-bar]'), data.total ? pager(data, 'record') : '');
    };
    const view = list(host, { config, keys:['kind', 'state', 'text', 'project_id', 'contact_id', 'record_id', 'from', 'to'], draw, placeholder:'Invoice number, customer, project or amount', extra:'<div class="qbw-state"><select data-state aria-label="Status"></select></div>',
      read:(filters) => call(orgId, 'GET', `/records?${query(filters)}`) });
    view.reset = () => { open = view.filters.record_id || ''; };
    const select = view.q('[data-state]'); let picker = null;
    function stateList(states){
      const items = STATE_FILTERS.filter(([value, , count]) => !value || states[count] || (view.filters.state || '') === value).map(([value, label, count]) => ({ value, label, hint:String(states[count] || 0) }));
      if (view.filters.state === 'failed' || view.filters.state === 'synced') items.push({ value:view.filters.state, label:STATES[view.filters.state][1], hint:String(states[view.filters.state] || 0) });
      const signature = JSON.stringify([items, view.filters.state || '']);
      if (select.dataset.signature === signature) return;
      select.dataset.signature = signature;
      select.innerHTML = items.map((item) => `<option value="${item.value}">${esc(item.label)}</option>`).join(''); select.value = view.filters.state || '';
      if (picker) { picker.setItems(items); picker.sync(); }
      else void selectList().then((L) => { if (L && !picker && !view.gone) { picker = L.attach(select, { items, label:'Status', floating:true, sheet:true }); select.dataset.signature = ''; if (view.data) stateList(view.data.counts.states); } });
    }
    select.addEventListener('change', () => view.set({ state:select.value }));
    view.box.addEventListener('click', (event) => {
      const on = (name) => event.target.closest(`[data-${name}]`);
      let el;
      if ((el = on('open'))) { open = el.getAttribute('aria-expanded') === 'true' ? '' : el.dataset.open; if (view.data) draw(view.data); }
      else if ((el = on('kind'))) void view.set({ kind:el.dataset.kind });
      else if ((el = on('clear'))) { const key = el.dataset.clear; if (key === 'all') void view.handle.show({}); else void view.set(key === 'dates' ? { from:'', to:'' } : { [key]:'' }); }
      else if ((el = on('project'))) root.FirstMateProjectWindows.open(el.dataset.project);
      else if ((el = on('sync'))) void view.act(el, 'Syncing…', async () => { await call(orgId, 'POST', '/sync', {}); await view.load({ quiet:true }); onChanged?.(); });
      else if ((el = on('retry'))) void view.act(el, 'Sending…', async () => { const at = el.dataset.retry.indexOf(':'); await call(orgId, 'POST', `/records/${enc(el.dataset.retry.slice(0, at))}/${enc(el.dataset.retry.slice(at + 1))}/retry`, {}); if (view.data?.enabled) await call(orgId, 'POST', '/sync', {}); await view.load({ quiet:true }); onChanged?.(); });
    });
    return view.handle;
  }

  function mountCustomers(host, { orgId, config = {}, onChanged } = {}){
    // The row a person is choosing the other side of: { key, side, text, choices, more }.
    let choosing = null, first = !config.state && !config.text && !config.contact_id;
    const keyOf = (r) => `${r.quickbooks?.id || ''}|${r.contact?.id || ''}`;
    const side = (person) => `<div class="qbw-side"><strong>${esc(person.name || 'No name')}</strong><span>${esc([person.email, person.phone].filter(Boolean).join(' · '))}</span></div>`;
    const REASON = { email:'Same email', phone:'Same phone', name:'Same name' };
    const options = () => !choosing.choices ? '<p>Loading…</p>' : choosing.choices.map((c) => `<button type="button" class="qbw-option" data-choice="${esc(c.id)}">${esc(c.name || 'No name')}<span>${esc(c.email || c.phone)}</span></button>`).join('') + (choosing.more ? `<p>${choosing.more.toLocaleString()} more. Keep typing to narrow it down.</p>` : '') || '<p>No one found.</p>';
    const row = (r) => {
      const key = keyOf(r), picking = choosing?.key === key;
      const left = r.quickbooks ? side(r.quickbooks) : `<div class="qbw-side empty">Not in QuickBooks${r.error ? `<span class="qbw-why" data-tone="bad">${esc(r.error)}</span>` : ''}</div>`;
      const right = r.state === 'suggested' ? `<div class="qbw-side"><strong>${esc(r.contact.name)}</strong><span>${esc(REASON[r.reason] || 'Looks the same')}${r.contact.email || r.contact.phone ? ` · ${esc(r.contact.email || r.contact.phone)}` : ''}</span></div>` : r.contact ? side(r.contact) : '<div class="qbw-side empty">No contact</div>';
      const acts = r.state === 'suggested' ? btn('Match', 'data-match', 'primary') + btn('Someone else', 'data-choose="contact"', 'quiet')
        : r.state === 'quickbooks_only' ? btn('Choose contact', 'data-choose="contact"') + btn('Add as new', 'data-add', 'quiet')
        : r.state === 'here_only' ? btn('Add to QuickBooks', 'data-send') + btn('Match', 'data-choose="quickbooks"', 'quiet')
        : link(r.quickbooks?.url, 'Open', 'quiet') + (r.canUnmatch ? btn('Unmatch', 'data-unmatch', 'quiet') : '');
      return `<div class="qbw-row" data-key="${esc(key)}"><div class="qbw-pair" data-state="${r.state}">${left}<i class="fas ${r.state === 'matched' ? 'fa-link' : r.state === 'suggested' ? 'fa-question' : 'fa-link-slash'} qbw-join" aria-hidden="true"></i>${right}<div class="qbw-acts">${acts}</div></div>${picking ? `<div class="qbw-pick" data-key="pick"><div class="qbw-pick-head"><label class="qbw-find"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-choice-find placeholder="${choosing.side === 'contact' ? 'Search your contacts' : 'Search QuickBooks customers'}" aria-label="Search" autocomplete="off"></label>${btn('Cancel', 'data-cancel', 'quiet')}</div><div class="qbw-options" data-options>${options()}</div></div>` : ''}</div>`;
    };
    const EMPTY = { to_match:['Everyone is matched', 'New QuickBooks customers show up here.'], matched:['Nobody is matched yet', 'Match them under To match.'], here_only:['Every contact is in QuickBooks', ''] };
    const draw = (data) => {
      const c = data.counts, f = view.filters;
      view.q('[data-title]').textContent = view.title || 'Customers';
      view.q('[data-sub]').textContent = 'In QuickBooks and in FirstMate';
      patch(view.q('[data-head]'), btn('Reload', 'data-reload'));
      patch(view.q('[data-cats]'), CUSTOMER_FILTERS.map(([id, label]) => `<button type="button" class="qbw-cat" data-state="${id}" data-key="${id || 'all'}" aria-pressed="${(f.state || '') === id}">${esc(label)}<b>${(id ? c[id] : c.all).toLocaleString()}</b></button>`).join(''));
      const on = view.q('[data-on]'); on.hidden = !f.contact_id;
      patch(on, f.contact_id ? '<button type="button" class="qbw-x" data-clear>One contact<i class="fas fa-xmark" aria-hidden="true"></i></button>' : '');
      patch(view.q('[data-offer]'), f.state === 'here_only' && data.total ? '<div class="qbw-offer"><span>These go to QuickBooks on their own with their first invoice or estimate.</span></div>'
        : c.suggested > 1 && (f.state === 'to_match' || !f.state) ? `<div class="qbw-offer"><span>${c.suggested.toLocaleString()} look like the same person in both.</span>${btn(`Match all ${c.suggested.toLocaleString()}`, 'data-match-all')}</div>` : '');
      const [title, detail] = f.text || f.contact_id ? ['No one found', 'Try a name, email or phone number.'] : EMPTY[f.state] || ['No customers yet', ''];
      patch(view.q('[data-list]'), data.customers.length ? `<div class="qbw-pairhead" data-key="head"><span>In QuickBooks</span><span></span><span>In FirstMate</span><span></span></div>${data.customers.map(row).join('')}` : `<div class="qbw-none" data-key="none"><strong>${esc(title)}</strong>${esc(detail)}</div>`);
      patch(view.q('[data-page-bar]'), data.total ? pager(data, 'customer') : '');
    };
    const view = list(host, { config:first ? { ...config, state:'to_match' } : config, keys:['state', 'text', 'contact_id'], draw, placeholder:'Name, email or phone',
      read:async (filters) => {
        const data = await call(orgId, 'GET', `/customers?${query(filters)}`);
        // Opened with nothing left to match: the matched ones, rather than an empty list.
        if (first) { first = false; if (!data.counts.to_match && view.filters.state === 'to_match' && !view.filters.text) { view.filters.state = data.counts.matched ? 'matched' : 'here_only'; return call(orgId, 'GET', `/customers?${query(view.filters)}`); } }
        return data;
      } });
    view.reset = () => { choosing = null; };
    view.busy = () => !!choosing;
    const rowOf = (el) => view.data?.customers.find((r) => keyOf(r) === el.closest('.qbw-row')?.dataset.key);
    const done = async (message) => { choosing = null; await view.load({ quiet:true }); view.note(message); onChanged?.(); };
    let turn = 0, typing = 0;
    async function choices(){
      const mine = ++turn, at = choosing;
      try { const found = await call(orgId, 'GET', `/customers/choices?${query({ side:at.side, text:at.text })}`); if (mine !== turn || choosing !== at) return; at.choices = found.choices; at.more = found.more; }
      catch (error) { if (mine !== turn || choosing !== at) return; at.choices = []; view.note(error.message, true); }
      const el = view.q('[data-options]'); if (el) el.innerHTML = options();
    }
    const pair = (quickbooksId, contactId) => call(orgId, 'POST', '/matches', { pairs:[{ quickbooksId, contactId }] });
    async function matchAll(){
      const pairs = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        const data = await call(orgId, 'GET', `/customers?${query({ ...view.filters, state:'suggested', page, limit:100 })}`);
        pages = data.pages;
        for (const r of data.customers) pairs.push({ quickbooksId:r.quickbooks.id, contactId:r.contact.id });
      }
      for (let at = 0; at < pairs.length; at += 50) await call(orgId, 'POST', '/matches', { pairs:pairs.slice(at, at + 50) });
      await done(`${pairs.length.toLocaleString()} ${pairs.length === 1 ? 'customer' : 'customers'} matched.`);
    }
    view.box.addEventListener('input', (event) => { if (!event.target.matches('[data-choice-find]') || !choosing) return; choosing.text = event.target.value; clearTimeout(typing); typing = setTimeout(() => choosing && choices(), 200); });
    view.box.addEventListener('click', (event) => {
      const el = event.target.closest('button'); if (!el) return;
      const d = el.dataset, r = rowOf(el);
      if ('reload' in d) void view.act(el, 'Reloading…', () => view.load({ fresh:true }));
      else if ('clear' in d) void view.set({ contact_id:'' });
      else if ('matchAll' in d) void view.act(el, 'Matching…', matchAll);
      else if ('cancel' in d) { choosing = null; draw(view.data); }
      else if ('choose' in d && r) { choosing = { key:keyOf(r), side:d.choose, text:'', choices:null, more:0 }; draw(view.data); view.q('[data-choice-find]')?.focus(); void choices(); }
      else if ('choice' in d && r) { const which = choosing.side; void view.act(el, 'Matching…', async () => { await (which === 'contact' ? pair(r.quickbooks.id, d.choice) : pair(d.choice, r.contact.id)); await done('Matched.'); }); }
      else if ('match' in d && r) void view.act(el, 'Matching…', async () => { await pair(r.quickbooks.id, r.contact.id); await done(`${r.contact.name} is matched.`); });
      else if ('add' in d && r) void view.act(el, 'Adding…', async () => { await call(orgId, 'POST', '/customers/contacts', { quickbooksIds:[r.quickbooks.id] }); await done(`${r.quickbooks.name} is now a contact.`); });
      else if ('send' in d && r) void view.act(el, 'Adding…', async () => { const { results } = await call(orgId, 'POST', '/customers/send', { contactIds:[r.contact.id] }); if (results[0]?.error) throw new Error(results[0].error); await done(results[0]?.state === 'matched' ? `${r.contact.name} was already there, so they're matched.` : `${r.contact.name} is in QuickBooks.`); });
      else if ('unmatch' in d && r) void view.act(el, 'Unmatching…', async () => { await call(orgId, 'POST', '/customers/unmatch', { contactId:r.contact.id }); await done(`${r.contact.name} is unmatched.`); });
      else if ('state' in d && el.classList.contains('qbw-cat')) { choosing = null; void view.set({ state:d.state }); }
    });
    return view.handle;
  }

  root.FirstMateQuickBooks = { mountRecords, mountCustomers };
})(window);

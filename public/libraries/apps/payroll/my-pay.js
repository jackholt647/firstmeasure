/* public/libraries/apps/payroll/my-pay.js
 *
 * My pay: one person's own pay, the same everywhere it is shown. The Payroll app's My pay view, the field Earnings
 * tab (portal.crew_payouts), a project's Earnings tab (project.crew_payouts, that job only) and the sales Earnings
 * tab (portal.sales_earnings) all mount this. Who sees it is decided by the app that mounts it (its permission and
 * app flags); everything read here is the signed-in person's own, and the server refuses anything else.
 *
 *   const handle = FirstMateMyPay.mount(root, {
 *     orgId,
 *     projectId,          // one job only (project tab)
 *     projected,          // true: show the rule forecast; false: never; undefined: show it unless the server refuses
 *     timesheets,         // true / false / undefined (undefined: shown when Today's time clock option is on for them)
 *     presentation,       // 'commissions': commissions first, picked by earning kind
 *     title, icon         // the portal tab's own header; left out where the surrounding app already names the page
 *   });
 *   handle.refresh(); handle.destroy();
 *
 * Words: "Projected" is only ever the pay rule forecast of work not done yet. Ledger entries waiting for a
 * manager's review are "Held for review". Nothing that could not be worked out is shown as zero.
 */
(function(){
  'use strict';
  if (window.FirstMateMyPay) return;
  const clean = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (match, name) => (values && values[name] != null ? String(values[name]) : match));
  const t = (key, fallback, values) => { const readable = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('payroll', key, readable, values) ?? readable; };
  const tip = (text) => (text ? ` data-fm-tooltip="${esc(text)}" title="${esc(text)}"` : '');
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.() || undefined;
  const KINDS = { hourly:'Hourly', salary:'Salary', piece_rate:'Piece rate', commission:'Commission', reimbursement:'Reimbursement', adjustment:'Adjustment', clawback:'Clawback' };
  const earningsCount = (count) => (count === 1 ? t('one_earning', '1 earning') : t('earnings_count', '{count} earnings', { count }));
  const kindLabel = (kind) => t(`kind_${kind}`, KINDS[kind] || clean(kind).replace(/_/g, ' '));
  function money(cents, currency = 'USD'){
    try { return new Intl.NumberFormat(locale(), { style:'currency', currency:clean(currency || 'USD').toUpperCase() }).format(num(cents) / 100); }
    catch (_) { return `${(num(cents) / 100).toFixed(2)} ${clean(currency || 'USD')}`; }
  }
  const signed = (cents, currency) => num(cents) < 0 ? `\u2212${money(Math.abs(num(cents)), currency)}` : money(cents, currency);
  function dateLabel(value, options = {}){
    const raw = clean(value);
    if (!raw) return '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00`) : new Date(raw);
    if (!Number.isFinite(date.getTime())) return raw;
    return new Intl.DateTimeFormat(locale(), { weekday:options.weekday ? 'short' : undefined, month:'short', day:'numeric', ...(Math.abs(date - Date.now()) < 300 * 86400000 ? {} : { year:'numeric' }) }).format(date);
  }
  // A server title such as "Week ending 2026-12-13" reads "Week ending Dec 13".
  const shortDates = (text) => clean(text).replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => dateLabel(day));
  const timeLabel = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit' }).format(date) : ''; };
  const hours = (seconds) => { const total = Math.max(0, Math.round(num(seconds) / 60)); return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`; };
  const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const refused = (error) => Number(error?.status) === 403 || /denied|forbidden|not permitted|not shown|permission/i.test(clean(error?.code || error?.message));
  function injectCss(){
    if (document.getElementById('fm_my_pay_css')) return;
    const style = document.createElement('style');
    style.id = 'fm_my_pay_css';
    // Lines and space, no boxes; every colour is a page token, so light and dark both work.
    style.textContent = `
      .mp-page{display:flex;flex-direction:column;min-height:100%}
      .mp-page>.mp{flex:1;min-height:0}
      /* A phone says the title in its top bar, and this header holds nothing else. */
      @media(max-width:820px){body.fm-mobile-tab-title .mp-page>[data-key="head"]{display:none}}
      .mp{container:mp/inline-size;min-height:100%;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font-size:13px;line-height:1.35;box-sizing:border-box}
      .mp *{box-sizing:border-box}
      .mp button{font:inherit}
      .mp .mp-wrap{padding:18px 20px 32px;min-width:0}
      .mp .mp-title{margin:0 0 14px;font-size:20px;font-weight:700}
      /* Only portal tabs pass a title, and the phone portal header (index.php, max-width 820px) already shows the tab's name. */
      @media (max-width:820px){.mp .mp-title{display:none}}
      .mp .mp-stats{display:flex;flex-wrap:wrap;gap:16px 40px}
      .mp .mp-stat{display:grid;align-content:start;gap:3px;min-width:0}
      .mp .mp-stat>span,.mp .mp-stat>small{color:var(--fm-text-3,#667085);font-size:12px;font-weight:600}
      .mp .mp-stat>small{font-weight:500}
      .mp .mp-stat>small:empty{display:none}
      .mp .mp-stat>b{display:flex;align-items:center;min-height:30px;font-size:17px;font-weight:700;letter-spacing:-.01em;line-height:1.15;font-variant-numeric:tabular-nums}
      .mp .mp-stat:first-child>b{font-size:24px}
      .mp .mp-stat>b>i{display:block;width:72px;height:12px;border-radius:6px;background:var(--fm-surface-3,#f2f4f7);animation:mp-wait 1.2s ease-in-out infinite alternate}
      .mp .mp-stat.warn>b,.mp .mp-warn{color:var(--fm-warning,#b54708)}
      .mp .mp-cols{display:grid;grid-template-columns:minmax(0,1fr);gap:0 56px;align-items:start}
      .mp .mp-part{min-width:0;padding-top:20px}
      .mp .mp-part>header{display:flex;align-items:baseline;gap:8px;min-height:30px}
      .mp .mp-part h2{flex:none;margin:0;font-size:13px;font-weight:700}
      .mp .mp-part>header>small{flex:1;min-width:0;color:var(--fm-text-3,#667085);font-size:12px}
      .mp .mp-part>header>b{margin-right:24px;font-weight:700;font-variant-numeric:tabular-nums}
      .mp .mp-part.attention>header h2{color:var(--fm-warning,#b54708)}
      .mp .mp-none{padding:9px 0;color:var(--fm-text-3,#667085)}
      .mp .mp-line{border-top:1px solid color-mix(in srgb,var(--fm-border,#e4e7ec) 72%,transparent)}
      .mp .mp-row{display:flex;align-items:center;gap:12px;width:100%;min-height:46px;padding:7px 0;border:0;background:none;color:inherit;font:inherit;text-align:left}
      .mp button.mp-row{cursor:pointer}
      .mp button.mp-row:hover strong{color:var(--primary-readable,#d93025)}
      .mp button.mp-row:focus-visible{outline:2px solid var(--primary-readable,#d93025);outline-offset:2px;border-radius:6px}
      .mp .mp-name{display:grid;flex:1;gap:2px;min-width:0}
      .mp .mp-name>strong{font-weight:600;overflow-wrap:anywhere;transition:color .14s ease}
      .mp .mp-name>small{color:var(--fm-text-3,#667085);font-size:12px;overflow-wrap:anywhere}
      .mp .mp-name em{font-style:normal;font-weight:600;white-space:nowrap}
      .mp .mp-ok{color:var(--fm-success,#067647)}
      .mp .mp-bad{color:var(--fm-danger,#b42318)}
      .mp .mp-row>b{flex:none;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}
      .mp div.mp-row>b{margin-right:24px}
      /* No line opens: amounts stand at the edge, with no room kept for an arrow. */
      .mp.flat :is(div.mp-row,.mp-part>header)>b{margin-right:0}
      .mp .mp-row>i{flex:none;width:12px;color:var(--fm-text-4,#98a2b3);font-size:10px;text-align:center;transition:rotate .24s cubic-bezier(.22,.8,.24,1)}
      .mp .mp-line.open>.mp-row>i{rotate:180deg}
      .mp .mp-fold{display:grid;grid-template-rows:0fr;visibility:hidden;opacity:0;transition:grid-template-rows .24s cubic-bezier(.22,.8,.24,1),opacity .2s ease,visibility 0s .24s}
      .mp .mp-line.open>.mp-fold{grid-template-rows:1fr;visibility:visible;opacity:1;transition-delay:0s}
      .mp .mp-fold>div{min-height:0;overflow:hidden}
      .mp .mp-line .mp-line{margin-left:14px}
      .mp .mp-facts{display:grid;gap:7px;margin:0;padding:2px 24px 14px 0}
      .mp .mp-facts>div{display:grid;grid-template-columns:minmax(92px,34%) minmax(0,1fr);gap:12px}
      .mp .mp-facts dt{color:var(--fm-text-3,#667085)}
      .mp .mp-facts dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
      .mp .mp-all{display:block;width:100%;height:38px;margin-top:4px;padding:0;border:0;border-radius:8px;background:none;color:var(--fm-text-3,#667085);font-weight:650;cursor:pointer;transition:background-color .14s ease}
      .mp .mp-all:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828)}
      .mp .mp-state{display:grid;justify-items:center;gap:12px;padding:48px 16px;color:var(--fm-text-2,#344054);font-size:14px;font-weight:650;text-align:center}
      .mp .mp-state>span{color:var(--fm-text-3,#667085);font-size:13px;font-weight:500}
      .mp .mp-retry{display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 14px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:13px;cursor:pointer;transition:background-color .14s ease}
      .mp .mp-retry:hover{background:var(--fm-surface-3,#f2f4f7)}
      .mp .mp-state>i{color:var(--fm-text-4,#98a2b3);font-size:24px}
      .mp .mp-wait{display:grid;gap:14px;padding:6px 0}
      .mp .mp-wait>i{height:12px;border-radius:6px;background:var(--fm-surface-3,#f2f4f7);animation:mp-wait 1.2s ease-in-out infinite alternate}
      .mp .mp-wait>i:nth-child(even){width:68%}
      @keyframes mp-wait{to{opacity:.5}}
      @container mp (min-width:960px){.mp .mp-cols:not(.one){grid-template-columns:repeat(2,minmax(0,1fr))}}
      /* One column: what comes last cannot move anything when the forecast lands. */
      @container mp (max-width:959.98px){.mp .mp-cols>div{display:contents}.mp .mp-part[data-section="projected"]{order:1}}
      @container mp (max-width:480px){.mp .mp-wrap{padding:14px 16px 28px}.mp .mp-stats{display:grid;grid-template-columns:repeat(2,minmax(0,auto));justify-content:start;gap:14px 28px}}
      /* Very narrow: a label may take two lines, and the amounts still stand on one line. */
      @container mp (max-width:300px){.mp .mp-stats{gap:4px 16px}.mp .mp-stat{grid-row:span 3;grid-template-rows:subgrid}.mp .mp-stat>span{align-self:end}.mp .mp-stat:first-child>b{font-size:20px}}
      @media (prefers-reduced-motion:reduce){.mp *{animation-duration:.01ms!important;transition-duration:.01ms!important}}
    `;
    document.head.appendChild(style);
  }

  /** One figure; without a value it is still being worked out. */
  const stat = (label, value, sub = '', tooltip = '', tone = '') => `<div class="mp-stat ${esc(tone)}"${tip(tooltip)} data-stat="${esc(label)}"><span>${esc(label)}</span><b>${value === null ? '<i aria-hidden="true"></i>' : esc(value)}</b><small>${esc(sub)}</small></div>`;
  const part = (id, title, body, { tooltip = '', sub = '', total = '', tone = '', key = id } = {}) => `<section class="mp-part ${esc(tone)}" data-section="${esc(id)}" data-key="${esc(key)}"><header><h2${tip(tooltip)}>${esc(title)}</h2><small>${esc(sub)}</small>${total ? `<b>${esc(total)}</b>` : ''}</header>${body}</section>`;
  const none = (text) => `<div class="mp-none">${esc(text)}</div>`;
  /** What the quiet second line ends with: where the money or the shift is, in its colour. */
  const word = (label, tone = '') => ({ label, tone });
  const factsHtml = (rows) => `<dl class="mp-facts">${rows.filter((row) => row && clean(row[1])).map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
  const runName = (payment) => (clean(payment.run_type) === 'off_cycle' ? t('extra_run', 'Extra pay run') : clean(payment.schedule?.name));
  /** A payment's reference without the day its line already names ("Direct deposit Dec 15" under Dec 15). */
  const withoutDay = (reference, day) => (day && reference.endsWith(day) ? reference.slice(0, -day.length).replace(/[\s,\u00b7-]+$/, '') : reference);
  const plainKey = (key) => clean(key).replace(/_(cents|bps)$/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  function plainValue(key, value, currency){
    if (typeof value === 'boolean') return value ? t('yes', 'Yes') : t('no', 'No');
    if (/_cents$/.test(key)) return money(value, currency);
    if (/_bps$/.test(key)) return percent(value);
    return typeof value === 'number' ? value.toLocaleString(locale(), { maximumFractionDigits:2 }) : shortDates(value);
  }
  /** An amount a rule worked from, as people say it: "$18,400" when it is whole dollars. */
  function plainMoney(cents, currency = 'USD'){
    if (num(cents) % 100 !== 0) return money(cents, currency);
    try { return new Intl.NumberFormat(locale(), { style:'currency', currency:clean(currency || 'USD').toUpperCase(), maximumFractionDigits:0, minimumFractionDigits:0 }).format(num(cents) / 100); }
    catch (_) { return money(cents, currency); }
  }
  const percent = (bps) => `${(num(bps) / 100).toLocaleString(locale(), { maximumFractionDigits:2 })}%`;
  /**
   * Why an earning is what it is, from what its pay rule returned (`basis.details`): "8% of the $18,400 contract".
   * Only shapes the sample rules use are worded; anything else falls back to the rule's own description.
   */
  function whyOf(details, currency){
    const d = obj(details);
    const has = (key) => d[key] !== undefined && d[key] !== null && d[key] !== '' && Number.isFinite(Number(d[key]));
    if (has('rate_bps') && has('contract_cents')) return t('why_rate_of_contract', '{rate} of the {amount} contract', { rate:percent(d.rate_bps), amount:plainMoney(d.contract_cents, currency) });
    if (has('rate_bps') && has('profit_cents')) return t('why_rate_of_profit', '{rate} of {amount} gross profit', { rate:percent(d.rate_bps), amount:plainMoney(d.profit_cents, currency) });
    if (has('rate_bps') && has('basis_cents')) return t('why_rate_of_amount', '{rate} of {amount}', { rate:percent(d.rate_bps), amount:plainMoney(d.basis_cents, currency) });
    if (has('hours') && has('rate_cents')) return t('why_hours_at', '{hours} hours at {rate}', { hours:num(d.hours).toLocaleString(locale(), { maximumFractionDigits:2 }), rate:money(d.rate_cents, currency) });
    return '';
  }

  function mount(root, options = {}){
    injectCss();
    const orgId = clean(options.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
    const projectId = clean(options.projectId);
    // Commissions first only while the organization offers commission pay (payroll.commissions); otherwise the page is
    // the ordinary My pay, and any commission already earned still shows there under its own kind.
    const commissionPay = (() => { try { return window.PlatformAPI?.appFlags?.has?.('payroll', 'commissions') === true; } catch (_) { return false; } })();
    const commissions = options.presentation === 'commissions' && commissionPay;
    let destroyed = false, token = 0, drawn = '';
    const all = new Set();                           // lists shown in full
    const opened = new Set(), seen = new Set();      // lines that are open; lines opened at least once, kept so they can close
    const data = { loading:true };
    // The time clock is Today's App experience option, not a permission (docs/architecture/app-experience.md).
    const timeClockOption = () => {
      const entitlements = window.Portal?.currentUser?.appEntitlements;
      const today = Array.isArray(entitlements) ? entitlements.find((entry) => entry?.id === 'portal.crew_overview') : null;
      return today?.allowed === true && today.option_values?.time_clock === true;
    };
    const wantsTimesheets = () => options.timesheets === false ? false : options.timesheets === true || timeClockOption();

    /* Draws the page: only what differs changes where the portal's patcher is there, so a refresh keeps scroll and lines. */
    function put(inside, columns = null){
      const chrome = options.title && window.AppChrome?.header;
      const heading = options.title && !chrome ? `<h1 class="mp-title">${esc(options.title)}</h1>` : '';
      const page = `<div class="mp${`${inside}${columns || ''}`.includes('data-line=') ? '' : ' flat'}" data-my-pay${projectId ? ` data-project="${esc(projectId)}"` : ''}><div class="mp-wrap">${heading}${inside}${columns ? `<div class="mp-cols${columns.every((list) => list.some(Boolean)) ? '' : ' one'}">${columns.map((list, index) => (list.some(Boolean) ? `<div data-key="col-${index}">${list.join('')}</div>` : '')).join('')}</div>` : ''}</div></div>`;
      const html = chrome ? `<div class="mp-page"><div data-key="head">${chrome({ title:options.title, icon:clean(options.icon) || 'fa-wallet', tabs:'' })}</div>${page}</div>` : page;
      if (html === drawn) return;
      drawn = html;
      const patch = window.PlatformUI?.patchChildren;
      if (patch) patch(root, html, { key:(node) => node.getAttribute?.('data-key') || null });
      else root.innerHTML = html;
    }
    /** One line: what, a quiet second line, and the amount. `more` (a function) is what it opens to. */
    function line({ key, title, sub = '', state = null, amount, negative = false, tone = '', more = null }){
      const open = !!more && opened.has(key);
      if (open) seen.add(key);
      const second = [esc(sub), state?.label ? `<em class="${state.tone ? `mp-${esc(state.tone)}` : ''}">${esc(state.label)}</em>` : ''].filter(Boolean).join('\u00a0\u00b7 ');
      const inside = `<span class="mp-name"><strong>${esc(title)}</strong>${second ? `<small>${second}</small>` : ''}</span><b class="${negative ? 'mp-bad' : tone ? `mp-${esc(tone)}` : ''}">${esc(amount)}</b>`;
      if (!more) return `<div class="mp-line" data-key="${esc(key)}"><div class="mp-row">${inside}</div></div>`;
      return `<div class="mp-line${open ? ' open' : ''}" data-key="${esc(key)}"><button type="button" class="mp-row" data-line="${esc(key)}" aria-expanded="${open}">${inside}<i class="fas fa-chevron-down" aria-hidden="true"></i></button><div class="mp-fold"${open ? '' : ' inert'}><div>${seen.has(key) ? more() : ''}</div></div></div>`;
    }

    const waitHtml = () => `<div class="mp-wait" role="status" aria-label="${esc(t('loading', 'Loading\u2026'))}">${'<i></i>'.repeat(6)}</div>`;
    function render(){
      if (destroyed) return;
      if (data.loading) { put(waitHtml()); return; }
      if (data.error) { put(`<div class="mp-state" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(data.error)}<button type="button" class="mp-retry" data-retry><i class="fas fa-rotate" aria-hidden="true"></i>${esc(t('try_again_short', 'Try again'))}</button></div>`); return; }
      const result = obj(data.result), report = obj(result.earnings), totals = obj(report.totals);
      const currency = clean(report.currency || 'USD'), today = dayKey(new Date());
      const entries = arr(report.entries), byId = new Map(entries.map((entry) => [clean(entry.id), entry]));
      const held = entries.filter((entry) => clean(entry.state) === 'projected');
      const earned = entries.filter((entry) => clean(entry.state) !== 'projected');
      const projection = data.projected ? obj(data.projected) : null;
      const here = (row) => !projectId || clean(row.project_id) === projectId;
      const forecast = projection ? arr(projection.earnings).filter(here) : [];
      const forecastUnresolved = projection ? arr(projection.unresolved).filter(here) : [];
      const total = (list) => list.reduce((sum, row) => sum + num(row.amount_cents), 0);
      const next = obj(result.next_payment);
      const payments = arr(report.payments).filter((payment) => !projectId || num(payment.amount_cents) !== 0);
      const shifts = arr(data.timesheets?.timesheets).filter(here);
      const isCommission = (row) => ['commission', 'clawback'].includes(clean(row.kind));

      // Which pay run paid (or is paying) each earning, from the runs' allocations.
      const runOf = new Map();
      for (const payment of arr(report.payments)) for (const allocation of arr(payment.allocations)) if (clean(allocation.ledger_entry_id)) runOf.set(clean(allocation.ledger_entry_id), payment);
      function stateOf(entry){
        if (clean(entry.state) === 'projected') return word(t('held_for_review', 'Held for review'), 'warn');
        if (num(entry.remaining_cents)) return num(entry.applied_cents) ? word(t('partly_in_run', 'Partly in a pay run')) : word(t('waiting_pay_run', 'Waiting for a pay run'));
        const payment = runOf.get(clean(entry.id));
        if (payment && clean(payment.status) !== 'paid') return word(t('in_a_pay_run', 'In a pay run'));
        // Taken by a run older than the payments read here: runs still being paid are always among them.
        return payment ? word(t('paid_on_date', 'Paid {date}', { date:dateLabel(payment.pay_date) }), 'ok') : word(t('paid', 'Paid'), 'ok');
      }
      /** One earning and why it is what it is. `state` false where the list it is in already says where it is. */
      function earning(entry, cents, prefix, state = true){
        const why = clean(entry.kind) === 'clawback' && projectId ? t('clawback_reason', 'Taken back: the job no longer pays this') : whyOf(obj(entry.basis).details, entry.currency || currency);
        const title = shortDates(entry.description) || clean(entry.project_title) || kindLabel(entry.kind), day = dateLabel(entry.eligible_at);
        const details = Object.entries(obj(obj(entry.basis).details)).filter(([, value]) => ['number', 'string', 'boolean'].includes(typeof value));
        return line({ key:`${prefix}:${entry.id}`, title, sub:[why, title.includes(day) ? '' : day].filter(Boolean).join('\u00a0\u00b7 '), state:state ? stateOf(entry) : null, amount:signed(cents, entry.currency || currency), negative:num(cents) < 0,
          // Nothing more to say than the line does: it does not open.
          more:!details.length && (projectId || !clean(entry.project_title)) ? null : () => factsHtml([[t('kind', 'Kind'), kindLabel(entry.kind)], [t('project', 'Project'), projectId ? '' : clean(entry.project_title)], [t('earned', 'Earned'), day], ...details.map(([key, value]) => [plainKey(key), plainValue(key, value, entry.currency || currency)])]) });
      }
      /** Earnings of one pay date or payment: many of one kind (a salary's days) are one line that opens to each. */
      function earningsHtml(list, prefix){
        const groups = new Map();
        for (const row of list) { const key = clean(row.entry.subgroup) === 'off_cycle' ? `outside:${row.entry.id}` : clean(row.entry.kind); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row); }
        return [...groups].map(([key, rows]) => {
          rows.sort((a, b) => clean(b.entry.eligible_at).localeCompare(clean(a.entry.eligible_at)));
          if (key.startsWith('outside:')) return line({ key:`${prefix}:${key}`, title:t('already_paid', 'Already paid'), sub:[kindLabel(rows[0].entry.kind), dateLabel(rows[0].entry.eligible_at)].join('\u00a0\u00b7 '), amount:signed(rows[0].cents, currency), negative:rows[0].cents < 0 });
          if (rows.length < 4) return rows.map((row) => earning(row.entry, row.cents, prefix, false)).join('');
          return line({ key:`${prefix}:${key}`, title:kindLabel(key), sub:earningsCount(rows.length), amount:signed(rows.reduce((sum, row) => sum + row.cents, 0), currency), more:() => rows.slice(0, 200).map((row) => earning(row.entry, row.cents, prefix, false)).join('') });
        }).join('');
      }
      const allocated = (payment) => arr(payment.allocations).map((row) => ({ entry:{ ...row, id:row.ledger_entry_id, ...obj(byId.get(clean(row.ledger_entry_id))) }, cents:num(row.amount_cents) }));

      // -- What is coming --
      const projectedTip = t('my_projected_tip', 'What your pay rules say you can expect from work not done yet. It is paid once the work is done.');
      const heldTip = t('held_tip', 'A change to something already paid that your manager is reviewing. It does not count until they accept it.');
      const forecastStats = [
        ...(projection ? [stat(t('projected', 'Projected'), forecast.length || !forecastUnresolved.length ? money(total(forecast), currency) : t('not_worked_out_short', 'Not worked out'), '', projectedTip, forecast.length || !forecastUnresolved.length ? '' : 'warn')] : data.projecting ? [stat(t('projected', 'Projected'), null, '', projectedTip)] : []),
        ...(held.length ? [stat(t('held_for_review', 'Held for review'), signed(total(held), currency), '', heldTip, 'warn')] : [])
      ];
      // A day that has passed is not coming: the work is late.
      const when = (row) => (!row.expected_on ? t('not_scheduled', 'Not scheduled') : clean(row.expected_on).slice(0, 10) < today ? t('late_since', 'Late since {date}', { date:dateLabel(row.expected_on) }) : dateLabel(row.expected_on));
      const forecastLine = (row) => {
        const title = (projectId ? clean(row.description) : clean(row.project_title)) || shortDates(row.record_title) || shortDates(row.description) || kindLabel(row.kind), day = when(row);
        const share = clean(row.share_of?.payee_name), why = share ? t('share_of_group', 'Your share of what {name} earns', { name:share }) : whyOf(row.details, currency) || (title === clean(row.description) ? '' : shortDates(row.description));
        return line({ key:`projected:${row.id}`, title, sub:[why, title.includes(day) ? '' : day].filter(Boolean).join('\u00a0\u00b7 '), amount:money(row.amount_cents, currency) });
      };
      // The same thing missing on every day of a salary is said once.
      const unresolvedOnce = [...forecastUnresolved.reduce((same, row) => { const key = [row.rule_id, clean(row.project_title), clean(row.reason)].join('|'); same.set(key, [...(same.get(key) || []), row]); return same; }, new Map()).values()];
      const unresolvedLine = (rows, index) => line({ key:`projected-un:${index}`, title:clean(rows[0].project_title) || clean(rows[0].rule_name) || t('work', 'Work'), sub:[clean(rows[0].reason), rows.length > 1 ? earningsCount(rows.length) : rows[0].expected_on ? when(rows[0]) : ''].filter(Boolean).join('\u00a0\u00b7 '), amount:t('not_worked_out_short', 'Not worked out'), tone:'warn' });
      function forecastHtml(){
        const groups = new Map();
        for (const row of forecast) { const key = clean(row.rule_id) || clean(row.kind); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row); }
        // Many of one rule (a salary's days) are one line; a few are said one by one.
        return [...groups].map(([key, rows]) => (rows.length < 8 ? rows.map(forecastLine).join('') : line({ key:`projected-rule:${key}`, title:clean(rows[0].rule_name) || kindLabel(rows[0].kind), sub:earningsCount(rows.length), amount:money(total(rows), currency), more:() => rows.slice(0, 200).map(forecastLine).join('') }))).join('') + unresolvedOnce.map(unresolvedLine).join('');
      }
      const forecastPart = forecast.length || forecastUnresolved.length ? part('projected', t('projected', 'Projected'), forecastHtml(), { tooltip:projectedTip }) : '';
      const heldPart = held.length ? part('held', t('held_for_review', 'Held for review'), held.map((entry) => earning(entry, num(entry.amount_cents), 'held', false)).join(''), { tooltip:heldTip }) : '';

      // -- Hours --
      const statusOf = (shift) => (clean(shift.status) === 'active' ? word(t('on_the_clock', 'On the clock')) : ({ approved:word(t('approved', 'Approved'), 'ok'), rejected:word(t('rejected', 'Rejected'), 'bad') })[clean(shift.approval_status)] || word(t('needs_approval', 'Needs approval'), 'warn'));
      const worked = shifts.reduce((sum, shift) => sum + (clean(shift.status) === 'closed' ? num(shift.worked_seconds) : 0), 0);
      const hoursPart = shifts.length ? part('timesheets', projectId ? t('time_on_job', 'Time on this job') : t('hours', 'Hours'), shifts.map((shift) => line({ key:`shift:${shift.id}`, title:dateLabel(shift.clocked_in_at, { weekday:true }), sub:[`${timeLabel(shift.clocked_in_at)} \u2013 ${shift.clocked_out_at ? timeLabel(shift.clocked_out_at) : t('now', 'now')}`, projectId ? '' : clean(shift.project?.title)].filter(Boolean).join('\u00a0\u00b7 '), state:statusOf(shift), amount:clean(shift.status) === 'closed' ? hours(shift.worked_seconds) : '\u2014' })).join(''),
        { tooltip:projectId ? t('time_on_job_tip', 'Shifts you clocked on this job. Hourly pay is worked out by the week, so it is paid with your week\u2019s hours rather than shown per job.') : t('my_timesheets_tip', 'Your clocked shifts in the last two weeks and whether each was approved.'), sub:projectId ? '' : t('last_two_weeks', 'Last two weeks'), total:hours(worked) }) : '';

      // The first few of a long list, and the rest when asked for.
      const firstOf = (list, id) => (all.has(id) ? list : list.slice(0, 6));
      const moreOf = (list, id) => (list.length > firstOf(list, id).length ? `<button type="button" class="mp-all" data-all="${esc(id)}">${esc(t('show_all_count', 'Show all {count}', { count:list.length }))}</button>` : '');
      // -- What was paid: in pay runs and outside them, one list, newest first --
      const paid = [
        ...payments.filter((payment) => clean(payment.status) === 'paid').map((payment) => ({ at:clean(payment.pay_date), cents:num(payment.net_cents), html:() => line({ key:`payment:${payment.id}`, title:dateLabel(payment.pay_date), sub:[runName(payment), withoutDay(shortDates(payment.payment_reference), dateLabel(payment.pay_date))].filter(Boolean).join('\u00a0\u00b7 '), amount:money(projectId ? payment.amount_cents : payment.net_cents, payment.currency || currency), more:arr(payment.allocations).length ? () => earningsHtml(allocated(payment).filter((row) => !projectId || clean(row.entry.project_id) === projectId), `payment:${payment.id}`) : null }) })),
        ...(projectId ? [] : arr(report.off_cycle_payments)).map((payment) => ({ at:clean(payment.paid_on), cents:num(payment.amount_cents), html:() => line({ key:`outside:${payment.id}`, title:dateLabel(payment.paid_on), sub:[t('paid_outside', 'Paid outside a pay run'), kindLabel(payment.kind), withoutDay(shortDates(payment.reference), dateLabel(payment.paid_on))].filter(Boolean).join('\u00a0\u00b7 '), amount:money(payment.amount_cents, payment.currency || currency) }) }))
      ].sort((a, b) => b.at.localeCompare(a.at));
      const paidPart = paid.length ? part('payments', t('paid', 'Paid'), firstOf(paid, 'payments').map((row) => row.html()).join('') + moreOf(paid, 'payments'), { sub:result.truncated ? t('truncated', 'Showing your newest records.') : '' }) : '';

      const nothing = !entries.length && !forecast.length && !forecastUnresolved.length && !shifts.length && !payments.length && !paid.length && !arr(result.unresolved).length;
      // Nothing is only said once the forecast says so too.
      if (nothing && data.projecting && !projection) { put(waitHtml()); return; }
      if (projectId) { drawProject(); return; }
      if (nothing) {
        put(`<div class="mp-state" data-empty><i class="fas fa-wallet" aria-hidden="true"></i>${esc(t('no_pay_yet', 'No pay yet'))}${next.pay_date ? `<span>${esc(t('next_pay_on', 'Next pay date {date}', { date:dateLabel(next.pay_date, { weekday:true }) }))}</span>` : ''}</div>`);
        return;
      }

      // -- What is owed, by the pay date that pays it --
      const open = payments.filter((payment) => clean(payment.status) !== 'paid').sort((a, b) => clean(a.pay_date).localeCompare(clean(b.pay_date)));
      const waiting = earned.filter((entry) => num(entry.remaining_cents) && !(commissions && isCommission(entry))).map((entry) => ({ entry, cents:num(entry.remaining_cents) }));
      const billed = (payment) => (clean(payment.paid_through) === 'payables' ? (payment.due_date ? t('billed_due', 'Billed, due {date}', { date:dateLabel(payment.due_date) }) : t('billed', 'Billed')) : clean(payment.status) === 'run' ? t('being_paid', 'Being paid') : t('in_a_pay_run', 'In a pay run'));
      const owedParts = [
        ...open.map((payment) => part('owed', dateLabel(payment.pay_date, { weekday:true }), earningsHtml(allocated(payment), `run:${payment.id}`), { key:`run:${payment.id}`, sub:[billed(payment), runName(payment)].filter(Boolean).join('\u00a0\u00b7 '), total:signed(payment.net_cents, payment.currency || currency) })),
        waiting.length ? part('owed', t('waiting_pay_run', 'Waiting for a pay run'), earningsHtml(waiting, 'waiting'), { key:'waiting', total:signed(waiting.reduce((sum, row) => sum + row.cents, 0), currency) }) : ''
      ];
      const unresolved = arr(result.unresolved);
      const problems = unresolved.length ? part('attention', t('not_worked_out', 'Not worked out yet'), unresolved.map((item, index) => line({ key:`problem:${index}`, title:clean(item.rule_name), sub:clean(item.reason), amount:item.whole_rule ? '' : dateLabel(item.earned_at) })).join(''), { tooltip:t('not_worked_out_tip', 'Something about your pay could not be worked out. It is not counted as zero: payroll is looking at it.'), tone:'attention' }) : '';
      const deals = commissions ? earned.filter(isCommission) : [];
      const commissionPart = commissions ? part('commissions', t('commissions', 'Commissions'), firstOf(deals, 'commissions').map((entry) => earning({ ...entry, description:clean(entry.project_title) || entry.description }, num(entry.amount_cents), 'commission')).join('') + moreOf(deals, 'commissions') || none(t('no_commissions_yet', 'No commissions yet')), { tooltip:t('commissions_tip', 'Every commission and clawback on your deals, newest first.') }) : '';
      const stats = [
        stat(t('earned_not_paid', 'Earned, not paid yet'), money(totals.owed_cents, currency), '', t('my_owed_tip', 'What you have earned that has not been paid yet.')),
        stat(t('next_pay_date', 'Next pay date'), next.pay_date ? dateLabel(next.pay_date, { weekday:true }) : t('not_set', 'Not set'), clean(next.schedule_name)),
        // Which days it is of: this year's pay dates.
        stat(t('paid_in', 'Paid in {period}', { period:today.slice(0, 4) }), money(paid.filter((payment) => payment.at.startsWith(today.slice(0, 4))).reduce((sum, payment) => sum + payment.cents, 0), currency)),
        ...forecastStats
      ].join('');
      put(`<div class="mp-stats">${stats}</div>`, [[problems, commissionPart, ...owedParts, heldPart, forecastPart], [hoursPart, paidPart]]);

      /**
       * A project's Earnings tab: only the viewer's own pay on this job, commission first, then any other pay on it, the
       * hours they clocked on it and what paid it. Hourly pay is worked out by the week, so hours here are time, not money.
       */
      function drawProject(){
        if (nothing) {
          put(`<div class="mp-state" data-empty><i class="fas fa-wallet" aria-hidden="true"></i>${esc(t('nothing_on_project_yet', 'Nothing earned on this project yet.'))}</div>`);
          return;
        }
        const mine = earned.filter(isCommission), other = earned.filter((entry) => !isCommission(entry));
        const lines = (list) => list.map((entry) => earning(entry, num(entry.amount_cents), 'job')).join('');
        const projectStats = [
          stat(t('earned_on_job', 'Earned'), signed(total(earned), currency), '', t('earned_on_job_tip', 'Everything you have earned on this job, paid or not.')),
          stat(t('paid', 'Paid'), money(totals.paid_cents, currency)),
          stat(t('waiting_to_be_paid', 'Waiting to be paid'), money(totals.owed_cents, currency), next.pay_date ? t('next_pay_on', 'Next pay date {date}', { date:dateLabel(next.pay_date) }) : ''),
          ...forecastStats
        ].join('');
        put(`<div class="mp-stats">${projectStats}</div>`, [[
          mine.length ? part('commission', t('commission', 'Commission'), lines(mine)) : '',
          other.length ? part('on-this-job', mine.length ? t('other_pay_on_job', 'Other pay on this job') : t('on_this_job', 'Earned on this job'), lines(other)) : '',
          heldPart, forecastPart
        ], [hoursPart, paidPart]]);
      }
    }

    function onClick(event){
      const button = event.target.closest('[data-line],[data-all],[data-retry]');
      if (!button || !root.contains(button)) return;
      if (button.matches('[data-retry]')) { data.loading = true; data.error = ''; render(); void load(); return; }
      if (button.matches('[data-all]')) { all.add(button.dataset.all); render(); return; }
      const key = button.dataset.line, box = button.parentElement, fold = button.nextElementSibling, open = !opened.has(key);
      if (open) opened.add(key); else opened.delete(key);
      // Without the portal's patcher a redraw would replace the line, and it could not animate.
      if (window.PlatformUI?.patchChildren) { render(); return; }
      if (open && !seen.has(key)) { render(); return; }
      box.classList.toggle('open', open); button.setAttribute('aria-expanded', String(open)); fold.inert = !open;
      drawn = '';
    }

    async function load(){
      const api = window.PayrollAPI;
      const current = ++token;
      if (!api?.earnings?.me) { data.loading = false; data.error = t('my_pay_unavailable', 'Your pay could not be loaded.'); render(); return; }
      const today = new Date();
      // A project's tab shows every shift on that job, so it looks back further than My pay's two weeks.
      const from = new Date(today.getTime() - (projectId ? 365 : 13) * 86400000);
      // The forecast asks every pay rule, so what is known does not wait for it: its figure fills in when it is there.
      const asked = options.projected !== false && !!api.earnings.projectedMine;
      data.projecting = asked && data.projected === undefined;
      if (asked) api.earnings.projectedMine(orgId).then((value) => ({ value })).catch((error) => ({ error })).then((projected) => {
        if (destroyed || current !== token) return;
        data.projecting = false;
        // A projection this person may not see is simply not shown.
        data.projected = projected.value ? obj(projected.value).projected || projected.value : null;
        if (projected.error && !refused(projected.error)) data.projected = { earnings:[], unresolved:[{ reason:clean(projected.error.message) }] };
        if (!data.loading) render();
      });
      const [mine, timesheets] = await Promise.all([
        api.earnings.me(orgId, { ...(projectId ? { project_id:projectId } : {}), payment_limit:120 }).then((value) => ({ value })).catch((error) => ({ error })),
        !wantsTimesheets() || !api.timesheets?.mine ? null : api.timesheets.mine(orgId, { from:dayKey(from), through:dayKey(today), ...(projectId ? { limit:500 } : {}) }).then((value) => ({ value })).catch((error) => ({ error }))
      ]);
      if (destroyed || current !== token) return;
      data.loading = false;
      // What is on screen stays when reading it again fails.
      data.error = mine.error && !data.result ? clean(mine.error.message) || t('my_pay_unavailable', 'Your pay could not be loaded.') : '';
      if (mine.value) data.result = mine.value;
      // Timesheets this person may not see are simply not shown.
      data.timesheets = timesheets?.value || null;
      render();
    }
    const onUpdated = () => { void load(); };
    window.addEventListener('fm:payroll:updated', onUpdated);
    root.addEventListener('click', onClick);
    render();
    void load();
    return {
      refresh:load,
      destroy(){ destroyed = true; token++; window.removeEventListener('fm:payroll:updated', onUpdated); root.removeEventListener('click', onClick); root.innerHTML = ''; }
    };
  }

  window.FirstMateMyPay = { mount, whyOf };
})();

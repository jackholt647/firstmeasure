/* public/libraries/apps/financials/app.js
 * Global project profitability and cash-flow forecasting workspace.
 */
(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clean = (value) => String(value ?? '').trim();
  const number = (value) => Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));

  function date(value){
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? new Date(value) : null;
    const text = clean(value);
    if (!text) return null;
    const plain = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const parsed = plain ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3]), 12) : new Date(text);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }

  function dayStart(value){
    const result = date(value) || new Date();
    result.setHours(0, 0, 0, 0);
    return result;
  }

  function addDays(value, amount){
    const result = dayStart(value);
    result.setDate(result.getDate() + Number(amount || 0));
    return result;
  }

  function dateKey(value){
    const result = date(value);
    if (!result) return '';
    return `${result.getFullYear()}-${String(result.getMonth() + 1).padStart(2, '0')}-${String(result.getDate()).padStart(2, '0')}`;
  }

  function dateLabel(value, options = {}){
    const result = date(value);
    if (!result) return 'Unscheduled';
    return result.toLocaleDateString(undefined, {
      month:options.long ? 'long' : 'short',
      day:'numeric',
      ...(options.year === false ? {} : { year:'numeric' })
    });
  }

  // GP-534: a payment from another year names its year ("Jun 14, 2025"), so it is not read as this June.
  function paymentDateLabel(value){
    const result = date(value);
    return dateLabel(value, { year:result && result.getFullYear() !== new Date().getFullYear() ? undefined : false });
  }

  // Payouts and Disputes are the shared payments widgets (GP-76), the same
  // ones Settings › Money shows. GP-113: Payouts also holds what Reconcile was
  // (recorded payments to confirm at the bank), and Receipts lists every receipt. GP-532: Invoices is the Invoices app
  // (apps/invoices/app.js) mounted in the view, and Receipts uploads and assigns receipts too.
  const DATED_VIEWS = ['projects', 'cashflow'];
  const legacyView = (value) => String(value ?? '').trim() === 'reconcile' ? 'payouts' : value;
  const normalizeFinancialView = (value) => ['cashflow', 'payouts', 'invoices', 'receipts', 'disputes'].includes(String(legacyView(value) ?? '').trim()) ? String(legacyView(value)).trim() : 'projects';
  // GP-113: the header filters each view offers. Values are kept per browser, so a filter stays while you move
  // between views and when you come back.
  // GP-551: cash-flow copy. A row's state, each line, and what each projected date is read from.
  const CASH_STATES = {
    actual:{ label:(globalThis.PlatformLanguage?.text("financials","m_376b722115b602","Cleared") ?? "Cleared") },
    overdue:{ label:(globalThis.PlatformLanguage?.text("financials","m_cda60f7c71e465","Overdue") ?? "Overdue") },
    clearing:{ label:(globalThis.PlatformLanguage?.text("financials","m_522561490ff576","Clearing") ?? "Clearing") },
    scheduled:{ label:(globalThis.PlatformLanguage?.text("financials","m_6abe57e6a307d5","Scheduled") ?? "Scheduled") },
    estimated:{ label:(globalThis.PlatformLanguage?.text("financials","m_849879a8ce169d","Estimated") ?? "Estimated") },
    undated:{ label:(globalThis.PlatformLanguage?.text("financials","m_e21200f09cc203","No date") ?? "No date") }
  };
  const CASH_LINES = {
    available:{ label:(globalThis.PlatformLanguage?.text("financials","m_c4044e4474acfc","Cash in the bank") ?? "Cash in the bank") },
    expected:{ label:(globalThis.PlatformLanguage?.text("financials","m_7da2636dbe9c82","Projected cash") ?? "Projected cash") },
    safe:{ label:(globalThis.PlatformLanguage?.text("financials","m_e4218fdc8067e4","Safe to spend") ?? "Safe to spend") }
  };
  const CASH_BASIS = {
    cleared:{ label:(globalThis.PlatformLanguage?.text("financials","m_376b722115b602","Cleared") ?? "Cleared") },
    received_clearing:{ label:(globalThis.PlatformLanguage?.text("financials","m_27e08b28b87d3f","Received, available after the clearing time") ?? "Received, available after the clearing time") },
    payment_schedule:{ label:(globalThis.PlatformLanguage?.text("financials","m_e53a1db5fdac97","Due date on the payment schedule, plus the clearing time") ?? "Due date on the payment schedule, plus the clearing time") },
    calendar_start:{ label:(globalThis.PlatformLanguage?.text("financials","m_21a558b2368b04","Project start on the calendar (no due date set), plus the clearing time") ?? "Project start on the calendar (no due date set), plus the clearing time") },
    calendar_end:{ label:(globalThis.PlatformLanguage?.text("financials","m_cc04ce364710f1","Project end on the calendar (no due date set), plus the clearing time") ?? "Project end on the calendar (no due date set), plus the clearing time") },
    project_dates:{ label:(globalThis.PlatformLanguage?.text("financials","m_07e61ea4487965","Project dates (nothing on the calendar yet), plus the clearing time") ?? "Project dates (nothing on the calendar yet), plus the clearing time") },
    material_delivery:{ label:(globalThis.PlatformLanguage?.text("financials","m_8712af8a9902c3","Material delivery on the calendar") ?? "Material delivery on the calendar") },
    material_paid:{ label:(globalThis.PlatformLanguage?.text("financials","m_c454cfe49ad148","Material orders already paid") ?? "Material orders already paid") },
    bill_due:{ label:(globalThis.PlatformLanguage?.text("financials","m_1a6f84c8e7d264","Due date on the bill") ?? "Due date on the bill") },
    payroll_schedule:{ label:(globalThis.PlatformLanguage?.text("financials","m_6a5e827287c8c5","Pay date on the payroll schedule") ?? "Pay date on the payroll schedule") },
    payroll_paid:{ label:(globalThis.PlatformLanguage?.text("financials","m_8075e240b169cf","Payroll run") ?? "Payroll run") },
    no_date:{ label:(globalThis.PlatformLanguage?.text("financials","m_6fa7ebd5799d7c","No date yet, so it is held back in safe to spend") ?? "No date yet, so it is held back in safe to spend") }
  };
  const CASH_RAIL = {
    today:{ label:(globalThis.PlatformLanguage?.text("financials","m_4f1aaddfa74159","Today: projected from here") ?? "Today: projected from here") },
    projected:{ label:(globalThis.PlatformLanguage?.text("financials","m_929d3bd2149645","Projected") ?? "Projected") },
    tip:{ tooltip:(globalThis.PlatformLanguage?.text("financials","m_d4edd023a8486f","What cleared, in date order, then what is still to come. Overdue items are counted today; items with no date come last.") ?? "What cleared, in date order, then what is still to come. Overdue items are counted today; items with no date come last.") },
    chart:{ tooltip:(globalThis.PlatformLanguage?.text("financials","m_41410c7d102e74","The blue line is cash in the bank up to today. After today the dashed line projects it forward and the green line holds back everything still to pay. Hover a point or a transaction to trace it.") ?? "The blue line is cash in the bank up to today. After today the dashed line projects it forward and the green line holds back everything still to pay. Hover a point or a transaction to trace it.") }
  };
  const CASH_BASIS_NOTE = {
    withPayroll:{ label:(globalThis.PlatformLanguage?.text("financials","m_3aac7866ccd9a9","Actual up to today. After today it is projected: customer payments on their payment schedule due dates (or the project calendar where none is set), materials on their delivery dates, bills on their due dates and payroll on its pay dates. Anything overdue is counted today.") ?? "Actual up to today. After today it is projected: customer payments on their payment schedule due dates (or the project calendar where none is set), materials on their delivery dates, bills on their due dates and payroll on its pay dates. Anything overdue is counted today.") },
    withoutPayroll:{ label:(globalThis.PlatformLanguage?.text("financials","m_e6cf02208aa265","Actual up to today. After today it is projected: customer payments on their payment schedule due dates (or the project calendar where none is set), materials on their delivery dates and bills on their due dates. Payroll is left out by the filter. Anything overdue is counted today.") ?? "Actual up to today. After today it is projected: customer payments on their payment schedule due dates (or the project calendar where none is set), materials on their delivery dates and bills on their due dates. Payroll is left out by the filter. Anything overdue is counted today.") }
  };
  const CASH_CLEARING = {
    hours:(hours) => ({ label:((v0) => globalThis.PlatformLanguage?.text("financials","m_a92fe9cb1a33e8",`Customer payments are counted ${v0} h after they are due or received (the clearing time in Financials settings).`,{v0}) ?? `Customer payments are counted ${v0} h after they are due or received (the clearing time in Financials settings).`)(hours) }).label,
    none:{ label:(globalThis.PlatformLanguage?.text("financials","m_7da6a47dc61016","Customer payments are counted the day they are due or received.") ?? "Customer payments are counted the day they are due or received.") }
  };

  const FILTER_KEY = 'fm:financial:filters';
  const FILTER_FIELDS = {
    q:{ label:(globalThis.PlatformLanguage?.text("financials","m_55524759bb89e3","Search") ?? "Search"), kind:'search' },
    // Profitability lists open projects unless asked; cash flow counts every project unless asked.
    status:{ label:(globalThis.PlatformLanguage?.text("financials","m_19156e80fc8a6e","Projects") ?? "Projects"), options:[['', 'Open projects'], ['closed', 'Closed projects'], ['all', 'All projects']], cashflow:[['', 'All projects'], ['open', 'Open projects'], ['closed', 'Closed projects']] },
    schedule:{ label:(globalThis.PlatformLanguage?.text("financials","m_fc05a804bd034c","Schedule") ?? "Schedule"), options:[['', 'Any schedule'], ['scheduled', 'On the calendar'], ['unscheduled', 'Not on the calendar']] },
    result:{ label:(globalThis.PlatformLanguage?.text("financials","m_7373a19a37d7ad","Projected profit") ?? "Projected profit"), options:[['', 'Any result'], ['profit', 'Making money'], ['loss', 'Losing money']] },
    payroll:{ label:(globalThis.PlatformLanguage?.text("financials","m_45e0abb75231e4","Payroll") ?? "Payroll"), options:[['', 'Include payroll'], ['exclude', 'Leave out payroll']] },
    review:{ label:(globalThis.PlatformLanguage?.text("financials","m_b0bb1e74e2a6d3","Review") ?? "Review"), options:[['', 'All receipts'], ['needs_review', 'Needs review'], ['reviewed', 'Reviewed'], ['unassigned', 'No project']] },
    uploader:{ label:(globalThis.PlatformLanguage?.text("financials","m_5dbb1b599b0286","Uploaded by") ?? "Uploaded by"), options:[['', 'Anyone']] }
  };
  const VIEW_FILTERS = {
    projects:['q', 'status', 'schedule', 'result'],
    cashflow:['q', 'status', 'schedule', 'payroll'],
    receipts:['q', 'review', 'uploader']
  };

  function money(value, compact = false){
    return new Intl.NumberFormat((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), {
      style:'currency', currency:'USD',
      notation:compact && Math.abs(number(value)) >= 100_000 ? 'compact' : 'standard',
      maximumFractionDigits:compact ? 1 : 0
    }).format(number(value) / 100);
  }

  // Exact currency for processor amounts — fees and merchant nets are rarely
  // whole dollars, so show cents whenever they are present.
  function moneyFine(value){
    const cents = number(value);
    return new Intl.NumberFormat((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), {
      style:'currency', currency:'USD',
      minimumFractionDigits:cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits:2
    }).format(cents / 100);
  }

  // GP-134: a phone figure in a tile or a list: whole dollars under $1,000, then $1.2K, $12K, $1.2M.
  function moneyShort(value){
    const dollars = number(value) / 100;
    return new Intl.NumberFormat((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), {
      style:'currency', currency:'USD',
      notation:Math.abs(dollars) >= 1000 ? 'compact' : 'standard',
      minimumFractionDigits:0, maximumFractionDigits:Math.abs(dollars) >= 1000 ? 1 : 0
    }).format(dollars);
  }

  function percent(value){
    return `${Math.round(Number(value || 0))}%`;
  }

  function rangeFor(grain, anchorValue){
    const anchor = dayStart(anchorValue);
    let start = new Date(anchor);
    let end = addDays(anchor, 1);
    if (grain === 'month') {
      start = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
      end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1);
    } else if (grain === 'week') {
      const mondayOffset = (anchor.getDay() + 6) % 7;
      start = addDays(anchor, -mondayOffset);
      end = addDays(start, 7);
    }
    return { start, end, endInclusive:new Date(end.getTime() - 1), key:dateKey(start) };
  }

  function shiftAnchor(grain, anchorValue, direction){
    const anchor = dayStart(anchorValue);
    if (grain === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
    return addDays(anchor, direction * (grain === 'week' ? 7 : 1));
  }

  function rangeTitle(grain, range){
    if (grain === 'month') return range.start.toLocaleDateString(undefined, { month:'long', year:'numeric' });
    if (grain === 'day') return range.start.toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric', year:'numeric' });
    return `${dateLabel(range.start)} – ${dateLabel(range.endInclusive)}`;
  }

  // GP-134: the period as a phone's period control names it (Nov 2026, Nov 16 – Nov 22, Fri, Nov 20).
  function rangeTitleShort(grain, range){
    if (grain === 'month') return range.start.toLocaleDateString(undefined, { month:'short', year:'numeric' });
    if (grain === 'day') return range.start.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' });
    return `${dateLabel(range.start, { year:false })} – ${dateLabel(range.endInclusive, { year:false })}`;
  }

  // GP-134: a phone gets its own layout (the shared tab strip, one row of figures, lists instead of tables), at the
  // width app-chrome.js switches its strip to the phone row. A desktop renders exactly as before.
  const phoneQuery = window.matchMedia?.('(max-width:800px)');
  const isPhone = () => !!phoneQuery?.matches;

  function injectCss(){
    if (document.getElementById('firstmate-financials-css')) return;
    const style = document.createElement('style');
    style.id = 'firstmate-financials-css';
    style.textContent = `
      .fn-shell{height:100%;min-height:0;display:flex;flex-direction:column;background:#f5f7fa;color:#101828}
      .fn-top{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 20px;background:#fff;border-bottom:1px solid #e4e7ec}.fn-heading{display:flex;align-items:center;gap:11px;min-width:0}.fn-heading-icon{width:38px;height:38px;border-radius:10px;display:grid;place-items:center;background:#ecfdf3;color:#067647;font-size:17px}.fn-heading h1{margin:0;font-size:19px;letter-spacing:-.02em}.fn-heading p{margin:3px 0 0;color:#667085;font-size:11px;font-weight:750}.fn-top-actions{display:flex;gap:8px;align-items:center}
      .fn-btn{min-height:35px;padding:7px 11px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font-weight:850;font-size:11px;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer}.fn-btn:hover:not(:disabled){border-color:#98a2b3;background:#f9fafb}.fn-btn:disabled{opacity:.55;cursor:default}.fn-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.fn-btn.primary:hover:not(:disabled){background:var(--primary,#d93025);border-color:var(--primary,#d93025);filter:brightness(.92)}.fn-icon-btn{width:34px;padding:0}
      .fn-content{flex:1;min-height:0;overflow:auto;padding:16px 20px 24px;display:flex;flex-direction:column;gap:14px}.fn-content.fn-content-cash{overflow:hidden}.fn-content.fn-content-app{padding:0;overflow:hidden}.fn-content-app>.fn-widget-host{flex:1;min-height:0;display:flex;flex-direction:column}.fn-content-app>.fn-widget-host>div{flex:1;min-height:0}.fn-tabs-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.fn-tabs,.fn-segment{display:inline-flex;align-items:center;padding:3px;background:#eaecf0;border-radius:9px}.fn-tabs button,.fn-segment button{border:0;background:transparent;color:#667085;border-radius:7px;padding:8px 12px;font-weight:900;font-size:11px;line-height:1;cursor:pointer;white-space:nowrap}.fn-tabs button.active,.fn-segment button.active{background:#fff;color:#101828;box-shadow:0 1px 3px rgba(16,24,40,.14)}.fn-range-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.fn-date-nav{display:flex;align-items:center;background:#fff;border:1px solid #d0d5dd;border-radius:8px;overflow:hidden}.fn-date-nav button{width:34px;height:34px;border:0;background:#fff;color:#475467;cursor:pointer}.fn-date-nav button:hover{background:#f2f4f7}.fn-date-label{min-width:180px;text-align:center;padding:0 10px;font-size:11px;font-weight:900;color:#344054}
      .fn-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.fn-metrics.cash{grid-template-columns:repeat(5,minmax(0,1fr))}.fn-metric{background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:13px;min-width:0;box-shadow:0 1px 2px rgba(16,24,40,.02)}.fn-metric-label{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#667085;font-size:10px;font-weight:950;text-transform:uppercase;letter-spacing:.04em}.fn-metric-label i{color:#98a2b3}.fn-metric strong{display:block;margin-top:8px;font-size:23px;line-height:1;letter-spacing:-.035em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fn-metric small{display:block;margin-top:7px;color:#667085;font-size:10px;font-weight:750}.fn-positive{color:#067647!important}.fn-negative{color:#b42318!important}.fn-available{color:#175cd3!important}.fn-expected{color:#6941c6!important}
      .fn-card{background:#fff;border:1px solid #e4e7ec;border-radius:10px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.02)}.fn-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 15px;border-bottom:1px solid #eaecf0}.fn-card-head h2{margin:0;font-size:13px}.fn-card-head p{margin:3px 0 0;color:#667085;font-size:10px;font-weight:750}.fn-count{font-size:10px;font-weight:900;color:#667085;background:#f2f4f7;border-radius:999px;padding:5px 8px;white-space:nowrap}
      .fn-table-wrap{overflow:auto}.fn-table{width:100%;border-collapse:collapse;min-width:900px}.fn-table th,.fn-table td{padding:10px 12px;border-bottom:1px solid #f0f2f5;text-align:left;font-size:11px;vertical-align:middle}.fn-table th{background:#f9fafb;color:#667085;font-size:9px;text-transform:uppercase;letter-spacing:.04em;white-space:nowrap}.fn-table tr:last-child td{border-bottom:0}.fn-table tbody tr[data-project-id]{cursor:pointer}.fn-table tbody tr[data-project-id]:hover{background:#f9fafb}.fn-right{text-align:right!important;white-space:nowrap}.fn-project{display:flex;align-items:center;gap:9px;min-width:190px}.fn-project-mark{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.10);color:var(--primary-readable,var(--primary,#d93025));flex:0 0 auto}.fn-project strong,.fn-project small{display:block}.fn-project strong{font-size:11px}.fn-project small{margin-top:2px;color:#667085;font-size:9px;font-weight:750;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fn-schedule{display:flex;flex-direction:column;gap:3px;min-width:130px}.fn-schedule strong{font-size:10px}.fn-schedule span{font-size:9px;color:#667085;font-weight:750}.fn-status{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:4px 7px;background:#ecfdf3;color:#067647;font-size:9px;font-weight:950;text-transform:capitalize}.fn-status.unscheduled{background:#fffaeb;color:#b54708}.fn-margin{display:flex;align-items:center;justify-content:flex-end;gap:7px}.fn-margin-bar{width:55px;height:6px;border-radius:999px;background:#eaecf0;overflow:hidden}.fn-margin-bar span{display:block;height:100%;border-radius:999px;background:#12b76a}
      .fn-history-grid{display:grid;grid-template-columns:repeat(6,minmax(130px,1fr));gap:8px;padding:12px;overflow:auto}.fn-cycle{border:1px solid #e4e7ec;border-radius:9px;padding:10px;min-width:130px;background:#fff}.fn-cycle.current{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.05)}.fn-cycle-label{font-size:10px;font-weight:950}.fn-cycle-profit{display:block;margin-top:9px;font-size:18px;letter-spacing:-.03em}.fn-cycle-row{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:9px;color:#667085;font-weight:800}.fn-cycle-bar{height:4px;background:#f2f4f7;border-radius:999px;overflow:hidden;margin-top:9px}.fn-cycle-bar span{display:block;height:100%;background:#12b76a;border-radius:999px}.fn-empty{padding:34px 18px;text-align:center;color:#667085}.fn-empty i{display:block;font-size:22px;margin-bottom:9px;color:#98a2b3}.fn-empty strong{display:block;color:#344054;font-size:13px}.fn-empty span{display:block;margin-top:5px;font-size:11px}
      .fn-page-actions{display:flex;justify-content:center;padding:12px;border-top:1px solid #eaecf0;background:#f9fafb}
      /* GP-534: a card in the scrolling content keeps its full height; shrunk to the window it hid its last rows with no scroll. */
      .fn-content>.fn-card,.fn-content>.fn-metrics,.fn-content>.fn-widget-host{flex-shrink:0}.fn-table td.fn-method{white-space:nowrap}.fn-table td.fn-method::first-letter{text-transform:uppercase}
      .fn-cash-workspace{position:relative;flex:1;display:grid;grid-template-columns:minmax(270px,320px) minmax(0,1fr);gap:12px;align-items:stretch;min-height:0}.fn-chart-card{min-width:0;min-height:0;display:flex;flex-direction:column}.fn-cash-chart-head{align-items:flex-start;flex:0 0 auto}.fn-chart-head-actions{display:flex;align-items:flex-end;justify-content:flex-end;gap:10px;flex-wrap:wrap}.fn-legend{display:flex;align-items:center;gap:12px;font-size:10px;font-weight:850;color:#667085}.fn-legend span{display:flex;align-items:center;gap:5px}.fn-legend i{width:18px;height:3px;border-radius:999px}.fn-cash-settings{display:flex;gap:7px;align-items:center}.fn-clearing{display:flex;align-items:center;gap:5px;font-size:9px;font-weight:850;color:#667085;white-space:nowrap}.fn-clearing input{width:64px;border:1px solid #d0d5dd;border-radius:7px;padding:5px 6px;font-weight:850;font-size:10px;color:#344054}.fn-chart-wrap{position:relative;flex:1;min-height:0;padding:10px 10px 2px}.fn-chart{display:block;width:100%;height:100%;min-height:0;overflow:visible}.fn-grid-line{stroke:#eaecf0;stroke-width:1}.fn-zero-line{stroke:#98a2b3;stroke-width:1.4;stroke-dasharray:5 5}.fn-axis-label{fill:#667085;font-size:10px;font-weight:750}.fn-line{fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.fn-line.available{stroke:#2e90fa}.fn-line.expected{stroke:#7f56d9;stroke-dasharray:7 5}.fn-line.safe{stroke:#12b76a}.fn-point{cursor:pointer;outline:none}.fn-hit{fill:transparent;pointer-events:all}.fn-node{stroke:#fff;stroke-width:2;pointer-events:none;transition:r .12s,stroke-width .12s}.fn-node.available{fill:#2e90fa}.fn-node.expected{fill:#7f56d9}.fn-node.safe{fill:#12b76a}.fn-point:hover .fn-node,.fn-point:focus .fn-node,.fn-point.is-highlighted .fn-node{stroke:#101828;stroke-width:3;r:6}.fn-tooltip{position:fixed;z-index:2147483640;width:270px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:hidden;box-sizing:border-box;pointer-events:none;background:#101828;color:#fff;border-radius:9px;padding:10px;box-shadow:0 12px 30px rgba(16,24,40,.25);font-size:10px;display:none}.fn-tooltip.show{display:block}.fn-tooltip>strong{display:block;font-size:11px}.fn-tooltip-total{display:flex;justify-content:space-between;gap:8px;margin-top:7px;color:#d0d5dd;font-weight:850}.fn-tooltip-exposure{margin-top:8px;padding:7px 0;border-top:1px solid rgba(255,255,255,.14);border-bottom:1px solid rgba(255,255,255,.14);display:grid;gap:5px}.fn-tooltip-exposure span{display:flex;align-items:center;gap:6px;color:#d0d5dd}.fn-tooltip-exposure span b{margin-left:auto;color:#fff}.fn-tooltip-exposure .warn,.fn-tooltip-exposure .warn b{color:#fec84b}.fn-tooltip-list{margin-top:7px;display:flex;flex-direction:column;gap:4px}.fn-tooltip-item{display:flex;justify-content:space-between;gap:8px}.fn-tooltip-item span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fn-chart-empty{height:100%;min-height:0;display:grid;place-items:center;color:#667085;font-size:11px;font-weight:800}
      .fn-legend i.dashed{background:repeating-linear-gradient(90deg,#7f56d9 0 7px,transparent 7px 10px)}.fn-projected-zone{fill:#f4f3ff;opacity:.7}.fn-today-line{stroke:#344054;stroke-width:1.5;stroke-dasharray:3 4}.fn-today-label{fill:#101828;font-size:10px;font-weight:950}.fn-phase-label{fill:#98a2b3;font-size:9px;font-weight:950;text-transform:uppercase;letter-spacing:.06em}.fn-phase-label.projected{fill:#7f56d9}.fn-cash-basis{flex:0 0 auto;margin:0;padding:8px 15px 11px;display:flex;gap:7px;align-items:flex-start;border-top:1px solid #f0f2f5;color:#667085;font-size:10px;font-weight:700;line-height:1.45}.fn-cash-basis i{margin-top:2px;color:#98a2b3}.fn-tx-divider{display:flex;align-items:center;gap:7px;padding:7px 10px;border-bottom:1px solid #eaecf0;background:#f9fafb;color:#344054;font-size:8px;font-weight:950;text-transform:uppercase;letter-spacing:.05em}.fn-tx-divider::before{content:'';width:7px;height:7px;border-radius:50%;background:#7f56d9}.fn-tx-state.overdue{background:#fef3f2;color:#b42318}.fn-tx-state.clearing{background:#f0f9ff;color:#026aa2}.fn-tx-popover-grid .fn-tx-basis{grid-column:1/-1}
      .fn-transaction-rail{min-height:0;height:auto;display:flex;flex-direction:column}.fn-transaction-rail .fn-card-head{flex:0 0 auto;padding:11px 12px}.fn-transaction-list{flex:1;min-height:0;overflow:auto;scrollbar-width:thin}.fn-transaction{position:relative;width:100%;border:0;border-bottom:1px solid #f0f2f5;background:#fff;padding:8px 9px;display:grid;grid-template-columns:26px minmax(0,1fr) auto;gap:8px;align-items:center;text-align:left;cursor:pointer;transition:background .12s,box-shadow .12s}.fn-transaction:hover,.fn-transaction:focus,.fn-transaction.is-highlighted{outline:0;background:rgba(var(--primary-rgb,217,48,37),.06);box-shadow:inset 3px 0 var(--primary,#d93025)}.fn-tx-icon{width:25px;height:25px;border-radius:7px;display:grid;place-items:center;font-size:9px}.fn-tx-icon.in{background:#ecfdf3;color:#067647}.fn-tx-icon.out{background:#fef3f2;color:#b42318}.fn-tx-main{min-width:0;display:block}.fn-tx-title,.fn-tx-meta,.fn-tx-state{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fn-tx-title{font-size:10px;font-weight:900;color:#344054}.fn-tx-meta{margin-top:2px;font-size:8px;font-weight:750;color:#667085}.fn-tx-state{width:max-content;max-width:100%;margin-top:3px;padding:2px 5px;border-radius:999px;background:#f2f4f7;color:#475467;font-size:7px;font-weight:900;text-transform:uppercase;letter-spacing:.03em}.fn-tx-state.actual{background:#ecfdf3;color:#067647}.fn-tx-state.scheduled{background:#eff8ff;color:#175cd3}.fn-tx-state.estimated{background:#f9f5ff;color:#6941c6}.fn-tx-state.undated{background:#fffaeb;color:#b54708}.fn-tx-amount{font-size:10px;white-space:nowrap}.fn-empty.compact{padding:30px 12px}.fn-empty.compact i{font-size:18px}.fn-tx-popover{position:fixed;z-index:2147483300;display:none;width:270px;padding:10px;border-radius:9px;background:#101828;color:#fff;box-shadow:0 14px 34px rgba(16,24,40,.28);pointer-events:none;font-size:9px}.fn-tx-popover.show{display:block}.fn-tx-popover>strong,.fn-tx-popover>span{display:block}.fn-tx-popover>strong{font-size:11px}.fn-tx-popover>span{margin-top:3px;color:#98a2b3;font-weight:750}.fn-tx-popover-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,.14)}.fn-tx-popover-grid span{color:#98a2b3}.fn-tx-popover-grid b{display:block;margin-top:2px;color:#fff}
      .fn-link{border:0;background:transparent;padding:0;color:var(--primary-readable,var(--primary,#d93025));font-weight:850;font-size:11px;cursor:pointer;text-align:left}.fn-link:hover{text-decoration:underline}.fn-muted{color:#98a2b3;font-weight:750}
      .fn-metrics.payouts{grid-template-columns:repeat(6,minmax(0,1fr))}
      .fn-card-tools{display:flex;align-items:center;gap:8px}.fn-receipt-note{display:flex;align-items:center;gap:9px;margin:10px 15px 0;padding:9px 11px;border:1px solid #abefc6;border-radius:9px;background:#ecfdf3;color:#067647;font-size:11px;font-weight:800}.fn-receipt-note.warn{border-color:#fedf89;background:#fffaeb;color:#b54708}.fn-receipt-note span{flex:1;min-width:0}.fn-receipt-note .fn-icon-btn{border:0;background:transparent;color:inherit;cursor:pointer;padding:2px 4px}
      .fn-select-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 15px 0;padding:8px 10px;border-radius:9px;background:#f2f4f7}.fn-select-bar strong{font-size:11px;margin-right:auto}
      .fn-table th.fn-check,.fn-table td.fn-check{width:1%;padding-right:0}.fn-pick{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;cursor:pointer;flex:0 0 auto}.fn-pick input,.fn-check input{width:16px;height:16px;margin:0;cursor:pointer;accent-color:var(--primary,#d93025)}
      .fn-table tr.is-selected td{background:#f9fafb}.fn-btn.fn-assign{min-height:28px;padding:5px 9px}.fn-preceipt .fn-btn.fn-assign{margin-top:4px}
      .fn-modal.fn-assign-modal{width:min(520px,96vw)}.fn-assign-search{width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:9px 11px;border:1px solid #d0d5dd;border-radius:8px}.fn-assign-list{display:grid;gap:6px;max-height:min(52vh,420px);overflow:auto}.fn-assign-pick{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:9px 11px;border:1px solid #eaecf0;border-radius:9px;background:#fff;font:inherit;cursor:pointer;color:#101828}.fn-assign-pick:hover{border-color:#d0d5dd;background:#f9fafb}.fn-assign-pick:disabled{opacity:.6;cursor:default}.fn-assign-pick strong,.fn-assign-pick small{display:block}.fn-assign-pick strong{font-size:12px}.fn-assign-pick small{margin-top:2px;color:#667085;font-size:10px;font-weight:750}.fn-assign-error{padding:8px 10px;border-radius:8px;background:#fef3f2;color:#b42318;font-size:11px;font-weight:800}.fn-assign-none{margin:6px 0;font-size:11px}
      .fn-badge{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:4px 8px;font-size:9px;font-weight:950;text-transform:capitalize;background:#f2f4f7;color:#475467}
      .fn-badge.good{background:#ecfdf3;color:#067647}.fn-badge.info{background:#eff8ff;color:#175cd3}.fn-badge.warn{background:#fffaeb;color:#b54708}.fn-badge.bad{background:#fef3f2;color:#b42318}
      .fn-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .fn-chip{border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;padding:6px 11px;font-weight:900;font-size:10px;line-height:1;cursor:pointer;white-space:nowrap}
      .fn-chip:hover{border-color:#98a2b3}.fn-chip.active{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fn-chip small{font-weight:800;opacity:.7;margin-left:4px}
      .fn-shade{position:fixed;inset:0;z-index:2147483200;background:rgba(16,24,40,.5);display:grid;place-items:center;padding:18px}
      .fn-modal{width:min(860px,96vw);max-height:92vh;overflow:auto;border-radius:15px;background:#fff;box-shadow:0 28px 80px rgba(15,23,42,.4)}
      .fn-modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 18px;border-bottom:1px solid #eaecf0}
      .fn-modal-head strong{font-size:14px}.fn-modal-head .fn-modal-sub{display:block;margin-top:3px;color:#667085;font-size:10px;font-weight:750}
      .fn-modal-head button{width:32px;height:32px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#475467;cursor:pointer}
      .fn-modal-body{padding:16px 18px;display:grid;gap:13px}
      .fn-modal-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
      .fn-modal-stat{border:1px solid #eaecf0;border-radius:10px;padding:10px 12px}.fn-modal-stat span{display:block;color:#667085;font-size:9px;font-weight:950;text-transform:uppercase;letter-spacing:.04em}.fn-modal-stat strong{display:block;margin-top:5px;font-size:15px;letter-spacing:-.02em}
      .fn-modal .fn-table{min-width:640px}
      .fn-state{height:100%;display:grid;place-items:center;padding:30px}.fn-state-inner{text-align:center;color:#667085;max-width:420px}.fn-state-icon{width:44px;height:44px;margin:0 auto 12px;border-radius:12px;background:#ecfdf3;color:#067647;display:grid;place-items:center;font-size:18px}.fn-state h2{margin:0;color:#344054;font-size:16px}.fn-state p{margin:7px 0 13px;font-size:11px;line-height:1.5}.fn-spin{animation:fn-spin 1s linear infinite}@keyframes fn-spin{to{transform:rotate(360deg)}}
      /* GP-113: the header carries the period (like Scheduling's), the views and the filters. */
      .fn-shell [data-app-header="shared"]{position:relative}
      .fn-date-controls{display:inline-flex;align-items:center;gap:8px;flex-wrap:nowrap}
      .fn-seg{display:inline-flex;align-items:center;gap:2px;height:36px;box-sizing:border-box;border:1px solid rgba(15,23,42,.10);background:#fff;border-radius:12px;padding:3px}
      .fn-seg>button{height:28px;min-height:0!important;border:0;border-radius:9px!important;background:transparent;color:#475467;padding:0 10px!important;font:inherit;font-size:12px!important;font-weight:950!important;display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap}
      .fn-seg>button i{font-size:11px}.fn-seg>button:hover{background:#f2f4f7;color:#101828}
      .fn-seg>button.active{background:rgba(var(--primary-rgb,217,48,37),.10);color:var(--primary-readable,var(--primary,#d93025))}
      .fn-seg>button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
      .fn-filter-btn{position:relative;gap:7px}.fn-filter-btn.has-filters{color:var(--primary-readable,var(--primary,#d93025))!important;border-color:var(--primary,#d93025)!important}
      .fn-filter-btn b{min-width:17px;height:17px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;display:inline-grid;place-items:center;padding:0 4px}
      .fn-filter-panel{position:absolute;z-index:30;right:22px;top:calc(100% - 6px);width:min(340px,calc(100vw - 32px));box-sizing:border-box;background:#fff;border:1px solid #e4e7ec;border-radius:12px;box-shadow:0 18px 40px rgba(16,24,40,.16);padding:14px;display:grid;gap:11px}
      .fn-filter-panel[hidden]{display:none}
      .fn-filter-panel label{display:grid;gap:5px;font-size:11px;font-weight:850;color:#475467}
      .fn-filter-panel input,.fn-filter-panel select{font:inherit;font-size:12px;font-weight:650;color:#101828;border:1px solid #d0d5dd;border-radius:9px;padding:8px 10px;background:#fff;min-width:0}
      .fn-filter-panel-foot{display:flex;justify-content:space-between;gap:8px;align-items:center}
      .fn-active-filters{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .fn-active-filters>span{font-size:11px;font-weight:850;color:#667085;margin-right:2px}
      .fn-filter-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;padding:5px 6px 5px 10px;font:inherit;font-size:11px;font-weight:800;cursor:pointer}
      .fn-filter-chip i{font-size:10px;color:#98a2b3}.fn-filter-chip:hover{border-color:#98a2b3}.fn-filter-chip:hover i{color:#b42318}
      .fn-filter-clear{border:0;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:11px;font-weight:850;cursor:pointer;padding:4px}
      .fn-tip{display:inline-grid;place-items:center;width:16px;height:16px;margin-left:4px;color:#98a2b3;font-size:11px;vertical-align:-1px;cursor:help;border-radius:999px}
      .fn-tip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
      .fn-metric[data-fm-tooltip]{cursor:help}.fn-metric:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
      button.fn-metric{font:inherit;text-align:left;cursor:pointer}button.fn-metric.active{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px var(--primary,#d93025)}
      .fn-table td.fn-actions{text-align:right;white-space:nowrap;width:1%;padding-left:4px}.fn-table td.fn-actions .fn-btn{min-height:30px;padding:6px 9px}
      .fn-receipt{display:flex;align-items:center;gap:9px;min-width:180px}.fn-receipt-mark{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;background:#f2f4f7;color:#475467;flex:0 0 auto;overflow:hidden}.fn-receipt-mark img{width:100%;height:100%;object-fit:cover}
      .fn-receipt strong,.fn-receipt small{display:block;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fn-receipt strong{font-size:11px}.fn-receipt small{margin-top:2px;color:#667085;font-size:9px;font-weight:750}
      .fn-settings{display:grid;gap:13px}.fn-settings-foot{display:flex;justify-content:flex-end;gap:8px;padding-top:4px}
      .fn-settings label{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid #eaecf0;font-size:12px;font-weight:750;color:#344054}
      .fn-settings label small{display:block;margin-top:3px;font-size:11px;font-weight:600;color:#667085}
      .fn-settings input{width:130px;font:inherit;font-size:12px;font-weight:700;border:1px solid #d0d5dd;border-radius:9px;padding:8px 10px;text-align:right}
      .fn-settings h3{margin:4px 0 0;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#667085}
      .fn-settings-link{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px;border:1px solid #eaecf0;border-radius:10px;font-size:12px;font-weight:700;color:#344054}
      .fn-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid #eaecf0}
      .fn-modal.fn-modal-small{width:min(520px,96vw)}
      .fn-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
      @media(max-width:800px){.fn-shell .app-header-tools{flex-wrap:wrap!important}.fn-date-controls{order:-1;width:100%}.fn-date-controls .fn-seg:last-child{margin-left:auto}.fn-filter-panel{right:14px}}
      @media(max-width:1200px){.fn-metrics.cash{grid-template-columns:repeat(3,minmax(0,1fr))}.fn-metrics.payouts{grid-template-columns:repeat(3,minmax(0,1fr))}.fn-cash-workspace{grid-template-columns:minmax(240px,280px) minmax(0,1fr)}}
      @media(max-width:900px){.fn-content.fn-content-cash{overflow:auto}.fn-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.fn-history-grid{grid-template-columns:repeat(3,minmax(150px,1fr))}.fn-cash-workspace{flex:none;grid-template-columns:1fr}.fn-transaction-rail{height:280px}.fn-chart-card{min-height:458px}.fn-chart-wrap{min-height:370px}.fn-chart,.fn-chart-empty{min-height:360px}.fn-chart-head-actions{justify-content:flex-start}.fn-cash-chart-head{flex-direction:column}}
      @media(max-width:720px){.fn-top{padding:12px 14px}.fn-heading p{display:none}.fn-btn span{display:none}.fn-content{padding:12px}.fn-tabs-toolbar,.fn-range-tools{align-items:stretch}.fn-range-tools{width:100%}.fn-date-nav{flex:1}.fn-date-label{min-width:0;flex:1}.fn-segment{margin-left:auto}.fn-metrics,.fn-metrics.cash,.fn-metrics.payouts{grid-template-columns:1fr 1fr}.fn-modal-stats{grid-template-columns:1fr 1fr}.fn-metric{padding:11px}.fn-metric strong{font-size:18px}.fn-card-head{align-items:flex-start}.fn-cash-settings{flex-wrap:wrap}.fn-history-grid{grid-template-columns:repeat(6,150px)}}
      /* GP-134: the phone layout. The portal's top bar names the app, so the header is only the shared tab strip;
         one row holds the period (or the receipt search) and the filters; figures sit in one row; lists are cards. */
      @media(max-width:800px){
        .fn-shell>[data-app-header="shared"]{padding:0!important;min-height:0;gap:0!important;background:var(--panel,#fff)}
        .fn-shell>[data-app-header="shared"] .app-heading,.fn-shell>[data-app-header="shared"]>.app-header-tools:empty{display:none}
        .fn-shell>[data-app-header="shared"]:not(:has(>:where(.app-header-strip)>app-tab-strip)){display:none!important}
        .fn-shell>[data-app-header="shared"]>.app-header-strip{flex-basis:100%;margin:0}
        .fn-shell>[data-app-header="shared"] app-tab-strip{border-top:0}
        .fn-pbar{position:relative;flex:none;display:flex;align-items:center;gap:6px;padding:8px 12px;background:var(--panel,#fff);border-bottom:1px solid #e4e7ec}
        .fn-pbar>.fn-filter-btn,.fn-pbar>.fn-icon-btn{flex:none;width:40px;height:40px;min-height:0;padding:0;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#475467;display:inline-grid;place-items:center;font-size:14px}
        .fn-pbar>.fn-filter-btn b{position:absolute;top:-5px;right:-5px}
        .fn-pperiod{flex:1;min-width:0;display:flex;align-items:center;height:40px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;overflow:hidden}
        .fn-pperiod>button{flex:none;height:100%;min-width:38px;border:0;background:transparent;color:#475467;font:inherit;font-size:13px;cursor:pointer}
        .fn-pperiod>button:active{background:#f2f4f7}
        .fn-pperiod-label{flex:1;min-width:0;text-align:center;font-size:13px;font-weight:800;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .fn-pperiod>.fn-ptoday{min-width:0;height:28px;margin:0 2px;padding:0 9px;border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.10);color:var(--primary-readable,var(--primary,#d93025));font-size:11px;font-weight:900}
        .fn-pgrain{flex:none;height:40px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-size:13px;font-weight:800;padding:0 8px}
        .fn-psearch{position:relative;flex:1;min-width:0;display:flex;align-items:center;gap:9px;height:40px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:999px;background:#f9fafb;color:#667085;padding:0 14px;font:inherit;font-size:13px;font-weight:650;text-align:left;cursor:pointer}
        .fn-psearch>span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .fn-psearch>b{min-width:18px;height:18px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;display:inline-grid;place-items:center;padding:0 5px}
        .fn-pbar .fn-filter-panel{left:12px;right:12px;top:calc(100% + 4px);width:auto}
        .fn-filter-panel input,.fn-filter-panel select{min-height:42px;font-size:14px}
        .fn-content,.fn-content.fn-content-cash{overflow:auto;padding:12px 12px calc(24px + env(safe-area-inset-bottom));gap:12px}
        .fn-content>*{flex-shrink:0}
        .fn-active-filters{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}.fn-active-filters>*{flex:none}
        .fn-metrics,.fn-metrics.cash{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);grid-template-columns:none;gap:6px}
        .fn-metric{padding:9px 8px 10px;border-radius:10px}
        .fn-metric-label{display:block;min-height:2.3em;font-size:9.5px;letter-spacing:.02em;line-height:1.15}
        .fn-metric strong{margin-top:5px;font-size:15px;letter-spacing:-.02em}
        .fn-metric small{margin-top:3px;font-size:10px;font-weight:800;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .fn-card-head{padding:12px 14px}.fn-card-head h2{font-size:14px}
        .fn-plist{display:flex;flex-direction:column}
        .fn-prow{display:block;padding:12px 14px;border-bottom:1px solid #f0f2f5;background:#fff;cursor:pointer;-webkit-tap-highlight-color:transparent}
        .fn-prow:last-child{border-bottom:0}.fn-prow:active{background:#f9fafb}
        .fn-prow:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
        .fn-prow-top{display:flex;align-items:flex-start;gap:12px}
        .fn-prow-name{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
        .fn-prow-name>strong,.fn-prow-name>.fn-link{font-size:13.5px;font-weight:800;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .fn-prow-name>.fn-link{color:var(--primary-readable,var(--primary,#d93025))}
        .fn-prow-name>small{font-size:11.5px;font-weight:650;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .fn-prow-when{display:inline-flex;align-items:center;gap:5px;margin-top:3px;font-size:11px;font-weight:800;color:#067647}.fn-prow-when.unscheduled{color:#b54708}
        .fn-prow-figure{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:4px;text-align:right}
        .fn-prow-figure>strong{font-size:16px;letter-spacing:-.02em}.fn-prow-figure>small{font-size:11px;font-weight:750;color:#667085}
        .fn-prow-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:10px 0 0;padding:9px 0 0;border-top:1px dashed #eaecf0}
        .fn-prow-facts>div{min-width:0}.fn-prow-facts dt{font-size:9.5px;font-weight:900;color:#667085;text-transform:uppercase;letter-spacing:.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fn-prow-facts dd{margin:2px 0 0;font-size:13px;font-weight:800}
        .fn-pcycles{display:flex;flex-direction:column;padding:4px 0}
        .fn-pcycle{display:grid;grid-template-columns:62px minmax(0,1fr) auto;align-items:center;gap:2px 10px;padding:9px 14px}
        .fn-pcycle.current{background:rgba(var(--primary-rgb,217,48,37),.05)}
        .fn-pcycle-label{grid-row:span 2;font-size:12px;font-weight:850;color:#344054}.fn-pcycle-label small{display:block;margin-top:1px;font-size:9.5px;font-weight:800;color:#067647}
        .fn-pcycle-bar{height:6px;border-radius:999px;background:#f2f4f7;overflow:hidden}.fn-pcycle-bar>span{display:block;height:100%;border-radius:999px}
        .fn-pcycle>strong{font-size:14px;text-align:right}
        .fn-pcycle-sub{grid-column:2/4;font-size:10.5px;font-weight:700;color:#667085}
        .fn-ppay{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:center;gap:8px 10px;cursor:default}
        .fn-ppay>.fn-tx-icon{width:30px;height:30px;border-radius:9px;font-size:11px}
        .fn-ppay-amount{justify-self:end;font-size:14px;white-space:nowrap}
        .fn-ppay-state{grid-column:2;font-size:11px;font-weight:750;color:#667085}
        .fn-ppay>.fn-btn{grid-column:3;min-height:36px;font-size:12px}
        .fn-preceipt{display:flex;align-items:center;gap:12px}
        .fn-preceipt>.fn-receipt-mark{width:42px;height:42px;border-radius:10px}
        .fn-cash-workspace{display:flex;flex-direction:column;gap:12px}
        .fn-cash-workspace>.fn-chart-card{order:-1;min-height:0}
        .fn-cash-chart-head{flex-direction:column;align-items:stretch;gap:8px}.fn-chart-head-actions{justify-content:flex-start}.fn-legend{flex-wrap:wrap;gap:6px 12px}
        .fn-chart-wrap{min-height:0;padding:6px 4px 2px}.fn-chart{height:auto;min-height:0;aspect-ratio:400/240}.fn-chart-empty{min-height:160px}
        .fn-axis-label{font-size:10px}
        .fn-transaction-rail{height:auto}.fn-transaction-list{overflow:visible}
        .fn-transaction{grid-template-columns:30px minmax(0,1fr) auto;gap:10px;padding:11px 14px}
        .fn-tx-divider{font-size:10px;padding:9px 14px}.fn-cash-basis{font-size:11px;padding:10px 14px 12px}.fn-tx-icon{width:30px;height:30px;font-size:11px}.fn-tx-title{font-size:13px}.fn-tx-meta{font-size:11px}.fn-tx-state{font-size:9px;padding:2px 6px}.fn-tx-amount{font-size:13px}
        .fn-tx-popover{display:none!important}
        .fn-tooltip{width:240px}
        .fn-empty{padding:26px 16px}
        .fn-state{padding:24px 16px}
        .fn-shade{place-items:end stretch;padding:0}
        .fn-modal,.fn-modal.fn-modal-small{width:100%;max-height:90vh;border-radius:16px 16px 0 0;padding-bottom:env(safe-area-inset-bottom)}
        .fn-settings label{flex-direction:column;align-items:stretch;gap:8px}.fn-settings input{width:100%;box-sizing:border-box;min-height:42px;font-size:14px;text-align:left}
        .fn-modal-foot .fn-btn,.fn-settings-foot .fn-btn{flex:1;min-height:42px;font-size:13px}
      }
    `;
    document.head.appendChild(style);
  }

  function projectLifecycle(project){
    const projection = object(project.work_projection);
    return Object.keys(object(projection.lifecycle)).length ? object(projection.lifecycle) : object(project.lifecycle);
  }

  function isActiveProject(project){
    const status = clean(projectLifecycle(project).status).toLowerCase();
    return !['completed', 'canceled', 'cancelled', 'lost'].includes(status);
  }

  function eventStart(event){ return date(event.start_at || event.start || event.starts_at || event.start_date); }
  function eventEnd(event){ return date(event.end_at || event.end || event.ends_at || event.end_date) || eventStart(event); }
  function eventKind(event){ return clean(event.schedule_item_kind || event.kind || event.type || event.event_type_default_id).toLowerCase(); }
  function isMaterialEvent(event){ return /material|deliver/.test(eventKind(event)) || /material|deliver/i.test(clean(event.title)); }
  function isWorkEvent(event){ return !isMaterialEvent(event) && !/sales|appointment|inspection|estimate/.test(eventKind(event)); }

  function projectWindow(project){
    const scheduled = array(project.events).filter((event) => !/cancel|void/i.test(clean(event.status)));
    const work = scheduled.filter(isWorkEvent);
    const relevant = work.length ? work : scheduled.filter((event) => !isMaterialEvent(event));
    const starts = relevant.map(eventStart).filter(Boolean).sort((a, b) => a - b);
    const ends = relevant.map(eventEnd).filter(Boolean).sort((a, b) => a - b);
    const start = starts[0] || date(project.start_at || project.start_date || project.scheduled_start_at || project.created_at);
    const end = ends.at(-1) || date(project.end_at || project.end_date || project.scheduled_end_at || project.completed_at) || start;
    return { start, end, deliveries:scheduled.filter(isMaterialEvent).map(eventStart).filter(Boolean).sort((a, b) => a - b) };
  }

  function dueDate(obligation, window){
    const direct = date(obligation.due_at || obligation.due_date || obligation.scheduled_at || obligation.expected_at);
    if (direct) return direct;
    const label = clean(obligation.label || obligation.title || obligation.kind);
    if (/deposit|initial|start/i.test(label)) return window.start;
    return window.end || window.start;
  }

  function paymentInitiatedDate(payment){
    return date(payment.received_at || payment.processed_at || payment.authorized_at || payment.created_at);
  }

  function paymentClearedDate(payment, clearingHours = 0){
    const explicit = date(payment.cleared_at || payment.available_at || payment.settled_at || payment.paid_at);
    if (explicit) return { at:explicit, confidence:'actual' };
    const initiated = paymentInitiatedDate(payment);
    if (!initiated) return { at:null, confidence:'undated' };
    const inbound = clean(payment.direction).toLowerCase() !== 'outbound';
    return {
      at:new Date(initiated.getTime() + (inbound ? Math.max(0, clearingHours) * 3_600_000 : 0)),
      confidence:clean(payment.status).toLowerCase() === 'settled' ? 'actual' : 'estimated'
    };
  }

  function titleForProject(project){
    return clean(project.title || project.project_title || project.project_name || project.address || project.customer_name) || 'Untitled project';
  }

  function logSourceSkip(source, error, detail = {}){
    console.warn('[Financials] Optional source skipped', {
      source,
      ...detail,
      error:error?.message || clean(error) || 'Unknown source error'
    });
  }

  function transactionId(...parts){
    return `cash-${parts.map((part) => clean(part).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).filter(Boolean).join('-') || Math.random().toString(36).slice(2)}`;
  }

  function cashTransaction(input = {}){
    const amount = number(input.amount);
    const clearedAt = date(input.clearedAt);
    const expectedClearAt = clearedAt || date(input.expectedClearAt);
    const knownAt = date(input.knownAt || input.initiatedAt || input.accruedAt);
    return {
      id:clean(input.id) || transactionId(input.kind, input.projectId, input.label, amount, dateKey(expectedClearAt || knownAt)),
      amount,
      direction:amount >= 0 ? 'in' : 'out',
      kind:clean(input.kind || 'other'),
      label:clean(input.label || 'Financial movement'),
      projectId:clean(input.projectId),
      projectTitle:clean(input.projectTitle),
      knownAt,
      accruedAt:date(input.accruedAt),
      initiatedAt:date(input.initiatedAt),
      expectedClearAt,
      clearedAt,
      confidence:clean(input.confidence || (clearedAt ? 'actual' : (expectedClearAt ? 'scheduled' : 'undated'))),
      source:clean(input.source),
      // GP-551: where the server put it on the chart, whether it is in the bank by today, and what its date is read from.
      basis:clean(input.basis),
      cashAt:date(input.cashAt),
      actual:input.actual === true,
      overdue:input.overdue === true,
      metadata:object(input.metadata)
    };
  }

  function projectTransactions(row, clearingHours){
    const { project, summary, window } = row;
    const projectId = clean(project.id);
    const projectTitle = titleForProject(project);
    const transactions = [];
    const add = (input) => {
      const transaction = cashTransaction({ projectId, projectTitle, ...input });
      if (transaction.amount) transactions.push(transaction);
    };

    array(summary.obligations).filter((item) => clean(item.status) !== 'void').forEach((item, index) => {
      const remaining = Math.max(0, number(item.amount_cents) - number(item.allocated_cents));
      if (!remaining) return;
      const due = dueDate(item, window);
      add({
        id:transactionId('obligation', projectId, item.id || index), amount:remaining, kind:'customer',
        label:clean(item.label || item.title || (globalThis.PlatformLanguage?.text("financials","m_46943c90c95da3","Customer payment") ?? "Customer payment")), knownAt:item.created_at || project.created_at || due,
        accruedAt:due, expectedClearAt:due ? new Date(due.getTime() + Math.max(0, clearingHours) * 3_600_000) : null,
        confidence:date(item.due_at || item.due_date || item.scheduled_at || item.expected_at) ? 'scheduled' : (due ? 'estimated' : 'undated'),
        source:'payment_obligation'
      });
    });

    array(summary.payments).forEach((item, index) => {
      const outbound = clean(item.direction).toLowerCase() === 'outbound';
      const status = clean(item.status).toLowerCase();
      if (!['settled','paid','partially_refunded','refunded','completed'].includes(status)) return;
      const initiated = paymentInitiatedDate(item);
      const cleared = paymentClearedDate(item, clearingHours);
      add({
        id:transactionId('payment', projectId, item.id || index),
        amount:outbound ? -Math.abs(number(item.amount_cents)) : Math.abs(number(item.amount_cents)),
        kind:outbound ? 'expense' : 'customer', label:clean(item.label || item.description || item.kind || (outbound ? 'Payment out' : 'Customer payment')),
        knownAt:initiated || cleared.at, initiatedAt:initiated, clearedAt:cleared.confidence === 'actual' ? cleared.at : null,
        expectedClearAt:cleared.at, confidence:cleared.confidence, source:'payment'
      });
    });

    const materialProjected = Math.max(0, number(summary.materials?.projected_cents) - number(summary.materials?.paid_cents));
    if (materialProjected > 0) {
      const deliveries = window.deliveries.length ? window.deliveries : [window.start].filter(Boolean);
      if (!deliveries.length) {
        add({ id:transactionId('materials', projectId, 'undated'), amount:-materialProjected, kind:'material', label:(globalThis.PlatformLanguage?.text("financials","m_1e8696cb1255fe","Materials commitment") ?? "Materials commitment"), knownAt:project.created_at, confidence:'undated', source:'material_projection' });
      } else {
        const base = Math.floor(materialProjected / deliveries.length);
        deliveries.forEach((delivery, index) => add({
          id:transactionId('materials', projectId, index), amount:-(index === deliveries.length - 1 ? materialProjected - base * index : base),
          kind:'material', label:(globalThis.PlatformLanguage?.text("financials","m_d42d32b7e5e874","Material payment") ?? "Material payment"), knownAt:project.created_at || window.start || delivery, accruedAt:delivery,
          expectedClearAt:delivery, confidence:window.deliveries.length ? 'scheduled' : 'estimated', source:'material_projection'
        }));
      }
    }
    const materialPaid = number(summary.materials?.paid_cents);
    const hasMaterialPayment = array(summary.payments).some((item) => /material/.test(clean(item.kind || item.label || item.description).toLowerCase()));
    if (materialPaid && !hasMaterialPayment) {
      const paidAt = window.deliveries[0] || window.start;
      add({ id:transactionId('materials-paid', projectId), amount:-materialPaid, kind:'material', label:(globalThis.PlatformLanguage?.text("financials","m_75d9cdb5b1b8df","Material payment cleared") ?? "Material payment cleared"), knownAt:project.created_at || paidAt, clearedAt:paidAt, confidence:paidAt ? 'estimated' : 'undated', source:'material_paid_total' });
    }

    array(summary.payables).forEach((item, index) => {
      const kind = clean(item.kind).toLowerCase();
      if (/material/.test(kind)) return;
      const remaining = Math.max(0, number(item.amount_cents) - number(item.paid_cents));
      if (!remaining) return;
      const due = date(item.due_at);
      add({
        id:transactionId('payable', projectId, item.id || index), amount:-remaining,
        kind:/crew|labor|payroll|commission/.test(kind) ? 'payroll' : 'expense',
        label:clean(item.notes || item.payee_ref?.name || item.vendor_ref?.name || item.kind || 'Project expense'),
        knownAt:item.created_at || project.created_at || window.start, accruedAt:item.created_at || window.start,
        expectedClearAt:due, confidence:due ? 'scheduled' : 'undated', source:'payable', metadata:{ payableKind:kind }
      });
    });
    return transactions;
  }

  function payrollTransactions(data){
    const transactions = [];
    const coveredScheduleIds = new Set();
    array(data?.payroll?.history).filter((batch) => clean(batch.status) !== 'void').forEach((batch, index) => {
      coveredScheduleIds.add(clean(batch.schedule_id));
      const clearedAt = date(batch.paid_at || batch.pay_date);
      transactions.push(cashTransaction({
        id:transactionId('payroll-history', batch.id || index), amount:-Math.abs(number(batch.total_cents)), kind:'payroll',
        label:((v0) => globalThis.PlatformLanguage?.text("financials","m_6acae344e57858",`${v0} paid`,{v0}) ?? `${v0} paid`)(clean(batch.schedule?.name) || 'Payroll'), knownAt:batch.created_at || batch.period_start || clearedAt,
        accruedAt:batch.period_end, initiatedAt:batch.run_at, clearedAt, confidence:batch.paid_at ? 'actual' : 'estimated', source:'payroll_batch'
      }));
    });
    array(data?.payroll?.upcoming).forEach((occurrence, index) => {
      const batch = object(occurrence.batch);
      if (clean(batch.id) && array(data?.payroll?.history).some((item) => clean(item.id) === clean(batch.id))) return;
      const amount = clean(batch.id) ? number(batch.total_cents) : number(occurrence.accrued_total_cents) + number(occurrence.projected_additional_cents);
      if (!amount) return;
      coveredScheduleIds.add(clean(occurrence.schedule_id || occurrence.schedule?.id));
      transactions.push(cashTransaction({
        id:transactionId('payroll-upcoming', occurrence.schedule_id || occurrence.schedule?.id, occurrence.pay_date || index),
        amount:-Math.abs(amount), kind:'payroll', label:((v0) => globalThis.PlatformLanguage?.text("financials","m_fb088710bc740f",`${v0} expected`,{v0}) ?? `${v0} expected`)(clean(occurrence.schedule?.name) || 'Payroll'),
        knownAt:occurrence.period_start || occurrence.cutoff_at, accruedAt:occurrence.cutoff_at || occurrence.period_end,
        expectedClearAt:occurrence.pay_date, confidence:'scheduled', source:'payroll_forecast'
      }));
    });
    array(data?.ledger?.entries).filter((entry) => clean(entry.state) !== 'void').forEach((entry, index) => {
      const scheduleId = clean(entry.schedule_id);
      if (scheduleId && coveredScheduleIds.has(scheduleId)) return;
      transactions.push(cashTransaction({
        id:transactionId('payroll-undated', entry.id || index), amount:-number(entry.remaining_cents ?? entry.amount_cents), kind:'payroll',
        label:clean(entry.description || entry.kind || 'Labor accrued'), projectId:entry.project_id, projectTitle:entry.project_title,
        knownAt:entry.eligible_at || entry.created_at, accruedAt:entry.eligible_at || entry.completed_at || entry.worked_at,
        confidence:'undated', source:'payroll_ledger'
      }));
    });
    return transactions.filter((item) => item.amount);
  }

  function removeDuplicatedPayables(transactions, payroll){
    const hasForwardPayroll = payroll.some((item) => item.source === 'payroll_forecast' || item.source === 'payroll_ledger');
    const payrollProjects = new Set(payroll.filter((item) => item.projectId).map((item) => item.projectId));
    if (!hasForwardPayroll && !payrollProjects.size) return transactions;
    return transactions.filter((item) => {
      if (item.source !== 'payable' || item.kind !== 'payroll') return true;
      return !hasForwardPayroll && !payrollProjects.has(item.projectId);
    });
  }

  function actualCashEvents(transactions){
    return transactions.filter((item) => item.clearedAt).map((item) => ({
      ...item, at:item.clearedAt, day:dateKey(item.clearedAt), line:'actual'
    }));
  }

  function sumEvents(events){ return events.reduce((sum, item) => sum + number(item.amount), 0); }

  function projectPoint(row, transactions, range){
    const actual = actualCashEvents(transactions).filter((event) => event.at < range.end && event.projectId === clean(row.project.id));
    const actualRevenue = sumEvents(actual.filter((item) => item.amount > 0));
    const actualOut = Math.abs(sumEvents(actual.filter((item) => item.amount < 0)));
    const due = array(row.summary.obligations).filter((item) => {
      const when = dueDate(item, row.window);
      return when && when < range.end && clean(item.status) !== 'void';
    }).reduce((sum, item) => sum + Math.max(0, number(item.amount_cents)), 0);
    return {
      revenue:actualRevenue,
      expenses:actualOut,
      profit:actualRevenue - actualOut,
      owed:Math.max(0, due - actualRevenue)
    };
  }

  function buckets(grain, anchor, count = 6){
    const result = [];
    let cursor = shiftAnchor(grain, anchor, -(count - 1));
    for (let index = 0; index < count; index++) {
      const range = rangeFor(grain, cursor);
      result.push({ ...range, current:index === count - 1, label:grain === 'month' ? range.start.toLocaleDateString(undefined, { month:'short', year:'2-digit' }) : grain === 'week' ? `${dateLabel(range.start, { year:false })}` : range.start.toLocaleDateString(undefined, { month:'short', day:'numeric' }) });
      cursor = shiftAnchor(grain, cursor, 1);
    }
    return result;
  }

  function dailyCashSeries(transactions, range, openingBalance = 0){
    const days = [];
    for (let cursor = new Date(range.start); cursor < range.end; cursor = addDays(cursor, 1)) {
      const key = dateKey(cursor);
      const end = addDays(cursor, 1);
      const availableEvents = transactions.filter((item) => item.clearedAt && item.clearedAt >= cursor && item.clearedAt < end);
      const expectedEvents = transactions.filter((item) => {
        const at = item.clearedAt || item.expectedClearAt;
        return at && at >= cursor && at < end;
      });
      const commitmentEvents = transactions.filter((item) => item.amount < 0 && item.knownAt && item.knownAt >= cursor && item.knownAt < end);
      const pendingIncoming = transactions.filter((item) => item.amount > 0 && item.initiatedAt && item.initiatedAt < end && (!item.clearedAt || item.clearedAt >= end));
      const datedExposureTransactions = transactions.filter((item) => {
        const clearAt = item.clearedAt || item.expectedClearAt;
        const known = !item.knownAt || item.knownAt < end;
        return item.amount < 0 && known && clearAt && clearAt >= end;
      });
      const undatedExposureTransactions = transactions.filter((item) => item.amount < 0 && (!item.knownAt || item.knownAt < end) && !item.clearedAt && !item.expectedClearAt);
      days.push({
        date:new Date(cursor), key, availableEvents, expectedEvents, commitmentEvents, pendingIncoming,
        datedExposureTransactions, undatedExposureTransactions,
        availableDelta:sumEvents(availableEvents), expectedDelta:sumEvents(expectedEvents),
        pendingIncomingCents:sumEvents(pendingIncoming),
        datedExposureCents:Math.abs(sumEvents(datedExposureTransactions)),
        undatedExposureCents:Math.abs(sumEvents(undatedExposureTransactions))
      });
    }
    let available = number(openingBalance);
    let expected = number(openingBalance);
    let previousSafe = null;
    return days.map((item) => {
      available += item.availableDelta;
      expected += item.expectedDelta;
      const safe = expected - item.datedExposureCents - item.undatedExposureCents;
      const safeDelta = previousSafe == null ? safe - number(openingBalance) : safe - previousSafe;
      previousSafe = safe;
      const safeExposureTransactions = [...item.datedExposureTransactions, ...item.undatedExposureTransactions];
      return { ...item, available, expected, safe, safeDelta, safeExposureTransactions };
    });
  }

  async function concurrentMap(values, limit, mapper){
    const results = new Array(values.length);
    let next = 0;
    async function worker(){
      while (next < values.length) {
        const index = next++;
        results[index] = await mapper(values[index], index);
      }
    }
    await Promise.all(Array.from({ length:Math.min(limit, values.length) }, worker));
    return results;
  }

  function apiTransaction(item){
    return cashTransaction({
      id:item.id, amount:item.amount, kind:item.kind, label:item.label,
      projectId:item.project_id, projectTitle:item.project_title,
      knownAt:item.known_at, accruedAt:item.accrued_at, initiatedAt:item.initiated_at,
      expectedClearAt:item.expected_clear_at, clearedAt:item.cleared_at,
      confidence:item.confidence, source:item.source, metadata:item.metadata,
      basis:item.basis, cashAt:item.cash_at, actual:item.actual, overdue:item.overdue
    });
  }

  function apiSeriesItem(item){
    const availableEvents = array(item.available_events).map(apiTransaction);
    const expectedEvents = array(item.expected_events).map(apiTransaction);
    const exposureIds = array(item.exposure_transaction_ids);
    return {
      date:date(item.date), key:clean(item.date), phase:clean(item.phase) || 'actual',
      available:number(item.available_cents), expected:number(item.expected_cents), safe:number(item.safe_cents),
      availableDelta:number(item.available_delta_cents), expectedDelta:number(item.expected_delta_cents), safeDelta:number(item.safe_delta_cents),
      pendingIncomingCents:number(item.pending_incoming_cents), datedExposureCents:number(item.dated_exposure_cents), undatedExposureCents:number(item.undated_exposure_cents),
      availableEvents, expectedEvents, commitmentEvents:[],
      safeExposureTransactions:exposureIds.map((id) => ({ id:clean(id) }))
    };
  }

  function createApp(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    injectCss();

    const route = window.Portal?.navigation?.read?.() || {};
    const state = {
      root,
      orgId:clean(context.orgId || context.currentUser?.organization_id || window.__APP?.userOrgId || window.__APP?.orgId),
      branchId:clean(context.branchId || window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.branchId || 'default') || 'default',
      view:normalizeView(context.params?.standalone || window.AppChrome.resolve('financials',legacyView(route.financialView),context)),
      grain:['day','week','month'].includes(clean(route.financialGrain)) ? clean(route.financialGrain) : 'month',
      anchor:/^\d{4}-\d{2}-\d{2}$/.test(clean(route.financialDate)) ? dayStart(route.financialDate) : dayStart(new Date()),
      clearingHours:48,
      openingBalance:0,
      filters:{},
      filtersOpen:false,
      settingsModal:null,
      widget:null,
      // GP-532: receipts chosen for Assign to project, the assign dialog, and the upload in progress or just done.
      selected:new Set(),
      assign:null,
      upload:null,
      data:null,
      loading:true,
      error:null,
      destroyed:false,
      loadToken:0,
      loadedAt:0,
      active:false
    };
    try {
      // Nothing stored is not 0 (Number(null) is): the 48-hour default stays until someone sets another.
      const storedText = window.localStorage?.getItem?.('fm:financial:clearing-hours');
      const stored = storedText == null || storedText === '' ? NaN : Number(storedText);
      if (Number.isFinite(stored) && stored >= 0 && stored <= 336) state.clearingHours = stored;
      const storedBalance = Number(window.localStorage?.getItem?.('fm:financial:opening-balance-cents'));
      if (Number.isFinite(storedBalance)) state.openingBalance = Math.round(storedBalance);
      const storedFilters = JSON.parse(window.localStorage?.getItem?.(FILTER_KEY) || '{}');
      Object.keys(FILTER_FIELDS).forEach((name) => { if (typeof storedFilters?.[name] === 'string') state.filters[name] = storedFilters[name]; });
    } catch (_) {}

    // Capability gate for the Payouts view — merchant processing is off until
    // the org completes boarding, so the tab hides itself (same helper shape
    // as documents/studio.js capabilityEnabled).
    function capabilityEnabled(key){
      const caps = context.capabilities?.current?.() || window.Portal?.capabilities?.current?.() || null;
      if (caps?.effective_by_key && Object.prototype.hasOwnProperty.call(caps.effective_by_key, key)) return caps.effective_by_key[key] === true;
      return false;
    }
    function merchantProcessingEnabled(){ return capabilityEnabled('money.merchant_processing'); }

    function normalizeView(value){
      if(value==='')return '';
      const view = normalizeFinancialView(value);
      return view === 'disputes' && !merchantProcessingEnabled() ? 'projects' : view;
    }

    function range(){ return rangeFor(state.grain, state.anchor); }
    function modelTransactions(){
      return array(state.data?.transactions);
    }

    function routePatch(patch, history = 'replace'){
      if (context.params?.standalone || window.Portal?.navigation?.applying) return;
      const method = history === 'push' ? 'push' : 'replace';
      window.Portal?.navigation?.[method]?.({ tab:'financials', ...patch }, {
        source:'financials',
        ownedKeys:['financialView','financialGrain','financialDate']
      });
    }

    function renderState(){
      const message = state.error?.message || clean(state.error) || 'Financial data is unavailable.';
      root.innerHTML = `<div class="fn-shell">${state.view ? headerHtml() : ''}<div class="fn-state"><div class="fn-state-inner"><div class="fn-state-icon"><i class="fas ${state.loading ? 'fa-circle-notch fn-spin' : 'fa-triangle-exclamation'}"></i></div><h2>${state.loading ? (DATED_VIEWS.includes(state.view) ? 'Building your financial forecast' : `Loading ${viewTitle(state.view).toLowerCase()}`) : 'Financials could not load'}</h2><p>${state.loading ? (DATED_VIEWS.includes(state.view) ? 'Combining project schedules, payments, materials, payroll, and commissions.' : '') : esc(message)}</p>${state.loading ? '' : `<button class="fn-btn primary" data-fn-action="refresh"><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_cbfbb44ff35f0f"," Try again") ?? " Try again")}</button>`}</div></div>${state.view ? '</div>' : ''}</div>`;
    }

    function viewTitle(view){
      return ({ projects:'Profitability', cashflow:'Cash flow', payouts:'Payouts', invoices:'Invoices', receipts:'Receipts', disputes:'Disputes' })[view] || 'Financials';
    }

    // GP-113: one tooltip affordance for every explanation that used to be a subtitle.
    function tipHtml(text){
      const tip = clean(text);
      return tip ? `<span class="fn-tip" tabindex="0" role="img" aria-label="${esc(tip)}" data-fm-tooltip="${esc(tip)}"><i class="fas fa-circle-info" aria-hidden="true"></i></span>` : '';
    }

    // On a phone a tile shows its short label and figure (`phone`, `phoneNote`); the tooltip keeps the full words.
    function metricHtml({ label, icon, value, tone = '', tooltip:tip = '', filter = '', short = '', phone = '', phoneNote = '', caption = '' }){
      const attrs = `${tip ? ` data-fm-tooltip="${esc(tip)}" aria-label="${esc(`${label}: ${value}. ${tip}`)}"` : ''}`;
      const body = isPhone()
        ? `<span class="fn-metric-label">${esc(short || label)}</span><strong class="${esc(tone)}">${esc(phone || value)}</strong>${phoneNote ? `<small>${esc(phoneNote)}</small>` : ''}`
        : `<span class="fn-metric-label">${esc(label)}<i class="fas ${esc(icon)}"></i></span><strong class="${esc(tone)}">${esc(value)}</strong>${caption ? `<small>${esc(caption)}</small>` : ''}`;
      if (filter) return `<button type="button" class="fn-metric${state.filters.review === filter ? ' active' : ''}" data-fn-review-filter="${esc(filter)}" aria-pressed="${state.filters.review === filter}"${attrs}>${body}</button>`;
      return `<div class="fn-metric" tabindex="0"${attrs}>${body}</div>`;
    }

    // Today ◀ ▶ and Day / Week / Month, as Scheduling shows them, left of the views (GP-113).
    function dateControlsHtml(){
      if (!DATED_VIEWS.includes(state.view)) return '';
      return `<div class="fn-date-controls"><span class="fn-seg" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_28f3688fd7ff27","Period") ?? "Period")}">
          <button type="button" data-fn-action="previous" aria-label="${((v0) => globalThis.PlatformLanguage?.htmlText("financials","m_b0ae4f18f932d9",`Previous ${v0}`,{v0}) ?? `Previous ${v0}`)(esc(state.grain))}" data-fm-tooltip="Previous ${esc(state.grain)}"><i class="fas fa-chevron-left"></i></button>
          <button type="button" data-fn-action="today">${(globalThis.PlatformLanguage?.htmlText("financials","m_23929ba4ba84dd","Today") ?? "Today")}</button>
          <button type="button" data-fn-action="next" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("financials","m_b68752fb081712",`Next ${v2}`,{v2}) ?? `Next ${v2}`)(esc(state.grain))}" data-fm-tooltip="Next ${esc(state.grain)}"><i class="fas fa-chevron-right"></i></button>
        </span><span class="fn-seg" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_179cb3b2ebc4a4","Financial period") ?? "Financial period")}">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([grain, label]) => `<button type="button" data-fn-grain="${grain}" class="${state.grain === grain ? 'active' : ''}" aria-pressed="${state.grain === grain}">${esc(label)}</button>`).join('')}</span></div>`;
    }

    function viewFilters(){ return VIEW_FILTERS[state.view] || []; }

    function filterOptions(name){
      if (name === 'uploader') {
        const people = new Map();
        array(state.data?.receipts).forEach((receipt) => {
          const id = clean(receipt.uploaded_by?.user_id);
          if (id) people.set(id, clean(receipt.uploaded_by?.name) || 'Unknown');
        });
        if (state.filters.uploader && !people.has(state.filters.uploader)) people.set(state.filters.uploader, 'Someone else');
        return [...FILTER_FIELDS.uploader.options, ...[...people].sort((a, b) => a[1].localeCompare(b[1]))];
      }
      return (state.view === 'cashflow' && FILTER_FIELDS[name].cashflow) || FILTER_FIELDS[name].options || [];
    }

    function activeFilters(){
      return viewFilters().filter((name) => clean(state.filters[name])).map((name) => {
        const value = clean(state.filters[name]);
        const label = FILTER_FIELDS[name].kind === 'search' ? `“${value}”` : (filterOptions(name).find(([id]) => id === value)?.[1] || value);
        return { name, label:`${FILTER_FIELDS[name].label}: ${label}` };
      });
    }

    function filterButtonHtml(){
      if (!viewFilters().length) return '';
      const count = activeFilters().length;
      return `<button type="button" class="fn-filter-btn${count ? ' has-filters' : ''}" data-fn-filters-toggle aria-expanded="${state.filtersOpen}" aria-controls="fnFilterPanel" aria-label="${((v2) => globalThis.PlatformLanguage?.htmlText("financials","m_59335f52f97281",`Filters${v2}`,{v2}) ?? `Filters${v2}`)(count ? ` (${count} on)` : '')}" data-fm-tooltip="Filters"><i class="fas fa-filter" aria-hidden="true"></i>${count ? `<b>${count}</b>` : ''}</button>`;
    }

    function filterPanelHtml(){
      if (!viewFilters().length) return '';
      return `<form class="fn-filter-panel" id="fnFilterPanel" data-fn-filter-panel ${state.filtersOpen ? '' : 'hidden'}>${viewFilters().map((name) => {
        const field = FILTER_FIELDS[name];
        if (field.kind === 'search') return `<label>${esc(field.label)}<input type="search" name="${name}" value="${esc(state.filters[name])}" placeholder="${esc(state.view === 'receipts' ? 'Receipt, project or address' : 'Project, customer or address')}" autocomplete="off"></label>`;
        return `<label>${esc(field.label)}<select name="${name}">${filterOptions(name).map(([value, label]) => `<option value="${esc(value)}" ${clean(state.filters[name]) === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
      }).join('')}<div class="fn-filter-panel-foot"><button type="button" class="fn-filter-clear" data-fn-filters-clear>${(globalThis.PlatformLanguage?.htmlText("financials","m_3d416befe4dad6","Clear filters") ?? "Clear filters")}</button><button type="submit" class="fn-btn primary">${(globalThis.PlatformLanguage?.htmlText("financials","m_8cb6b086a0e69c","Done") ?? "Done")}</button></div></form>`;
    }

    function activeFiltersHtml(){
      const active = activeFilters();
      if (!active.length) return '';
      return `<div class="fn-active-filters" role="status"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_d8cca9660fd93a","Filtered by") ?? "Filtered by")}</span>${active.map((item) => `<button type="button" class="fn-filter-chip" data-fn-filter-remove="${esc(item.name)}" aria-label="${((v1) => globalThis.PlatformLanguage?.text("financials","m_ade5cd0266b010",`Remove ${v1}`,{v1}) ?? `Remove ${v1}`)(esc(item.label))}">${esc(item.label)}<i class="fas fa-xmark" aria-hidden="true"></i></button>`).join('')}<button type="button" class="fn-filter-clear" data-fn-filters-clear>${(globalThis.PlatformLanguage?.htmlText("financials","m_df4c9025f9cc03","Clear all") ?? "Clear all")}</button></div>`;
    }

    // GP-134: on a phone the portal's top bar already names the app, so the header is only the shared tab strip
    // (Settings at its end, as in Communications), and one row under it holds the period and the filters.
    function phoneHeaderHtml(){
      const standalone = context.params?.standalone;
      const dated = DATED_VIEWS.includes(state.view);
      const settingsTab = { id:'settings', title:(globalThis.PlatformLanguage?.text("financials","m_7d461dc7d355cc","Settings") ?? "Settings"), icon:'fa-gear', attribute:'data-fn-settings' };
      const strip = standalone ? '' : window.AppChrome.tabs('financials', state.view, 'data-fn-view', context, { strip:true, extra:[settingsTab] });
      const selectedRange = range();
      const current = selectedRange.key === rangeFor(state.grain, new Date()).key;
      const period = dated ? `<div class="fn-pperiod" role="group" aria-label="${esc(rangeTitle(state.grain, selectedRange))}">
          <button type="button" data-fn-action="previous" aria-label="${((v1) => globalThis.PlatformLanguage?.text("financials","m_b127f44d8459cd",`Previous ${v1}`,{v1}) ?? `Previous ${v1}`)(esc(state.grain))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
          <span class="fn-pperiod-label">${esc(rangeTitleShort(state.grain, selectedRange))}</span>
          ${current ? '' : `<button type="button" class="fn-ptoday" data-fn-action="today">${(globalThis.PlatformLanguage?.htmlText("financials","m_23929ba4ba84dd","Today") ?? "Today")}</button>`}
          <button type="button" data-fn-action="next" aria-label="${((v4) => globalThis.PlatformLanguage?.text("financials","m_f0b380d8f08c31",`Next ${v4}`,{v4}) ?? `Next ${v4}`)(esc(state.grain))}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
        </div><select class="fn-pgrain" data-fn-grain-select aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_179cb3b2ebc4a4","Financial period") ?? "Financial period")}">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([grain, label]) => `<option value="${grain}" ${state.grain === grain ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>` : '';
      // Receipts have no period: their row is the search, which opens the filters.
      const search = !dated && viewFilters().includes('q') ? `<button type="button" class="fn-psearch" data-fn-filters-toggle aria-expanded="${state.filtersOpen}" aria-controls="fnFilterPanel"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><span>${esc(clean(state.filters.q) || 'Search and filter receipts')}</span>${activeFilters().length ? `<b>${activeFilters().length}</b>` : ''}</button>` : '';
      const settings = standalone ? `<button type="button" class="fn-btn fn-icon-btn" data-fn-settings aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_44392902abcd78","Financials settings") ?? "Financials settings")}"><i class="fas fa-gear"></i></button>` : '';
      const bar = period || search || settings ? `<div class="fn-pbar">${period}${search || filterButtonHtml()}${settings}${filterPanelHtml()}</div>` : '';
      return `${window.AppChrome.header({ title:standalone ? viewTitle(state.view) : 'Financials', icon:'fa-chart-line', strip })}${bar}<div class="fn-content${contentClass()}">${activeFiltersHtml()}`;
    }

    // The Invoices app brings its own padding and scrolling (GP-532).
    function contentClass(){ return state.view === 'cashflow' ? ' fn-content-cash' : state.view === 'invoices' ? ' fn-content-app' : ''; }

    function headerHtml(){
      if (isPhone()) return phoneHeaderHtml();
      const standalone = context.params?.standalone;
      const settings = `<button type="button" class="fn-settings-btn" data-fn-settings aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_44392902abcd78","Financials settings") ?? "Financials settings")}" data-fm-tooltip="Financials settings"><i class="fas fa-gear"></i></button>`;
      return `${window.AppChrome.header({ title:standalone ? viewTitle(state.view) : 'Financials', icon:'fa-chart-line',
        tabs:`${dateControlsHtml()}${standalone ? '' : window.AppChrome.tabs('financials', state.view, 'data-fn-view', context)}`,
        actions:`${filterButtonHtml()}${settings}` }).replace('</header>', `${filterPanelHtml()}</header>`)}<div class="fn-content${contentClass()}">${activeFiltersHtml()}`;
    }

    // A project is its customer (or a name someone gave it) and its address; a stand-in title ("New Project") and
    // the record id are not names (GP-113).
    function projectNames(project = {}){
      const address = clean(project.address);
      const title = clean(project.title || project.project_title || project.project_name);
      const placeholder = !title || /^(?:new|untitled) project$/i.test(title) || title === address || title === clean(project.id);
      const name = clean(project.customer_name) || (placeholder ? '' : title);
      if (name) return { primary:name, secondary:address && address !== name ? address : '' };
      return { primary:address || title || 'Untitled project', secondary:'' };
    }

    function profitabilityHtml(){
      const selectedRange = range();
      const totals = object(state.data?.totals);
      const activeRows = array(state.data?.projects);
      const displayCycles = buckets(state.grain, state.anchor);
      const cycles = array(state.data?.cycles).map((item, index) => ({
        ...displayCycles[index], revenue:number(item.revenue_cents), expenses:number(item.expenses_cents), profit:number(item.profit_cents)
      }));
      const projectedProfit = number(totals.projected_profit_cents);
      const profitToDate = number(totals.profit_to_date_cents);
      const owed = number(totals.owed_by_period_end_cents);
      const revenueInRange = number(totals.revenue_in_period_cents);
      const activeCount = number(totals.matching_project_count);
      const maxProfit = Math.max(1, ...cycles.map((item) => Math.abs(item.profit)));
      const listed = clean(state.filters.status) === 'closed' ? 'closed' : clean(state.filters.status) === 'all' ? 'listed' : 'active';
      return `<section class="fn-metrics">
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_7373a19a37d7ad","Projected profit") ?? "Projected profit"), icon:'fa-chart-line', value:money(projectedProfit), short:'Projected profit', phone:moneyShort(projectedProfit), tone:projectedProfit >= 0 ? 'fn-positive' : 'fn-negative', tooltip:((v0,v1,v2) => globalThis.PlatformLanguage?.text("financials","m_19514d1427e2d1",`Projected profit of the ${v0} ${v1} project${v2} below.`,{v0,v1,v2}) ?? `Projected profit of the ${v0} ${v1} project${v2} below.`)(activeCount,listed,activeCount === 1 ? '' : 's') })}
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_e3debf987e2cb2","Profit to date") ?? "Profit to date"), icon:'fa-coins', value:money(profitToDate), short:'Profit to date', phone:moneyShort(profitToDate), tone:profitToDate >= 0 ? 'fn-positive' : 'fn-negative', tooltip:(globalThis.PlatformLanguage?.text("financials","m_100b00e7564c53","Collected revenue less paid project costs.") ?? "Collected revenue less paid project costs.") })}
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_869c47c0d9734d","Owed by period end") ?? "Owed by period end"), icon:'fa-file-invoice-dollar', value:money(owed), short:'Owed', phone:moneyShort(owed), tooltip:((v0) => globalThis.PlatformLanguage?.text("financials","m_a76adc42d252d3",`Scheduled customer payments due by ${v0} and not yet paid.`,{v0}) ?? `Scheduled customer payments due by ${v0} and not yet paid.`)(dateLabel(selectedRange.endInclusive)) })}
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_d2ea865cd31942","Revenue in period") ?? "Revenue in period"), icon:'fa-arrow-trend-up', value:money(revenueInRange), short:'Revenue', phone:moneyShort(revenueInRange), tooltip:((v0) => globalThis.PlatformLanguage?.text("financials","m_375850ef0c7ee1",`Customer money that cleared in this ${v0}.`,{v0}) ?? `Customer money that cleared in this ${v0}.`)(state.grain) })}
        </section>
        <section class="fn-card"><div class="fn-card-head"><div><h2>${esc(listed === 'active' ? 'Active project profitability' : 'Project profitability')}${tipHtml(`Projected totals beside each project's position at the end of the selected ${state.grain}. Use Filters to choose which projects are counted.`)}</h2></div><span class="fn-count">${esc(`${activeCount} ${listed}`)}</span></div>
          ${activeRows.length && isPhone() ? `${projectListHtml(activeRows)}${state.data?.hasMore ? `<div class="fn-page-actions"><button class="fn-btn" data-fn-action="load-more" ${state.loading ? 'disabled' : ''}><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_261de3b5b52111"," Load more projects") ?? " Load more projects")}</button></div>` : ''}` : activeRows.length ? `<div class="fn-table-wrap"><table class="fn-table"><thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_aaebd7ccba0b30","Project") ?? "Project")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_fc05a804bd034c","Schedule") ?? "Schedule")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_1352cafa75b8da","Status") ?? "Status")}</th><th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_73dcec25fe9540","Projected revenue") ?? "Projected revenue")}</th><th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_7373a19a37d7ad","Projected profit") ?? "Projected profit")}</th><th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_ef60edbf5a1f9d","Profit by period end") ?? "Profit by period end")}</th><th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_20bdfc21d23edc","Customer owed") ?? "Customer owed")}</th><th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_190ca7354b9101","Margin") ?? "Margin")}</th><th><span class="fn-sr">${(globalThis.PlatformLanguage?.htmlText("financials","m_c25cc66b28cc9d","Open") ?? "Open")}</span></th></tr></thead><tbody>${activeRows.map((row) => {
            const projectedRevenue = number(row.projected_revenue_cents);
            const projectedProfitRow = number(row.projected_profit_cents);
            const margin = projectedRevenue ? projectedProfitRow / projectedRevenue * 100 : 0;
            const profitAtEnd = number(row.profit_by_period_end_cents);
            const names = projectNames(row.project);
            const scheduled = row.window?.scheduled ?? !!row.window?.start;
            return `<tr data-project-id="${esc(row.project.id)}" tabindex="0"><td><div class="fn-project"><span class="fn-project-mark"><i class="fas fa-house-chimney"></i></span><span><strong>${esc(names.primary)}</strong>${names.secondary ? `<small>${esc(names.secondary)}</small>` : ''}</span></div></td><td><div class="fn-schedule"><strong>${scheduled && row.window.start ? esc(dateLabel(row.window.start)) : 'Not scheduled'}</strong><span>${scheduled && row.window.end ? `Expected completion ${esc(dateLabel(row.window.end))}` : 'Completion date needed'}</span></div></td><td><span class="fn-status ${scheduled ? '' : 'unscheduled'}"><i class="fas ${scheduled ? 'fa-calendar-check' : 'fa-calendar-xmark'}"></i>${scheduled ? 'Scheduled' : 'Unscheduled'}</span></td><td class="fn-right">${money(projectedRevenue)}</td><td class="fn-right ${projectedProfitRow >= 0 ? 'fn-positive' : 'fn-negative'}"><strong>${money(projectedProfitRow)}</strong></td><td class="fn-right ${profitAtEnd >= 0 ? 'fn-positive' : 'fn-negative'}">${money(profitAtEnd)}</td><td class="fn-right">${money(row.customer_owed_cents)}</td><td class="fn-right"><div class="fn-margin"><span>${percent(margin)}</span><span class="fn-margin-bar"><span style="width:${Math.max(0, Math.min(100, margin))}%"></span></span></div></td><td class="fn-actions"><button type="button" class="fn-btn fn-open-project" data-fn-open-project="${esc(row.project.id)}" aria-label="Open ${esc(names.primary)}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>Open project</button></td></tr>`;
          }).join('')}</tbody></table></div>${state.data?.hasMore ? `<div class="fn-page-actions"><button class="fn-btn" data-fn-action="load-more" ${state.loading ? 'disabled' : ''}><i class="fas fa-plus"></i> Load more projects</button></div>` : ''}` : `<div class="fn-empty"><i class="fas fa-folder-open"></i><strong>${activeFilters().length ? 'No projects match these filters' : 'No active financial projects yet'}</strong><span>${activeFilters().length ? 'Change or clear the filters to see more.' : 'Signed project revenue and costs will appear here.'}</span></div>`}
        </section>
        <section class="fn-card"><div class="fn-card-head"><div><h2>${((v8) => globalThis.PlatformLanguage?.htmlText("financials","m_8bf1727c2d9fd8",`Revenue and profitability by cycle${v8}`,{v8}) ?? `Revenue and profitability by cycle${v8}`)(tipHtml(`Previous ${state.grain} cycles, from cleared customer payments and actual outgoing payments.`))}</h2></div></div>${isPhone() ? cycleListHtml(cycles, maxProfit) : `<div class="fn-history-grid">${cycles.map((cycle) => `<article class="fn-cycle ${cycle.current ? 'current' : ''}"><span class="fn-cycle-label">${esc(cycle.label)}${cycle.current ? ' · Current' : ''}</span><strong class="fn-cycle-profit ${cycle.profit >= 0 ? 'fn-positive' : 'fn-negative'}">${money(cycle.profit, true)}</strong><div class="fn-cycle-row"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_86ad4a76e7e7ca","Revenue") ?? "Revenue")}</span><b>${money(cycle.revenue, true)}</b></div><div class="fn-cycle-row"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_f958c97b3b0835","Expenses") ?? "Expenses")}</span><b>${money(cycle.expenses, true)}</b></div><div class="fn-cycle-bar"><span style="width:${Math.round(Math.abs(cycle.profit) / maxProfit * 100)}%;background:${cycle.profit >= 0 ? '#12b76a' : '#f04438'}"></span></div></article>`).join('')}</div>`}</section>`;
    }

    // GP-134: a phone lists each project as a card: who and where, its schedule, its projected profit and margin, then
    // revenue, profit by the period's end and what the customer owes. The whole card opens the project.
    function projectListHtml(rows){
      return `<div class="fn-plist">${rows.map((row) => {
        const projectedRevenue = number(row.projected_revenue_cents);
        const projectedProfitRow = number(row.projected_profit_cents);
        const margin = projectedRevenue ? projectedProfitRow / projectedRevenue * 100 : 0;
        const profitAtEnd = number(row.profit_by_period_end_cents);
        const names = projectNames(row.project);
        const scheduled = row.window?.scheduled ?? !!row.window?.start;
        const schedule = scheduled && row.window.start ? `${dateLabel(row.window.start, { year:false })}${row.window.end ? ` – ${dateLabel(row.window.end, { year:false })}` : ''}` : 'Not scheduled';
        return `<article class="fn-prow" data-project-id="${esc(row.project.id)}" tabindex="0" role="button" aria-label="${((v1) => globalThis.PlatformLanguage?.text("financials","m_ab0d5cb8a59853",`Open ${v1}`,{v1}) ?? `Open ${v1}`)(esc(names.primary))}">
          <div class="fn-prow-top"><span class="fn-prow-name"><strong>${esc(names.primary)}</strong>${names.secondary ? `<small>${esc(names.secondary)}</small>` : ''}<span class="fn-prow-when ${scheduled ? '' : 'unscheduled'}"><i class="fas ${scheduled ? 'fa-calendar-check' : 'fa-calendar-xmark'}" aria-hidden="true"></i>${esc(schedule)}</span></span>
          <span class="fn-prow-figure"><strong class="${projectedProfitRow >= 0 ? 'fn-positive' : 'fn-negative'}">${esc(moneyShort(projectedProfitRow))}</strong><small>${((v9) => globalThis.PlatformLanguage?.text("financials","m_82faa7a1f4eb2f",`${v9} margin`,{v9}) ?? `${v9} margin`)(esc(percent(margin)))}</small></span></div>
          <dl class="fn-prow-facts"><div><dt>${(globalThis.PlatformLanguage?.htmlText("financials","m_86ad4a76e7e7ca","Revenue") ?? "Revenue")}</dt><dd>${esc(moneyShort(projectedRevenue))}</dd></div><div><dt>${((v11) => globalThis.PlatformLanguage?.text("financials","m_7d8cb31d454ee1",`By ${v11} end`,{v11}) ?? `By ${v11} end`)(esc(state.grain))}</dt><dd class="${profitAtEnd >= 0 ? 'fn-positive' : 'fn-negative'}">${esc(moneyShort(profitAtEnd))}</dd></div><div><dt>${(globalThis.PlatformLanguage?.htmlText("financials","m_5f59818bf1cb7d","Owed") ?? "Owed")}</dt><dd>${esc(moneyShort(row.customer_owed_cents))}</dd></div></dl>
        </article>`;
      }).join('')}</div>`;
    }

    // GP-134: the cycles as one row each on a phone: the cycle, a bar for its profit, the profit, and revenue and
    // expenses under it.
    function cycleListHtml(cycles, maxProfit){
      return `<div class="fn-pcycles">${cycles.map((cycle) => `<div class="fn-pcycle${cycle.current ? ' current' : ''}"><span class="fn-pcycle-label">${esc(cycle.label)}${cycle.current ? '<small>Current</small>' : ''}</span><span class="fn-pcycle-bar"><span style="width:${Math.round(Math.abs(cycle.profit) / maxProfit * 100)}%;background:${cycle.profit >= 0 ? '#12b76a' : '#f04438'}"></span></span><strong class="${cycle.profit >= 0 ? 'fn-positive' : 'fn-negative'}">${esc(moneyShort(cycle.profit))}</strong><small class="fn-pcycle-sub">${((v7,v8) => globalThis.PlatformLanguage?.text("financials","m_cc1ac92bdd5465",`Revenue ${v7} · Expenses ${v8}`,{v7,v8}) ?? `Revenue ${v7} · Expenses ${v8}`)(esc(moneyShort(cycle.revenue)),esc(moneyShort(cycle.expenses)))}</small></div>`).join('')}</div>`;
    }

    function reconcileRowHtml(payment, cleared){
      const id = clean(payment.id);
      const projectId = clean(payment.project_id);
      const inbound = clean(payment.direction || 'inbound') !== 'outbound';
      const at = payment.settled_at || payment.received_at || payment.created_at;
      const method = clean(payment.method?.label || payment.method?.type || payment.kind).replace(/_/g, ' ');
      return `<tr>
        <td>${esc(paymentDateLabel(at))}</td>
        <td>${projectId ? `<button type="button" class="fn-link" data-fn-open-project="${esc(projectId)}">${esc(clean(payment.project_title) || 'Open project')}</button>` : `<span class="fn-muted">${(globalThis.PlatformLanguage?.htmlText("financials","m_500872d3c049f6","Company") ?? "Company")}</span>`}</td>
        <td class="fn-method">${esc(method || (inbound ? 'payment' : 'payment out'))}</td>
        <td class="fn-right ${inbound ? 'fn-positive' : 'fn-negative'}">${inbound ? '+' : '−'}${money(Math.abs(number(payment.amount_cents)))}</td>
        <td>${cleared ? esc(paymentDateLabel(payment.cleared_at)) : `<span class="fn-muted">${(globalThis.PlatformLanguage?.htmlText("financials","m_df2a233dc044ae","Awaiting bank") ?? "Awaiting bank")}</span>`}</td>
        <td class="fn-right">${cleared
          ? `<button type="button" class="fn-btn" data-fn-unclear-payment="${esc(id)}" ${state.loading ? 'disabled' : ''}><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_121bd1ce330c8e"," Unclear") ?? " Unclear")}</button>`
          : `<button type="button" class="fn-btn primary" data-fn-clear-payment="${esc(id)}" ${state.loading ? 'disabled' : ''}><i class="fas fa-check-double"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_040ce86d2436e1"," Mark cleared") ?? " Mark cleared")}</button>`}</td>
      </tr>`;
    }

    // GP-134: on a phone each payment is a card: which way it went, its project, method and date, the amount, and
    // whether the bank has it with the button that changes that.
    function reconcileListHtml(payments, cleared){
      return `<div class="fn-plist">${payments.map((payment) => {
        const id = clean(payment.id);
        const projectId = clean(payment.project_id);
        const inbound = clean(payment.direction || 'inbound') !== 'outbound';
        const at = payment.settled_at || payment.received_at || payment.created_at;
        const method = clean(payment.method?.label || payment.method?.type || payment.kind).replace(/_/g, ' ') || (inbound ? 'payment' : 'payment out');
        return `<article class="fn-prow fn-ppay">
          <span class="fn-tx-icon ${inbound ? 'in' : 'out'}"><i class="fas ${inbound ? 'fa-arrow-down' : 'fa-arrow-up'}" aria-hidden="true"></i></span>
          <span class="fn-prow-name">${projectId ? `<button type="button" class="fn-link" data-fn-open-project="${esc(projectId)}">${esc(clean(payment.project_title) || 'Open project')}</button>` : `<strong>${(globalThis.PlatformLanguage?.htmlText("financials","m_500872d3c049f6","Company") ?? "Company")}</strong>`}<small>${esc(method)} · ${esc(paymentDateLabel(at))}</small></span>
          <strong class="fn-ppay-amount ${inbound ? 'fn-positive' : 'fn-negative'}">${inbound ? '+' : '−'}${esc(moneyFine(Math.abs(number(payment.amount_cents))))}</strong>
          <span class="fn-ppay-state">${cleared ? `Cleared ${esc(paymentDateLabel(payment.cleared_at))}` : (globalThis.PlatformLanguage?.htmlText("financials","m_df2a233dc044ae","Awaiting bank") ?? "Awaiting bank")}</span>
          ${cleared
            ? `<button type="button" class="fn-btn" data-fn-unclear-payment="${esc(id)}" ${state.loading ? 'disabled' : ''}><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_121bd1ce330c8e"," Unclear") ?? " Unclear")}</button>`
            : `<button type="button" class="fn-btn primary" data-fn-clear-payment="${esc(id)}" ${state.loading ? 'disabled' : ''}><i class="fas fa-check-double"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_040ce86d2436e1"," Mark cleared") ?? " Mark cleared")}</button>`}
        </article>`;
      }).join('')}</div>`;
    }

    // GP-113: Payouts is one tab for "has the money arrived": the processor's payouts (when the organization takes
    // card and bank payments here) and the payments recorded by hand that still need confirming at the bank.
    function payoutsHtml(){
      const totals = object(state.data?.totals);
      const uncleared = array(state.data?.uncleared);
      const cleared = array(state.data?.cleared).slice().reverse();
      const unclearedNet = number(totals.uncleared_inbound_cents) - number(totals.uncleared_outbound_cents);
      const head = ['Date', 'Project', 'Payment'].map((label) => `<th>${esc(label)}</th>`).join('') + `<th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_2b8c3448fa87a1","Amount") ?? "Amount")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_376b722115b602","Cleared") ?? "Cleared")}</th><th></th>`;
      return `${merchantProcessingEnabled() ? widgetHtml() : ''}
        <section class="fn-card"><div class="fn-card-head"><div><h2>${((v1) => globalThis.PlatformLanguage?.htmlText("financials","m_1653d78ad46232",`Payments to confirm${v1}`,{v1}) ?? `Payments to confirm${v1}`)(tipHtml('Settled payments, refunds and disbursements not yet confirmed against your bank statement. Confirming one moves the cash-flow forecast from estimated to actual.'))}</h2></div><span class="fn-count" data-fm-tooltip="${esc(`${money(totals.uncleared_inbound_cents)} in · ${money(totals.uncleared_outbound_cents)} out`)}">${esc(`${uncleared.length} · ${unclearedNet >= 0 ? '+' : '−'}${money(Math.abs(unclearedNet))}`)}</span></div>
          ${uncleared.length && isPhone() ? reconcileListHtml(uncleared, false) : uncleared.length ? `<div class="fn-table-wrap"><table class="fn-table"><thead><tr>${head}</tr></thead><tbody>${uncleared.map((payment) => reconcileRowHtml(payment, false)).join('')}</tbody></table></div>` : `<div class="fn-empty compact"><i class="fas fa-check-double"></i><strong>${(globalThis.PlatformLanguage?.htmlText("financials","m_633cc3f5a3890b","Everything is confirmed") ?? "Everything is confirmed")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_23a9bb4c7a84b2","New settled payments appear here until they are confirmed at the bank.") ?? "New settled payments appear here until they are confirmed at the bank.")}</span></div>`}
        </section>
        <section class="fn-card"><div class="fn-card-head"><div><h2>${((v5) => globalThis.PlatformLanguage?.htmlText("financials","m_525a8def75c84b",`Recently confirmed${v5}`,{v5}) ?? `Recently confirmed${v5}`)(tipHtml(`${number(totals.cleared_count)} confirmed · ${money(totals.cleared_inbound_cents)} in · ${money(totals.cleared_outbound_cents)} out`))}</h2></div></div>
          ${cleared.length && isPhone() ? reconcileListHtml(cleared.slice(0, 25), true) : cleared.length ? `<div class="fn-table-wrap"><table class="fn-table"><thead><tr>${head}</tr></thead><tbody>${cleared.slice(0, 25).map((payment) => reconcileRowHtml(payment, true)).join('')}</tbody></table></div>` : `<div class="fn-empty compact"><i class="fas fa-building-columns"></i><strong>${(globalThis.PlatformLanguage?.htmlText("financials","m_e58c7c953130ec","Nothing confirmed yet") ?? "Nothing confirmed yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_ec9558a07eed01","Payments you confirm collect here.") ?? "Payments you confirm collect here.")}</span></div>`}
        </section>`;
    }

    // GP-113: every receipt in the organization, the project it is for and whether it still needs review; a receipt
    // opens in its project's Finances, beside the same review form.
    function receiptReviewed(receipt){ return clean(receipt.status).toLowerCase() === 'applied'; }
    function receiptAmount(receipt){ return number(receipt.total_cents ?? receipt.effective?.total_cents ?? receipt.extraction?.total_cents); }
    function receiptDate(receipt){ return clean(receipt.purchase_date || receipt.effective?.purchase_date) || clean(receipt.uploaded_at || receipt.created_at); }

    function filteredReceipts(){
      const query = clean(state.filters.q).toLowerCase();
      const review = clean(state.filters.review);
      const uploader = clean(state.filters.uploader);
      return array(state.data?.receipts).filter((receipt) => {
        const projectId = clean(receipt.project_id);
        if (review === 'needs_review' && receiptReviewed(receipt)) return false;
        if (review === 'reviewed' && !receiptReviewed(receipt)) return false;
        if (review === 'unassigned' && projectId) return false;
        if (uploader && clean(receipt.uploaded_by?.user_id) !== uploader) return false;
        if (!query) return true;
        const project = object(state.data?.projectsById?.[projectId]);
        const text = [receipt.title, receipt.extraction?.vendor_name, receipt.file?.file_name, receipt.uploaded_by?.name, project.title, project.address, project.customer_name].map(clean).join(' ').toLowerCase();
        return query.split(/\s+/).every((word) => text.includes(word));
      });
    }

    function receiptsHtml(){
      const all = array(state.data?.receipts);
      const rows = filteredReceipts();
      const needs = all.filter((receipt) => !receiptReviewed(receipt));
      const unassigned = all.filter((receipt) => !clean(receipt.project_id));
      const total = (list) => list.reduce((sum, receipt) => sum + receiptAmount(receipt), 0);
      return `<section class="fn-metrics">
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_00c9ae159a1656","Needs review") ?? "Needs review"), icon:'fa-hourglass-half', value:`${needs.length} · ${money(total(needs))}`, short:'To review', phone:String(needs.length), phoneNote:moneyShort(total(needs)), tone:needs.length ? 'fn-negative' : '', tooltip:(globalThis.PlatformLanguage?.text("financials","m_e18e49d2d7c3b1","Receipts not yet filed under an expense. Select to list only these.") ?? "Receipts not yet filed under an expense. Select to list only these."), filter:'needs_review' })}
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_6c3eb25c88a89f","Reviewed") ?? "Reviewed"), icon:'fa-check-double', value:`${all.length - needs.length} · ${money(total(all) - total(needs))}`, short:'Reviewed', phone:String(all.length - needs.length), phoneNote:moneyShort(total(all) - total(needs)), tone:'fn-positive', tooltip:(globalThis.PlatformLanguage?.text("financials","m_574d060a651108","Receipts already filed under a project expense. Select to list only these.") ?? "Receipts already filed under a project expense. Select to list only these."), filter:'reviewed' })}
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_4e38a5f25060ba","No project") ?? "No project"), icon:'fa-folder-open', value:String(unassigned.length), short:'No project', phoneNote:moneyShort(total(unassigned)), tooltip:(globalThis.PlatformLanguage?.text("financials","m_ffb8bbcff5dbaa","Receipts uploaded without a project. Select to list only these.") ?? "Receipts uploaded without a project. Select to list only these."), filter:'unassigned' })}
          ${metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_2b4a23c409d1fa","All receipts") ?? "All receipts"), icon:'fa-receipt', value:`${all.length} · ${money(total(all))}`, short:'All', phone:String(all.length), phoneNote:moneyShort(total(all)), tooltip:(globalThis.PlatformLanguage?.text("financials","m_1848bec687539e","Every receipt your organization has uploaded. Select to list them all.") ?? "Every receipt your organization has uploaded. Select to list them all."), filter:'' })}
        </section>
        <section class="fn-card"><div class="fn-card-head"><div><h2>${((v4) => globalThis.PlatformLanguage?.htmlText("financials","m_9920ef9e94207d",`Receipts${v4}`,{v4}) ?? `Receipts${v4}`)(tipHtml('Every uploaded receipt, newest first. Review one here or in its project’s Finances: both open the same review form.'))}</h2></div><div class="fn-card-tools"><span class="fn-count">${esc(rows.length === all.length ? `${all.length}` : `${rows.length} of ${all.length}`)}</span>${receiptUploadButtonHtml()}</div></div>
          ${receiptUploadStatusHtml()}${receiptSelectionHtml(rows)}
          ${rows.length && isPhone() ? receiptListHtml(rows) : rows.length ? `<div class="fn-table-wrap"><table class="fn-table"><thead><tr>${canAssignReceipts() ? `<th class="fn-check">${selectAllHtml(rows)}</th>` : ''}<th>${(globalThis.PlatformLanguage?.htmlText("financials","m_2a0b11100c22a4","Date") ?? "Date")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_ab3df34a8730df","Receipt") ?? "Receipt")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_aaebd7ccba0b30","Project") ?? "Project")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_5dbb1b599b0286","Uploaded by") ?? "Uploaded by")}</th><th class="fn-right">${(globalThis.PlatformLanguage?.htmlText("financials","m_2b8c3448fa87a1","Amount") ?? "Amount")}</th><th>${(globalThis.PlatformLanguage?.htmlText("financials","m_1352cafa75b8da","Status") ?? "Status")}</th><th></th></tr></thead><tbody>${rows.map((receipt) => {
            const projectId = clean(receipt.project_id);
            const project = object(state.data?.projectsById?.[projectId]);
            const names = projectId ? projectNames({ id:projectId, ...project }) : null;
            const reviewed = receiptReviewed(receipt);
            const image = /^image\//.test(clean(receipt.file?.content_type)) && window.PaymentsAPI?.receipts?.fileUrl ? window.PaymentsAPI.receipts.fileUrl(state.orgId, receipt.id, { inline:true }) : '';
            const title = clean(receipt.title || receipt.extraction?.vendor_name || receipt.file?.file_name) || 'Receipt';
            const fileName = clean(receipt.file?.file_name);
            return `<tr data-fn-receipt="${esc(receipt.id)}" tabindex="0"${state.selected.has(clean(receipt.id)) ? ' class="is-selected"' : ''}>
              ${canAssignReceipts() ? `<td class="fn-check">${projectId ? '' : selectBoxHtml(receipt, title)}</td>` : ''}
              <td>${esc(dateLabel(receiptDate(receipt)))}</td>
              <td><div class="fn-receipt"><span class="fn-receipt-mark">${image ? `<img src="${esc(image)}" alt="" loading="lazy">` : '<i class="fas fa-receipt"></i>'}</span><span><strong>${esc(title)}</strong>${fileName && fileName !== title ? `<small>${esc(fileName)}</small>` : ''}</span></div></td>
              <td>${names ? `<button type="button" class="fn-link" data-fn-open-project="${esc(projectId)}" data-fm-tooltip="${esc(names.secondary || names.primary)}">${esc(names.primary)}</button>` : assignButtonHtml(receipt)}</td>
              <td>${esc(clean(receipt.uploaded_by?.name) || 'Unknown')}</td>
              <td class="fn-right">${receiptAmount(receipt) ? moneyFine(receiptAmount(receipt)) : '<span class="fn-muted">Not read</span>'}</td>
              <td><span class="fn-badge ${reviewed ? 'good' : 'warn'}">${reviewed ? 'Reviewed' : 'Needs review'}</span></td>
              <td class="fn-actions"><button type="button" class="fn-btn${reviewed ? '' : ' primary'}" data-fn-open-receipt="${esc(receipt.id)}">${reviewed ? '<i class="fas fa-eye" aria-hidden="true"></i>Open' : '<i class="fas fa-pen-to-square" aria-hidden="true"></i>Review'}</button></td>
            </tr>`;
          }).join('')}</tbody></table></div>` : `<div class="fn-empty"><i class="fas fa-receipt"></i><strong>${all.length ? 'No receipts match these filters' : 'No receipts yet'}</strong><span>${all.length ? 'Change or clear the filters to see more.' : canAssignReceipts() ? 'Upload receipts here, from a project or from the phone app.' : 'Receipts uploaded from a project or the phone app appear here.'}</span></div>`}
        </section>`;
    }

    // GP-134: a phone lists each receipt as a card: its picture, what it is, its project and date, who uploaded it,
    // the amount and whether it still needs review. The card opens the review.
    function receiptListHtml(rows){
      return `<div class="fn-plist">${rows.map((receipt) => {
        const projectId = clean(receipt.project_id);
        const project = object(state.data?.projectsById?.[projectId]);
        const names = projectId ? projectNames({ id:projectId, ...project }) : null;
        const reviewed = receiptReviewed(receipt);
        const image = /^image\//.test(clean(receipt.file?.content_type)) && window.PaymentsAPI?.receipts?.fileUrl ? window.PaymentsAPI.receipts.fileUrl(state.orgId, receipt.id, { inline:true }) : '';
        const title = clean(receipt.title || receipt.extraction?.vendor_name || receipt.file?.file_name) || 'Receipt';
        return `<article class="fn-prow fn-preceipt${state.selected.has(clean(receipt.id)) ? ' is-selected' : ''}" data-fn-receipt="${esc(receipt.id)}" tabindex="0" role="button" aria-label="${esc(`${reviewed ? 'Open' : 'Review'} ${title}`)}">
          ${canAssignReceipts() && !projectId ? selectBoxHtml(receipt, title) : ''}
          <span class="fn-receipt-mark">${image ? `<img src="${esc(image)}" alt="" loading="lazy">` : '<i class="fas fa-receipt"></i>'}</span>
          <span class="fn-prow-name"><strong>${esc(title)}</strong><small>${names ? esc(names.primary) : 'No project'} · ${esc(dateLabel(receiptDate(receipt), { year:false }))}</small><small>${esc(clean(receipt.uploaded_by?.name) || 'Unknown')}</small></span>
          <span class="fn-prow-figure"><strong>${receiptAmount(receipt) ? esc(moneyFine(receiptAmount(receipt))) : `<span class="fn-muted">${(globalThis.PlatformLanguage?.htmlText("financials","m_809336f401de50","Not read") ?? "Not read")}</span>`}</strong><span class="fn-badge ${reviewed ? 'good' : 'warn'}">${reviewed ? 'Reviewed' : 'Needs review'}</span>${projectId ? '' : assignButtonHtml(receipt)}</span>
        </article>`;
      }).join('')}</div>`;
    }

    // GP-621: the form drawn in the shared settings window (AppChrome.settingsModal), which brings the title and the X.
    function settingsFormHtml(){
      return `<form class="fn-settings" data-fn-settings-form>
          <h3>${(globalThis.PlatformLanguage?.htmlText("financials","m_805ee16e5f3952","Cash flow") ?? "Cash flow")}</h3>
          <div><label><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_e665b691247939","Opening cash balance") ?? "Opening cash balance")}<small>${(globalThis.PlatformLanguage?.htmlText("financials","m_d11c5674aacecd","Cash on hand when the forecast starts. Leave at 0 to chart net movement only.") ?? "Cash on hand when the forecast starts. Leave at 0 to chart net movement only.")}</small></span><input type="number" step="0.01" name="opening" value="${esc((state.openingBalance / 100).toFixed(2))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_7ccaf7f30436e3","Opening cash balance in dollars") ?? "Opening cash balance in dollars")}"></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_4c70554cc8095c","Customer payment clearing time") ?? "Customer payment clearing time")}<small>${(globalThis.PlatformLanguage?.htmlText("financials","m_d0dedcf1ac295d","How long a customer payment takes to become available to spend.") ?? "How long a customer payment takes to become available to spend.")}</small></span><input type="number" min="0" max="336" step="1" name="clearing" value="${esc(state.clearingHours)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_4e589dfcef5c24","Customer payment clearing time in hours") ?? "Customer payment clearing time in hours")}"></label></div>
          <h3>${(globalThis.PlatformLanguage?.htmlText("financials","m_5842802f6c8cbb","Payments") ?? "Payments")}</h3>
          <div class="fn-settings-link"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_5c9d5275be4e91","Payment methods, payouts account and fees are in Settings › Money.") ?? "Payment methods, payouts account and fees are in Settings › Money.")}</span><button type="button" class="fn-btn" data-fn-open-money-settings><i class="fas fa-wallet" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_c25cc66b28cc9d","Open") ?? "Open")}</button></div>
        <div class="fn-settings-foot"><button type="button" class="fn-btn" data-fn-settings-close>${(globalThis.PlatformLanguage?.htmlText("financials","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="fn-btn primary">${(globalThis.PlatformLanguage?.htmlText("financials","m_5bab3e72de1ebf","Save") ?? "Save")}</button></div>
      </form>`;
    }

    // --- Receipts: upload, and assign to a project one at a time or in a batch (GP-532) ---------
    // Receipts uploaded here have no project; a receipt without one is assigned to a project from its row, or chosen
    // with others and assigned together. A receipt already on a project is not moved (the server refuses it).
    const hasPerm = (permission) => window.Portal?.util?.hasPerm?.(permission) === true;
    function canAssignReceipts(){ return hasPerm('manage_projects') && !!window.PaymentsAPI?.receipts?.assign; }
    function unassignedIds(rows){ return rows.filter((receipt) => !clean(receipt.project_id)).map((receipt) => clean(receipt.id)); }
    function receiptUploadButtonHtml(){
      if (!canAssignReceipts() || !window.PaymentsAPI?.receipts?.uploadBatchFor) return '';
      const busy = state.upload?.running;
      return `<button type="button" class="fn-btn primary" data-fn-receipt-upload ${busy ? 'disabled' : ''}><i class="fas ${busy ? 'fa-circle-notch fn-spin' : 'fa-upload'}" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_ee019548f0f938","Upload receipts") ?? "Upload receipts")}</span></button><input type="file" data-fn-receipt-file multiple accept="image/*,application/pdf,.heic,.heif" hidden>`;
    }
    function receiptUploadStatusHtml(){
      const upload = state.upload;
      if (!upload) return '';
      const items = array(upload.items);
      const done = items.filter((item) => item.status === 'ready').length;
      const failed = items.filter((item) => item.status === 'error');
      const text = upload.running
        ? `Uploading ${done + failed.length} of ${items.length} receipt${items.length === 1 ? '' : 's'}…`
        : `${done} receipt${done === 1 ? '' : 's'} uploaded${done ? ': choose a project for them below.' : '.'}${failed.length ? ` ${failed.length} could not be uploaded: ${failed.map((item) => `${clean(item.file_name)} (${clean(item.error)})`).join(', ')}` : ''}`;
      return `<div class="fn-receipt-note${failed.length && !upload.running ? ' warn' : ''}" role="status"><i class="fas ${upload.running ? 'fa-circle-notch fn-spin' : failed.length ? 'fa-triangle-exclamation' : 'fa-circle-check'}" aria-hidden="true"></i><span>${esc(text)}</span>${upload.running ? '' : `<button type="button" class="fn-icon-btn" data-fn-upload-dismiss aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_54fe29d1908de6","Dismiss") ?? "Dismiss")}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}</div>`;
    }
    function selectedIds(){ return [...state.selected].filter((id) => array(state.data?.receipts).some((receipt) => clean(receipt.id) === id && !clean(receipt.project_id))); }
    function receiptSelectionHtml(){
      const ids = selectedIds();
      if (!canAssignReceipts() || !ids.length) return '';
      return `<div class="fn-select-bar" role="region" aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_f444c8edd9fa75","Chosen receipts") ?? "Chosen receipts")}"><strong>${((v0) => globalThis.PlatformLanguage?.text("financials","m_4b740d0b3ec319",`${v0} selected`,{v0}) ?? `${v0} selected`)(ids.length)}</strong><button type="button" class="fn-btn primary" data-fn-assign-selected><i class="fas fa-folder-plus" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_6dfe792c176d9e","Assign to project") ?? "Assign to project")}</span></button><button type="button" class="fn-btn" data-fn-select-clear>${(globalThis.PlatformLanguage?.htmlText("financials","m_506191e24dd383","Clear") ?? "Clear")}</button></div>`;
    }
    function selectAllHtml(rows){
      const ids = unassignedIds(rows);
      if (!ids.length) return '';
      const chosen = ids.filter((id) => state.selected.has(id)).length;
      return `<input type="checkbox" data-fn-select-all ${chosen === ids.length ? 'checked' : ''} aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_b8b530fe1a02a9","Choose every receipt without a project") ?? "Choose every receipt without a project")}">`;
    }
    function selectBoxHtml(receipt, title){
      const id = clean(receipt.id);
      return `<label class="fn-pick"><input type="checkbox" data-fn-select="${esc(id)}" ${state.selected.has(id) ? 'checked' : ''} aria-label="${esc(`Choose ${title}`)}"></label>`;
    }
    function assignButtonHtml(receipt){
      if (!canAssignReceipts()) return `<span class="fn-muted">${(globalThis.PlatformLanguage?.htmlText("financials","m_4e38a5f25060ba","No project") ?? "No project")}</span>`;
      return `<button type="button" class="fn-btn fn-assign" data-fn-assign="${esc(receipt.id)}"><i class="fas fa-folder-plus" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_faaa2d506d3306","Assign") ?? "Assign")}</span></button>`;
    }

    async function uploadReceipts(filesValue){
      const files = Array.from(filesValue || []).filter(Boolean);
      if (!files.length || state.upload?.running || !window.PaymentsAPI?.receipts?.uploadBatchFor) return;
      const orgId = state.orgId;
      state.upload = { running:true, items:files.map((file, index) => ({ index, file_name:file.name || `Receipt ${index + 1}`, status:'queued' })) };
      render();
      try {
        const result = await window.PaymentsAPI.receipts.uploadBatchFor(orgId, files, {
          concurrency:4,
          idempotency_key:window.crypto?.randomUUID?.() || `financials-receipts-${Date.now()}`,
          metadata:{ source_surface:'financials_receipts' },
          onUpdate:(_item, items) => { if (!state.destroyed && state.upload?.running) { state.upload.items = items; render(); } }
        });
        if (state.destroyed || orgId !== state.orgId) return;
        state.upload = { running:false, items:array(result?.items) };
        // What was just uploaded is chosen, ready for Assign to project.
        array(result?.receipts).forEach((receipt) => { if (clean(receipt?.id) && !clean(receipt.project_id)) state.selected.add(clean(receipt.id)); });
      } catch (error) {
        if (state.destroyed) return;
        state.upload = { running:false, items:state.upload.items.map((item) => item.status === 'ready' ? item : { ...item, status:'error', error:clean(error?.message) || 'Upload failed.' }) };
      }
      window.dispatchEvent(new CustomEvent('fm:money:updated', { detail:{ source:'financials-receipts' } }));
      await load({ silent:true });
    }

    function openAssign(ids){
      const receiptIds = ids.map(clean).filter(Boolean);
      if (!receiptIds.length || !canAssignReceipts()) return;
      state.assign = { receiptIds, query:'', saving:false, error:'' };
      renderAssign();
      root.querySelector('[data-fn-assign-search]')?.focus();
    }
    function closeAssign(){
      state.assign = null;
      root.querySelector('[data-fn-assign-shade]')?.remove();
    }
    function assignProjects(){
      const query = clean(state.assign?.query).toLowerCase();
      return Object.entries(object(state.data?.projectsById || state.projectsById))
        .map(([id, project]) => ({ id, ...projectNames({ id, ...project }), text:[project.title, project.address, project.customer_name].map(clean).join(' ').toLowerCase() }))
        .filter((project) => !query || project.text.includes(query))
        .sort((a, b) => a.primary.localeCompare(b.primary))
        .slice(0, 60);
    }
    function assignListHtml(){
      const projects = assignProjects();
      if (!projects.length) return `<p class="fn-muted fn-assign-none">${state.assign?.query ? 'No project matches.' : 'No projects yet.'}</p>`;
      return projects.map((project) => `<button type="button" class="fn-assign-pick" data-fn-assign-project="${esc(project.id)}" ${state.assign?.saving ? 'disabled' : ''}><span><strong>${esc(project.primary)}</strong>${project.secondary ? `<small>${esc(project.secondary)}</small>` : ''}</span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`).join('');
    }
    // The dialog is drawn on its own (not by render), so a background refresh never closes it or loses the search.
    function renderAssign(){
      const assign = state.assign;
      if (!assign) return;
      let shade = root.querySelector('[data-fn-assign-shade]');
      const count = assign.receiptIds.length;
      if (!shade) {
        shade = document.createElement('div');
        shade.className = 'fn-shade';
        shade.dataset.fnAssignShade = '';
        shade.innerHTML = `<div class="fn-modal fn-modal-small fn-assign-modal" role="dialog" aria-modal="true" aria-labelledby="fnAssignTitle">
          <div class="fn-modal-head"><div><strong id="fnAssignTitle"></strong><span class="fn-modal-sub">${(globalThis.PlatformLanguage?.htmlText("financials","m_ba9579eca8e87a","The receipt is added to the project's documents and its Finances, ready to review.") ?? "The receipt is added to the project's documents and its Finances, ready to review.")}</span></div><button type="button" data-fn-assign-close aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button></div>
          <div class="fn-modal-body"><input type="search" class="fn-assign-search" data-fn-assign-search placeholder="${(globalThis.PlatformLanguage?.htmlText("financials","m_bb1cabbe06f3b9","Search projects, addresses or customers") ?? "Search projects, addresses or customers")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("financials","m_a7a980ff5c5a8f","Find a project") ?? "Find a project")}" autocomplete="off"><div class="fn-assign-error" data-fn-assign-error role="alert" hidden></div><div class="fn-assign-list" data-fn-assign-list></div></div>
        </div>`;
        root.appendChild(shade);
        shade.addEventListener('click', (event) => { if (event.target === shade && !state.assign?.saving) closeAssign(); });
        shade.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !state.assign?.saving) { event.stopPropagation(); closeAssign(); } });
        shade.querySelector('[data-fn-assign-close]').addEventListener('click', () => { if (!state.assign?.saving) closeAssign(); });
        shade.querySelector('[data-fn-assign-search]').addEventListener('input', (event) => { if (state.assign) { state.assign.query = event.target.value; renderAssign(); } });
        shade.querySelector('[data-fn-assign-list]').addEventListener('click', (event) => {
          const pick = event.target.closest('[data-fn-assign-project]');
          if (pick) void assignTo(pick.dataset.fnAssignProject);
        });
      }
      shade.querySelector('#fnAssignTitle').textContent = assign.saving ? `Assigning ${count} receipt${count === 1 ? '' : 's'}…` : `Assign ${count} receipt${count === 1 ? '' : 's'} to a project`;
      const error = shade.querySelector('[data-fn-assign-error]');
      error.hidden = !assign.error;
      error.textContent = assign.error;
      shade.querySelector('[data-fn-assign-list]').innerHTML = assignListHtml();
    }
    async function assignTo(projectId){
      const assign = state.assign;
      if (!assign || assign.saving || !clean(projectId)) return;
      assign.saving = true;
      assign.error = '';
      renderAssign();
      const orgId = state.orgId;
      const failed = [];
      for (const receiptId of assign.receiptIds) {
        try { await window.PaymentsAPI.receipts.assign(orgId, receiptId, projectId); state.selected.delete(receiptId); }
        catch (error) { failed.push({ receiptId, message:clean(error?.message) || 'It could not be assigned.' }); }
      }
      if (state.destroyed || state.assign !== assign) return;
      window.dispatchEvent(new CustomEvent('fm:money:updated', { detail:{ source:'financials-receipts', project_id:projectId } }));
      if (failed.length) {
        assign.saving = false;
        assign.receiptIds = failed.map((item) => item.receiptId);
        assign.error = `${failed.length} receipt${failed.length === 1 ? '' : 's'} could not be assigned: ${[...new Set(failed.map((item) => item.message))].join(' ')}`;
        renderAssign();
      } else closeAssign();
      await load({ silent:true });
    }

    // --- Payouts and Disputes: the shared payments widgets (GP-76) -----------

    // One widget element per view, kept across renders so its state survives.
    // The widget draws itself inside its host; a background patch keeps the host and the widget in it (GP-404).
    function widgetHtml(){ return `<div class="fn-widget-host" data-fn-widget="${esc(state.view)}" data-patch-opaque></div>`; }

    function mountWidget(){
      // The Invoices app is let go when another view opens, with its route handler and refreshes.
      if (state.widget?.view === 'invoices' && state.view !== 'invoices') { state.widget.instance?.destroy?.(); state.widget = null; }
      const host = root.querySelector('[data-fn-widget]');
      if (!host || (state.widget && host.firstElementChild === state.widget.element && state.widget.view === state.view && state.widget.orgId === state.orgId)) return;
      const widgets = window.FirstMatePaymentsWidgets;
      if (!widgets) { host.innerHTML = `<div class="fn-empty"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("financials","m_0243634a51f011","Payments are unavailable right now.") ?? "Payments are unavailable right now.")}</strong></div>`; return; }
      if (state.view === 'invoices') { mountInvoices(host); return; }
      if (!state.widget || state.widget.view !== state.view || state.widget.orgId !== state.orgId) {
        state.widget?.instance?.destroy?.();
        const element = document.createElement('div');
        const instance = state.view === 'disputes'
          ? widgets.mountDisputes(element, { orgId:state.orgId, onOpenProject:openProject, phoneCards:true })
          : widgets.mountPayouts(element, { orgId:state.orgId, onOpenProject:openProject, onOpenInvoice:openInvoice, onOpenDisputes:() => switchView('disputes'), phoneCards:true });
        state.widget = { view:state.view, orgId:state.orgId, element, instance };
      }
      host.replaceChildren(state.widget.element);
    }

    // GP-532: the Invoices app itself, kept across renders like a widget. Its route lives under Financials (or under
    // the member's own tab when the organization placed Invoices on its own).
    function mountInvoices(host){
      const app = runtime.getApp('portal.invoices');
      // Its file waits until it is asked for: this app runs at page start, so its own bundles are never loaded again.
      if (!app?.mount && runtime.prepare && !state.invoicesTried) {
        host.innerHTML = '<div class="fn-empty" role="status"><i class="fas fa-circle-notch fn-spin"></i></div>';
        state.invoicesLoad ||= Promise.resolve(runtime.prepare('portal.invoices')).catch(() => null).then(() => {
          state.invoicesLoad = null;
          state.invoicesTried = !runtime.getApp('portal.invoices')?.mount;
          mountWidget();
        });
        return;
      }
      state.invoicesTried = false;
      if (!app?.mount) { host.innerHTML = `<div class="fn-empty"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("financials","m_6b5da0442fb68b","Invoices are unavailable right now.") ?? "Invoices are unavailable right now.")}</strong></div>`; return; }
      if (!state.widget || state.widget.view !== 'invoices' || state.widget.orgId !== state.orgId) {
        state.widget?.instance?.destroy?.();
        const element = document.createElement('div');
        host.replaceChildren(element);
        const routeHome = context.params?.standalone ? { tab:clean(window.Portal?.navigation?.read?.()?.tab) || 'financials.invoices' } : { tab:'financials', financialView:'invoices' };
        const instance = app.mount({ ...context, root:element, roots:{ main:element }, orgId:state.orgId, instanceId:`financials-${context.instanceId || 'main'}`, params:{ ...(context.params || {}), embedded:true, routeHome } });
        state.widget = { view:'invoices', orgId:state.orgId, element, instance };
        instance?.setActive?.(state.active);
        return;
      }
      if (host.firstElementChild !== state.widget.element) host.replaceChildren(state.widget.element);
    }

    function switchView(view){
      const next = normalizeView(view);
      if (next === state.view) return;
      state.view = next;
      routePatch({ financialView:next }, 'push');
      state.data = null;
      load();
    }

    function transactionDate(item){ return item.cashAt || item.clearedAt || item.expectedClearAt || item.initiatedAt || item.accruedAt || item.knownAt; }

    // GP-551: a row says whether its money is in the bank or still to come, and how sure the date is.
    function transactionState(item){
      if (item.actual) return 'actual';
      if (item.overdue) return 'overdue';
      if (!item.cashAt || item.confidence === 'undated') return 'undated';
      if (item.confidence === 'actual') return 'clearing';
      return item.confidence === 'scheduled' ? 'scheduled' : 'estimated';
    }

    function transactionStateLabel(item){ return CASH_STATES[transactionState(item)].label; }

    function transactionIds(items){ return items.map((item) => item.id).filter(Boolean).join(' '); }

    // GP-551: the day the person is on, where cash in the bank stops and the projection starts. A period that is over
    // is all actual; one not started yet is all projected.
    function cashTimeline(series){
      const todayIndex = series.findIndex((item) => item.phase === 'today');
      const lastActual = todayIndex >= 0 ? todayIndex : series.length && series.every((item) => item.phase === 'actual') ? series.length - 1 : -1;
      const firstProjected = todayIndex >= 0 ? todayIndex : series[0]?.phase === 'projected' ? 0 : series.length;
      return { todayIndex, lastActual, firstProjected };
    }

    function chartHtml(series){
      if (!series.length) return `<div class="fn-chart-empty">${(globalThis.PlatformLanguage?.htmlText("financials","m_b5bf39bc056d36","No days are available in this period.") ?? "No days are available in this period.")}</div>`;
      // GP-134: a phone draws the chart at its own size, so its axis labels stay readable.
      const compact = isPhone();
      const width = compact ? 400 : 1080;
      const height = compact ? 240 : 360;
      const pad = compact ? { left:50, right:20, top:24, bottom:30 } : { left:76, right:24, top:30, bottom:40 };
      const { todayIndex, lastActual, firstProjected } = cashTimeline(series);
      const indexes = series.map((_, index) => index);
      const actualIndexes = indexes.filter((index) => index <= lastActual);
      const projectedIndexes = indexes.filter((index) => index >= firstProjected);
      const values = [0, ...actualIndexes.map((index) => series[index].available), ...projectedIndexes.flatMap((index) => [series[index].expected, series[index].safe])];
      let min = Math.min(...values);
      let max = Math.max(...values);
      if (min === max) { min -= 100; max += 100; }
      const spread = max - min;
      min -= spread * .1;
      max += spread * .1;
      const x = (index) => pad.left + (series.length === 1 ? (width - pad.left - pad.right) / 2 : index / (series.length - 1) * (width - pad.left - pad.right));
      const y = (value) => pad.top + (max - value) / (max - min) * (height - pad.top - pad.bottom);
      const path = (key, list) => list.map((index, position) => `${position ? 'L' : 'M'}${x(index).toFixed(1)},${y(series[index][key]).toFixed(1)}`).join(' ');
      // The projection starts from today's cash in the bank: a step at today is what is due today or overdue.
      const projectedPath = projectedIndexes.length ? `${todayIndex >= 0 ? `M${x(todayIndex).toFixed(1)},${y(series[todayIndex].available).toFixed(1)} ` : ''}${path('expected', projectedIndexes).replace(/^M/, todayIndex >= 0 ? 'L' : 'M')}` : '';
      const ticks = Array.from({ length:5 }, (_, index) => max - (max - min) * index / 4);
      const xEvery = Math.max(1, Math.ceil(series.length / (compact ? 4 : 8)));
      // Half the gap to the next day, so neighbouring points never share a hover area; never smaller than 9 or larger than 16.
      const hitRadius = Math.max(9, Math.min(16, series.length > 1 ? (width - pad.left - pad.right) / (series.length - 1) / 2 : 16));
      const nodes = (key, cssClass, list, eventsForDay, exposure = false) => list.map((index) => {
        const item = series[index];
        const related = exposure ? item.safeExposureTransactions : eventsForDay(item);
        // GP-534: each point is a group: the visible dot plus a wider transparent circle that takes the hover.
        return `<g class="fn-point" tabindex="0" data-fn-node="${index}" data-fn-line="${key}" data-fn-transaction-ids="${esc(transactionIds(related))}"><circle class="fn-hit" cx="${x(index)}" cy="${y(item[key])}" r="${hitRadius}"></circle><circle class="fn-node ${cssClass}" cx="${x(index)}" cy="${y(item[key])}" r="${compact ? 2.5 : 3.5}"></circle><title>${esc(dateLabel(item.date))}: ${esc(CASH_LINES[key].label)} ${money(item[key])}</title></g>`;
      }).join('');
      const zoneStart = projectedIndexes.length ? (todayIndex >= 0 ? x(todayIndex) : pad.left) : width - pad.right;
      const zone = projectedIndexes.length ? `<rect class="fn-projected-zone" x="${zoneStart}" y="${pad.top}" width="${Math.max(0, width - pad.right - zoneStart)}" height="${height - pad.top - pad.bottom}"></rect>` : '';
      const marker = todayIndex >= 0
        ? `<line class="fn-today-line" x1="${x(todayIndex)}" x2="${x(todayIndex)}" y1="${pad.top - 6}" y2="${height - pad.bottom}"></line><text class="fn-today-label" x="${x(todayIndex)}" y="${pad.top - 10}" text-anchor="middle">${(globalThis.PlatformLanguage?.htmlText("financials","m_23929ba4ba84dd","Today") ?? "Today")}</text>${compact ? '' : `<text class="fn-phase-label" x="${x(todayIndex) - 8}" y="${pad.top + 12}" text-anchor="end">Actual</text><text class="fn-phase-label projected" x="${x(todayIndex) + 8}" y="${pad.top + 12}">Projected</text>`}`
        : projectedIndexes.length ? `<text class="fn-phase-label projected" x="${pad.left + 8}" y="${pad.top + 12}">${(globalThis.PlatformLanguage?.htmlText("financials","m_929d3bd2149645","Projected") ?? "Projected")}</text>` : `<text class="fn-phase-label" x="${width - pad.right - 8}" y="${pad.top + 12}" text-anchor="end">${(globalThis.PlatformLanguage?.htmlText("financials","m_f89feeb4b693d9","Actual") ?? "Actual")}</text>`;
      return `<svg class="fn-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(rangeTitle(state.grain, range()))}">
        ${zone}${ticks.map((tick) => `<line class="fn-grid-line" x1="${pad.left}" x2="${width - pad.right}" y1="${y(tick)}" y2="${y(tick)}"></line><text class="fn-axis-label" x="${pad.left - 10}" y="${y(tick) + 3}" text-anchor="end">${esc(money(tick, true))}</text>`).join('')}
        ${min < 0 && max > 0 ? `<line class="fn-zero-line" x1="${pad.left}" x2="${width - pad.right}" y1="${y(0)}" y2="${y(0)}"></line>` : ''}${marker}
        <path class="fn-line safe" d="${path('safe', projectedIndexes)}"></path><path class="fn-line expected" d="${projectedPath}"></path><path class="fn-line available" d="${path('available', actualIndexes)}"></path>
        ${nodes('safe', 'safe', projectedIndexes, () => [], true)}${nodes('expected', 'expected', projectedIndexes, (item) => item.expectedEvents)}${nodes('available', 'available', actualIndexes, (item) => item.availableEvents)}
        ${series.map((item, index) => index % xEvery === 0 || index === series.length - 1 ? `<text class="fn-axis-label" x="${x(index)}" y="${height - 10}" text-anchor="middle">${esc(item.date.toLocaleDateString(undefined, { month:'short', day:'numeric' }))}</text>` : '').join('')}
      </svg>`;
    }

    function transactionRowHtml(item){
      const at = transactionDate(item);
      const stateClass = transactionState(item);
      return `<button type="button" class="fn-transaction${item.actual ? '' : ' projected'}" data-fn-transaction="${esc(item.id)}"><span class="fn-tx-icon ${item.amount >= 0 ? 'in' : 'out'}"><i class="fas ${item.amount >= 0 ? 'fa-arrow-down' : 'fa-arrow-up'}"></i></span><span class="fn-tx-main"><span class="fn-tx-title">${esc(item.label)}</span><span class="fn-tx-meta">${esc(item.projectTitle || (item.kind === 'payroll' ? 'Company payroll' : 'Company'))}</span><span class="fn-tx-state ${esc(stateClass)}">${esc(transactionStateLabel(item))}${at && stateClass !== 'undated' ? ` · ${esc(dateLabel(stateClass === 'overdue' ? (item.expectedClearAt || at) : at, { year:false }))}` : ''}</span></span><strong class="fn-tx-amount ${item.amount >= 0 ? 'fn-positive' : 'fn-negative'}">${item.amount >= 0 ? '+' : '−'}${money(Math.abs(item.amount), true)}</strong></button>`;
    }

    // GP-551: cleared movement first, then a Today line and what is projected after it.
    function transactionRailHtml(transactions){
      const firstProjected = transactions.findIndex((item) => !item.actual);
      const divider = (label) => `<div class="fn-tx-divider" data-fn-tx-divider><span>${esc(label)}</span></div>`;
      const rows = transactions.map((item, index) => `${index === firstProjected ? divider(object(state.data?.totals).period_phase === 'future' ? CASH_RAIL.projected.label : CASH_RAIL.today.label) : ''}${transactionRowHtml(item)}`).join('');
      return `<aside class="fn-card fn-transaction-rail"><div class="fn-card-head"><div><h2>${((v0) => globalThis.PlatformLanguage?.text("financials","m_c3eb288dd68605",`Transactions${v0}`,{v0}) ?? `Transactions${v0}`)(tipHtml(CASH_RAIL.tip.tooltip))}</h2></div><span class="fn-count">${number(state.data?.transactionCount || transactions.length)}</span></div><div class="fn-transaction-list">${transactions.length ? rows : `<div class="fn-empty compact"><i class="fas fa-receipt"></i><strong>No transactions in this period</strong><span>Undated commitments will appear here too.</span></div>`}${state.data?.hasMore ? `<div class="fn-page-actions"><button class="fn-btn" data-fn-action="load-more" ${state.loading ? 'disabled' : ''}>Load more</button></div>` : ''}</div></aside>`;
    }

    function cashflowHtml(transactions){
      const series = array(state.data?.series);
      const totals = object(state.data?.totals);
      const phase = ['past', 'future'].includes(clean(totals.period_phase)) ? clean(totals.period_phase) : 'current';
      const endLabel = dateLabel(series.at(-1)?.date, { year:false });
      const actualIn = number(totals.actual_in_cents);
      const actualOut = number(totals.actual_out_cents);
      const comingIn = number(totals.projected_in_cents);
      const goingOut = number(totals.projected_out_cents);
      const overdueIn = number(totals.overdue_in_cents);
      const overdueOut = number(totals.overdue_out_cents);
      const pending = number(totals.pending_incoming_cents);
      const held = number(totals.dated_exposure_cents) + number(totals.undated_exposure_cents);
      const undated = number(totals.undated_exposure_cents);
      const available = number(totals.available_cents);
      const projected = number(totals.expected_cents);
      const safe = number(totals.safe_cents);
      const cashTile = ({
        current:{ label:(globalThis.PlatformLanguage?.text("financials","m_01c6702ebc2125","Cash today") ?? "Cash today"), tooltip:(globalThis.PlatformLanguage?.text("financials","m_cf77cbd52d79e6","Your opening balance plus everything that cleared in this period, up to today.") ?? "Your opening balance plus everything that cleared in this period, up to today.") },
        past:{ label:(globalThis.PlatformLanguage?.text("financials","m_9499012b8470ae","Cash at period end") ?? "Cash at period end"), tooltip:(globalThis.PlatformLanguage?.text("financials","m_0a74d173c448cf","Your opening balance plus everything that cleared in this period.") ?? "Your opening balance plus everything that cleared in this period.") },
        future:{ label:(globalThis.PlatformLanguage?.text("financials","m_d8d813c08010cc","Starting cash") ?? "Starting cash"), tooltip:(globalThis.PlatformLanguage?.text("financials","m_5a64102770a906","Your opening balance. This period has not started, so nothing in it has cleared yet.") ?? "Your opening balance. This period has not started, so nothing in it has cleared yet.") }
      })[phase];
      const projectedTile = phase === 'past'
        ? { label:(globalThis.PlatformLanguage?.text("financials","m_d149b0bf7d3a6f","Net change") ?? "Net change"), tooltip:(globalThis.PlatformLanguage?.text("financials","m_f62cd2666ace13","Money that cleared in this period, in less out.") ?? "Money that cleared in this period, in less out.") }
        : { label:((v0) => globalThis.PlatformLanguage?.text("financials","m_5c2a9d54e57056",`Projected by ${v0}`,{v0}) ?? `Projected by ${v0}`)(endLabel), tooltip:(globalThis.PlatformLanguage?.text("financials","m_44589dbad5afdc","Cash today plus everything still to come in, less everything still to pay out, up to the end of this period. See the note under the chart for the dates it uses.") ?? "Cash today plus everything still to come in, less everything still to pay out, up to the end of this period. See the note under the chart for the dates it uses.") };
      const notes = {
        cash:{ caption:((v0,v1) => globalThis.PlatformLanguage?.text("financials","m_16df82d3ce8782",`${v0} in, ${v1} out cleared`,{v0,v1}) ?? `${v0} in, ${v1} out cleared`)(money(actualIn, true),money(actualOut, true)) },
        open:{ caption:(globalThis.PlatformLanguage?.text("financials","m_9692596fed73ab","From a $0 opening balance") ?? "From a $0 opening balance") },
        projected:{ caption:((v0,v1) => globalThis.PlatformLanguage?.text("financials","m_8a8b0729219c12",`+${v0} to come in, −${v1} to pay`,{v0,v1}) ?? `+${v0} to come in, −${v1} to pay`)(money(comingIn, true),money(goingOut, true)) },
        safe:{ caption:((v0) => globalThis.PlatformLanguage?.text("financials","m_821daf17e21313",`Holds back ${v0} still to pay`,{v0}) ?? `Holds back ${v0} still to pay`)(money(held, true)) },
        moneyIn:{ caption:((v0,v1) => globalThis.PlatformLanguage?.text("financials","m_aaa7c0ef5c69d1",`${v0} cleared, ${v1} to come`,{v0,v1}) ?? `${v0} cleared, ${v1} to come`)(money(actualIn, true),money(comingIn, true)) },
        moneyOut:{ caption:((v0,v1) => globalThis.PlatformLanguage?.text("financials","m_283ecf0da9660a",`${v0} paid, ${v1} to pay`,{v0,v1}) ?? `${v0} paid, ${v1} to pay`)(money(actualOut, true),money(goingOut, true)) },
        overdueIn:{ caption:((v0) => globalThis.PlatformLanguage?.text("financials","m_121a58863cea7e",`${v0} overdue, counted today`,{v0}) ?? `${v0} overdue, counted today`)(money(overdueIn, true)) },
        overdueOut:{ caption:((v0) => globalThis.PlatformLanguage?.text("financials","m_121a58863cea7e",`${v0} overdue, counted today`,{v0}) ?? `${v0} overdue, counted today`)(money(overdueOut, true)) },
        pending:{ caption:((v0) => globalThis.PlatformLanguage?.text("financials","m_79c5e8cc1a1932",`${v0} received, still clearing`,{v0}) ?? `${v0} received, still clearing`)(money(pending, true)) },
        undated:{ caption:((v0) => globalThis.PlatformLanguage?.text("financials","m_e9884b466acf62",`${v0} more has no date yet`,{v0}) ?? `${v0} more has no date yet`)(money(undated, true)) }
      };
      const tiles = [
        metricHtml({ ...cashTile, icon:'fa-building-columns', value:money(available), short:'Cash', phone:moneyShort(available), tone:'fn-available', caption:state.openingBalance || phase === 'future' ? (phase === 'future' ? '' : notes.cash.caption) : notes.open.caption }),
        metricHtml({ ...projectedTile, icon:'fa-chart-line', value:money(phase === 'past' ? actualIn - actualOut : projected), short:phase === 'past' ? 'Net' : 'Projected', phone:moneyShort(phase === 'past' ? actualIn - actualOut : projected), tone:'fn-expected', caption:phase === 'past' ? notes.cash.caption : notes.projected.caption }),
        metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_e4218fdc8067e4","Safe to spend") ?? "Safe to spend"), icon:'fa-shield-heart', value:money(safe), short:'Safe to spend', phone:moneyShort(safe), tone:safe >= 0 ? 'fn-positive' : 'fn-negative', tooltip:(globalThis.PlatformLanguage?.text("financials","m_fae695248b9194","Cash less every bill, material order and payroll still to pay after today, dated or not. Money still to come in is not counted, so this is what you could spend if none of it arrived.") ?? "Cash less every bill, material order and payroll still to pay after today, dated or not. Money still to come in is not counted, so this is what you could spend if none of it arrived."), caption:held ? notes.safe.caption : '' }),
        metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_3b0e14cfe10435","Money in") ?? "Money in"), icon:'fa-arrow-down', value:money(actualIn + comingIn), short:'In', phone:moneyShort(actualIn + comingIn), tone:'fn-positive', tooltip:(globalThis.PlatformLanguage?.text("financials","m_911c2c4d04c5b9","Customer payments in this period: what cleared, and what is still to come on the payment schedule due dates (or the project calendar where no due date is set) plus the clearing time.") ?? "Customer payments in this period: what cleared, and what is still to come on the payment schedule due dates (or the project calendar where no due date is set) plus the clearing time."), caption:overdueIn ? notes.overdueIn.caption : pending ? notes.pending.caption : notes.moneyIn.caption }),
        metricHtml({ label:(globalThis.PlatformLanguage?.text("financials","m_0521b08dbbdbae","Money out") ?? "Money out"), icon:'fa-arrow-up', value:money(actualOut + goingOut), short:'Out', phone:moneyShort(actualOut + goingOut), tone:'fn-negative', tooltip:(globalThis.PlatformLanguage?.text("financials","m_da1f869d4dcc48","Bills, material orders and payroll in this period: what was paid, and what is still to pay on its due date, delivery date or pay date.") ?? "Bills, material orders and payroll in this period: what was paid, and what is still to pay on its due date, delivery date or pay date."), caption:overdueOut ? notes.overdueOut.caption : undated ? notes.undated.caption : notes.moneyOut.caption })
      ];
      const legend = `<div class="fn-legend"><span><i style="background:#2e90fa"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_c4044e4474acfc","Cash in the bank") ?? "Cash in the bank")}</span><span><i class="dashed"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_7da2636dbe9c82","Projected cash") ?? "Projected cash")}</span><span><i style="background:#12b76a"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_e4218fdc8067e4","Safe to spend") ?? "Safe to spend")}</span></div>`;
      const basis = state.data?.payrollIncluded === false ? CASH_BASIS_NOTE.withoutPayroll : CASH_BASIS_NOTE.withPayroll;
      return `<section class="fn-metrics cash">${tiles.join('')}</section>
      <div class="fn-cash-workspace">${transactionRailHtml(transactions)}<section class="fn-card fn-chart-card"><div class="fn-card-head fn-cash-chart-head"><div><h2>${state.openingBalance ? 'Cash position' : 'Net cash movement'}${tipHtml(CASH_RAIL.chart.tooltip)}</h2></div><div class="fn-chart-head-actions">${legend}</div></div><div class="fn-chart-wrap">${chartHtml(series)}</div><p class="fn-cash-basis"><i class="fas fa-circle-info" aria-hidden="true"></i><span>${esc(basis.label)} ${esc(clearingNote())}</span></p></section><div class="fn-tooltip" data-fn-tooltip role="tooltip"></div><div class="fn-tx-popover" data-fn-transaction-tooltip role="tooltip"></div></div>`;
    }

    function clearingNote(){ return state.clearingHours ? CASH_CLEARING.hours(state.clearingHours) : CASH_CLEARING.none.label; }

    function render(){
      if(!state.view){root.innerHTML=`<div class="fn-shell">${window.AppChrome.header({title:(globalThis.PlatformLanguage?.text("financials","m_187b087cb700ce","Financials") ?? "Financials"),icon:'fa-chart-line',actions:'<button data-app-layout-open="financials">App layout</button>'})}<p>${(globalThis.PlatformLanguage?.htmlText("financials","m_830502e22b2140","No accessible apps in this group.") ?? "No accessible apps in this group.")}</p></div>`;return;}
      if (state.destroyed) return;
      if (!state.data && (state.loading || state.error)) { renderState(); bind(); return; }
      const focused = document.activeElement?.closest?.('[data-fn-filter-panel]') ? clean(document.activeElement.name) : '';
      const body = viewBodyHtml();
      const assignShade = root.querySelector('[data-fn-assign-shade]');
      root.innerHTML = appHtml(body);
      if (assignShade && state.assign) root.appendChild(assignShade);
      state.drawnKey = drawnKey();
      bind();
      mountWidget();
      if (focused) root.querySelector(`[data-fn-filter-panel] [name="${focused}"]`)?.focus();
    }

    function appHtml(body){ return `<div class="fn-shell">${headerHtml()}${body}</div></div>`; }
    function viewBodyHtml(){
      const transactions = modelTransactions();
      return state.view === 'cashflow' ? cashflowHtml(transactions) : state.view === 'payouts' ? payoutsHtml() : state.view === 'receipts' ? receiptsHtml() : state.view === 'disputes' || state.view === 'invoices' ? widgetHtml() : profitabilityHtml();
    }

    // GP-404: a background refresh (the 30 s tick, the fm:* refresh events, coming back to the tab) compares what it
    // read with what is drawn and patches only the rows, cards and figures that changed; it never redraws the app
    // (docs/architecture/incremental-refresh.md). The read time is not drawn. While settings, the filter panel or a
    // hover card is open it waits: the next tick still finds the difference, because the key is of what is drawn.
    const drawnKey = () => JSON.stringify(state.data, (key, value) => key === 'asOf' ? undefined : value);
    const patchKey = (node) => node.dataset?.fnTransaction || node.dataset?.fnReceipt || node.dataset?.projectId || null;
    const bindingRoot = (node) => ({ querySelectorAll:(selector) => [...(node.matches?.(selector) ? [node] : []), ...node.querySelectorAll(selector)], querySelector:(selector) => node.matches?.(selector) ? node : node.querySelector(selector) });
    const refreshBusy = () => state.filtersOpen || state.upload?.running || !!state.assign || !!root.querySelector('[data-fn-tooltip].show,[data-fn-transaction-tooltip].show');
    function refreshInPlace(){
      if (state.destroyed || !state.view || !state.data) return;
      if (drawnKey() === state.drawnKey || refreshBusy()) return;
      const patch = window.PlatformUI?.patchChildren;
      if (!patch || !root.querySelector('.fn-shell')) { render(); return; }
      patch(root, appHtml(viewBodyHtml()), { key:patchKey, added:(node) => { if (node.nodeType === 1) bind(bindingRoot(node)); } });
      state.drawnKey = drawnKey();
      mountWidget();
    }

    function clearCashHighlights(){
      root.querySelectorAll('.fn-point.is-highlighted,.fn-transaction.is-highlighted').forEach((element) => element.classList.remove('is-highlighted'));
    }

    function highlightTransactions(ids = [], options = {}){
      clearCashHighlights();
      const wanted = new Set(ids.filter(Boolean));
      if (!wanted.size) return;
      root.querySelectorAll('[data-fn-transaction]').forEach((row) => row.classList.toggle('is-highlighted', wanted.has(row.dataset.fnTransaction)));
      root.querySelectorAll('[data-fn-transaction-ids]').forEach((node) => {
        const nodeIds = clean(node.dataset.fnTransactionIds).split(/\s+/).filter(Boolean);
        node.classList.toggle('is-highlighted', nodeIds.some((id) => wanted.has(id)));
      });
      if (options.reveal) root.querySelector('[data-fn-transaction].is-highlighted')?.scrollIntoView?.({ block:'nearest' });
    }

    function showNode(node){
      const index = Number(node.dataset.fnNode);
      const line = clean(node.dataset.fnLine);
      const series = array(state.data?.series);
      const item = series[index];
      const tooltip = root.querySelector('[data-fn-tooltip]');
      if (!item || !tooltip) return;
      const dayEvents = line === 'available' ? item.availableEvents : item.expectedEvents;
      const related = line === 'safe' ? item.safeExposureTransactions : dayEvents;
      // On a phone the list is below the chart: scrolling to it would take the tooltip off the screen.
      highlightTransactions(related.map((transaction) => transaction.id), { reveal:!isPhone() });
      const delta = line === 'available' ? item.availableDelta : line === 'expected' ? item.expectedDelta : item.safeDelta;
      tooltip.innerHTML = `<strong>${String(esc(dateLabel(item.date)))} · ${String(esc(CASH_LINES[line]?.label || line))}</strong><div class="fn-tooltip-total"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_78ff1aaef0c389","Position") ?? "Position")}</span><b>${String(money(item[line]))}</b></div><div class="fn-tooltip-total"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_9964885fff7421","Daily change") ?? "Daily change")}</span><b>${String(delta >= 0 ? '+' : '−')}${String(money(Math.abs(delta)))}</b></div><div class="fn-tooltip-exposure"><span><i class="fas fa-calendar-days"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_854e8e12743170","Dated future exposure ") ?? "Dated future exposure ")}<b>${String(money(item.datedExposureCents))}</b></span><span class="${String(item.undatedExposureCents ? 'warn' : '')}"><i class="fas fa-calendar-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_644de3ea02521d","Undated exposure reserved ") ?? "Undated exposure reserved ")}<b>${String(money(item.undatedExposureCents))}</b></span><span><i class="fas fa-hourglass-half"></i>${(globalThis.PlatformLanguage?.htmlText("financials","m_17c29efbe23853","Pending incoming ") ?? "Pending incoming ")}<b>${String(money(item.pendingIncomingCents))}</b></span></div>${String(dayEvents.length ? `<div class="fn-tooltip-list">${dayEvents.slice(0, 6).map((event) => `<div class="fn-tooltip-item"><span>${esc(event.label)}${event.actual ? '' : ` · ${esc(transactionStateLabel(event))}`}</span><b>${event.amount >= 0 ? '+' : '−'}${money(Math.abs(event.amount))}</b></div>`).join('')}</div>` : `<div class="fn-tooltip-list">${(globalThis.PlatformLanguage?.htmlText("financials","m_039ac323d0b72f","No new movement on this day.") ?? "No new movement on this day.")}</div>`)}`;
      const nodeRect = node.getBoundingClientRect();
      const viewportMargin = 8;
      const nodeGap = 10;
      tooltip.style.visibility = 'hidden';
      tooltip.style.left = '0';
      tooltip.style.top = '0';
      tooltip.classList.add('show');
      const tooltipRect = tooltip.getBoundingClientRect();
      const maxLeft = Math.max(viewportMargin, window.innerWidth - tooltipRect.width - viewportMargin);
      const left = Math.max(viewportMargin, Math.min(maxLeft, nodeRect.left + nodeRect.width / 2 - tooltipRect.width / 2));
      let top = nodeRect.top - tooltipRect.height - nodeGap;
      if (top < viewportMargin) top = nodeRect.bottom + nodeGap;
      if (top + tooltipRect.height > window.innerHeight - viewportMargin) {
        top = Math.max(viewportMargin, window.innerHeight - tooltipRect.height - viewportMargin);
      }
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
      tooltip.style.visibility = '';
    }

    function hideNode(){ root.querySelector('[data-fn-tooltip]')?.classList.remove('show'); clearCashHighlights(); }

    function showTransactionDetail(row, transaction){
      const popover = root.querySelector('[data-fn-transaction-tooltip]');
      if (!popover || !transaction) return;
      const at = transaction.actual ? transaction.cashAt : (transaction.expectedClearAt || transaction.cashAt);
      const when = { actual:{ label:(globalThis.PlatformLanguage?.text("financials","m_376b722115b602","Cleared") ?? "Cleared") }, overdue:{ label:(globalThis.PlatformLanguage?.text("financials","m_d15ad9c2396f7c","Was due") ?? "Was due") }, other:{ label:(globalThis.PlatformLanguage?.text("financials","m_46cb9f97edfd48","Expected") ?? "Expected") } }[transaction.actual ? 'actual' : transaction.overdue ? 'overdue' : 'other'].label;
      const basis = CASH_BASIS[transaction.basis]?.label || '';
      popover.innerHTML = `<strong>${esc(transaction.label)}</strong><span>${esc(transaction.projectTitle || (transaction.kind === 'payroll' ? 'Company payroll' : 'Company'))}</span><div class="fn-tx-popover-grid"><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_5469184513c8bc","Amount ") ?? "Amount ")}<b>${transaction.amount >= 0 ? '+' : '−'}${money(Math.abs(transaction.amount))}</b></span><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_5b1cdca9bcee11","Status ") ?? "Status ")}<b>${esc(transactionStateLabel(transaction))}</b></span><span>${(globalThis.PlatformLanguage?.htmlText("financials","m_21043cdf9f50a0","Known / accrued ") ?? "Known / accrued ")}<b>${transaction.knownAt ? esc(dateLabel(transaction.knownAt)) : 'Unknown'}</b></span><span>${esc(when)} <b>${at ? esc(dateLabel(at)) : 'No date'}</b></span>${basis ? `<span class="fn-tx-basis">Based on <b>${esc(basis)}</b></span>` : ''}</div>`;
      const rect = row.getBoundingClientRect();
      const width = 270;
      popover.style.left = `${Math.min(window.innerWidth - width - 10, rect.right + 8)}px`;
      popover.style.top = `${Math.max(8, Math.min(window.innerHeight - 170, rect.top))}px`;
      popover.classList.add('show');
      highlightTransactions([transaction.id]);
    }

    function hideTransactionDetail(){ root.querySelector('[data-fn-transaction-tooltip]')?.classList.remove('show'); clearCashHighlights(); }

    function openProject(projectId){
      if (!projectId || window.Portal?.navigation?.applying) return;
      // navigate, not push: a route patch alone never opened the project window (GP-113).
      window.Portal?.navigation?.navigate?.({ project:projectId, projectTab:'money' }, { source:'financial-project-money', ownedKeys:['project','projectTab'] });
    }

    function openInvoice(invoiceId){
      if (!invoiceId || window.Portal?.navigation?.applying) return;
      // Opened in Financials' own Invoices when the person has it there (GP-532).
      if (!context.params?.standalone && window.AppChrome.members('financials', context).some((member) => member.id === 'invoices')) {
        window.Portal?.navigation?.push?.({ tab:'financials', financialView:'invoices', invoice:invoiceId }, { source:'financials-payout-invoice', ownedKeys:['financialView', 'invoice'] });
        return;
      }
      window.Portal?.navigation?.push?.({ tab:'invoices', invoice:invoiceId }, { source:'financials-payout-invoice', ownedKeys:['invoice'] });
    }

    function saveFilters(){
      try { window.localStorage?.setItem?.(FILTER_KEY, JSON.stringify(state.filters)); } catch (_) {}
    }

    // Receipts filter in the page; every other view asks the server again (the figures follow the filters).
    function setFilters(patch){
      const before = JSON.stringify(state.filters);
      Object.entries(patch).forEach(([name, value]) => { if (FILTER_FIELDS[name]) state.filters[name] = clean(value); });
      if (JSON.stringify(state.filters) === before) { render(); return; }
      saveFilters();
      if (state.view === 'receipts') render();
      else load({ silent:true });
    }

    function filterQuery(){
      const query = {};
      viewFilters().forEach((name) => {
        const value = clean(state.filters[name]);
        if (!value || name === 'review' || name === 'uploader') return;
        if (name === 'status' && !filterOptions('status').some(([id]) => id === value)) return;
        query[name] = value;
      });
      return query;
    }

    function openReceipt(receiptId){
      const receipt = array(state.data?.receipts).find((item) => clean(item.id) === clean(receiptId));
      if (!receipt || window.Portal?.navigation?.applying) return;
      const projectId = clean(receipt.project_id);
      // A project's receipt opens in its Finances beside the review form; one with no project opens in Receipts.
      if (projectId) window.Portal?.navigation?.navigate?.({ project:projectId, projectTab:'money', receipt:receipt.id }, { source:'financials-receipt', ownedKeys:['project', 'projectTab', 'receipt'] });
      else window.Portal?.navigation?.push?.({ tab:'receipts', receipt:receipt.id }, { source:'financials-receipt', ownedKeys:['receipt'] });
    }

    // GP-621: Financials' settings open in the one shared settings window over the app, which stays as it was under it.
    function openSettings(){
      state.settingsModal = window.AppChrome.settingsModal({ id:'financials-settings', size:'small',
        title:(globalThis.PlatformLanguage?.text("financials","m_44392902abcd78","Financials settings") ?? "Financials settings"),
        render:(body, tab, modal) => {
          body.innerHTML = settingsFormHtml();
          const form = body.querySelector('[data-fn-settings-form]');
          form.querySelectorAll('[data-fn-settings-close]').forEach((button) => button.addEventListener('click', () => modal.close()));
          form.querySelector('[data-fn-open-money-settings]')?.addEventListener('click', () => {
            modal.close();
            window.Portal?.navigation?.push?.({ tab:'company_settings', sub:'money' }, { source:'financials-settings', ownedKeys:['sub'] });
          });
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            const dollars = Number(String(form.elements.opening?.value || '').replace(/[^0-9.-]/g, ''));
            state.openingBalance = Number.isFinite(dollars) ? Math.round(dollars * 100) : 0;
            state.clearingHours = Math.max(0, Math.min(336, number(form.elements.clearing?.value)));
            try {
              window.localStorage?.setItem?.('fm:financial:opening-balance-cents', String(state.openingBalance));
              window.localStorage?.setItem?.('fm:financial:clearing-hours', String(state.clearingHours));
            } catch (_) {}
            modal.close();
            if (DATED_VIEWS.includes(state.view)) load({ silent:true }); else render();
            root.querySelector('[data-fn-settings]')?.focus();
          });
        },
        onClose:() => { state.settingsModal = null; }
      });
    }

    function bind(scope = root){
      scope.querySelector('[data-fn-action="refresh"]')?.addEventListener('click', () => load());
      scope.querySelector('[data-fn-filters-toggle]')?.addEventListener('click', () => {
        state.filtersOpen = !state.filtersOpen;
        render();
        // A phone's keyboard would cover the panel; only the receipt search row opens straight into typing.
        if (state.filtersOpen && (!isPhone() || state.view === 'receipts')) root.querySelector('[data-fn-filter-panel] input, [data-fn-filter-panel] select')?.focus();
      });
      const panel = scope.querySelector('[data-fn-filter-panel]');
      panel?.addEventListener('change', (event) => { if (event.target.name && event.target.name !== 'q') setFilters({ [event.target.name]:event.target.value }); });
      panel?.addEventListener('submit', (event) => {
        event.preventDefault();
        state.filtersOpen = false;
        setFilters({ q:panel.querySelector('[name="q"]')?.value || '' });
        root.querySelector('[data-fn-filters-toggle]')?.focus();
      });
      panel?.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        state.filtersOpen = false;
        render();
        root.querySelector('[data-fn-filters-toggle]')?.focus();
      });
      scope.querySelectorAll('[data-fn-filters-clear]').forEach((button) => button.addEventListener('click', () => {
        setFilters(Object.fromEntries(viewFilters().map((name) => [name, ''])));
      }));
      scope.querySelectorAll('[data-fn-filter-remove]').forEach((button) => button.addEventListener('click', () => setFilters({ [button.dataset.fnFilterRemove]:'' })));
      scope.querySelectorAll('[data-fn-review-filter]').forEach((button) => button.addEventListener('click', () => setFilters({ review:button.dataset.fnReviewFilter })));
      scope.querySelectorAll('[data-fn-open-receipt]').forEach((button) => button.addEventListener('click', (event) => { event.stopPropagation(); openReceipt(button.dataset.fnOpenReceipt); }));
      scope.querySelectorAll('[data-fn-receipt]').forEach((row) => {
        row.addEventListener('click', (event) => { if (!event.target.closest?.('.fn-check,.fn-pick,[data-fn-assign]')) openReceipt(row.dataset.fnReceipt); });
        row.addEventListener('keydown', (event) => { if (event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openReceipt(row.dataset.fnReceipt); } });
      });
      // GP-532: upload, choose and assign receipts.
      const fileInput = scope.querySelector('[data-fn-receipt-file]');
      scope.querySelector('[data-fn-receipt-upload]')?.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', () => { const files = [...(fileInput.files || [])]; fileInput.value = ''; void uploadReceipts(files); });
      scope.querySelector('[data-fn-upload-dismiss]')?.addEventListener('click', () => { state.upload = null; render(); });
      scope.querySelectorAll('[data-fn-select]').forEach((box) => box.addEventListener('change', () => {
        if (box.checked) state.selected.add(box.dataset.fnSelect); else state.selected.delete(box.dataset.fnSelect);
        render();
      }));
      scope.querySelector('[data-fn-select-all]')?.addEventListener('change', (event) => {
        const ids = unassignedIds(filteredReceipts());
        ids.forEach((id) => { if (event.target.checked) state.selected.add(id); else state.selected.delete(id); });
        render();
      });
      scope.querySelector('[data-fn-select-clear]')?.addEventListener('click', () => { state.selected.clear(); render(); });
      scope.querySelector('[data-fn-assign-selected]')?.addEventListener('click', () => openAssign(selectedIds()));
      scope.querySelectorAll('[data-fn-assign]').forEach((button) => button.addEventListener('click', (event) => { event.stopPropagation(); openAssign([button.dataset.fnAssign]); }));
      scope.querySelector('[data-fn-settings]')?.addEventListener('click', () => openSettings());
      scope.querySelectorAll('[data-fn-view]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.fnView)));
      scope.querySelectorAll('[data-fn-open-invoice]').forEach((button) => {
        button.addEventListener('click', (event) => { event.stopPropagation(); openInvoice(button.dataset.fnOpenInvoice); });
      });
      const setGrain = (grain) => {
        if (!['day','week','month'].includes(grain) || grain === state.grain) return;
        state.grain = grain;
        routePatch({ financialGrain:grain, financialDate:dateKey(state.anchor) });
        load({ silent:true });
      };
      scope.querySelectorAll('[data-fn-grain]').forEach((button) => button.addEventListener('click', () => setGrain(button.dataset.fnGrain)));
      scope.querySelector('[data-fn-grain-select]')?.addEventListener('change', (event) => setGrain(event.target.value));
      scope.querySelector('[data-fn-action="previous"]')?.addEventListener('click', () => { state.anchor = shiftAnchor(state.grain, state.anchor, -1); routePatch({ financialDate:dateKey(state.anchor) }); load({ silent:true }); });
      scope.querySelector('[data-fn-action="next"]')?.addEventListener('click', () => { state.anchor = shiftAnchor(state.grain, state.anchor, 1); routePatch({ financialDate:dateKey(state.anchor) }); load({ silent:true }); });
      scope.querySelector('[data-fn-action="today"]')?.addEventListener('click', () => { state.anchor = dayStart(new Date()); routePatch({ financialDate:dateKey(state.anchor) }); load({ silent:true }); });
      scope.querySelector('[data-fn-action="load-more"]')?.addEventListener('click', () => load({ append:true, silent:true }));
      scope.querySelectorAll('[data-project-id]').forEach((row) => {
        row.addEventListener('click', () => openProject(row.dataset.projectId));
        row.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openProject(row.dataset.projectId); } });
      });
      scope.querySelectorAll('[data-fn-open-project]').forEach((button) => {
        button.addEventListener('click', (event) => { event.stopPropagation(); openProject(button.dataset.fnOpenProject); });
      });
      const reconcileAction = (paymentId, action) => {
        if (!paymentId || state.loading) return;
        state.loading = true;
        render();
        Promise.resolve(action === 'clear'
          ? window.PaymentsAPI.payments.clear(state.orgId, paymentId, {})
          : window.PaymentsAPI.payments.unclear(state.orgId, paymentId))
          .catch((error) => { state.error = error; })
          .finally(() => { state.loading = false; load({ silent:true }); });
      };
      scope.querySelectorAll('[data-fn-clear-payment]').forEach((button) => {
        button.addEventListener('click', () => reconcileAction(button.dataset.fnClearPayment, 'clear'));
      });
      scope.querySelectorAll('[data-fn-unclear-payment]').forEach((button) => {
        button.addEventListener('click', () => reconcileAction(button.dataset.fnUnclearPayment, 'unclear'));
      });
      scope.querySelectorAll('[data-fn-node]').forEach((node) => {
        node.addEventListener('mouseenter', () => showNode(node));
        node.addEventListener('mouseleave', hideNode);
        node.addEventListener('focus', () => showNode(node));
        node.addEventListener('blur', hideNode);
      });
      // A row outlives a background refresh (GP-404), so it reads its transaction when used, not when bound.
      const transactionOf = (row) => modelTransactions().find((item) => item.id === row.dataset.fnTransaction);
      // A phone row already shows its state and date; a tap opens the project rather than a hover card.
      const phone = isPhone();
      scope.querySelectorAll('[data-fn-transaction]').forEach((row) => {
        if (!phone) {
          row.addEventListener('mouseenter', () => showTransactionDetail(row, transactionOf(row)));
          row.addEventListener('mouseleave', hideTransactionDetail);
          row.addEventListener('focus', () => showTransactionDetail(row, transactionOf(row)));
          row.addEventListener('blur', hideTransactionDetail);
        }
        row.addEventListener('click', () => { const transaction = transactionOf(row); if (transaction?.projectId) openProject(transaction.projectId); });
      });
    }

    async function load(options = {}){
      if(!state.view){render();return;}
      const token = ++state.loadToken;
      state.loading = true;
      state.error = null;
      if (!options.silent) render();
      try {
        if (!state.orgId) throw new Error('An organization is required to load financials.');
        if (!window.FinancialsAPI) throw new Error('The Financials API is unavailable.');
        const selectedRange = range();
        const currentCursor = options.append ? clean(state.data?.nextCursor) : '';
        const query = {
          from:dateKey(selectedRange.start), through:dateKey(selectedRange.end), cursor:currentCursor,
          limit:state.view === 'cashflow' ? 100 : 50,
          clearing_hours:state.clearingHours, opening_balance_cents:state.openingBalance,
          ...(state.view === 'cashflow' ? { today:dateKey(new Date()) } : {}),
          ...filterQuery()
        };
        if (state.view === 'payouts') {
          if (!window.PaymentsAPI?.payments?.reconciliation) throw new Error('The Payments API is unavailable.');
          if (state.data?.kind === 'payouts') state.widget?.instance?.refresh?.();
          const result = await window.PaymentsAPI.payments.reconciliation(state.orgId);
          if (state.destroyed || token !== state.loadToken) return;
          state.data = {
            kind:'payouts',
            totals:object(result.totals),
            uncleared:array(result.uncleared),
            cleared:array(result.cleared)
          };
          state.loadedAt = Date.now();
          return;
        }
        if (state.view === 'receipts') {
          if (!window.PaymentsAPI?.receipts?.listFor) throw new Error('The Payments API is unavailable.');
          // Project names come from the project list, once per visit (the receipts list names only the project id).
          const [result, projects] = await Promise.all([
            window.PaymentsAPI.receipts.listFor(state.orgId, { kind:'organization', id:state.orgId }),
            state.projectsById && !options.reloadProjects ? Promise.resolve(null) : (window.PlatformAPI?.projects?.list?.(state.orgId) || Promise.resolve(null)).catch((error) => { logSourceSkip('projects', error); return null; })
          ]);
          if (state.destroyed || token !== state.loadToken) return;
          if (projects) {
            state.projectsById = {};
            array(projects.documents).forEach((document) => {
              const data = object(document?.data && typeof document.data === 'object' ? document.data : document);
              const id = clean(data.platform_project_id || data.id || document?.id);
              if (id) state.projectsById[id] = { title:clean(data.title || data.project_title || data.project_name), address:clean(data.address || data.project_address), customer_name:clean(data.customer_name || data.primary_contact_name) };
            });
          }
          state.data = { kind:'receipts', receipts:array(result?.receipts), projectsById:state.projectsById || {} };
          state.loadedAt = Date.now();
          return;
        }
        // The Invoices app reads and refreshes its own data (GP-532).
        if (state.view === 'invoices') {
          state.data = { kind:'invoices' };
          state.loadedAt = Date.now();
          return;
        }
        if (state.view === 'disputes') {
          // The widget loads its own data; a refresh reaches it.
          if (state.data?.kind === state.view) state.widget?.instance?.refresh?.();
          state.data = { kind:state.view };
          state.loadedAt = Date.now();
          return;
        }
        const result = state.view === 'cashflow'
          ? await window.FinancialsAPI.cashFlow(state.orgId, query)
          : await window.FinancialsAPI.projects(state.orgId, query);
        if (state.destroyed || token !== state.loadToken) return;
        if (state.view === 'cashflow') {
          const page = object(result.transactions);
          const incoming = array(page.items).map(apiTransaction);
          state.data = {
            kind:'cashflow', totals:object(result.totals), series:array(result.series).map(apiSeriesItem),
            transactions:options.append ? [...array(state.data?.transactions), ...incoming] : incoming,
            transactionCount:number(page.count), hasMore:page.has_more === true, nextCursor:clean(page.next_cursor),
            payrollIncluded:result.payroll_included !== false, asOf:result.as_of
          };
        } else {
          const page = object(result.projects);
          const incoming = array(page.items);
          state.data = {
            kind:'projects', totals:object(result.totals), cycles:array(result.cycles),
            projects:options.append ? [...array(state.data?.projects), ...incoming] : incoming,
            hasMore:page.has_more === true, nextCursor:clean(page.next_cursor), asOf:result.as_of
          };
        }
        state.loadedAt = Date.now();
      } catch (error) {
        if (state.destroyed || token !== state.loadToken) return;
        state.error = error;
      } finally {
        // A background read that fails keeps what is drawn; the next tick tries again.
        if (!state.destroyed && token === state.loadToken) { state.loading = false; if (options.background && state.data) { state.error = null; refreshInPlace(); } else render(); }
      }
    }

    const unregisterRoute = window.Portal?.navigation?.registerHandler?.(`financials-route:${context.instanceId || 'main'}`, {
      priority:410,
      immediate:true,
      apply(nextRoute){
        if (context.params?.standalone || nextRoute.tab !== 'financials') return;
        const nextView = normalizeView(window.AppChrome.resolve('financials',legacyView(nextRoute.financialView),context));
        const nextGrain = ['day','week','month'].includes(clean(nextRoute.financialGrain)) ? clean(nextRoute.financialGrain) : 'month';
        const nextAnchor = /^\d{4}-\d{2}-\d{2}$/.test(clean(nextRoute.financialDate)) ? dayStart(nextRoute.financialDate) : state.anchor;
        const changed = state.view !== nextView || state.grain !== nextGrain || dateKey(state.anchor) !== dateKey(nextAnchor);
        state.view = nextView;
        state.grain = nextGrain;
        state.anchor = nextAnchor;
        if (changed && state.data) { state.data = null; load(); }
      }
    });

    const refreshEvents = ['fm:projects:refresh','fm:calendar:refresh','fm:dashboard:refresh','fm:payroll:updated','fm:money:updated'];
    const scheduleRefresh = () => { if (state.active && !state.loading) load({ silent:true, background:!!state.data }); };
    const onLayout=()=>{if(context.params?.standalone)return;const next=normalizeView(window.AppChrome.resolve('financials',legacyView(window.Portal?.navigation?.read?.().financialView),context));if(next!==state.view){state.view=next;state.data=null;void load();}else render();};
    window.addEventListener('fm:app-placements:updated',onLayout);
    // GP-474: a view pinned to the left column on its own leaves the strip, and stands alone when opened from its pin.
    window.addEventListener('fm:app-subviews:updated',onLayout);
    const refreshTimer=setInterval(()=>{if(!document.hidden && !root.contains(document.activeElement))scheduleRefresh();},30000);
    refreshEvents.forEach((name) => window.addEventListener(name, scheduleRefresh));
    // Capabilities can resolve after mount; re-normalize the requested view so
    // a direct link to the Payouts view survives the async capability load,
    // and re-render so the tab button appears/disappears.
    const onCapabilitiesUpdated = () => {
      if (state.destroyed) return;
      const wanted = normalizeView(context.params?.standalone || window.AppChrome.resolve('financials',legacyView((window.Portal?.navigation?.read?.() || {}).financialView),context));
      if (wanted !== state.view) { state.view = wanted; state.data = null; load(); return; }
      if (state.data) render();
    };
    window.addEventListener('fm:capabilities:updated', onCapabilitiesUpdated);
    // The filter panel closes on a click anywhere else.
    const onPointerDown = (event) => {
      if (!state.filtersOpen || event.target.closest?.('[data-fn-filter-panel],[data-fn-filters-toggle]')) return;
      state.filtersOpen = false;
      root.querySelector('[data-fn-filter-panel]')?.setAttribute('hidden', '');
      root.querySelector('[data-fn-filters-toggle]')?.setAttribute('aria-expanded', 'false');
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    // Crossing the phone width swaps layouts (a rotated tablet, a resized window).
    const onPhoneChange = () => { if (!state.destroyed && state.data) render(); };
    phoneQuery?.addEventListener?.('change', onPhoneChange);
    load();

    return {
      destroy(){ state.settingsModal?.close(); state.widget?.instance?.destroy?.(); state.widget = null; window.removeEventListener('fm:app-placements:updated',onLayout); window.removeEventListener('fm:app-subviews:updated',onLayout); clearInterval(refreshTimer); state.destroyed = true; state.loadToken++; unregisterRoute?.(); refreshEvents.forEach((name) => window.removeEventListener(name, scheduleRefresh)); window.removeEventListener('fm:capabilities:updated', onCapabilitiesUpdated); document.removeEventListener('pointerdown', onPointerDown, true); phoneQuery?.removeEventListener?.('change', onPhoneChange); root.innerHTML = ''; },
      setActive(active){ state.active = !!active; if (state.widget?.view === 'invoices') state.widget.instance?.setActive?.(state.active); if (active && Date.now() - state.loadedAt > 60_000 && !state.loading) load({ silent:!!state.data, background:!!state.data }); },
      update(nextContext = {}){ const nextOrg = clean(nextContext.orgId || nextContext.currentUser?.organization_id); if (nextOrg && nextOrg !== state.orgId) { state.orgId = nextOrg; state.data = null; load(); } },
      refresh(){ return load(); }
    };
  }

  runtime.registerApp({
    id:'portal.financials',
    package:'financials',
    kind:'portal_tab',
    title:(globalThis.PlatformLanguage?.text("financials","m_187b087cb700ce","Financials") ?? "Financials"),
    label:(globalThis.PlatformLanguage?.text("financials","m_187b087cb700ce","Financials") ?? "Financials"),
    icon:'fa-chart-line',
    order:52,
    surfaces:['portal_tab'],
    regions:['main'],
    visible:true,
    fullBleed:true,
    mount:createApp
  });
  // GP-113: Reconcile is part of Payouts (old links to it land there); Receipts lists every receipt.
  const merchantProcessing = (context) => (context.capabilities?.current?.() || window.Portal?.capabilities?.current?.())?.effective_by_key?.['money.merchant_processing'] === true;
  // GP-532: Invoices is a Financials view wherever the company has invoices (the Invoices app's own switch).
  const invoicesOn = (context) => (context.capabilities?.current?.() || window.Portal?.capabilities?.current?.())?.effective_by_key?.['money.invoices'] === true;
  const moneyOn = () => (window.Portal?.appFlags || window.PlatformAPI?.appFlags)?.value?.('platform', 'money', true) !== false;
  window.AppChrome.registerGroup({id:'financials',parent:'portal.financials',routeParam:'financialView',title:(globalThis.PlatformLanguage?.text("financials","m_187b087cb700ce","Financials") ?? "Financials"),icon:'fa-chart-line',default:'projects',
    members:[{id:'projects',title:(globalThis.PlatformLanguage?.text("financials","m_b25e412b4ffbc5","Profitability") ?? "Profitability"),short:'Profit',icon:'fa-chart-line'},{id:'cashflow',title:(globalThis.PlatformLanguage?.text("financials","m_805ee16e5f3952","Cash flow") ?? "Cash flow"),icon:'fa-chart-area'},
      {id:'payouts',title:(globalThis.PlatformLanguage?.text("financials","m_e06874e8b912d9","Payouts") ?? "Payouts"),icon:'fa-building-columns'},
      {id:'invoices',title:(globalThis.PlatformLanguage?.text("financials","m_74b68c454b06a0","Invoices") ?? "Invoices"),icon:'fa-file-invoice-dollar',available:invoicesOn},
      {id:'receipts',title:(globalThis.PlatformLanguage?.text("financials","m_fc54001a0cc000","Receipts") ?? "Receipts"),icon:'fa-receipt',available:moneyOn},
      {id:'disputes',title:(globalThis.PlatformLanguage?.text("financials","m_9b7a2edd995dfe","Disputes") ?? "Disputes"),icon:'fa-scale-balanced',available:merchantProcessing}],
    mount:(view,context)=>createApp({...context,params:{...context.params,standalone:view}})});
})();

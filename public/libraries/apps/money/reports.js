/* public/libraries/apps/money/reports.js
 * The project Financials Reports view shared by Financials versions A, B and C (GP-607, GP-625):
 * window.FirstMateMoneyReports.
 *
 * A list of reports (cash flow, job cost, payments, expenses, labor). Picking one shows its data for the chosen dates
 * on screen: a chart, the key figures and the rows. Download makes that report a document (document type `report`,
 * config library template `tpl_money_report_table`: the figures and rows as tables) through the documents API and
 * opens its PDF; past reports stay listed. Nothing here fetches money data: a version hands over what it already
 * loaded (the payments project summary and events, invoices, payroll ledger and timesheets) through `ctx.data()`.
 *
 *   const handle = FirstMateMoneyReports.mount(element, {
 *     orgId, projectId, canGenerate,            // canGenerate: may make a report (manages money)
 *     data: () => ({ summary, events, invoices, labor, categoryLabel }),   // labor: { entries, shifts } or hidden
 *     toast: (title, ok) => {}
 *   });
 *   FirstMateMoneyReports.modalClass   // add to the version's dialog (size), e.g. `xwide ${modalClass}`
 *   FirstMateMoneyReports.report(kind, data, range)  // the report as data (tests)
 *
 * Its look is its own (`fmr-` classes, --fm-* tokens with light fallbacks, --primary), so it sits the same in every
 * version's dialog, and on a phone (the version's tray) it is one column with Download at the bottom.
 */
(function(){
  if (window.FirstMateMoneyReports) return;
  const rootWindow = window;
  const TEMPLATE_ID = 'tpl_money_report_table';
  const KINDS = ['cash_flow', 'job_cost', 'payments', 'expenses', 'labor'];
  const RANGES = ['all', 'month', '30', 'year', 'custom'];
  const UNPAID = ['failed', 'void', 'voided', 'cancelled', 'canceled', 'pending', 'processing', 'returned', 'requires_payment_method'];
  // What the view remembers per project while the page is open: the report, the dates, the past reports.
  const memory = new Map();

  const t = (key, fallback, values) => globalThis.PlatformLanguage?.text?.('money', `fmr_${key}`, fallback, values) ?? fallback;
  const clean = (...values) => { for (const value of values) { const text = String(value ?? '').trim(); if (text) return text; } return ''; };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const cents = (value) => { const number = Number(value); return Number.isFinite(number) ? Math.round(number) : 0; };
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US';
  function money(value, { compact = false } = {}){
    const amount = cents(value) / 100;
    if (compact && Math.abs(amount) >= 10000) return new Intl.NumberFormat(locale(), { style:'currency', currency:'USD', notation:'compact', maximumFractionDigits:1 }).format(amount);
    const whole = Math.abs(amount % 1) < 0.005;
    return new Intl.NumberFormat(locale(), { style:'currency', currency:'USD', minimumFractionDigits:whole ? 0 : 2, maximumFractionDigits:whole ? 0 : 2 }).format(amount);
  }
  const hours = (seconds) => `${(Math.max(0, seconds) / 3600).toLocaleString(locale(), { maximumFractionDigits:1 })} h`;
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  function parseDay(value){
    const text = clean(value);
    if (!text) return null;
    const only = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const date = only ? new Date(Number(only[1]), Number(only[2]) - 1, Number(only[3])) : new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const keyOf = (value) => { const date = parseDay(value); return date ? dayKey(date) : ''; };
  function shortDay(key, withYear = true){
    const date = parseDay(key);
    return date ? date.toLocaleDateString(locale(), withYear ? { month:'short', day:'numeric', year:'numeric' } : { month:'short', day:'numeric' }) : '';
  }

  // ---- Dates --------------------------------------------------------------------------------------------------

  function rangeDates(range = {}, today = new Date()){
    const preset = RANGES.includes(range.preset) ? range.preset : 'all';
    const now = dayKey(today);
    if (preset === 'month') return { from:`${now.slice(0, 7)}-01`, to:now };
    if (preset === 'year') return { from:`${now.slice(0, 4)}-01-01`, to:now };
    if (preset === '30') { const start = new Date(today); start.setDate(start.getDate() - 29); return { from:dayKey(start), to:now }; }
    if (preset === 'custom') return { from:keyOf(range.from), to:keyOf(range.to) };
    return { from:'', to:'' };
  }
  const inRange = (key, dates) => !!key && (!dates.from || key >= dates.from) && (!dates.to || key <= dates.to);
  function rangeLabel(dates){
    if (!dates.from && !dates.to) return t('all_time', 'All time');
    if (!dates.from) return `${t('through', 'Through')} ${shortDay(dates.to)}`;
    if (!dates.to) return `${t('since', 'Since')} ${shortDay(dates.from)}`;
    return `${shortDay(dates.from)} – ${shortDay(dates.to)}`;
  }

  // Bars over time: by week for a few weeks of dates, otherwise by month.
  function buckets(keys, dates){
    const sorted = keys.filter(Boolean).sort();
    const first = dates.from || sorted[0];
    const last = dates.to || dayKey(new Date());
    if (!first) return [];
    const start = parseDay(first), end = parseDay(last < first ? first : last);
    const weekly = (end - start) / 86400000 <= 62;
    const list = [];
    if (weekly) {
      const cursor = new Date(start);
      cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
      while (cursor <= end && list.length < 12) {
        const from = dayKey(cursor);
        cursor.setDate(cursor.getDate() + 7);
        const through = new Date(cursor); through.setDate(through.getDate() - 1);
        list.push({ from, to:dayKey(through), label:shortDay(from, false) });
      }
    } else {
      const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
      while (cursor <= end) {
        const from = dayKey(cursor);
        cursor.setMonth(cursor.getMonth() + 1);
        const through = new Date(cursor); through.setDate(0);
        list.push({ from, to:dayKey(through), label:new Date(from.slice(0, 4), Number(from.slice(5, 7)) - 1, 1).toLocaleDateString(locale(), { month:'short', year:'2-digit' }) });
      }
      while (list.length > 24) list.shift();
    }
    return list;
  }
  const bucketOf = (list, key) => list.find((bucket) => key >= bucket.from && key <= bucket.to);

  // ---- Reading what the version loaded -------------------------------------------------------------------------

  function sources(data = {}){
    const summary = data.summary || {};
    const label = typeof data.categoryLabel === 'function' ? data.categoryLabel : (id) => clean(id).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const payments = (Array.isArray(summary.payments) ? summary.payments : [])
      .filter((payment) => clean(payment.direction, 'inbound') === 'inbound' && !UNPAID.includes(clean(payment.status).toLowerCase()))
      .map((payment) => ({ key:keyOf(clean(payment.received_at, payment.settled_at, payment.created_at)), amount:cents(payment.amount_cents), method:clean(payment.method?.label, payment.method?.type, payment.kind).replace(/_/g, ' '), status:clean(payment.status, 'settled').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) }));
    const refunds = (Array.isArray(data.events) ? data.events : [])
      .filter((event) => clean(event.type, event.event_type) === 'payment.refunded')
      .map((event) => ({ key:keyOf(event.created_at), amount:Math.abs(cents(event.payload?.amount_cents)), reason:clean(event.payload?.reason) }))
      .filter((refund) => refund.amount);
    const expenses = (Array.isArray(summary.payables) ? summary.payables : [])
      .filter((expense) => !['void', 'voided'].includes(clean(expense.status).toLowerCase()))
      .map((expense) => {
        const kind = clean(expense.kind, 'other');
        return { key:keyOf(clean(expense.due_at, expense.created_at)), amount:Math.abs(cents(expense.amount_cents)), category:kind, categoryLabel:clean(label(kind), kind), title:clean(expense.payee_ref?.name, expense.vendor_ref?.name, expense.notes, label(kind)), status:clean(expense.status, 'open') };
      });
    const invoices = (Array.isArray(data.invoices) ? data.invoices : [])
      .filter((invoice) => !['void', 'voided', 'draft'].includes(clean(invoice.status).toLowerCase()))
      .map((invoice) => ({ key:keyOf(clean(invoice.issue_date, invoice.created_at)), amount:cents(invoice.total_cents) }));
    const labor = data.labor && Array.isArray(data.labor.entries || data.labor.shifts) && !data.labor.hidden && data.labor.available !== false && data.labor.status !== 'refused' ? data.labor : null;
    const revenue = cents(summary.projected_revenue_cents ?? summary.project_total_cents);
    return { summary, payments, refunds, expenses, invoices, labor, revenue, collectedAll:cents(summary.total_collected_cents) };
  }

  const sum = (list, field = 'amount') => list.reduce((total, item) => total + (item[field] || 0), 0);
  const groupBy = (list, keyFn) => { const map = new Map(); list.forEach((item) => { const key = keyFn(item); map.set(key, [...(map.get(key) || []), item]); }); return map; };

  // ---- Reports as data ----------------------------------------------------------------------------------------
  // Each report: { kind, title, icon, headline, figures:[{label, value, tone}], chart, rowsTitle, columns, rows, empty }.

  const DEFS = {
    cash_flow:{ icon:'fa-water', title:() => t('cash_flow', 'Cash flow') },
    job_cost:{ icon:'fa-scale-balanced', title:() => t('job_cost', 'Job cost') },
    payments:{ icon:'fa-arrow-down', title:() => t('payments', 'Payments') },
    expenses:{ icon:'fa-receipt', title:() => t('expenses', 'Expenses') },
    labor:{ icon:'fa-helmet-safety', title:() => t('labor', 'Labor') }
  };

  function report(kind, data, range){
    const dates = rangeDates(range);
    const src = sources(data);
    const def = DEFS[kind] || DEFS.cash_flow;
    const base = { kind:DEFS[kind] ? kind : 'cash_flow', title:def.title(), icon:def.icon, dates, period:rangeLabel(dates) };
    const built = (BUILDERS[base.kind])(src, dates);
    return { ...base, ...built };
  }

  const BUILDERS = {
    cash_flow(src, dates){
      const ins = src.payments.filter((p) => inRange(p.key, dates));
      const refunds = src.refunds.filter((r) => inRange(r.key, dates));
      const outs = src.expenses.filter((e) => inRange(e.key, dates));
      const moneyIn = sum(ins) - sum(refunds), moneyOut = sum(outs);
      const list = buckets([...ins, ...refunds, ...outs].map((item) => item.key), dates);
      let balance = 0;
      const series = list.map((bucket) => {
        const inside = (item) => item.key >= bucket.from && item.key <= bucket.to;
        const a = sum(ins.filter(inside)) - sum(refunds.filter(inside)), b = sum(outs.filter(inside));
        balance += a - b;
        return { label:bucket.label, from:bucket.from, in:a, out:b, net:a - b, balance };
      });
      return {
        headline:money(moneyIn - moneyOut, { compact:true }),
        figures:[{ label:t('money_in', 'Money in'), value:money(moneyIn) }, { label:t('money_out', 'Money out'), value:money(moneyOut) }, { label:t('net', 'Net'), value:money(moneyIn - moneyOut), tone:moneyIn - moneyOut < 0 ? 'bad' : 'good' }],
        chart:{ type:'flow', series },
        rowsTitle:t('by_period', 'By period'),
        columns:[['period', t('period', 'Period')], ['in', t('money_in', 'Money in')], ['out', t('money_out', 'Money out')], ['net', t('net', 'Net')], ['balance', t('balance', 'Balance')]],
        rows:series.filter((row) => row.in || row.out).map((row) => ({ period:row.label, in:money(row.in), out:money(row.out), net:money(row.net), balance:money(row.balance) })),
        empty:!ins.length && !outs.length && !refunds.length
      };
    },
    job_cost(src, dates){
      const outs = src.expenses.filter((e) => inRange(e.key, dates));
      const costs = sum(outs);
      const profit = src.revenue - costs;
      const groups = [...groupBy(outs, (e) => e.categoryLabel)].map(([label, items]) => ({ label, value:sum(items) })).sort((a, b) => b.value - a.value);
      return {
        headline:src.revenue ? `${Math.round((profit / src.revenue) * 100)}%` : money(costs, { compact:true }),
        figures:[{ label:t('contract', 'Contract'), value:money(src.revenue) }, { label:t('costs', 'Costs'), value:money(costs) }, { label:t('profit', 'Profit'), value:money(profit), tone:profit < 0 ? 'bad' : 'good' }, { label:t('margin', 'Margin'), value:src.revenue ? `${Math.round((profit / src.revenue) * 100)}%` : '—' }],
        chart:{ type:'split', total:Math.max(src.revenue, costs), parts:[...groups.map((group) => ({ label:group.label, value:group.value, tone:'cost' })), ...(profit > 0 ? [{ label:t('profit', 'Profit'), value:profit, tone:'profit' }] : [])], over:profit < 0 ? -profit : 0 },
        rowsTitle:t('costs_by_category', 'Costs by category'),
        columns:[['category', t('category', 'Category')], ['amount', t('amount', 'Amount')], ['share', t('of_contract', 'Of contract')]],
        rows:groups.map((group) => ({ category:group.label, amount:money(group.value), share:src.revenue ? `${Math.round((group.value / src.revenue) * 100)}%` : '—' })),
        empty:!src.revenue && !outs.length
      };
    },
    payments(src, dates){
      const ins = src.payments.filter((p) => inRange(p.key, dates)).sort((a, b) => b.key.localeCompare(a.key));
      const refunds = src.refunds.filter((r) => inRange(r.key, dates));
      const invoiced = sum(src.invoices.filter((i) => inRange(i.key, dates)));
      const list = buckets(ins.map((p) => p.key), dates);
      const series = list.map((bucket) => ({ label:bucket.label, from:bucket.from, value:sum(ins.filter((p) => p.key >= bucket.from && p.key <= bucket.to)) }));
      const outstanding = Math.max(0, src.revenue - src.collectedAll);
      return {
        headline:money(sum(ins), { compact:true }),
        figures:[{ label:t('collected', 'Collected'), value:money(sum(ins)) }, { label:t('invoiced', 'Invoiced'), value:money(invoiced) }, { label:t('refunded', 'Refunded'), value:money(sum(refunds)) }, { label:t('still_owed', 'Still owed'), value:money(outstanding), tone:outstanding ? 'warn' : '' }],
        chart:{ type:'bars', series },
        rowsTitle:t('payments_received', 'Payments received'),
        columns:[['date', t('date', 'Date')], ['method', t('method', 'Method')], ['status', t('status', 'Status')], ['amount', t('amount', 'Amount')]],
        rows:ins.map((p) => ({ date:shortDay(p.key), method:p.method || '—', status:p.status, amount:money(p.amount) })),
        empty:!ins.length && !refunds.length && !invoiced
      };
    },
    expenses(src, dates){
      const outs = src.expenses.filter((e) => inRange(e.key, dates)).sort((a, b) => b.key.localeCompare(a.key));
      const groups = [...groupBy(outs, (e) => e.categoryLabel)].map(([label, items]) => ({ label, value:sum(items), count:items.length })).sort((a, b) => b.value - a.value);
      return {
        headline:money(sum(outs), { compact:true }),
        figures:[{ label:t('total', 'Total'), value:money(sum(outs)) }, { label:t('entries', 'Entries'), value:String(outs.length) }, { label:t('largest', 'Largest'), value:groups[0] ? groups[0].label : '—' }],
        chart:{ type:'hbars', series:groups.map((group) => ({ label:group.label, value:group.value, note:money(group.value) })) },
        rowsTitle:t('expense_entries', 'Entries'),
        columns:[['date', t('date', 'Date')], ['title', t('expense', 'Expense')], ['category', t('category', 'Category')], ['amount', t('amount', 'Amount')]],
        rows:outs.map((e) => ({ date:shortDay(e.key), title:e.title, category:e.categoryLabel, amount:money(e.amount) })),
        empty:!outs.length
      };
    },
    labor(src, dates){
      if (!src.labor) return { headline:'', figures:[], chart:null, columns:[], rows:[], empty:true, unavailable:true };
      const entries = (src.labor.entries || []).filter((entry) => inRange(keyOf(clean(entry.earned_at, entry.occurred_at, entry.work_date, entry.eligible_at, entry.created_at)), dates));
      const shifts = (src.labor.shifts || []).filter((shift) => inRange(keyOf(clean(shift.clock_in_at, shift.started_at, shift.start_at, shift.work_date, shift.date, shift.created_at)), dates));
      const commission = (entry) => clean(entry.kind) === 'commission' || clean(entry.subgroup) === 'commission';
      const counted = entries.filter((entry) => ['accrued', 'paid', 'approved'].includes(clean(entry.state, 'accrued')));
      const pay = sum(counted.filter((entry) => !commission(entry)).map((entry) => ({ amount:cents(entry.amount_cents) })));
      const commissions = sum(counted.filter(commission).map((entry) => ({ amount:cents(entry.amount_cents) })));
      const people = new Map();
      shifts.forEach((shift) => {
        const id = clean(shift.user_id, shift.user?.id);
        const person = people.get(id) || { name:clean(shift.user?.name, shift.user_name, id), seconds:0, shifts:0 };
        person.seconds += Math.max(0, Number(shift.worked_seconds || 0));
        person.shifts += 1;
        people.set(id, person);
      });
      const crew = [...people.values()].sort((a, b) => b.seconds - a.seconds);
      const seconds = crew.reduce((total, person) => total + person.seconds, 0);
      return {
        headline:hours(seconds),
        figures:[{ label:t('hours', 'Hours'), value:hours(seconds) }, { label:t('labor_pay', 'Labor pay'), value:money(pay) }, { label:t('commissions', 'Commissions'), value:money(commissions) }, { label:t('people', 'People'), value:String(crew.length) }],
        chart:{ type:'hbars', series:crew.map((person) => ({ label:person.name, value:person.seconds, note:hours(person.seconds) })) },
        rowsTitle:t('hours_by_person', 'Hours by person'),
        columns:[['person', t('person', 'Person')], ['shifts', t('shifts', 'Shifts')], ['hours', t('hours', 'Hours')]],
        rows:crew.map((person) => ({ person:person.name, shifts:String(person.shifts), hours:hours(person.seconds) })),
        empty:!shifts.length && !counted.length
      };
    }
  };

  // ---- Charts (SVG, brand colour) -----------------------------------------------------------------------------

  function niceMax(value){
    if (value <= 0) return 1;
    const step = Math.pow(10, Math.floor(Math.log10(value)));
    return [1, 2, 2.5, 5, 10].map((m) => m * step).find((m) => m >= value) || value;
  }

  // Drawn at the width it is shown at (chartWidth, measured by draw), so text and dots are never stretched.
  let chartWidth = 640;
  function columnChart(series, { flow = false } = {}){
    const W = chartWidth, H = W < 480 ? 180 : 220, L = 52, R = 8, T = 10, B = 24;
    const top = niceMax(Math.max(1, ...series.map((s) => flow ? Math.max(s.in, s.balance) : s.value)));
    const bottom = flow ? -niceMax(Math.max(0, ...series.map((s) => Math.max(s.out, -s.balance)))) || 0 : 0;
    const y = (v) => T + (top - v) / (top - bottom || 1) * (H - T - B);
    const band = (W - L - R) / Math.max(1, series.length);
    const bar = Math.max(4, Math.min(28, band * (flow ? .34 : .56)));
    const grid = [top, top / 2, 0, ...(bottom ? [bottom / 2, bottom] : [])];
    const ticks = grid.map((v) => `<g class="fmr-tick"><line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"${v === 0 ? ' class="zero"' : ''}/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${esc(money(v, { compact:true }))}</text></g>`).join('');
    const every = Math.ceil(series.length / 8);
    const marks = series.map((s, i) => {
      const cx = L + band * i + band / 2;
      const label = i % every === 0 ? `<text class="fmr-x" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(s.label)}</text>` : '';
      const rect = (x, v0, v1, cls) => { const a = y(Math.max(v0, v1)), b = y(Math.min(v0, v1)); return b - a < .5 ? '' : `<rect class="${cls}" x="${x}" y="${a}" width="${bar}" height="${b - a}" rx="3"/>`; };
      const tip = flow ? `${s.label}: ${t('in', 'in')} ${money(s.in)}, ${t('out', 'out')} ${money(s.out)}` : `${s.label}: ${money(s.value)}`;
      const body = flow ? rect(cx - bar - 1, 0, s.in, 'in') + rect(cx + 1, 0, -s.out, 'out') : rect(cx - bar / 2, 0, s.value, 'in');
      return `<g class="fmr-col" data-fm-tooltip="${esc(tip)}"><rect class="fmr-hit" x="${L + band * i}" y="${T}" width="${band}" height="${H - T - B}"/>${body}${label}</g>`;
    }).join('');
    const line = flow && series.length > 1 ? `<polyline class="fmr-line" points="${series.map((s, i) => `${(L + band * i + band / 2).toFixed(1)},${y(s.balance).toFixed(1)}`).join(' ')}"/>${series.map((s, i) => `<circle class="fmr-dot" cx="${(L + band * i + band / 2).toFixed(1)}" cy="${y(s.balance).toFixed(1)}" r="3.5"/>`).join('')}` : '';
    const legend = flow ? `<div class="fmr-legend"><span><i class="in"></i>${esc(t('money_in', 'Money in'))}</span><span><i class="out"></i>${esc(t('money_out', 'Money out'))}</span><span><i class="line"></i>${esc(t('running_balance', 'Running balance'))}</span></div>` : '';
    return `<svg class="fmr-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(series.map((s) => flow ? `${s.label} ${money(s.net)}` : `${s.label} ${money(s.value)}`).join(', '))}">${ticks}${marks}${line}</svg>${legend}`;
  }

  function barList(series){
    const top = Math.max(1, ...series.map((s) => s.value));
    return `<div class="fmr-hbars">${series.slice(0, 8).map((s) => `<div class="fmr-hbar" data-fm-tooltip="${esc(`${s.label}: ${s.note}`)}"><span>${esc(s.label)}</span><i style="--w:${(s.value / top).toFixed(4)}"></i><strong>${esc(s.note)}</strong></div>`).join('')}</div>`;
  }

  function splitChart(chart){
    const total = Math.max(1, chart.total);
    const parts = chart.parts.filter((p) => p.value > 0);
    const costShades = ['', 'b', 'c', 'd'];
    let costIndex = 0;
    return `<div class="fmr-split" role="img" aria-label="${esc(parts.map((p) => `${p.label} ${money(p.value)}`).join(', '))}">${parts.map((p) => `<i class="${p.tone} ${p.tone === 'cost' ? costShades[Math.min(3, costIndex++)] : ''}" style="--w:${(p.value / total).toFixed(4)}" data-fm-tooltip="${esc(`${p.label}: ${money(p.value)}`)}"></i>`).join('')}</div>
      <div class="fmr-legend">${(() => { costIndex = 0; return parts.map((p) => `<span><i class="${p.tone} ${p.tone === 'cost' ? costShades[Math.min(3, costIndex++)] : ''}"></i>${esc(p.label)} <b>${esc(money(p.value))}</b></span>`).join(''); })()}${chart.over ? `<span class="bad"><i class="over"></i>${esc(t('over_contract', 'Over the contract'))} <b>${esc(money(chart.over))}</b></span>` : ''}</div>`;
  }

  function chartHtml(chart){
    if (!chart) return '';
    if (chart.type === 'flow') return columnChart(chart.series, { flow:true });
    if (chart.type === 'bars') return columnChart(chart.series);
    if (chart.type === 'split') return splitChart(chart);
    if (chart.type === 'hbars') return barList(chart.series);
    return '';
  }

  // ---- The view -----------------------------------------------------------------------------------------------

  function view(projectId){
    if (!memory.has(projectId)) memory.set(projectId, { kind:'cash_flow', range:{ preset:'all', from:'', to:'' }, past:null, generating:false, made:'' });
    return memory.get(projectId);
  }

  function rangeLabelShort(preset){
    return { all:t('range_all', 'All time'), month:t('range_month', 'This month'), '30':t('range_30', '30 days'), year:t('range_year', 'This year'), custom:t('range_custom', 'Custom') }[preset];
  }

  function listHtml(mem, data, docsReady){
    const items = KINDS.map((kind) => {
      const r = report(kind, data, mem.range);
      return `<button type="button" class="fmr-item${mem.kind === kind ? ' on' : ''}" data-fmr-kind="${kind}" aria-pressed="${mem.kind === kind}"><span class="fmr-ico" aria-hidden="true"><i class="fas ${r.icon}"></i></span><span class="fmr-name">${esc(r.title)}</span><small>${esc(r.unavailable ? '' : r.headline)}</small></button>`;
    }).join('');
    const pastCount = Array.isArray(mem.past) ? mem.past.length : 0;
    const past = docsReady ? `<button type="button" class="fmr-item past${mem.kind === 'past' ? ' on' : ''}" data-fmr-kind="past" aria-pressed="${mem.kind === 'past'}"><span class="fmr-ico" aria-hidden="true"><i class="fas fa-clock-rotate-left"></i></span><span class="fmr-name">${esc(t('past', 'Downloaded'))}</span><small>${pastCount ? esc(String(pastCount)) : ''}</small></button>` : '';
    return `<nav class="fmr-list" aria-label="${esc(t('reports', 'Reports'))}">${items}${past}</nav>`;
  }

  function rangeHtml(mem){
    const dates = rangeDates(mem.range);
    return `<div class="fmr-range"><div class="fmr-chips" role="group" aria-label="${esc(t('dates', 'Dates'))}">${RANGES.map((preset) => `<button type="button" class="fmr-chip${mem.range.preset === preset ? ' on' : ''}" data-fmr-range="${preset}" aria-pressed="${mem.range.preset === preset}">${esc(rangeLabelShort(preset))}</button>`).join('')}</div>${mem.range.preset === 'custom'
      ? `<div class="fmr-dates"><label><span>${esc(t('from', 'From'))}</span><input type="date" data-fmr-from value="${esc(dates.from)}"></label><label><span>${esc(t('through_label', 'Through'))}</span><input type="date" data-fmr-to value="${esc(dates.to)}"></label></div>`
      : ''}</div>`;
  }

  function pastHtml(mem, ctx){
    const docsApi = rootWindow.DocumentsAPI;
    if (mem.past === null) return `<div class="fmr-state"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>${esc(t('loading', 'Loading…'))}</div>`;
    if (!mem.past.length) return `<div class="fmr-state"><i class="fas fa-file-pdf" aria-hidden="true"></i>${esc(t('no_past', 'Reports you download are kept here.'))}</div>`;
    return `<div class="fmr-past">${mem.past.map((doc) => `<a class="fmr-doc" href="${esc(docsApi.documents.pdfUrl(ctx.orgId, clean(doc.id)))}" target="_blank" rel="noopener"><span class="fmr-ico" aria-hidden="true"><i class="fas fa-file-pdf"></i></span><span><strong>${esc(clean(doc.title, t('report', 'Report')))}</strong><small>${esc(new Date(doc.created_at).toLocaleString(locale(), { month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit' }))}</small></span><i class="fas fa-download" aria-hidden="true"></i></a>`).join('')}</div>`;
  }

  function paneHtml(mem, ctx){
    if (mem.kind === 'past') {
      return `<div class="fmr-head"><div><h3>${esc(t('past', 'Downloaded'))}</h3><p>${esc(t('past_note', 'Every report made for this project, newest first.'))}</p></div></div>${pastHtml(mem, ctx)}`;
    }
    const r = report(mem.kind, ctx.data(), mem.range);
    const docsReady = !!rootWindow.DocumentsAPI;
    const download = ctx.canGenerate && docsReady && !r.unavailable && !r.empty
      ? `<div class="fmr-download">${mem.made ? `<a class="fmr-made" href="${esc(rootWindow.DocumentsAPI.documents.pdfUrl(ctx.orgId, mem.made))}" target="_blank" rel="noopener"><i class="fas fa-check" aria-hidden="true"></i>${esc(t('open_pdf', 'Open PDF'))}</a>` : ''}<button type="button" class="fmr-btn primary" data-fmr-download ${mem.generating ? 'disabled' : ''}><i class="fas ${mem.generating ? 'fa-circle-notch fa-spin' : 'fa-download'}" aria-hidden="true"></i>${esc(mem.generating ? t('making', 'Making PDF…') : t('download', 'Download PDF'))}</button></div>`
      : '';
    const body = r.unavailable
      ? `<div class="fmr-state"><i class="fas fa-lock" aria-hidden="true"></i>${esc(t('labor_unavailable', 'Payroll and the time clock are not available to you for this project.'))}</div>`
      : r.empty
        ? `<div class="fmr-state"><i class="fas fa-chart-column" aria-hidden="true"></i>${esc(t('empty', 'Nothing in these dates.'))}</div>`
        : `<div class="fmr-figs n${r.figures.length}">${r.figures.map((f) => `<div class="fmr-fig ${f.tone || ''}"><span>${esc(f.label)}</span><strong>${esc(f.value)}</strong></div>`).join('')}</div>
          ${r.chart && (r.chart.series ? r.chart.series.length : true) ? `<div class="fmr-chart">${chartHtml(r.chart)}</div>` : ''}
          ${r.rows.length ? `<div class="fmr-table-wrap"><div class="fmr-label">${esc(r.rowsTitle)}</div><table class="fmr-table"><thead><tr>${r.columns.map(([key, label], i) => `<th${i && i === r.columns.length - 1 ? ' class="num"' : ''}>${esc(label)}</th>`).join('')}</tr></thead><tbody>${r.rows.slice(0, 200).map((row) => `<tr>${r.columns.map(([key], i) => `<td${i && i === r.columns.length - 1 ? ' class="num"' : ''}>${esc(row[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}`;
    return `<div class="fmr-head"><div><h3>${esc(r.title)}</h3><p>${esc(r.period)}</p></div></div>${rangeHtml(mem)}${body}${download}`;
  }

  function draw(root, ctx, { list = true } = {}){
    const mem = view(ctx.projectId);
    const data = ctx.data();
    if (list) root.querySelector('[data-fmr-list]').innerHTML = listHtml(mem, data, !!rootWindow.DocumentsAPI);
    else root.querySelectorAll('[data-fmr-kind]').forEach((button) => { const on = button.dataset.fmrKind === mem.kind; button.classList.toggle('on', on); button.setAttribute('aria-pressed', String(on)); });
    const pane = root.querySelector('[data-fmr-pane]');
    const style = getComputedStyle(pane);
    const inner = pane.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0) - 26;
    if (inner > 0) chartWidth = Math.max(260, Math.round(inner));
    pane.innerHTML = paneHtml(mem, ctx);
    pane.scrollTop = 0;
  }

  async function loadPast(root, ctx){
    const docsApi = rootWindow.DocumentsAPI;
    const mem = view(ctx.projectId);
    if (!docsApi) { mem.past = []; return; }
    try {
      const result = await docsApi.documents.listForProject(ctx.orgId, ctx.projectId, { document_type:'report' });
      mem.past = (result?.documents || result?.items || []).filter((doc) => clean(doc.document_type) === 'report').sort((a, b) => clean(b.created_at).localeCompare(clean(a.created_at)));
    } catch {
      mem.past = [];
    }
    if (root.isConnected) draw(root, ctx);
  }

  async function download(root, ctx){
    const docsApi = rootWindow.DocumentsAPI;
    const mem = view(ctx.projectId);
    if (!docsApi || mem.generating || !ctx.canGenerate) return;
    const r = report(mem.kind, ctx.data(), mem.range);
    mem.generating = true;
    mem.made = '';
    if (root.isConnected) draw(root, ctx, { list:false });
    const today = new Date().toLocaleDateString(locale());
    const title = `${r.title} (${r.period}) — ${today}`;
    const period = { ...(r.dates.from ? { period_from:r.dates.from } : {}), ...(r.dates.to ? { period_to:r.dates.to } : {}) };
    const tableParams = {
      report_title:r.title, report_kind:r.kind, coverage_label:r.period, generated_at:new Date().toISOString(), ...period,
      figure_columns:[{ key:'label', label:t('figure', 'Figure') }, { key:'value', label:t('value', 'Value') }],
      figures:r.figures.map((f) => ({ label:f.label, value:f.value })),
      rows_title:r.rowsTitle || '', columns:r.columns.map(([key, label]) => ({ key, label })), rows:r.rows
    };
    try {
      let created;
      try {
        created = await docsApi.documents.createForProject(ctx.orgId, ctx.projectId, { document_type:'report', template_id:TEMPLATE_ID, title, params:tableParams });
      } catch (error) {
        // Without the report table template (an older library) the project's job cost report is still made.
        if (error?.status !== 404 && !/template/i.test(clean(error?.data?.error, error?.data?.code))) throw error;
        console.warn('Financial report template unavailable; making the job cost report', error);
        created = await docsApi.documents.createForProject(ctx.orgId, ctx.projectId, { document_type:'report', title, params:{ report_title:`${r.title} (${r.period})`, ...period } });
      }
      const documentId = clean(created?.document?.id);
      if (documentId) await docsApi.documents.issue(ctx.orgId, documentId, {});
      mem.made = documentId;
      ctx.toast?.(t('made', 'Report ready.'), true);
      if (documentId) rootWindow.open?.(docsApi.documents.pdfUrl(ctx.orgId, documentId), '_blank', 'noopener');
    } catch (error) {
      ctx.toast?.(clean(error?.message) || t('failed', 'The report could not be made.'), false);
    }
    mem.generating = false;
    mem.past = null;
    if (root.isConnected) draw(root, ctx);
    void loadPast(root, ctx);
  }

  function mount(element, ctx){
    if (!element || !ctx?.projectId) return { destroy(){} };
    injectCSS(element.ownerDocument || document);
    const mem = view(ctx.projectId);
    if (mem.kind !== 'past' && !KINDS.includes(mem.kind)) mem.kind = 'cash_flow';
    element.innerHTML = `<div class="fmr" data-fmr-root><div class="fmr-side" data-fmr-list></div><div class="fmr-pane" data-fmr-pane></div></div>`;
    const root = element.querySelector('[data-fmr-root]');
    draw(root, ctx);
    root.addEventListener('click', (event) => {
      const kind = event.target.closest('[data-fmr-kind]');
      if (kind) { mem.kind = kind.dataset.fmrKind; mem.made = ''; draw(root, ctx, { list:false }); kind.scrollIntoView?.({ block:'nearest', inline:'nearest' }); return; }
      const range = event.target.closest('[data-fmr-range]');
      if (range) {
        const preset = range.dataset.fmrRange;
        if (preset === 'custom' && mem.range.preset !== 'custom') { const dates = rangeDates(mem.range); mem.range = { preset, from:dates.from, to:dates.to || dayKey(new Date()) }; }
        else mem.range = { ...mem.range, preset };
        mem.made = '';
        draw(root, ctx);
        return;
      }
      if (event.target.closest('[data-fmr-download]')) void download(root, ctx);
    });
    root.addEventListener('change', (event) => {
      if (!event.target.matches('[data-fmr-from],[data-fmr-to]')) return;
      mem.range = { ...mem.range, [event.target.matches('[data-fmr-from]') ? 'from' : 'to']:clean(event.target.value) };
      mem.made = '';
      draw(root, ctx);
    });
    void loadPast(root, ctx);
    return { destroy(){ element.innerHTML = ''; } };
  }

  // ---- Look ---------------------------------------------------------------------------------------------------

  const modalClass = 'fmr-modal';
  function injectCSS(doc){
    if (!doc?.head || doc.getElementById('fmr-css')) return;
    const style = doc.createElement('style');
    style.id = 'fmr-css';
    style.textContent = `
      .fmr{--fmr-brand:var(--primary,#2563eb);display:grid;grid-template-columns:212px minmax(0,1fr);height:100%;min-height:0;color:var(--fm-text,#101828);font-size:13px}
      .fmr-side{border-right:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface-2,#fcfcfd);overflow:auto;min-height:0;padding:10px}
      .fmr-list{display:flex;flex-direction:column;gap:2px}
      .fmr-item{all:unset;box-sizing:border-box;display:grid;grid-template-columns:30px minmax(0,1fr);grid-template-rows:auto auto;column-gap:10px;align-items:center;padding:8px 10px;border-radius:10px;cursor:pointer;color:var(--fm-text,#101828)}
      .fmr-item:hover{background:var(--fm-hover,#f2f4f7)}
      .fmr-item:focus-visible{outline:2px solid var(--fmr-brand);outline-offset:-2px}
      .fmr-item.on{background:var(--fm-surface,#fff);box-shadow:0 0 0 1px var(--fm-border,#eaecf0),0 1px 2px rgba(16,24,40,.06)}
      .fmr-item .fmr-ico{grid-row:1 / span 2}
      .fmr-item.past{margin-top:8px;position:relative}
      .fmr-item.past::before{content:"";position:absolute;left:10px;right:10px;top:-5px;border-top:1px solid var(--fm-border,#eaecf0)}
      .fmr-name{font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmr-item small{color:var(--fm-text-3,#667085);font-size:12px;font-variant-numeric:tabular-nums;min-height:14px}
      .fmr-ico{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;background:var(--fm-brand-soft,color-mix(in srgb,var(--fmr-brand) 10%,transparent));color:var(--primary-readable,var(--fmr-brand));font-size:13px}
      .fmr-item.on .fmr-ico{background:var(--fmr-brand);color:var(--on-primary,#fff)}
      .fmr-pane{overflow:auto;min-height:0;padding:18px 20px 0;display:flex;flex-direction:column;gap:14px}
      .fmr-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
      .fmr-head h3{margin:0;font-size:17px;font-weight:750;letter-spacing:-.01em}
      .fmr-head p{margin:2px 0 0;color:var(--fm-text-3,#667085);font-size:12.5px}
      .fmr-range{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
      .fmr-chips{display:flex;gap:4px;padding:3px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7);overflow-x:auto;scrollbar-width:none;max-width:100%}
      .fmr-chips::-webkit-scrollbar{display:none}
      .fmr-chip{all:unset;flex:none;padding:5px 11px;border-radius:7px;font-size:12.5px;font-weight:600;color:var(--fm-text-2,#475467);cursor:pointer;white-space:nowrap}
      .fmr-chip:hover{color:var(--fm-text,#101828)}
      .fmr-chip:focus-visible{outline:2px solid var(--fmr-brand)}
      .fmr-chip.on{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 1px 2px rgba(16,24,40,.1)}
      .fmr-dates{display:flex;gap:8px}
      .fmr-dates label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--fm-text-3,#667085)}
      .fmr-dates input{font:inherit;font-size:12.5px;color:var(--fm-text,#101828);background:var(--fm-surface,#fff);border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;padding:4px 8px;height:30px;box-sizing:border-box;color-scheme:light dark}
      .fmr-figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
      .fmr-fig{padding:10px 12px;border-radius:12px;background:var(--fm-surface-2,#f9fafb);border:1px solid var(--fm-border,#eaecf0);min-width:0}
      .fmr-fig span{display:block;font-size:11.5px;font-weight:600;color:var(--fm-text-3,#667085);text-transform:uppercase;letter-spacing:.04em}
      .fmr-fig strong{display:block;margin-top:2px;font-size:19px;font-weight:750;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmr-fig.good strong{color:var(--fm-success,#067647)}
      .fmr-fig.bad strong{color:var(--fm-danger,#d92d20)}
      .fmr-fig.warn strong{color:var(--fm-warning,#b54708)}
      .fmr-chart{border:1px solid var(--fm-border,#eaecf0);border-radius:12px;padding:12px 12px 8px;background:var(--fm-surface,#fff)}
      .fmr-svg{display:block;max-width:100%;height:auto;overflow:visible}
      .fmr-tick line{stroke:var(--fm-border,#eaecf0);stroke-width:1;vector-effect:non-scaling-stroke}
      .fmr-tick line.zero{stroke:var(--fm-border-strong,#d0d5dd)}
      .fmr-tick text,.fmr-x{fill:var(--fm-text-3,#667085);font-size:10.5px;font-variant-numeric:tabular-nums}
      .fmr-hit{fill:transparent}
      .fmr-col:hover .fmr-hit{fill:var(--fm-hover,rgba(16,24,40,.04))}
      .fmr-col rect.in{fill:var(--fmr-brand)}
      .fmr-col rect.out{fill:var(--fm-text-4,#98a2b3)}
      .fmr-line{fill:none;stroke:var(--fm-text,#101828);stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round}
      .fmr-dot{fill:var(--fm-text,#101828);stroke:var(--fm-surface,#fff);stroke-width:2;vector-effect:non-scaling-stroke}
      .fmr-legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:8px;font-size:12px;color:var(--fm-text-2,#475467)}
      .fmr-legend span{display:inline-flex;align-items:center;gap:6px}
      .fmr-legend b{font-weight:650;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
      .fmr-legend span.bad b{color:var(--fm-danger,#d92d20)}
      .fmr-legend i{width:10px;height:10px;border-radius:3px;background:var(--fmr-brand)}
      .fmr-legend i.out{background:var(--fm-text-4,#98a2b3)}
      .fmr-legend i.line{height:2px;border-radius:1px;background:var(--fm-text,#101828)}
      .fmr-split{display:flex;gap:2px;height:28px;border-radius:8px;overflow:hidden;background:var(--fm-surface-3,#f2f4f7)}
      .fmr-split i{flex:var(--w) 1 0;min-width:3px}
      .fmr-split i.cost,.fmr-legend i.cost{background:var(--fm-text-3,#667085)}
      .fmr-split i.cost.b,.fmr-legend i.cost.b{background:var(--fm-text-4,#98a2b3)}
      .fmr-split i.cost.c,.fmr-legend i.cost.c{background:var(--fm-border-strong,#c4cad4)}
      .fmr-split i.cost.d,.fmr-legend i.cost.d{background:var(--fm-border,#dde1e7)}
      .fmr-split i.profit,.fmr-legend i.profit{background:var(--fmr-brand)}
      .fmr-legend i.over{background:var(--fm-danger,#d92d20)}
      .fmr-hbars{display:flex;flex-direction:column;gap:8px}
      .fmr-hbar{display:grid;grid-template-columns:minmax(80px,150px) minmax(0,1fr) auto;align-items:center;gap:10px;font-size:12.5px}
      .fmr-hbar span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--fm-text-2,#475467)}
      .fmr-hbar i{height:12px;border-radius:0 4px 4px 0;background:var(--fmr-brand);width:calc(var(--w) * 100%);min-width:3px}
      .fmr-hbar strong{font-weight:650;font-variant-numeric:tabular-nums}
      .fmr-label{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.05em;color:var(--fm-text-3,#667085);margin:0 0 6px}
      .fmr-table{width:100%;border-collapse:collapse;font-size:12.5px}
      .fmr-table th{text-align:left;font-weight:600;color:var(--fm-text-3,#667085);padding:6px 8px;border-bottom:1px solid var(--fm-border,#eaecf0);white-space:nowrap}
      .fmr-table td{padding:7px 8px;border-bottom:1px solid var(--fm-border,#f2f4f7);font-variant-numeric:tabular-nums}
      .fmr-table .num{text-align:right;white-space:nowrap}
      .fmr-table tr:last-child td{border-bottom:0}
      .fmr-state{display:flex;flex-direction:column;align-items:center;gap:8px;padding:40px 12px;color:var(--fm-text-3,#667085);text-align:center}
      .fmr-state i{font-size:20px;opacity:.7}
      .fmr-download{position:sticky;bottom:0;margin-top:auto;display:flex;justify-content:flex-end;align-items:center;gap:12px;padding:12px 0 16px;background:linear-gradient(to bottom,transparent,var(--fm-surface,#fff) 30%)}
      .fmr-btn{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:8px;height:36px;padding:0 16px;border-radius:10px;font-weight:650;font-size:13px;cursor:pointer}
      .fmr-btn.primary{background:var(--fmr-brand);color:var(--on-primary,#fff)}
      .fmr-btn.primary:hover{filter:brightness(.95)}
      .fmr-btn:focus-visible{outline:2px solid var(--fmr-brand);outline-offset:2px}
      .fmr-btn[disabled]{opacity:.6;cursor:default}
      .fmr-made{display:inline-flex;align-items:center;gap:6px;font-weight:600;color:var(--primary-readable,var(--fmr-brand));text-decoration:none}
      .fmr-past{display:flex;flex-direction:column;gap:2px;padding-bottom:16px}
      .fmr-doc{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;text-decoration:none;color:inherit}
      .fmr-doc:hover{background:var(--fm-hover,#f2f4f7)}
      .fmr-doc strong{display:block;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmr-doc small{color:var(--fm-text-3,#667085);font-size:12px}
      .fmr-doc>i{color:var(--fm-text-3,#667085)}
      @container (min-width:641px){
        .fmr-modal{height:min(700px,100%)}
        .fmr-modal>[class$="modal-body"]{flex:1 1 auto;padding:0;overflow:hidden;display:block}
        .fmr-modal>[class$="modal-body"]>div{height:100%}
      }
      /* Phone (the dialog is the version's tray): the reports are a row of tabs over one column that scrolls, with
         Download kept at the bottom. */
      @container (max-width:640px){
        .fmr-modal{height:calc(100% - 28px)}
        .fmr-modal>[class$="modal-body"]{padding:0;gap:0}
        .fmr{display:block;height:auto}
        .fmr-side{position:sticky;top:0;z-index:2;border-right:0;border-bottom:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface,#fff);padding:6px 12px 8px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;touch-action:pan-x}
        .fmr-side::-webkit-scrollbar{display:none}
        .fmr-list{flex-direction:row;gap:6px}
        .fmr-item{display:flex;gap:6px;padding:7px 12px;border-radius:999px;flex:none;box-shadow:0 0 0 1px var(--fm-border,#eaecf0)}
        .fmr-item .fmr-ico{width:auto;height:auto;background:none;color:var(--fm-text-3,#667085)}
        .fmr-item small{display:none}
        .fmr-item.on{background:var(--fmr-brand);color:var(--on-primary,#fff);box-shadow:none}
        .fmr-item.on .fmr-ico{background:none;color:inherit}
        .fmr-item.past{margin:0 0 0 6px}
        .fmr-item.past::before{display:none}
        .fmr-pane{overflow:visible;padding:14px 14px 0;gap:12px}
        .fmr-figs{grid-template-columns:repeat(2,minmax(0,1fr))}
        .fmr-figs.n3{grid-template-columns:repeat(3,minmax(0,1fr))}
        .fmr-fig{padding:9px 10px}
        .fmr-fig span{font-size:10.5px}
        .fmr-fig strong{font-size:16px}
        .fmr-dates{width:100%}
        .fmr-dates label{flex:1}
        .fmr-dates input{flex:1;min-width:0}
        .fmr-hbar{grid-template-columns:minmax(64px,96px) minmax(0,1fr) auto}
        .fmr-table th:nth-child(3):not(.num),.fmr-table td:nth-child(3):not(.num){display:none}
        .fmr-download{padding:10px 0 calc(14px + var(--fm-window-safe-bottom,0px))}
        .fmr-download .fmr-btn{flex:1;height:44px}
      }
    `;
    doc.head.appendChild(style);
  }

  window.FirstMateMoneyReports = { mount, report, rangeDates, modalClass, kinds:KINDS.slice(), templateId:TEMPLATE_ID };
})();

/* public/libraries/apps/stats/app.js
 * The Stats tab: configurable dashboard views rendered from cached warehouse
 * metrics, with the core assistant beside them in its standard workspace
 * (GP-311): ask questions, get charts in the conversation, edit dashboards by
 * talking. Each view has the person's own conversation (stats/assistant.ts).
 */
(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime || typeof runtime.registerApp !== 'function') return;

  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));

  // The tab's tour (config library guided_experience/stats.tab_tutorial): plays the first time Stats opens.
  const STATS_TOUR = 'stats.tab_tutorial';
  const SERIES_COLORS = ['#2e90fa', '#12b76a', '#7f56d9', '#f79009', '#f04438', '#0e7090', '#c11574', '#344054'];
  const VIEW_ICONS = ['fa-chart-line', 'fa-chart-column', 'fa-chart-pie', 'fa-coins', 'fa-trophy', 'fa-helmet-safety', 'fa-bullseye', 'fa-users', 'fa-phone', 'fa-calendar-days', 'fa-truck-fast', 'fa-star'];
  // The portal loads Font Awesome 6.0, which has no fa-sack-dollar (GP-131): views saved with it show this instead.
  const RETIRED_ICONS = { 'fa-sack-dollar': 'fa-coins' };
  const viewIcon = (icon) => { const name = clean(icon) || 'fa-chart-line'; return RETIRED_ICONS[name] || name; };
  const VIEW_COLORS = ['#175cd3', '#067647', '#6941c6', '#b42318', '#b54708', '#0e7090', '#344054', '#c11574'];
  // The periods offered for the dashboard and for each card (GP-487): the server's time presets (stats/metrics.ts).
  // "Last N months" are whole calendar months, so a monthly chart shows exactly N.
  // The menu groups them (GP-514): this and last week, month, quarter and year side by side, then the recent months,
  // then all time.
  const PERIOD_PAIRS = [['this_week', 'last_week'], ['this_month', 'last_month'], ['this_quarter', 'last_quarter'], ['this_year', 'last_year']];
  const RECENT_PERIODS = ['last_3_months', 'last_6_months', 'last_12_months'];
  const PERIODS = [...PERIOD_PAIRS.flat(), ...RECENT_PERIODS, 'all_time'];
  function recentLabel(key){
    switch (key) {
      case 'last_3_months': return (globalThis.PlatformLanguage?.text("stats","m_85984126c4b1a2","3 months") ?? "3 months");
      case 'last_6_months': return (globalThis.PlatformLanguage?.text("stats","m_6fdfbc2f933786","6 months") ?? "6 months");
      case 'last_12_months': return (globalThis.PlatformLanguage?.text("stats","m_3a0338940710cb","12 months") ?? "12 months");
      default: return periodLabel(key);
    }
  }
  function periodLabel(key){
    switch (clean(key)) {
      case 'today': return (globalThis.PlatformLanguage?.text("stats","m_23929ba4ba84dd","Today") ?? "Today");
      case 'yesterday': return (globalThis.PlatformLanguage?.text("stats","m_ae1f9fddc887d5","Yesterday") ?? "Yesterday");
      case 'this_week': return (globalThis.PlatformLanguage?.text("stats","m_c807cbebf700fa","This week") ?? "This week");
      case 'last_week': return (globalThis.PlatformLanguage?.text("stats","m_8d75295df080d3","Last week") ?? "Last week");
      case 'this_month': return (globalThis.PlatformLanguage?.text("stats","m_4a8cf7091436c0","This month") ?? "This month");
      case 'last_month': return (globalThis.PlatformLanguage?.text("stats","m_77283bd0ec1db8","Last month") ?? "Last month");
      case 'this_quarter': return (globalThis.PlatformLanguage?.text("stats","m_f4055bd12c16b3","This quarter") ?? "This quarter");
      case 'last_quarter': return (globalThis.PlatformLanguage?.text("stats","m_e6f3a5394b9dda","Last quarter") ?? "Last quarter");
      case 'this_year': return (globalThis.PlatformLanguage?.text("stats","m_79596d919b57f8","This year") ?? "This year");
      case 'last_year': return (globalThis.PlatformLanguage?.text("stats","m_02583e06a8924f","Last year") ?? "Last year");
      case 'last_7_days': return (globalThis.PlatformLanguage?.text("stats","m_c1e4d1e5a02b34","Last 7 days") ?? "Last 7 days");
      case 'last_30_days': return (globalThis.PlatformLanguage?.text("stats","m_f7935277bb452f","Last 30 days") ?? "Last 30 days");
      case 'last_90_days': return (globalThis.PlatformLanguage?.text("stats","m_e69dea7e249a5c","Last 90 days") ?? "Last 90 days");
      case 'last_180_days': return (globalThis.PlatformLanguage?.text("stats","m_18f9fe68d7a803","Last 180 days") ?? "Last 180 days");
      case 'last_365_days': return (globalThis.PlatformLanguage?.text("stats","m_f89523c307ec16","Last 365 days") ?? "Last 365 days");
      case 'last_3_months': return (globalThis.PlatformLanguage?.text("stats","m_a0d5f0358f976d","Last 3 months") ?? "Last 3 months");
      case 'last_6_months': return (globalThis.PlatformLanguage?.text("stats","m_38fc39ab8131c4","Last 6 months") ?? "Last 6 months");
      case 'last_12_months': return (globalThis.PlatformLanguage?.text("stats","m_8d1d4d426e3c63","Last 12 months") ?? "Last 12 months");
      case 'all_time': return (globalThis.PlatformLanguage?.text("stats","m_b74dcf2a6778d9","All time") ?? "All time");
      case 'custom': return (globalThis.PlatformLanguage?.text("stats","m_63015710e25101","Custom range") ?? "Custom range");
      case 'tomorrow': return (globalThis.PlatformLanguage?.text("stats","m_30ba130d2fab2a","Tomorrow") ?? "Tomorrow");
      case 'next_week': return (globalThis.PlatformLanguage?.text("stats","m_d9cb8275dfb52b","Next week") ?? "Next week");
      case 'next_month': return (globalThis.PlatformLanguage?.text("stats","m_5f5bc76acbb8de","Next month") ?? "Next month");
      case 'next_quarter': return (globalThis.PlatformLanguage?.text("stats","m_040a3b1e8a6a40","Next quarter") ?? "Next quarter");
      case 'next_year': return (globalThis.PlatformLanguage?.text("stats","m_517a7e8bb14802","Next year") ?? "Next year");
      case 'week_to_date': return (globalThis.PlatformLanguage?.text("stats","m_44d6043b8f65be","Week to date") ?? "Week to date");
      case 'month_to_date': return (globalThis.PlatformLanguage?.text("stats","m_d1d4b195a0d51c","Month to date") ?? "Month to date");
      case 'quarter_to_date': return (globalThis.PlatformLanguage?.text("stats","m_d6dd8c295ecb8a","Quarter to date") ?? "Quarter to date");
      case 'year_to_date': return (globalThis.PlatformLanguage?.text("stats","m_2f73a30d45c74a","Year to date") ?? "Year to date");
      default: return rollingLabel(clean(key)) || clean(key).replace(/_/g, ' ');
    }
  }
  // Any rolling window the server takes (GP-538): last_17_days, next_4_weeks, ...
  function rollingLabel(key){
    const match = key.match(/^(last|next)_(\d+)_(days|weeks|months|quarters|years)$/);
    if (!match) return '';
    const count = match[2];
    if (match[1] === 'next') {
      switch (match[3]) {
        case 'days': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_3ed81cfcaa1c4c",`Next ${v0} days`,{v0}) ?? `Next ${v0} days`)(count);
        case 'weeks': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_56b5bcafdedbfc",`Next ${v0} weeks`,{v0}) ?? `Next ${v0} weeks`)(count);
        case 'months': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_724a3e77a5ef55",`Next ${v0} months`,{v0}) ?? `Next ${v0} months`)(count);
        case 'quarters': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_dc068e6076210b",`Next ${v0} quarters`,{v0}) ?? `Next ${v0} quarters`)(count);
        default: return ((v0) => globalThis.PlatformLanguage?.text("stats","m_c7e039fc867656",`Next ${v0} years`,{v0}) ?? `Next ${v0} years`)(count);
      }
    }
    switch (match[3]) {
      case 'days': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_c3713163b695f1",`Last ${v0} days`,{v0}) ?? `Last ${v0} days`)(count);
      case 'weeks': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_b66a8e78517267",`Last ${v0} weeks`,{v0}) ?? `Last ${v0} weeks`)(count);
      case 'months': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_448a324456e9cf",`Last ${v0} months`,{v0}) ?? `Last ${v0} months`)(count);
      case 'quarters': return ((v0) => globalThis.PlatformLanguage?.text("stats","m_02e4b2a0ae2ab3",`Last ${v0} quarters`,{v0}) ?? `Last ${v0} quarters`)(count);
      default: return ((v0) => globalThis.PlatformLanguage?.text("stats","m_b40d46322d71c7",`Last ${v0} years`,{v0}) ?? `Last ${v0} years`)(count);
    }
  }
  // 'Last 12 months' was last_365_days until GP-487: a period remembered from then is the calendar one now.
  const storedRange = (value) => clean(value) === 'last_365_days' ? 'last_12_months' : clean(value);

  // ── Formatting ───────────────────────────────────────────────────────────

  function formatMoney(cents){
    if (cents === null || cents === undefined || !Number.isFinite(Number(cents))) return '—';
    const dollars = Number(cents) / 100;
    const abs = Math.abs(dollars);
    const sign = dollars < 0 ? '-' : '';
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
    if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
    return `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  }

  function formatValue(value, format){
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
    const num = Number(value);
    if (format === 'money') return formatMoney(num);
    if (format === 'percent') return `${num.toFixed(Math.abs(num) >= 100 ? 0 : 1)}%`;
    if (format === 'days') return `${num.toFixed(Math.abs(num) >= 100 ? 0 : 1)}d`;
    if (format === 'hours') return `${num.toFixed(Math.abs(num) >= 100 ? 0 : 1)}h`;
    if (format === 'decimal') return num.toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (Math.abs(num) >= 10_000) return num.toLocaleString(undefined, { maximumFractionDigits: 0 });
    return Number.isInteger(num) ? String(num) : num.toFixed(1);
  }

  // Minimal markdown for assistant replies: escape everything first, then
  // apply bold/italic/code/link inline transforms and list/heading blocks.
  function renderMarkdown(raw){
    return window.FMMarkdown.render(raw);
  }

  function formatBucket(bucket){
    const text = clean(bucket);
    const day = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (day) return `${Number(day[2])}/${Number(day[3])}`;
    const month = text.match(/^(\d{4})-(\d{2})$/);
    if (month) return `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(month[2]) - 1]} ${month[1].slice(2)}`;
    return text;
  }

  // ── CSS ──────────────────────────────────────────────────────────────────

  function injectCss(){
    if (document.getElementById('fm-stats-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-stats-css';
    style.textContent = `
      /* One white surface, told apart only by room, like the material calculations editor (GP-316). */
      .st-shell{position:relative;height:100%;min-height:0;display:flex;flex-direction:column;background:#fff;color:#101828;font-size:14px;}
      /* One row (GP-132, GP-326): the app's icon and title as every app's (My Contacts), the assistant's toggle just right
         of it, then on the right the views dropdown, the period and the view's settings. */
      .st-top{position:relative;z-index:20;flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:16px 40px 8px 32px;background:#fff;}
      .st-title{flex:none;min-width:0;display:flex;align-items:center;gap:11px;}
      .st-title>i{width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;flex:0 0 auto;}
      .st-title h2{margin:0;color:#101828;font-size:18px;font-weight:1000;letter-spacing:0;line-height:1.2;white-space:nowrap;}
      .st-break{display:none;}
      .st-tools{flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:8px;}
      .st-views{position:relative;flex:0 1 auto;min-width:0;display:flex;}
      /* View settings: the gear turns on hover, as the other settings buttons do (Materials). */
      .st-gear i{transition:transform .45s cubic-bezier(.2,.8,.25,1);}
      .st-gear:hover i,.st-gear:focus-visible i{transform:rotate(60deg);}
      @media (prefers-reduced-motion:reduce){.st-gear i{transition:none;}}
      .st-view-pick{flex:1 1 auto;min-width:0;max-width:360px;height:34px;box-sizing:border-box;display:flex;align-items:center;gap:9px;padding:0 11px 0 4px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#101828;font:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .15s ease,border-color .15s ease;}
      .st-view-pick:hover{border-color:#98a2b3;background:#f9fafb;}
      .st-pick-icon{flex:none;width:26px;height:26px;border-radius:7px;display:grid;place-items:center;color:#fff;font-size:12px;}
      .st-pick-name{flex:1;min-width:0;font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .st-pick-caret{flex:none;color:#667085;font-size:11px;transition:transform .15s ease;}
      .st-view-pick[aria-expanded="true"] .st-pick-caret{transform:rotate(180deg);}
      .st-menu-pop.st-views-pop{left:0;right:auto;width:300px;max-width:calc(100vw - 24px);max-height:min(70vh,520px);overflow:auto;overscroll-behavior:contain;transform-origin:top left;}
      .st-menu-label{padding:8px 10px 4px;font-size:11.5px;font-weight:800;color:#98a2b3;text-transform:uppercase;letter-spacing:.03em;}
      .st-menu-sep{height:1px;background:#eaecf0;margin:5px 2px;flex:none;}
      .st-menu-item .st-vi{flex:none;width:24px;height:24px;border-radius:7px;display:grid;place-items:center;color:#fff;font-size:11px;}
      .st-menu-item .st-vi i{width:auto;color:inherit;}
      .st-menu-item .st-mi-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .st-menu-item[aria-current="true"]{background:#f2f4f7;color:#101828;}
      .st-menu-item .st-mi-check{margin-left:auto;color:var(--primary-readable, var(--primary, #175cd3));}
      .st-controls{flex:none;display:flex;align-items:center;gap:8px;}
      .st-controls .st-btn{height:34px;box-sizing:border-box;}
      /* The period is the view picker's twin (GP-351) and opens our own menu, not a native select (GP-487). */
      .st-view-pick.st-range-pick{flex:none;padding:0 11px 0 13px;}
      .st-range-pick[aria-expanded="true"] .st-pick-caret{transform:rotate(180deg);}
      /* Period menus float in the shell, under the button that opened them (GP-487). */
      .st-menu-pop.st-period-pop{width:max-content;min-width:200px;max-width:calc(100% - 16px);overflow:auto;overscroll-behavior:contain;}
      .st-period-pop .st-menu-item{flex:none;}
      .st-period-pop .st-mi-name{flex:1 0 auto;}
      .st-period-pop .st-mi-sub{flex:none;color:#98a2b3;font-weight:600;font-size:12px;}
      .st-period-pop .st-mi-sub + .st-mi-check{margin-left:0;}
      /* Grouped (GP-514): this and last side by side, the recent months in one row; the chosen one is tinted. */
      .st-period-pop .st-pp-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 4px;}
      .st-period-pop .st-pp-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;}
      .st-period-pop .st-menu-label{padding:6px 10px 3px;}
      .st-period-pop .st-pp-cell{min-width:0;}
      .st-period-pop .st-pp-cell .st-mi-name{flex:1 1 auto;}
      .st-period-pop .st-pp-row .st-pp-cell{justify-content:center;text-align:center;}
      .st-period-pop .st-menu-item[aria-checked="true"]{background:color-mix(in srgb, var(--primary, #175cd3) 10%, #fff);color:var(--primary-readable, var(--primary, #175cd3));}
      .st-btn{display:inline-flex;align-items:center;gap:7px;padding:8px 13px;border-radius:8px;border:1px solid #d0d5dd;background:#fff;color:#344054;font-weight:600;cursor:pointer;transition:background .15s ease,border-color .15s ease,box-shadow .15s ease,transform .12s ease;}
      .st-btn:hover{background:#f9fafb;border-color:#98a2b3;}
      .st-btn:active{transform:scale(.96);}
      .st-btn.primary{background:var(--primary-readable, var(--primary, #175cd3));border-color:transparent;color:#fff;}
      .st-btn.primary:hover{filter:brightness(1.07);background:var(--primary-readable, var(--primary, #175cd3));}
      .st-btn.icon{padding:8px 10px;}
      .st-controls .st-btn.icon{width:34px;padding:0;justify-content:center;font-size:13px;}
      .st-body{flex:1;min-height:0;display:flex;}
      .st-main{flex:1;min-width:0;overflow:auto;padding:16px 40px 32px 32px;}
      .st-banner{display:flex;align-items:center;gap:10px;padding:10px 14px;margin-bottom:14px;border:1px solid #fedf89;background:#fffaeb;color:#93370d;border-radius:10px;font-weight:600;}
      /* The dashboard is the shared renderer (platform-dashboard, docs/architecture/dashboards.md); Stats draws the bodies. */
      .st-dash .st-wbody{min-width:0;}
      .st-dash .st-wbody-scroll,.fmd .st-wbody-scroll{max-height:420px;overflow:auto;overscroll-behavior:contain;}
      /* A widget's own period shares the header with its title: it truncates first, and never takes more than 40%. */
      .st-dash .fmd-tools{flex:0 1 auto;min-width:30px;max-width:40%;}
      .st-dash .fmd-tools .st-period{margin:0;max-width:100%;}
      /* A card's period (GP-487): quiet until wanted; a period of its own shows by name. */
      .st-period{flex:none;display:inline-flex;align-items:center;gap:5px;height:24px;max-width:60%;margin:-4px -8px -4px 0;padding:0 8px;border:0;border-radius:7px;background:transparent;color:#98a2b3;font:inherit;font-size:12px;font-weight:600;letter-spacing:0;text-transform:none;cursor:pointer;opacity:.75;-webkit-tap-highlight-color:transparent;transition:background .15s ease,color .15s ease,opacity .15s ease;}
      .st-period span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .st-period .st-period-caret{font-size:9px;transition:transform .15s ease;}
      .st-period.own{color:#475467;opacity:1;}
      .fmd-tile:hover .st-period,.st-period:focus-visible,.st-period[aria-expanded="true"]{opacity:1;}
      .st-period:hover,.st-period[aria-expanded="true"]{background:#eaecf0;color:#344054;}
      .st-period[aria-expanded="true"] .st-period-caret{transform:rotate(180deg);}
      @media (hover:none){.st-period{opacity:1;}}
      .st-kpi-value{font-size:27px;font-weight:800;color:#101828;line-height:1.15;}
      .st-kpi-sub{font-size:12px;color:#98a2b3;margin-top:3px;}
      .st-chart{width:100%;height:auto;display:block;}
      .st-line{fill:none;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round;}
      .st-node{stroke:#fff;stroke-width:1.5;cursor:pointer;}
      .st-grid-line{stroke:#eaecf0;stroke-width:1;}
      .st-axis{fill:#667085;font-size:var(--st-fs-sm,11px);}
      .st-bar{rx:3;}
      .st-bar-label{fill:#475467;font-size:var(--st-fs,11px);}
      .st-tip{position:fixed;z-index:2147483000;pointer-events:none;background:#101828;color:#fff;border-radius:8px;padding:7px 10px;font-size:12.5px;line-height:1.45;box-shadow:0 8px 24px rgba(16,24,40,.22);max-width:280px;white-space:pre-line;opacity:0;transition:opacity .08s ease;}
      .st-tip.on{opacity:1;}
      .st-tip b{display:block;font-weight:700;margin-bottom:2px;}
      .st-legend{display:flex;gap:12px;flex-wrap:wrap;margin-top:8px;font-size:12px;color:#475467;}
      .st-legend span{display:inline-flex;align-items:center;gap:5px;}
      .st-dot{width:9px;height:9px;border-radius:3px;display:inline-block;}
      .st-table{width:100%;border-collapse:collapse;font-size:13px;}
      .st-table td{padding:6px 4px;border-bottom:1px solid #f0f2f5;color:#344054;}
      .st-table td:last-child{text-align:right;font-weight:700;color:#101828;}
      .st-lb-row{display:flex;align-items:center;gap:10px;padding:5px 0;}
      .st-lb-rank{width:20px;color:#98a2b3;font-weight:700;font-size:12px;flex:0 0 auto;}
      .st-lb-name{flex:0 0 34%;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;color:#344054;}
      .st-lb-bar{flex:1;height:9px;border-radius:5px;background:#f0f2f5;overflow:hidden;}
      .st-lb-bar span{display:block;height:100%;border-radius:5px;}
      .st-lb-extra{flex:0 0 auto;color:#667085;font-size:12px;min-width:48px;text-align:right;}
      .st-goal{stroke:#f04438;stroke-width:1.5;stroke-dasharray:6 5;}
      .st-lb-value{flex:0 0 auto;font-weight:700;color:#101828;font-size:12.5px;min-width:52px;text-align:right;}
      .st-funnel-row{display:flex;align-items:center;gap:10px;padding:4px 0;}
      .st-funnel-name{flex:0 0 30%;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;color:#344054;font-size:12.5px;}
      .st-funnel-bar{flex:1;display:flex;align-items:center;gap:8px;}
      .st-funnel-bar span{display:block;height:22px;border-radius:5px;min-width:2px;}
      .st-funnel-value{font-weight:700;font-size:12.5px;color:#101828;}
      .st-funnel-pct{color:#98a2b3;font-size:11.5px;}
      .st-empty{color:#98a2b3;text-align:center;padding:18px 8px;font-weight:600;}
      .st-table th{padding:6px 4px;border-bottom:1px solid #e4e7ec;color:#667085;font-size:11.5px;font-weight:700;text-align:right;white-space:nowrap;}
      .st-table th:first-child{text-align:left;}
      .st-table.st-multi td{text-align:right;font-weight:600;}
      .st-table.st-multi td:first-child{text-align:left;font-weight:500;}
      .st-table-wrap{overflow:auto;max-height:420px;}
      .st-heat td{text-align:center !important;font-weight:600;font-size:12px;border:2px solid #fff;border-radius:4px;}
      .st-heat td:first-child{text-align:left !important;background:none !important;color:#344054;}
      .st-kpi-unit{font-size:.42em;font-weight:600;color:#667085;margin-left:6px;letter-spacing:0;}
      .st-kpi-delta{font-size:12.5px;font-weight:700;margin-top:4px;}
      .st-kpi-delta.up{color:#067647;}
      .st-kpi-delta.down{color:#b42318;}
      .st-progress{height:10px;border-radius:6px;background:#f0f2f5;overflow:hidden;margin-top:10px;}
      .st-progress span{display:block;height:100%;border-radius:6px;background:#12b76a;}
      .st-area{opacity:.12;}
      .st-empty-view{background:#fff;border:1px dashed #d0d5dd;border-radius:14px;padding:44px 20px;text-align:center;color:#667085;}
      .st-empty-view h3{margin:0 0 6px;color:#344054;}
      /* The assistant: the core assistant in its standard workspace, conversation left, dashboard right (GP-311). */
      .st-ws{--fma-ws-gap:8px;--fma-ws-chat-min:340px;--fma-ws-chat-max:55%;}
      .st-ws>.fma-ws-chat{background:#fff;}
      /* Docked (GP-338): the top bar's button opens this conversation, so Stats has no toggle of its own. */
      .st-shell[data-docked] .st-assist{display:none;}
      .st-ws[data-side=right] .fma-ws-agent{padding:6px 18px 0 0;}
      .st-ws[data-side=right] .fma-ws-compose{padding:0 32px 22px 0;}
      /* Laid out as the material calculations editor's (GP-316): the conversation and its composer inset from the edge. */
      .st-ws .fma-ws-agent{padding:6px 0 0 18px;}
      .st-ws .fma-ws-compose{padding:0 0 22px 32px;}
      /* The last message's suggested replies sit at the bottom of the conversation, just above the composer, as close to it
         as they are to each other; everything else stays top-aligned (as the calculations editor, GP-305, GP-310, GP-316). */
      .st-ws .fma-msgs > .fma-upload:has(+ .fma-replies),.st-ws .fma-msgs > .fma-replies:not(.fma-upload + .fma-replies){margin-top:auto;}
      .st-ws .fma-msgs{padding-bottom:10px;}
      .st-ws>.fma-ws-content{display:flex;flex-direction:column;overflow:hidden;}
      .st-ws>.fma-ws-content>.st-main{flex:1;min-height:0;}
      .st-agent-off{padding:24px;color:#667085;font-size:13px;line-height:1.5;}
      .st-menu{position:relative;flex:0 0 auto;}
      .st-menu-pop{position:absolute;top:calc(100% + 6px);right:0;z-index:60;background:#fff;border:1px solid #e4e7ec;border-radius:10px;box-shadow:0 8px 24px rgba(16,24,40,.14);min-width:210px;padding:6px;display:flex;flex-direction:column;animation:stPop .16s ease both;transform-origin:top right;}
      .st-menu-item{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:7px;cursor:pointer;font-weight:600;color:#344054;border:none;background:none;text-align:left;font:inherit;font-size:13px;}
      .st-menu-item:hover{background:#f2f4f7;}
      .st-menu-item.disabled{opacity:.45;cursor:default;}
      .st-menu-item.disabled:hover{background:none;}
      .st-menu-item i{width:16px;text-align:center;color:#667085;}
      @keyframes stRise{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}
      .st-anim{animation:stRise .28s cubic-bezier(.4,0,.2,1) both;}
      @keyframes stPop{from{opacity:0;transform:scale(.95) translateY(-4px);}to{opacity:1;transform:none;}}
      /* The view dialog's fields: on a computer in the shared settings window (AppChrome.settingsModal, GP-620), on a phone in the sheet. */
      .st-sheet{background:#fff;color:#101828;}
      .st-sheet .st-sheet-title{margin:0;font-size:16px;font-weight:700;line-height:1.3;}
      .st-sheet .st-sheet-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:16px 16px 18px;}
      .st-sheet .st-swatch{width:36px;height:36px;}
      .st-field{margin-bottom:13px;}
      .st-field label{display:block;font-size:12px;font-weight:700;color:#475467;margin-bottom:5px;}
      .st-field input,.st-field textarea{width:100%;border:1px solid #d0d5dd;border-radius:8px;padding:8px 11px;font:inherit;box-sizing:border-box;}
      .st-swatches{display:flex;gap:7px;flex-wrap:wrap;}
      .st-swatch{width:28px;height:28px;border-radius:8px;cursor:pointer;border:2px solid transparent;display:inline-flex;align-items:center;justify-content:center;color:#475467;background:#f2f4f7;}
      .st-swatch.color{color:transparent;}
      .st-swatch.selected{border-color:#101828;}
      .st-modal-actions{display:flex;gap:9px;justify-content:flex-end;margin-top:16px;}
      .st-modal-actions .danger{color:#b42318;border-color:#fda29b;margin-right:auto;}
      .st-preset-list{display:flex;flex-direction:column;gap:8px;}
      .st-preset-item{display:flex;align-items:center;gap:10px;border:1px solid #e4e7ec;border-radius:10px;padding:10px 12px;cursor:pointer;}
      .st-preset-item:hover{background:#f9fafb;}
      .st-preset-item > i{flex:0 0 20px;text-align:center;}
      .st-preset-item .name{font-weight:700;color:#101828;}
      .st-preset-item .desc{font-size:12px;color:#667085;}
      @media (max-width:900px){.st-top{padding:12px 16px;}.st-main{padding:14px 16px 28px;}.st-ws .fma-ws-agent{padding:0 8px;}.st-ws .fma-ws-compose{padding:8px 12px 14px;}}
      /* Phone: the title and the assistant on the first row; the dropdown takes what the controls leave on the second; the list spans the row. */
      @media (max-width:640px){
        .st-top{position:relative;flex-wrap:wrap;gap:8px 6px;padding:10px 12px;}
        .st-title{gap:8px;}
        .st-title>i{width:28px;height:28px;font-size:14px;border-radius:8px;}
        .st-break{display:block;flex-basis:100%;height:0;}
        .st-tools{flex:1 1 100%;gap:6px;}
        .st-views{position:static;flex:1 1 auto;}
        .st-view-pick{max-width:none;height:44px;border-radius:12px;padding:0 10px 0 4px;}
        .st-pick-icon{width:34px;height:34px;border-radius:9px;font-size:14px;}
        .st-pick-name{font-size:15px;}
        .st-controls{gap:6px;}
        .st-controls .st-btn{height:44px;border-radius:12px;}
        .st-view-pick.st-range-pick{max-width:150px;padding:0 10px 0 11px;}
        .st-controls .st-btn.icon{width:44px;font-size:15px;}
        .st-period-pop .st-menu-item{min-height:44px;font-size:15px;}
        .st-period{height:32px;margin:-8px -8px -8px 0;}
        .st-menu-pop.st-views-pop{left:12px;right:12px;width:auto;max-width:none;}
        .st-menu-pop.st-views-pop .st-menu-item{min-height:44px;font-size:15px;}
      }
      @media (max-width:380px){.st-pick-icon{display:none;}.st-view-pick{padding-left:11px;}}
    `;
    document.head.appendChild(style);
  }

  // ── Widget rendering (shared by dashboard cards and chat renders) ────────

  // Formula metrics carry their group_by inside their inputs — resolve the
  // effective dimension so labels (user names, template names) still apply.
  function effectiveGroupBy(spec){
    const source = object(spec);
    if (clean(source.group_by)) return clean(source.group_by);
    const inputs = object(source.inputs);
    for (const key of Object.keys(inputs)) {
      const nested = effectiveGroupBy(inputs[key]);
      if (nested) return nested;
    }
    return '';
  }

  function labelForRow(row, spec, labels){
    const raw = clean(row.group);
    if (row.group_label) return clean(row.group_label);
    const groupBy = effectiveGroupBy(spec);
    if (['primary_user_id', 'actor_user_id', 'project_user_id'].includes(groupBy)) {
      return labels.users.get(raw) || (raw ? raw.slice(0, 12) : 'Unassigned');
    }
    if (['template_id', 'project_template_id'].includes(groupBy)) return labels.templates.get(raw) || raw || 'No type';
    if (!raw) return groupBy === 'source' ? 'No source' : '—';
    return raw;
  }

  function splitLabelFor(row){
    return clean(row.split_label) || clean(row.split) || '—';
  }

  // Metrics with role 'detail' are shown on hover only, never drawn: the math behind a ratio (GP-538).
  const drawnSeries = (series) => { const shown = series.filter((s) => !s.detail); return shown.length ? shown : series; };
  // Chart text is sized in drawing units so it reads at about `px` on screen at any card width (GP-538: it was ~6px).
  function textUnits(widthPx, px = 12){
    const width = Number(widthPx) > 0 ? Number(widthPx) : 540;
    return Math.round(px * 1080 / width * 10) / 10;
  }
  const chartStyle = (widthPx) => `--st-fs:${textUnits(widthPx)}px;--st-fs-sm:${textUnits(widthPx, 11)}px`;
  // The styled hover card: its first line is the heading, then one line per metric.
  const tipAttr = (lines) => ` data-tip="${esc(lines.filter(Boolean).join('\n'))}"`;
  function seriesTip(name, series, valueOf, widget){
    const format = clean(widget.format) || 'number';
    return [name, ...series.map((s) => { const value = valueOf(s); return value === undefined ? '' : `${s.key}: ${formatValue(value, s.format || format)}`; })];
  }

  // One metric broken down twice (a second dimension, or groups over time) draws as one series per breakdown value.
  function expandedSeries(widget, data, labels){
    const series = drawnSeries(seriesOf(widget, data));
    if (series.length !== 1) return series;
    const only = series[0];
    const split = only.rows.some((row) => row.split !== undefined);
    const groupedOverTime = !split && only.rows.some((row) => row.bucket !== undefined) && only.rows.some((row) => row.group !== undefined);
    if (!split && !groupedOverTime) return series;
    const nameOf = (row) => split ? splitLabelFor(row) : labelForRow(row, only.spec, labels);
    const names = [...new Set(only.rows.map(nameOf))].slice(0, 8);
    return names.map((name) => ({
      key: name,
      spec: only.spec,
      rows: only.rows.filter((row) => nameOf(row) === name).map((row) => split && row.bucket === undefined ? { ...row, bucket: undefined, split: undefined } : row)
    }));
  }

  function seriesOf(widget, data){
    const metrics = array(widget.metrics);
    if (metrics.length) {
      return metrics.map((entry, index) => ({
        key: clean(object(entry).key) || `Series ${index + 1}`,
        format: clean(object(entry).format),
        detail: clean(object(entry).role) === 'detail',
        spec: object(object(entry).spec),
        rows: array(object(data)[clean(object(entry).key) || `Series ${index + 1}`])
      }));
    }
    const key = Object.keys(object(data))[0];
    return [{ key: clean(widget.title) || 'Value', spec: object(widget.metric), rows: array(object(data)[key]) }];
  }

  // A chart's drawing is 1080 units wide and scales to its card, keeping its proportions. Its height in units is chosen
  // from the card's width so it shows about CHART_HEIGHT pixels tall at any width: a view's cards fit on one screen
  // (GP-316). Without a width (not laid out yet) it keeps the old 1080 x 300.
  const CHART_HEIGHT = 190;
  function chartHeight(widthPx){
    const width = Number(widthPx) || 0;
    return width > 0 ? Math.round(Math.min(360, Math.max(170, (1080 * CHART_HEIGHT) / width))) : 300;
  }

  function svgLineChart(widget, data, labels, chartWidth, area = false){
    const series = expandedSeries(widget, data, labels);
    const all = seriesOf(widget, data);
    const expanded = !series.every((s) => all.includes(s));
    const format = drawnSeries(all)[0]?.format || clean(widget.format) || 'number';
    const buckets = [...new Set(series.flatMap((s) => s.rows.map((row) => clean(row.bucket))))].filter(Boolean).sort();
    if (!buckets.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const fs = textUnits(chartWidth);
    const width = 1080, height = chartHeight(chartWidth), padX = Math.max(46, Math.round(fs * 4.6)), padY = Math.max(26, Math.round(fs * 1.9));
    const values = series.flatMap((s) => s.rows.map((row) => Number(row.value) || 0));
    const goal = Number(widget.goal);
    if (Number.isFinite(goal) && widget.goal !== undefined && widget.goal !== null && widget.goal !== '') values.push(goal);
    const max = Math.max(...values, 1);
    const min = Math.min(...values, 0);
    const x = (index) => buckets.length === 1 ? width / 2 : padX + (index * (width - padX * 2)) / (buckets.length - 1);
    const y = (value) => height - padY - ((value - min) / (max - min || 1)) * (height - padY * 2);
    // A label that reads the same as the one below it (an all-zero money chart: $0 five times) is left off.
    let lastLabel = null;
    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
      const value = min + frac * (max - min);
      const label = formatValue(value, format);
      const text = label === lastLabel ? '' : `<text class="st-axis" x="${padX - 6}" y="${(y(value) + fs * 0.35).toFixed(1)}" text-anchor="end">${esc(label)}</text>`;
      lastLabel = label;
      return `<line class="st-grid-line" x1="${padX}" x2="${width - padX}" y1="${y(value)}" y2="${y(value)}"></line>${text}`;
    }).join('');
    const step = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor((width - padX * 2) / (fs * 5.5)))));
    const xLabels = buckets.map((bucket, index) => index % step ? '' :
      `<text class="st-axis" x="${x(index)}" y="${(height - fs * 0.45).toFixed(1)}" text-anchor="middle">${esc(formatBucket(bucket))}</text>`).join('');
    const lines = series.map((s, si) => {
      const color = SERIES_COLORS[si % SERIES_COLORS.length];
      const byBucket = new Map(s.rows.map((row) => [clean(row.bucket), row]));
      const points = buckets.map((bucket, index) => {
        const row = byBucket.get(bucket);
        return { index, value: row && row.value !== null ? Number(row.value) : 0, present: Boolean(row) };
      });
      const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.index).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
      const tip = (p) => expanded
        ? [formatBucket(buckets[p.index]), `${s.key}: ${formatValue(p.value, s.format || format)}`]
        : seriesTip(formatBucket(buckets[p.index]), all, (entry) => { const row = entry.rows.find((r) => clean(r.bucket) === buckets[p.index]); return row ? row.value : undefined; }, widget);
      const nodes = points.map((p) =>
        `<circle class="st-node" cx="${x(p.index).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${Math.max(3.4, fs * 0.3).toFixed(1)}" fill="${color}"${tipAttr(tip(p))}></circle>`).join('');
      const fill = area && points.length ? `<path class="st-area" fill="${color}" d="${path} L${x(points[points.length - 1].index).toFixed(1)} ${y(Math.max(min, 0)).toFixed(1)} L${x(points[0].index).toFixed(1)} ${y(Math.max(min, 0)).toFixed(1)} Z"></path>` : '';
      return `${fill}<path class="st-line" stroke="${color}" d="${path}"></path>${nodes}`;
    }).join('');
    const legend = series.length > 1
      ? `<div class="st-legend">${series.map((s, si) => `<span><i class="st-dot" style="background:${SERIES_COLORS[si % SERIES_COLORS.length]}"></i>${esc(s.key)}</span>`).join('')}</div>`
      : '';
    const goalLine = Number.isFinite(goal) && widget.goal !== undefined && widget.goal !== null && widget.goal !== ''
      ? `<line class="st-goal" x1="${padX}" x2="${width - padX}" y1="${y(goal).toFixed(1)}" y2="${y(goal).toFixed(1)}"${tipAttr([((v4) => globalThis.PlatformLanguage?.text("stats","m_4bee18156863bc",`Goal: ${v4}`,{v4}) ?? `Goal: ${v4}`)(formatValue(goal, format))])}></line>` : '';
    return `<svg class="st-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" style="${chartStyle(chartWidth)}">${gridLines}${xLabels}${lines}${goalLine}</svg>${legend}`;
  }

  // Bars per group or bucket; several drawn metrics sit side by side in each band. Hover shows every metric,
  // hover-only ('detail') ones included (GP-538).
  function svgBarChart(widget, data, labels, chartWidth){
    const all = seriesOf(widget, data);
    const series = drawnSeries(all);
    const format = series[0].format || clean(widget.format) || 'number';
    const nameOf = (row, s) => row.bucket !== undefined && row.group === undefined ? formatBucket(row.bucket) : labelForRow(row, s.spec, labels);
    const categories = [...new Set(series.flatMap((s) => s.rows.filter((row) => row.group !== undefined || row.bucket !== undefined).map((row) => nameOf(row, s))))];
    if (!categories.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const valueOf = (s, name) => { const row = s.rows.find((entry) => nameOf(entry, s) === name); return row ? row.value : undefined; };
    const fs = textUnits(chartWidth);
    const width = 1080, height = chartHeight(chartWidth), padX = Math.max(46, Math.round(fs * 4.6)), padY = Math.max(34, Math.round(fs * 2.4));
    const goal = widget.goal !== undefined && widget.goal !== null && widget.goal !== '' && Number.isFinite(Number(widget.goal)) ? Number(widget.goal) : null;
    const max = Math.max(...series.flatMap((s) => categories.map((name) => Number(valueOf(s, name)) || 0)), goal || 0, 1);
    const band = (width - padX * 2) / categories.length;
    const groupWidth = Math.min(64 * series.length, band * 0.7);
    const barWidth = groupWidth / series.length;
    const maxChars = Math.max(4, Math.floor(band / (fs * 0.62)));
    const bars = categories.map((name, index) => {
      const cx = padX + band * index + band / 2;
      const tip = tipAttr(seriesTip(name, all, (s) => valueOf(s, name), widget));
      const rects = series.map((s, si) => {
        const value = Number(valueOf(s, name)) || 0;
        const barHeight = Math.max(1, (value / max) * (height - padY * 2));
        return `<rect class="st-bar" x="${(cx - groupWidth / 2 + si * barWidth).toFixed(1)}" y="${(height - padY - barHeight).toFixed(1)}" width="${(barWidth - (series.length > 1 ? 2 : 0)).toFixed(1)}" height="${barHeight.toFixed(1)}" fill="${SERIES_COLORS[si % SERIES_COLORS.length]}"${tip}></rect>`;
      }).join('');
      const shortName = name.length > maxChars ? `${name.slice(0, maxChars - 1)}…` : name;
      // The whole band answers hover, not only the bar (a short bar is hard to hit).
      return `<rect x="${(padX + band * index).toFixed(1)}" y="0" width="${band.toFixed(1)}" height="${height - padY}" fill="transparent"${tip}></rect>${rects}`
        + `<text class="st-bar-label" x="${cx.toFixed(1)}" y="${(height - fs * 0.6).toFixed(1)}" text-anchor="middle"${tip}>${esc(shortName)}</text>`;
    }).join('');
    const gridLines = [0.5, 1].map((frac) => {
      const y = height - padY - frac * (height - padY * 2);
      return `<line class="st-grid-line" x1="${padX}" x2="${width - padX}" y1="${y}" y2="${y}"></line>`
        + `<text class="st-axis" x="${padX - 6}" y="${(y + fs * 0.35).toFixed(1)}" text-anchor="end">${esc(formatValue(max * frac, format))}</text>`;
    }).join('');
    const goalY = goal === null ? 0 : height - padY - (goal / max) * (height - padY * 2);
    const goalLine = goal === null ? '' : `<line class="st-goal" x1="${padX}" x2="${width - padX}" y1="${goalY.toFixed(1)}" y2="${goalY.toFixed(1)}"${tipAttr([((v4) => globalThis.PlatformLanguage?.text("stats","m_4bee18156863bc",`Goal: ${v4}`,{v4}) ?? `Goal: ${v4}`)(formatValue(goal, format))])}></line>`;
    const legend = series.length > 1
      ? `<div class="st-legend">${series.map((s, si) => `<span><i class="st-dot" style="background:${SERIES_COLORS[si % SERIES_COLORS.length]}"></i>${esc(s.key)}</span>`).join('')}</div>`
      : '';
    return `<svg class="st-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" style="${chartStyle(chartWidth)}">${gridLines}${bars}${goalLine}</svg>${legend}`;
  }

  function svgDonut(widget, data, labels){
    const series = seriesOf(widget, data);
    const format = clean(widget.format) || 'number';
    const rows = series[0].rows.filter((row) => Number(row.value) > 0).slice(0, 8);
    if (!rows.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const total = rows.reduce((sum, row) => sum + Number(row.value || 0), 0) || 1;
    const cx = 90, cy = 90, r = 62, strokeW = 26, circumference = 2 * Math.PI * r;
    let offset = 0;
    const arcs = rows.map((row, index) => {
      const frac = Number(row.value || 0) / total;
      const dash = `${(frac * circumference).toFixed(2)} ${circumference.toFixed(2)}`;
      const rotate = (offset * 360 - 90).toFixed(2);
      offset += frac;
      const name = labelForRow(row, series[0].spec, labels);
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${SERIES_COLORS[index % SERIES_COLORS.length]}" stroke-width="${strokeW}"`
        + ` stroke-dasharray="${dash}" transform="rotate(${rotate} ${cx} ${cy})"${tipAttr([name, `${formatValue(row.value, format)} (${(frac * 100).toFixed(1)}%)`])}></circle>`;
    }).join('');
    const legend = rows.map((row, index) =>
      `<span><i class="st-dot" style="background:${SERIES_COLORS[index % SERIES_COLORS.length]}"></i>${esc(labelForRow(row, series[0].spec, labels))} · ${esc(formatValue(row.value, format))}</span>`).join('');
    return `<div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">`
      + `<svg class="st-chart" viewBox="0 0 180 180" style="max-width:150px;flex:0 0 150px;" role="img">${arcs}</svg>`
      + `<div class="st-legend" style="flex-direction:column;align-items:flex-start;gap:6px;margin-top:0;">${legend}</div></div>`;
  }

  // Rows by group (or bucket); one value column per metric, or per split_by value: a pivot table (GP-538).
  function pivotOf(widget, data, labels){
    const series = seriesOf(widget, data);
    const first = series[0].rows;
    const split = first.some((row) => row.split !== undefined);
    const nameOf = (row, spec) => row.group === undefined && row.bucket !== undefined ? formatBucket(row.bucket) : labelForRow(row, spec, labels);
    if (split) {
      const columns = [...new Set(first.map(splitLabelFor))].slice(0, 12);
      const names = [...new Set(first.map((row) => nameOf(row, series[0].spec)))];
      const cell = new Map(first.map((row) => [`${nameOf(row, series[0].spec)}\u0000${splitLabelFor(row)}`, row.value]));
      return { columns, formats: columns.map(() => ''), rows: names.map((name) => ({ name, values: columns.map((column) => cell.has(`${name}\u0000${column}`) ? cell.get(`${name}\u0000${column}`) : null) })) };
    }
    const names = [...new Set(series.flatMap((s) => s.rows.map((row) => nameOf(row, s.spec))))];
    return {
      columns: series.map((s) => s.key),
      formats: series.map((s) => s.format || ''),
      rows: names.map((name) => ({ name, values: series.map((s) => { const row = s.rows.find((entry) => nameOf(entry, s.spec) === name); return row ? row.value : null; }) }))
    };
  }

  function tableWidget(widget, data, labels){
    const format = clean(widget.format) || 'number';
    const pivot = pivotOf(widget, data, labels);
    const rows = pivot.rows.slice(0, 50);
    if (!rows.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    if (pivot.columns.length === 1) {
      return `<div class="st-table-wrap"><table class="st-table">${rows.map((row) =>
        `<tr><td>${esc(row.name)}</td><td>${esc(formatValue(row.values[0], pivot.formats[0] || format))}</td></tr>`).join('')}</table></div>`;
    }
    return `<div class="st-table-wrap"><table class="st-table st-multi"><tr><th></th>${pivot.columns.map((column) => `<th>${esc(column)}</th>`).join('')}</tr>${rows.map((row) =>
      `<tr><td>${esc(row.name)}</td>${row.values.map((value, index) => `<td>${value === null ? '' : esc(formatValue(value, pivot.formats[index] || format))}</td>`).join('')}</tr>`).join('')}</table></div>`;
  }

  // group_by rows x split_by columns, each cell shaded by its value (busiest hours of the week, crew x month).
  function heatmapWidget(widget, data, labels){
    const format = clean(widget.format) || 'number';
    const pivot = pivotOf(widget, data, labels);
    const rows = pivot.rows.slice(0, 40);
    if (!rows.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const max = Math.max(...rows.flatMap((row) => row.values.map((value) => Number(value) || 0)), 1);
    return `<div class="st-table-wrap"><table class="st-table st-heat"><tr><th></th>${pivot.columns.map((column) => `<th>${esc(column)}</th>`).join('')}</tr>${rows.map((row) =>
      `<tr><td>${esc(row.name)}</td>${row.values.map((value, index) => {
        const share = Math.max(0, Number(value) || 0) / max;
        return `<td style="background:rgba(46,144,250,${(0.06 + share * 0.8).toFixed(2)});color:${share > 0.55 ? '#fff' : '#344054'}"${tipAttr([`${row.name} · ${pivot.columns[index]}`, formatValue(value, format)])}>${value === null ? '' : esc(formatValue(value, format))}</td>`;
      }).join('')}</tr>`).join('')}</table></div>`;
  }

  // Bars per bucket (or group), stacked by split_by, by group over time, or by metric.
  function svgStackedBar(widget, data, labels, chartWidth){
    const series = expandedSeries(widget, data, labels);
    const format = clean(widget.format) || 'number';
    const bucketed = series.some((s) => s.rows.some((row) => row.bucket !== undefined));
    const categoryOf = (row, spec) => bucketed ? clean(row.bucket) : labelForRow(row, spec, labels);
    const categories = [...new Set(series.flatMap((s) => s.rows.map((row) => categoryOf(row, s.spec))))];
    if (bucketed) categories.sort();
    if (!categories.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const fs = textUnits(chartWidth);
    const width = 1080, height = chartHeight(chartWidth), padX = Math.max(46, Math.round(fs * 4.6)), padY = Math.max(34, Math.round(fs * 2.4));
    const value = (s, category) => s.rows.filter((row) => categoryOf(row, s.spec) === category).reduce((sum, row) => sum + (Number(row.value) || 0), 0);
    const totals = categories.map((category) => series.reduce((sum, s) => sum + Math.max(0, value(s, category)), 0));
    const max = Math.max(...totals, 1);
    const band = (width - padX * 2) / categories.length;
    const barWidth = Math.min(64, band * 0.62);
    const bars = categories.map((category, index) => {
      const cx = padX + band * index + band / 2;
      let top = height - padY;
      const name = bucketed ? formatBucket(category) : category;
      const stack = series.map((s, si) => {
        const amount = Math.max(0, value(s, category));
        const barHeight = (amount / max) * (height - padY * 2);
        top -= barHeight;
        return amount ? `<rect class="st-bar" x="${(cx - barWidth / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" fill="${SERIES_COLORS[si % SERIES_COLORS.length]}"${tipAttr(seriesTip(name, series, (entry) => entry === s ? amount : undefined, widget))}></rect>` : '';
      }).join('');
      const maxChars = Math.max(4, Math.floor(band / (fs * 0.62)));
      const shortName = name.length > maxChars ? `${name.slice(0, maxChars - 1)}…` : name;
      return `${stack}<text class="st-bar-label" x="${cx.toFixed(1)}" y="${(height - fs * 0.6).toFixed(1)}" text-anchor="middle"${tipAttr(seriesTip(name, series, (s) => value(s, category), widget))}>${esc(shortName)}</text>`;
    }).join('');
    const gridLines = [0.5, 1].map((frac) => {
      const y = height - padY - frac * (height - padY * 2);
      return `<line class="st-grid-line" x1="${padX}" x2="${width - padX}" y1="${y}" y2="${y}"></line>`
        + `<text class="st-axis" x="${padX - 6}" y="${(y + fs * 0.35).toFixed(1)}" text-anchor="end">${esc(formatValue(max * frac, format))}</text>`;
    }).join('');
    const legend = series.length > 1
      ? `<div class="st-legend">${series.map((s, si) => `<span><i class="st-dot" style="background:${SERIES_COLORS[si % SERIES_COLORS.length]}"></i>${esc(s.key)}</span>`).join('')}</div>`
      : '';
    return `<svg class="st-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" style="${chartStyle(chartWidth)}">${gridLines}${bars}</svg>${legend}`;
  }

  function leaderboardWidget(widget, data, labels){
    const series = seriesOf(widget, data);
    const format = series[0].format || clean(widget.format) || 'number';
    const rows = series[0].rows.filter((row) => row.value !== null).slice(0, 15);
    if (!rows.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const max = Math.max(...rows.map((row) => Number(row.value) || 0), 1);
    // The first metric ranks; any others show beside it for the same row (GP-538).
    const extras = series.slice(1, 3);
    return rows.map((row, index) => {
      const pct = Math.max(2, (Number(row.value || 0) / max) * 100);
      const name = labelForRow(row, series[0].spec, labels);
      const extra = extras.map((s) => {
        const match = s.rows.find((entry) => labelForRow(entry, s.spec, labels) === name);
        return match ? `<span class="st-lb-extra"${tipAttr([name, s.key])}>${esc(formatValue(match.value, s.format || clean(widget.format) || 'number'))}</span>` : '';
      }).join('');
      return `<div class="st-lb-row"><span class="st-lb-rank">${index + 1}</span>`
        + `<span class="st-lb-name">${esc(name)}</span>`
        + `<span class="st-lb-bar"><span style="width:${pct.toFixed(1)}%;background:${SERIES_COLORS[index < 3 ? 1 : 0]}"></span></span>`
        + `<span class="st-lb-value">${esc(formatValue(row.value, format))}</span>${extra}</div>`;
    }).join('');
  }

  function funnelWidget(widget, data, labels){
    const series = seriesOf(widget, data);
    const format = clean(widget.format) || 'number';
    // Several metrics: each is a step, named by its key (GP-538).
    const steps = series.length > 1 ? series.map((s) => ({ group: s.key, group_label: s.key, value: s.rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0) })) : null;
    const rows = (steps || series[0].rows).filter((row) => row.value !== null).slice(0, 10);
    if (!rows.length) return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_660a3c1af32a63","No data for this period") ?? "No data for this period")}</div>`;
    const first = Number(rows[0].value) || 1;
    return rows.map((row, index) => {
      const value = Number(row.value || 0);
      const pct = Math.max(3, (value / (first || 1)) * 100);
      return `<div class="st-funnel-row"><span class="st-funnel-name">${esc(labelForRow(row, series[0].spec, labels))}</span>`
        + `<span class="st-funnel-bar"><span style="width:${pct.toFixed(1)}%;background:${SERIES_COLORS[index % SERIES_COLORS.length]}"></span>`
        + `<span class="st-funnel-value">${esc(formatValue(value, format))}</span>`
        + (index ? `<span class="st-funnel-pct">${((value / first) * 100).toFixed(0)}%</span>` : '')
        + `</span></div>`;
    }).join('');
  }

  function kpiWidget(widget, data){
    const series = seriesOf(widget, data);
    const format = clean(widget.format) || 'number';
    const total = (rows) => rows.length > 1 ? rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0) : rows.length ? rows[0].value : null;
    const rows = series[0].rows;
    const value = total(rows);
    const count = rows.length === 1 && rows[0].row_count !== undefined ? Number(rows[0].row_count) : null;
    const projects = !clean(series[0].spec.source) || clean(series[0].spec.source) === 'projects';
    // compare: the second metric is the period (or anything) the first is compared with (GP-538).
    let delta = '';
    if (widget.compare === true && series.length > 1) {
      const before = Number(total(series[1].rows)) || 0;
      const change = before ? ((Number(value) || 0) - before) / Math.abs(before) * 100 : null;
      delta = change === null
        ? `<div class="st-kpi-delta">${((v0,v1) => globalThis.PlatformLanguage?.text("stats","m_d839f18e9f1037",`vs ${v0} (${v1})`,{v0,v1}) ?? `vs ${v0} (${v1})`)(esc(formatValue(before, format)),esc(series[1].key))}</div>`
        : `<div class="st-kpi-delta ${change >= 0 ? 'up' : 'down'}">${((v1,v2,v3) => globalThis.PlatformLanguage?.text("stats","m_ceff09e934673c",`${v1} ${v2}% vs ${v3}`,{v1,v2,v3}) ?? `${v1} ${v2}% vs ${v3}`)(change >= 0 ? '▲' : '▼',Math.abs(change).toFixed(1),esc(series[1].key))}</div>`;
    }
    const goal = Number(widget.goal);
    const progress = Number.isFinite(goal) && goal > 0
      ? `<div class="st-progress"><span style="width:${Math.min(100, Math.max(0, (Number(value) || 0) / goal * 100)).toFixed(1)}%"></span></div><div class="st-kpi-sub">${((v1,v2) => globalThis.PlatformLanguage?.text("stats","m_8331da3651a75c",`${v1}% of ${v2}`,{v1,v2}) ?? `${v1}% of ${v2}`)((Math.max(0, (Number(value) || 0) / goal * 100)).toFixed(0),esc(formatValue(goal, format)))}</div>`
      : '';
    const unit = clean(widget.unit);
    return `<div class="st-kpi-value">${esc(formatValue(value, format))}${unit ? `<span class="st-kpi-unit">${esc(unit)}</span>` : ''}</div>` + delta + progress
      + (!progress && count !== null && format !== 'number' && projects ? `<div class="st-kpi-sub">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("stats","m_8dca106357a148",`${v0} project${v1}`,{v0,v1}) ?? `${v0} project${v1}`)(count.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.()),count === 1 ? '' : 's')}</div>` : '');
  }

  function renderWidgetBody(widget, data, labels, chartWidth){
    try {
      switch (clean(widget.type)) {
        case 'kpi': return kpiWidget(widget, data);
        case 'line': return svgLineChart(widget, data, labels, chartWidth);
        case 'area': return svgLineChart(widget, data, labels, chartWidth, true);
        case 'stacked_bar': return svgStackedBar(widget, data, labels, chartWidth);
        case 'heatmap': return heatmapWidget(widget, data, labels);
        case 'progress': return kpiWidget(widget, data);
        case 'bar': return svgBarChart(widget, data, labels, chartWidth);
        case 'donut': return svgDonut(widget, data, labels);
        case 'table': return tableWidget(widget, data, labels);
        case 'leaderboard': return leaderboardWidget(widget, data, labels);
        case 'funnel': return funnelWidget(widget, data, labels);
        default: return `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_d208e9fbfaba01","Unknown widget type") ?? "Unknown widget type")}</div>`;
      }
    } catch (error) {
      return `<div class="st-empty">${((v0) => globalThis.PlatformLanguage?.htmlText("stats","m_021aef9ec4e168",`Could not render (${v0})`,{v0}) ?? `Could not render (${v0})`)(esc(error && error.message))}</div>`;
    }
  }

  // ── Query assembly ───────────────────────────────────────────────────────

  // A spec's time is bound to a period when it names a time field, preset or range; `time:{}` is a point in time.
  const timeBound = (time) => Boolean(clean(time.field) || clean(time.preset) || clean(time.from));
  const withoutRange = (time) => {
    const { preset: _preset, from: _from, through: _through, ...rest } = object(time);
    return rest;
  };

  // A widget's metric gets the dashboard time range only when its spec names
  // a time field without pinning its own preset/range; point-in-time widgets
  // (time:{}) stay all-time. A widget's own period (`time_preset`, GP-487)
  // replaces the dashboard's and any preset or range in its specs, as
  // applyTimePreset does on the server.
  function withRange(spec, preset, own){
    const clone = JSON.parse(JSON.stringify(object(spec)));
    const apply = (node) => {
      const time = object(node.time);
      if (own && timeBound(time)) {
        node.time = own === 'all_time' ? withoutRange(time) : { ...withoutRange(time), preset: own };
      } else if (!own && time.field && !time.preset && !time.from) {
        const range = object(preset);
        node.time = clean(range.from)
          ? { ...time, from: clean(range.from), through: clean(range.through) || clean(range.from) }
          : preset === 'all_time' ? { field: time.field, ...(time.bucket ? { bucket: time.bucket } : {}) } : { ...time, preset };
      }
      Object.keys(object(node.inputs)).forEach((key) => apply(object(node.inputs)[key]));
    };
    apply(clone);
    return clone;
  }

  // Every time object in a widget's specs (formula inputs included).
  function widgetTimes(widget){
    const times = [];
    const walk = (node) => {
      times.push(object(object(node).time));
      Object.values(object(object(node).inputs)).forEach(walk);
    };
    const metrics = array(widget.metrics);
    (metrics.length ? metrics.map((entry) => object(entry).spec) : [widget.metric]).forEach(walk);
    return times;
  }

  // The period a card shows: its own (`time_preset`, or a preset or range pinned in its spec) or the dashboard's.
  // null for a card that is a point in time.
  function widgetPeriod(widget, dashboard){
    const bound = widgetTimes(widget).filter(timeBound);
    if (!bound.length) return null;
    const own = clean(widget.time_preset);
    if (own) return { key: own, own: true };
    const pinned = bound.find((time) => clean(time.preset) || clean(time.from));
    if (pinned) return { key: clean(pinned.preset) || 'custom', own: true };
    return { key: dashboard, own: false };
  }

  // The widget following the dashboard's period again: no period of its own, and none pinned in its specs.
  function followDashboard(widget){
    const next = JSON.parse(JSON.stringify(object(widget)));
    delete next.time_preset;
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      const time = object(node.time);
      if (timeBound(time)) node.time = { ...withoutRange(time), field: clean(time.field) || 'created_at' };
      Object.values(object(node.inputs)).forEach(walk);
    };
    const metrics = array(next.metrics);
    if (metrics.length) metrics.forEach((entry) => walk(object(entry).spec)); else walk(next.metric);
    return next;
  }

  function widgetQueries(view, preset){
    const queries = {};
    const mapping = [];
    array(object(view.definition).widgets).forEach((widget) => {
      const id = clean(widget.id);
      if (!id) return;
      const metrics = array(widget.metrics);
      if (metrics.length) {
        metrics.forEach((entry, index) => {
          const key = `${id}::${clean(object(entry).key) || `Series ${index + 1}`}`;
          queries[key] = withRange(object(entry).spec, preset, clean(widget.time_preset));
          mapping.push({ queryKey: key, widgetId: id, seriesKey: clean(object(entry).key) || `Series ${index + 1}` });
        });
      } else if (widget.metric) {
        const key = `${id}`;
        queries[key] = withRange(widget.metric, preset, clean(widget.time_preset));
        mapping.push({ queryKey: key, widgetId: id, seriesKey: clean(widget.title) || 'Value' });
      }
    });
    return { queries, mapping };
  }

  // ── Dashboard kinds (docs/architecture/dashboards.md) ─────────────────────
  // Each Stats chart type is a kind of the shared dashboard renderer: its library card (title, thumbnail, width), its
  // settings, its "not set up" state, and a body drawn by Stats' own renderers at the tile's pixel width.

  const APP_SCRIPT = document.currentScript?.src || '';
  const T = (key, fallback, vars) => String(globalThis.PlatformLanguage?.text?.('stats', key, fallback, vars) ?? fallback).replace(/\{(\w+)\}/g, (_, name) => object(vars)[name] ?? '');
  const dashL = (key, fallback, vars) => String(globalThis.PlatformLanguage?.text?.('dashboard', key, fallback, vars) ?? fallback ?? key).replace(/\{(\w+)\}/g, (_, name) => object(vars)[name] ?? '');
  const hasMetric = (widget) => array(object(widget).metrics).length > 0 || Object.keys(object(object(widget).metric)).length > 0;
  const hashOf = (html) => {
    let hash = 5381;
    for (let index = 0; index < html.length; index += 1) hash = ((hash << 5) + hash + html.charCodeAt(index)) | 0;
    return `${(hash >>> 0).toString(36)}${html.length.toString(36)}`;
  };

  const KIND_META = {
    kpi: { label: 'Number', icon: 'fa-hashtag', description: 'One number, with its change or a goal', span: 3 },
    progress: { label: 'Goal progress', icon: 'fa-bullseye', description: 'A number against its goal', span: 3 },
    line: { label: 'Line chart', icon: 'fa-chart-line', description: 'A trend over time', span: 6 },
    area: { label: 'Area chart', icon: 'fa-chart-area', description: 'A trend with its volume filled in', span: 6 },
    bar: { label: 'Bar chart', icon: 'fa-chart-column', description: 'Compare groups or periods', span: 6 },
    stacked_bar: { label: 'Stacked bars', icon: 'fa-chart-simple', description: 'Each bar split into its parts', span: 6 },
    donut: { label: 'Donut', icon: 'fa-chart-pie', description: 'Shares of a whole', span: 4 },
    table: { label: 'Table', icon: 'fa-table', description: 'Rows and columns to read side by side', span: 6 },
    leaderboard: { label: 'Leaderboard', icon: 'fa-trophy', description: 'People or groups ranked', span: 4 },
    funnel: { label: 'Funnel', icon: 'fa-filter', description: 'Steps and how many make it through', span: 6 },
    heatmap: { label: 'Heatmap', icon: 'fa-table-cells', description: 'Two breakdowns, shaded by value', span: 6 }
  };
  const STATS_KIND_IDS = Object.keys(KIND_META);
  const KIND_LABEL = Object.fromEntries(STATS_KIND_IDS.map((id) => [id, KIND_META[id].label]));
  const FORMAT_LABELS = { number: 'Number', money: 'Money', percent: 'Percent', days: 'Days', hours: 'Hours', decimal: 'Decimal' };
  const SCROLLING_KINDS = new Set(['table', 'leaderboard', 'heatmap', 'funnel']);
  const GOAL_KINDS = new Set(['kpi', 'progress', 'line', 'area', 'bar']);

  // The widget library's pictures of each Stats kind (docs/architecture/dashboards.md): small SVGs in the page's
  // colours, animated by the library (CSS on [data-thumb-anim] parts).
  const THUMB = (inner) => `<svg viewBox="0 0 120 72" class="st-thumb" aria-hidden="true">${inner}</svg>`;
  const STATS_THUMBNAILS = {
    kpi: THUMB('<rect x="14" y="16" width="44" height="6" rx="3" fill="#d0d5dd"/><rect x="14" y="30" width="70" height="18" rx="4" fill="#175cd3" data-thumb-anim="grow-x"/><rect x="14" y="54" width="30" height="5" rx="2.5" fill="#12b76a"/>'),
    progress: THUMB('<rect x="14" y="18" width="50" height="14" rx="4" fill="#175cd3"/><rect x="14" y="42" width="92" height="8" rx="4" fill="#eaecf0"/><rect x="14" y="42" width="62" height="8" rx="4" fill="#12b76a" data-thumb-anim="grow-x"/>'),
    line: THUMB('<path d="M10 58 L34 44 L56 50 L80 26 L108 16" fill="none" stroke="#175cd3" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" data-thumb-anim="draw"/><line x1="10" y1="62" x2="110" y2="62" stroke="#eaecf0" stroke-width="2"/>'),
    area: THUMB('<path d="M10 58 L34 42 L56 48 L80 26 L108 18 L108 62 L10 62Z" fill="#175cd3" opacity=".18"/><path d="M10 58 L34 42 L56 48 L80 26 L108 18" fill="none" stroke="#175cd3" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" data-thumb-anim="draw"/>'),
    bar: THUMB(['32,30', '24,46', '18,22', '28,38', '14,14'].map((pair, index) => { const [height] = pair.split(','); const h = 62 - Number(height) - 6; return `<rect x="${14 + index * 20}" y="${62 - h}" width="13" height="${h}" rx="2" fill="#175cd3" data-thumb-anim="grow-y" style="--i:${index}"/>`; }).join('')),
    stacked_bar: THUMB([[22, 14], [30, 12], [18, 18], [26, 16], [34, 10]].map(([low, high], index) => `<g data-thumb-anim="grow-y" style="--i:${index}"><rect x="${14 + index * 20}" y="${62 - low}" width="13" height="${low}" fill="#175cd3"/><rect x="${14 + index * 20}" y="${62 - low - high}" width="13" height="${high}" rx="2" fill="#7cd4fd"/></g>`).join('')),
    donut: THUMB('<circle cx="60" cy="36" r="22" fill="none" stroke="#eaecf0" stroke-width="11"/><circle cx="60" cy="36" r="22" fill="none" stroke="#175cd3" stroke-width="11" stroke-dasharray="80 139" transform="rotate(-90 60 36)" data-thumb-anim="spin"/><circle cx="60" cy="36" r="22" fill="none" stroke="#7cd4fd" stroke-width="11" stroke-dasharray="34 139" stroke-dashoffset="-80" transform="rotate(-90 60 36)"/>'),
    table: THUMB([0, 1, 2, 3].map((row) => `<rect x="12" y="${12 + row * 13}" width="52" height="6" rx="3" fill="${row ? '#d0d5dd' : '#98a2b3'}"/><rect x="74" y="${12 + row * 13}" width="34" height="6" rx="3" fill="${row ? '#175cd3' : '#98a2b3'}" data-thumb-anim="fade" style="--i:${row}"/>`).join('')),
    leaderboard: THUMB([86, 66, 48, 30].map((width, row) => `<circle cx="16" cy="${15 + row * 14}" r="4" fill="#98a2b3"/><rect x="26" y="${12 + row * 14}" width="${width}" height="7" rx="3.5" fill="#175cd3" opacity="${1 - row * 0.18}" data-thumb-anim="grow-x" style="--i:${row}"/>`).join('')),
    funnel: THUMB([96, 74, 52, 32].map((width, row) => `<rect x="${60 - width / 2}" y="${10 + row * 14}" width="${width}" height="10" rx="3" fill="#175cd3" opacity="${1 - row * 0.2}" data-thumb-anim="grow-x" style="--i:${row}"/>`).join('')),
    heatmap: THUMB(Array.from({ length: 18 }, (_, index) => { const opacity = [0.15, 0.4, 0.8, 0.25, 0.6, 1, 0.3, 0.9, 0.5][index % 9]; return `<rect x="${14 + (index % 6) * 16}" y="${12 + Math.floor(index / 6) * 16}" width="13" height="13" rx="2" fill="#175cd3" opacity="${opacity}" data-thumb-anim="fade" style="--i:${index % 6}"/>`; }).join(''))
  };

  // The settings panel: what a person may change by hand. What a widget shows (its metric) is the assistant's.
  function kindSettings(widget){
    const type = clean(widget.kind || widget.type);
    const fields = [
      { key: 'title', type: 'text', label: T('m_stdash_title', 'Title'), placeholder: KIND_META[type]?.label || '' },
      { key: 'kind', type: 'select', label: T('m_stdash_type', 'Chart type'), options: STATS_KIND_IDS.map((id) => ({ value: id, label: T(`m_stdash_kind_${id}`, KIND_META[id].label) })) },
      { key: 'format', type: 'select', label: T('m_stdash_format', 'Format'), options: Object.keys(FORMAT_LABELS).map((value) => ({ value, label: T(`m_stdash_fmt_${value}`, FORMAT_LABELS[value]) })) }
    ];
    if (hasMetric(widget)) {
      fields.push({ key: 'time_preset', type: 'select', label: T('m_stdash_period', 'Period'), options: [{ value: '', label: globalThis.PlatformLanguage?.text("stats","m_8212469476b4d3","Same as dashboard") ?? "Same as dashboard" }, ...PERIODS.map((key) => ({ value: key, label: periodLabel(key) }))] });
    }
    if (GOAL_KINDS.has(type)) fields.push({ key: 'goal', type: 'number', label: T('m_stdash_goal', 'Goal') });
    if (type === 'kpi' || type === 'progress') fields.push({ key: 'unit', type: 'text', label: T('m_stdash_unit', 'Unit'), placeholder: T('m_stdash_unit_hint', 'jobs, leads, hours') });
    return fields;
  }

  // The number a minimized KPI shows in its header.
  function kindKey(ctx){
    const type = clean(ctx.widget?.type || ctx.kind);
    if (type !== 'kpi' && type !== 'progress') return '';
    const data = object(object(ctx.statsData)[clean(ctx.id)]);
    const first = Object.values(data)[0];
    if (!Array.isArray(first)) return '';
    return formatValue(first.reduce((sum, row) => sum + (Number(row?.value) || 0), 0), clean(ctx.widget?.format) || 'number');
  }

  // Away from the Stats page (another dashboard, a chat) a Stats kind reads its own numbers: its metric with the
  // dashboard's period (scope period: a preset or { from, through }) unless it has its own (time_preset), and the
  // dashboard's branch (scope branch) as a filter.
  const labelsByOrg = new Map();
  function statsLabelsFor(orgId){
    if (!labelsByOrg.has(orgId)) labelsByOrg.set(orgId, Promise.resolve(window.StatsAPI?.schema?.(orgId)).then((result) => {
      const schema = object(object(result).schema);
      return { users: new Map(array(schema.users).map((user) => [clean(user.id), clean(user.name) || clean(user.email)])), templates: new Map(array(schema.templates).map((tpl) => [clean(tpl.id), clean(tpl.name)])) };
    }).catch(() => { labelsByOrg.delete(orgId); return { users: new Map(), templates: new Map() }; }));
    return labelsByOrg.get(orgId);
  }
  function scopedQueries(widget, scope){
    const period = object(scope).period, branch = clean(object(scope).branch);
    const { queries, mapping } = widgetQueries({ definition: { widgets: [{ ...widget, id: 'w' }] } }, typeof period === 'string' ? clean(period) || 'this_month' : (clean(object(period).from) ? period : 'this_month'));
    if (branch) Object.values(queries).forEach((spec) => { spec.filters = [...array(spec.filters), { field: 'branch_id', op: 'eq', value: branch }]; });
    return { queries, mapping };
  }

  function mountKind(host, initial){
    let ctx = initial, drawn = '', width = 0;
    injectCss();
    // The Stats page hands every card its numbers (statsData); anywhere else the card reads its own.
    let ownKey = '', own = null;
    const readOwn = () => {
      const widget = { ...object(ctx.widget), type: clean(ctx.kind || object(ctx.widget).type) };
      const orgId = clean(object(ctx.scope).organization) || clean(ctx.orgId);
      if (!hasMetric(widget) || !orgId || !window.StatsAPI?.query) return;
      const { queries, mapping } = scopedQueries(widget, ctx.scope);
      const key = JSON.stringify([orgId, queries]);
      if (key === ownKey) return;
      ownKey = key; own = null;
      Promise.all([window.StatsAPI.query(orgId, queries), statsLabelsFor(orgId)]).then(([result, labels]) => {
        if (key !== ownKey) return;
        const data = {};
        mapping.forEach((entry) => { data[entry.seriesKey] = array(object(object(object(result).results)[entry.queryKey]).rows); });
        own = { data, labels };
        draw(); ctx.relayout?.();
      }).catch((error) => { if (key === ownKey) { own = { data: {}, labels: null, error: clean(error && error.message) || 'error' }; draw(); } });
    };
    const contentWidth = () => {
      const style = getComputedStyle(host);
      return Math.max(0, host.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
    };
    const draw = () => {
      const widget = { ...object(ctx.widget), type: clean(ctx.kind || object(ctx.widget).type) };
      const head = ctx.head;
      if (head && typeof ctx.periodButton === 'function') {
        const button = ctx.periodButton(widget);
        if (head.dataset.stHead !== hashOf(button)) { head.innerHTML = button; head.dataset.stHead = hashOf(button); }
      }
      const hosted = ctx.statsData !== undefined;
      if (!hosted) readOwn();
      const data = hosted ? object(object(ctx.statsData)[clean(ctx.id)]) : object(own?.data);
      width = contentWidth() || Number(ctx.width) || 0;
      const html = (hosted ? ctx.statsLoading && !Object.keys(data).length : !own)
        ? `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_d2da77452877dd","Loading…") ?? "Loading…")}</div>`
        : !hosted && own.error ? `<div class="st-empty">${esc(T('m_stdash_own_failed', 'Could not load these numbers.'))}</div>`
        : renderWidgetBody(widget, data, (hosted ? ctx.statsLabels : own.labels) || { users: new Map(), templates: new Map() }, width);
      const next = `<div class="st-wbody${SCROLLING_KINDS.has(widget.type) ? ' st-wbody-scroll' : ''}">${html}</div>`;
      if (next === drawn) return;
      drawn = next;
      host.innerHTML = next;
    };
    draw();
    return {
      update(next){ ctx = next; draw(); },
      // Charts are drawn at a pixel width: draw again when it moves enough to matter.
      resize(){ if (Math.abs(contentWidth() - width) >= 8) draw(); },
      destroy(){ host.innerHTML = ''; drawn = ''; }
    };
  }

  // Each Stats kind registers once in the shared pool (docs/architecture/dashboards.md, "The pool and scope"); its
  // scope (it takes the period and the branch, and time_preset is its own period) is declared in pool.json.
  let kindsRegistered = false;
  function statsKinds(){
    const pool = window.FirstMateDashboard?.pool;
    if (!pool) return null;
    if (kindsRegistered) return pool;
    kindsRegistered = true;
    for (const id of STATS_KIND_IDS) {
      const meta = KIND_META[id];
      pool.register(id, {
        title: () => T(`m_stdash_kind_${id}`, meta.label),
        icon: meta.icon,
        description: () => T(`m_stdash_desc_${id}`, meta.description),
        thumbnail: STATS_THUMBNAILS[id],
        span: meta.span,
        minSpan: 3,
        key: kindKey,
        settings: (widget) => kindSettings(widget),
        unbound: (widget, ctx) => hasMetric(widget) ? null : {
          icon: 'fa-wand-magic-sparkles',
          title: T('m_stdash_unbound_title', 'Not set up yet'),
          text: T('m_stdash_unbound_text', 'Tell the assistant what this {what} should show.', { what: meta.label.toLowerCase() }),
          action: typeof ctx?.setUp === 'function'
            ? { label: T('m_stdash_unbound_action', 'Ask the assistant to set this up'), icon: 'fa-wand-magic-sparkles', run: () => ctx.setUp({ ...object(widget), type: id }) }
            : undefined
        },
        mount: mountKind
      });
    }
    return pool;
  }
  // The pool loads this file for a Stats kind on another dashboard: the kinds are there once it has run.
  statsKinds();
  window.FirstMateStatsKinds = Object.freeze({ ids: () => STATS_KIND_IDS.slice(), register: statsKinds });

  // The portal loads the dashboard library with Stats (its manifest bundles); a page that did not gets it here.
  let dashboardLoad = null;
  function loadDashboardLibrary(){
    if (window.FirstMateDashboard) return Promise.resolve();
    if (dashboardLoad) return dashboardLoad;
    dashboardLoad = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = new URL('../../platform-dashboard/dashboard.js', APP_SCRIPT || window.location.href).href;
      script.onload = () => resolve();
      script.onerror = () => { dashboardLoad = null; resolve(); };
      document.head.appendChild(script);
    });
    return dashboardLoad;
  }

  // ── The app ──────────────────────────────────────────────────────────────

  function createApp(context){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    injectCss();
    const api = window.StatsAPI;
    const host = context.host || {};
    const showToast = typeof host.showToast === 'function' ? host.showToast : () => {};

    // Route values come from the navigation router, not context.params — the
    // mount context carries the param *definitions*, not resolved values.
    const routeValue = (key) => {
      const fromNav = clean(object(window.Portal?.navigation?.read?.())[key]);
      if (fromNav) return fromNav;
      const fromContext = object(context.params)[key];
      return typeof fromContext === 'string' ? clean(fromContext) : '';
    };
    // What this browser remembers (the view, the period, the assistant) is a convenience: a browser whose storage is
    // full or off must never stop a view switch (GP-526), so a refused write is dropped.
    function recall(key){ try { return localStorage.getItem(key); } catch (_) { return null; } }
    function remember(key, value){ try { localStorage.setItem(key, value); } catch (_) {} }
    const state = {
      destroyed: false,
      orgId: clean(context.orgId),
      branchId: clean(context.branchId || 'default') || 'default',
      views: [],
      activeViewId: routeValue('statsView') || recall('fm_stats_view') || '',
      range: storedRange(recall('fm_stats_range')),
      widgetData: {},
      labels: { users: new Map(), templates: new Map() },
      schema: null,
      sync: null,
      loading: false,
      loadToken: 0,
      // Open until the person closes it, so Stats starts with its assistant (GP-191); on a phone, where the conversation
      // takes the screen, it starts on the dashboard.
      // Then it opens as this person left it, on any device (GP-487): their `assistant_open.stats` preference.
      chatOpen: !window.matchMedia?.('(max-width: 900px)')?.matches && savedChatOpen(),
      faqs: null,
      modal: null,
      viewsOpen: false,
      syncPollTimer: null
    };

    function savedChatOpen(){
      const saved = object(object(window.Portal?.currentUser?.identity?.preferences).assistant_open).stats;
      return typeof saved === 'boolean' ? saved : recall('fm_stats_chat') !== '0';
    }

    // Only the person opening or closing it is remembered (the tour opening it is not), in their preferences.
    let chatSave = Promise.resolve();
    function rememberChatOpen(open){
      remember('fm_stats_chat', open ? '1' : '0');
      const identity = window.Portal?.currentUser?.identity;
      if (identity) identity.preferences = { ...(identity.preferences || {}), assistant_open: { ...object(identity.preferences?.assistant_open), stats: !!open } };
      const preferences = window.PlatformAPI?.preferences;
      if (!preferences?.patch) return;
      chatSave = chatSave.catch(() => {}).then(() => preferences.patch({ assistant_open: { stats: !!open } })).catch(() => {});
    }

    function activeView(){
      return state.views.find((view) => view.id === state.activeViewId) || state.views[0] || null;
    }

    function currentRange(){
      const view = activeView();
      // A view saved over the last 365 days (the demo dashboards) shows the last 12 months, as a remembered one does.
      return storedRange(state.range || clean(object(view?.definition).time_default)) || 'this_month';
    }

    // ── Data loading ───────────────────────────────────────────────────────

    async function loadSchema(){
      try {
        const result = await api.schema(state.orgId);
        if (state.destroyed) return;
        state.schema = object(result.schema);
        state.sync = object(result.sync);
        state.labels.users = new Map(array(state.schema.users).map((user) => [clean(user.id), clean(user.name) || clean(user.email)]));
        state.labels.templates = new Map(array(state.schema.templates).map((tpl) => [clean(tpl.id), clean(tpl.name)]));
      } catch (_) {}
    }

    async function loadViews(){
      const result = await api.views.list(state.orgId);
      if (state.destroyed) return;
      state.views = array(result.views);
      if (!state.views.some((view) => view.id === state.activeViewId)) {
        state.activeViewId = state.views.length ? state.views[0].id : '';
      }
    }

    // GP-409 (docs/architecture/incremental-refresh.md): a background read (the warehouse poll, another app's refresh
    // event, the host's refresh) shows no "Loading…" first; the one renderMain after it patches only the cards whose
    // numbers changed, and touches nothing when none did.
    async function loadWidgetData(options = {}){
      const view = activeView();
      if (!view) { state.widgetData = {}; return; }
      const { queries, mapping } = widgetQueries(view, currentRange());
      if (!mapping.length) { state.widgetData = {}; return; }
      const token = ++state.loadToken;
      if (!options.background) {
        state.loading = true;
        renderMain();
      }
      try {
        const result = await api.query(state.orgId, queries);
        if (state.destroyed || token !== state.loadToken) return;
        state.sync = object(result.sync);
        const data = {};
        mapping.forEach((entry) => {
          const rows = array(object(object(result.results)[entry.queryKey]).rows);
          data[entry.widgetId] = data[entry.widgetId] || {};
          data[entry.widgetId][entry.seriesKey] = rows;
        });
        state.widgetData = data;
      } catch (error) {
        if (token === state.loadToken) showToast(clean(error && error.message) || 'Could not load stats.', (globalThis.PlatformLanguage?.text("stats","m_7e784f9b5540ab","error") ?? "error"));
      } finally {
        if (token === state.loadToken) {
          state.loading = false;
          renderMain();
          scheduleSyncPoll();
        }
      }
    }

    function scheduleSyncPoll(){
      if (state.syncPollTimer) { clearTimeout(state.syncPollTimer); state.syncPollTimer = null; }
      if (state.sync && state.sync.backfill_done === false && !state.destroyed) {
        state.syncPollTimer = setTimeout(async () => {
          await loadSchema();
          await loadWidgetData({ background:true });
        }, 5000);
      }
    }

    async function reloadAll(){
      await Promise.all([loadSchema(), loadViews()]);
      renderShell();
      await loadWidgetData();
    }

    // ── Rendering ──────────────────────────────────────────────────────────

    function renderShell(){
      if (state.destroyed) return;
      if (root.querySelector('.st-shell')) { renderViewPicker(); renderRangeSelect(); renderMain(); return; }
      root.innerHTML = `
        <div class="st-shell">
          <div class="st-top" data-app-header>
            <div class="st-title"><i class="fas fa-chart-column" aria-hidden="true"></i><h2>${(globalThis.PlatformLanguage?.htmlText("stats","m_bd451534def6c4","Stats") ?? "Stats")}</h2></div>
            <div class="st-controls st-assist">
              <button class="st-btn icon ${String(state.chatOpen ? '' : 'primary')}" data-st="chat-toggle" title="${(globalThis.PlatformLanguage?.htmlText("stats","m_8a1a2ff14a50f1","Assistant") ?? "Assistant")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("stats","m_8a1a2ff14a50f1","Assistant") ?? "Assistant")}" aria-pressed="${String(state.chatOpen)}"><i class="fas fa-wand-magic-sparkles"></i></button>
            </div>
            <span class="st-break" aria-hidden="true"></span>
            <div class="st-tools">
              <div class="st-views" data-st="views"></div>
              <div class="st-controls">
                <button type="button" class="st-view-pick st-range-pick" data-st="range" aria-haspopup="menu" aria-expanded="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("stats","m_7bae24f08527ba","Time period") ?? "Time period")}"><span class="st-pick-name"></span><i class="fas fa-chevron-down st-pick-caret" aria-hidden="true"></i></button>
                <button type="button" class="st-btn icon" data-st="edit-layout" hidden aria-pressed="false" title="${esc(T('m_stdash_edit_layout', 'Edit layout'))}" aria-label="${esc(T('m_stdash_edit_layout', 'Edit layout'))}"><i class="fas fa-table-cells-large"></i></button>
                <button class="st-btn icon st-gear" data-st="edit-view" title="${(globalThis.PlatformLanguage?.htmlText("stats","m_551e1ad0a3a732","View settings") ?? "View settings")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("stats","m_551e1ad0a3a732","View settings") ?? "View settings")}"><i class="fas fa-gear"></i></button>
              </div>
            </div>
          </div>
          <div class="st-body">
            <div class="st-main" data-st="main"></div>
          </div>
        </div>`;
      renderViewPicker();
      renderRangeSelect();
      buildAssistant();
      renderMain();
      root.querySelector('[data-st="edit-view"]')?.addEventListener('click', () => openViewModal(activeView()));
      root.querySelector('[data-st="edit-layout"]')?.addEventListener('click', () => { if (dash) dash.edit(!dash.editing()); });
      root.querySelector('[data-st="range"]')?.addEventListener('click', (event) => {
        const anchor = event.currentTarget;
        if (periodMenu?.anchor === anchor) { closePeriodMenu(); return; }
        openPeriodMenu(anchor, { current: currentRange(), onPick: (key) => {
          state.range = key;
          remember('fm_stats_range', state.range);
          renderRangeSelect(anchor);
          renderMain();
          loadWidgetData();
        } });
      });
      // A card's period button (GP-487); cards are redrawn, so the dashboard listens for them.
      root.querySelector('[data-st="main"]')?.addEventListener('click', (event) => {
        const anchor = event.target.closest?.('[data-st-period]');
        if (!anchor) return;
        if (periodMenu?.anchor === anchor) { closePeriodMenu(); return; }
        const widget = array(object(activeView()?.definition).widgets).find((entry) => clean(entry.id) === anchor.getAttribute('data-st-period'));
        const period = widget && widgetPeriod(widget, currentRange());
        if (!period) return;
        openPeriodMenu(anchor, { current: period.own ? period.key : 'view', dashboard: currentRange(), onPick: (key) => setWidgetPeriod(clean(widget.id), key) });
      });
      root.querySelector('[data-st="main"]')?.addEventListener('scroll', () => closePeriodMenu(), { passive:true });
    }

    function selectView(id){
      closePeriodMenu();
      state.activeViewId = clean(id);
      state.range = '';
      remember('fm_stats_view', state.activeViewId);
      try { host.setRoute && host.setRoute({ statsView: state.activeViewId }); } catch (_) {}
      renderShell();
      loadWidgetData();
      mountAssistant();
    }

    // The views dropdown (GP-132, as the CRM's view picker): the active view's icon and name; its list holds every
    // view, the presets to add one from, a new blank view, and the tour.
    function renderViewPicker(){
      const holder = root.querySelector('[data-st="views"]');
      if (!holder) return;
      const active = activeView();
      const swatch = (view, cls) => `<span class="${cls}" style="background:${esc(clean(view?.color) || '#175cd3')}"><i class="fas ${esc(viewIcon(view?.icon))}"></i></span>`;
      const name = active ? (active.title || (globalThis.PlatformLanguage?.text("stats","m_05017f54f07448","Untitled") ?? "Untitled")) : (globalThis.PlatformLanguage?.text("stats","m_cd4d9d5b397b33","No stats views yet") ?? "No stats views yet");
      holder.innerHTML = `<button type="button" class="st-view-pick" data-st="view-pick" aria-haspopup="menu" aria-expanded="${String(state.viewsOpen)}" title="${esc(name)}">`
        + `${swatch(active, 'st-pick-icon')}<span class="st-pick-name">${esc(name)}</span><i class="fas fa-chevron-down st-pick-caret" aria-hidden="true"></i></button>`
        + (state.viewsOpen ? viewsMenuHtml(active, swatch) : '');
      holder.querySelector('[data-st="view-pick"]')?.addEventListener('click', () => setViewsOpen(!state.viewsOpen));
      const menu = holder.querySelector('[data-st="views-menu"]');
      if (!menu) return;
      menu.querySelectorAll('[data-view]').forEach((el) => el.addEventListener('click', () => {
        state.viewsOpen = false;
        selectView(el.getAttribute('data-view'));
      }));
      menu.querySelectorAll('[data-preset]').forEach((el) => el.addEventListener('click', () => {
        setViewsOpen(false);
        createView(clean(el.getAttribute('data-preset')));
      }));
      menu.querySelector('[data-st="add-view"]')?.addEventListener('click', () => { setViewsOpen(false); openViewModal(null); });
      menu.querySelector('[data-st="tour"]')?.addEventListener('click', () => {
        setViewsOpen(false);
        Promise.resolve(window.FirstMateGuides?.play?.(STATS_TOUR, { replay:true })).catch(() => {});
      });
    }

    function viewsMenuHtml(active, swatch){
      const presets = array(object(state.schema).view_presets);
      const views = state.views.map((view) => {
        const current = active && view.id === active.id;
        return `<button type="button" class="st-menu-item" role="menuitem" data-view="${esc(view.id)}" aria-current="${String(!!current)}">${swatch(view, 'st-vi')}`
          + `<span class="st-mi-name">${esc(view.title || (globalThis.PlatformLanguage?.text("stats","m_05017f54f07448","Untitled") ?? "Untitled"))}</span>${current ? '<i class="fas fa-check st-mi-check"></i>' : ''}</button>`;
      }).join('');
      // A preset already added is one of the views above; New view… still offers every preset.
      const added = new Set(state.views.map((view) => clean(view.preset_id)).filter(Boolean));
      const fromPresets = presets.filter((preset) => !added.has(clean(preset.id))).map((preset) =>
        `<button type="button" class="st-menu-item" role="menuitem" data-preset="${esc(preset.id)}" title="${esc(preset.description || '')}"><i class="fas ${esc(viewIcon(preset.icon))}"></i><span class="st-mi-name">${esc(preset.title)}</span></button>`).join('');
      const tour = typeof window.FirstMateGuides?.play === 'function'
        ? `<div class="st-menu-sep"></div><button type="button" class="st-menu-item" role="menuitem" data-st="tour"><i class="fas fa-circle-question"></i><span class="st-mi-name">${(globalThis.PlatformLanguage?.htmlText("stats","m_f7ea21584677a4","Show me around Stats") ?? "Show me around Stats")}</span></button>`
        : '';
      return `<div class="st-menu-pop st-views-pop" role="menu" data-st="views-menu">`
        + (views ? `<div class="st-menu-label">${(globalThis.PlatformLanguage?.htmlText("stats","m_7fafc54bd306ae","Views") ?? "Views")}</div>${views}<div class="st-menu-sep"></div>` : '')
        + `<div class="st-menu-label">${(globalThis.PlatformLanguage?.htmlText("stats","m_f66119d9db579e","Add a view") ?? "Add a view")}</div>${fromPresets}`
        + `<button type="button" class="st-menu-item" role="menuitem" data-st="add-view"><i class="fas fa-plus"></i><span class="st-mi-name">${(globalThis.PlatformLanguage?.htmlText("stats","m_3f24a2b5f81e1b","New view…") ?? "New view…")}</span></button>`
        + `${tour}</div>`;
    }

    function setViewsOpen(open){
      if (state.viewsOpen === !!open) return;
      state.viewsOpen = !!open;
      renderViewPicker();
      if (open) root.querySelector('[data-st="views-menu"] [aria-current="true"]')?.scrollIntoView?.({ block:'nearest' });
    }

    // A view from a preset (presetId) or a blank one the assistant builds; `form` names, iconises and colours it.
    async function createView(presetId, form = {}){
      try {
        let created;
        if (presetId) {
          created = await api.views.fromPreset(state.orgId, presetId);
          if (form.title || (form.icon && form.icon !== 'fa-chart-line') || (form.color && form.color !== '#175cd3')) {
            const view = object(created.view);
            created = await api.views.save(state.orgId, clean(view.id), {
              title: form.title || view.title, description: form.description || view.description,
              icon: form.icon || view.icon, color: form.color || view.color, definition: object(view.definition)
            });
          }
        } else {
          created = await api.views.create(state.orgId, {
            title: form.title || (globalThis.PlatformLanguage?.text("stats","m_0ab8ca16f3e9a0","New view") ?? "New view"), description: form.description, icon: form.icon, color: form.color,
            definition: { title: form.title || (globalThis.PlatformLanguage?.text("stats","m_0ab8ca16f3e9a0","New view") ?? "New view"), time_default: 'this_month', widgets: [] }
          });
        }
        closeModal();
        state.activeViewId = clean(object(created.view).id);
        remember('fm_stats_view', state.activeViewId);
        try { host.setRoute && host.setRoute({ statsView: state.activeViewId }); } catch (_) {}
        await loadViews();
        renderShell();
        await loadWidgetData();
        if (!presetId) setChatOpen(true, { remember:false });
        return true;
      } catch (error) {
        showToast(clean(error && error.message) || 'Could not create the view.', (globalThis.PlatformLanguage?.text("stats","m_7e784f9b5540ab","error") ?? "error"));
        return false;
      }
    }

    // Every period button the dashboard has, and the one just pressed, say the period its numbers are for (GP-514).
    function renderRangeSelect(anchor){
      const label = periodLabel(currentRange());
      new Set([...root.querySelectorAll('[data-st="range"]'), ...(anchor ? [anchor] : [])]).forEach((button) => {
        const name = button.querySelector('.st-pick-name');
        if (name && name.textContent !== label) name.textContent = label;
        button.title = label;
      });
    }

    // ── Period menu (GP-487) ───────────────────────────────────────────────
    // One menu of periods, our own (not a native select), under the dashboard's period button or a card's. With
    // `dashboard` it is a card's: its first choice follows the dashboard's period. It floats in the shell, so a card
    // redrawn under it does not close it.
    let periodMenu = null;
    function closePeriodMenu(focusAnchor){
      const menu = periodMenu;
      if (!menu) return;
      periodMenu = null;
      if (menu.pop) menu.pop.close(); else menu.el.remove();
      menu.anchor.setAttribute('aria-expanded', 'false');
      if (focusAnchor && menu.anchor.isConnected) menu.anchor.focus?.();
    }
    function openPeriodMenu(anchor, { current, dashboard, onPick }){
      closePeriodMenu();
      const shell = root.querySelector('.st-shell');
      if (!shell) return;
      // A choice in a group (a cell) is marked by its colour; a row of its own also has the check.
      const item = (key, label, { extra = '', cell = false } = {}) => `<button type="button" class="st-menu-item${cell ? ' st-pp-cell' : ''}" role="menuitemradio" data-period="${esc(key)}" aria-checked="${String(key === current)}"${label !== periodLabel(key) ? ` aria-label="${esc(periodLabel(key))}"` : ''}>`
        + `<span class="st-mi-name">${esc(label)}</span>${extra}${key === current && !cell ? '<i class="fas fa-check st-mi-check"></i>' : ''}</button>`;
      const head = (label) => `<div class="st-menu-label" aria-hidden="true">${esc(label)}</div>`;
      const el = document.createElement('div');
      el.className = 'st-menu-pop st-period-pop';
      el.setAttribute('role', 'menu');
      el.innerHTML = (dashboard
        ? item('view', (globalThis.PlatformLanguage?.text("stats","m_8212469476b4d3","Same as dashboard") ?? "Same as dashboard"), { extra: `<span class="st-mi-sub">${esc(periodLabel(dashboard))}</span>` }) + '<div class="st-menu-sep"></div>'
        : '')
        + `<div class="st-pp-grid">${head((globalThis.PlatformLanguage?.text("stats","m_e17f9eaa3f43a2","Current") ?? "Current"))}${head((globalThis.PlatformLanguage?.text("stats","m_bb31fd73cbfe3b","Previous") ?? "Previous"))}`
        + PERIOD_PAIRS.flat().map((key) => item(key, periodLabel(key), { cell: true })).join('') + '</div>'
        + '<div class="st-menu-sep"></div>'
        + head((globalThis.PlatformLanguage?.text("stats","m_fec172c2f71d24","Recent") ?? "Recent"))
        + `<div class="st-pp-row">${RECENT_PERIODS.map((key) => item(key, recentLabel(key), { cell: true })).join('')}</div>`
        + '<div class="st-menu-sep"></div>'
        + item('all_time', periodLabel('all_time'))
        + (current && current !== 'view' && !PERIODS.includes(current) ? item(current, periodLabel(current)) : '');
      // Above every dashboard tile, in the shared popover layer (docs/architecture/dashboards.md, "Menus, drop-downs and
      // hover cards"): a widget clips what it holds, so its period menu is never drawn inside it.
      const layer = window.FirstMateDashboard?.popover;
      if (layer) {
        el.style.right = 'auto';
        el.style.maxWidth = 'calc(100vw - 16px)';
        const pop = layer(anchor, el, { placement: 'below', align: 'end', gap: 6, from: shell, onClose: (reason) => {
          if (periodMenu?.el !== el) return;
          periodMenu = null;
          anchor.setAttribute('aria-expanded', 'false');
          if (reason === 'escape' && anchor.isConnected) anchor.focus?.();
        } });
        anchor.setAttribute('aria-expanded', 'true');
        periodMenu = { el, anchor, pop };
      } else {
        shell.appendChild(el);
        // Under the button, its right edges lined up, inside the shell; above it when there is more room there.
        const box = shell.getBoundingClientRect(), at = anchor.getBoundingClientRect();
        const below = box.bottom - at.bottom - 12, above = at.top - box.top - 12;
        const up = el.offsetHeight > below && above > below;
        el.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
        el.style.left = `${Math.max(8, Math.min(box.width - el.offsetWidth - 8, at.right - box.left - el.offsetWidth))}px`;
        el.style.right = 'auto';
        if (up) { el.style.top = 'auto'; el.style.bottom = `${box.bottom - at.top + 6}px`; el.style.transformOrigin = 'bottom right'; }
        else el.style.top = `${at.bottom - box.top + 6}px`;
        anchor.setAttribute('aria-expanded', 'true');
        periodMenu = { el, anchor };
      }
      el.addEventListener('click', (event) => {
        const choice = event.target.closest?.('[data-period]');
        if (!choice) return;
        const key = clean(choice.getAttribute('data-period'));
        closePeriodMenu(true);
        if (key !== current) onPick(key);
      });
      (el.querySelector('[aria-checked="true"]') || el.querySelector('[data-period]'))?.focus?.({ preventScroll:true });
      el.querySelector('[aria-checked="true"]')?.scrollIntoView?.({ block:'nearest' });
    }
    function movePeriodFocus(step){
      const items = [...(periodMenu?.el.querySelectorAll('[data-period]') || [])];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      items[(index + step + items.length) % items.length].focus();
    }

    // A card's own period, saved with the view: 'view' follows the dashboard's again. Shown at once; put back when
    // the save fails.
    async function setWidgetPeriod(widgetId, key){
      const view = activeView();
      if (!view) return;
      const previous = view.definition;
      const definition = JSON.parse(JSON.stringify(object(previous)));
      definition.widgets = array(definition.widgets).map((widget) => clean(widget.id) !== widgetId ? widget
        : key === 'view' ? followDashboard(widget) : { ...widget, time_preset: key });
      view.definition = definition;
      renderMain();
      loadWidgetData();
      try {
        const saved = await api.views.save(state.orgId, view.id, { title: view.title, description: view.description, icon: view.icon, color: view.color, definition });
        if (saved?.view && view.definition === definition) Object.assign(view, saved.view);
      } catch (error) {
        if (view.definition !== definition) return;
        view.definition = previous;
        renderMain();
        loadWidgetData();
        showToast(clean(error && error.message) || (globalThis.PlatformLanguage?.text("stats","m_2dcd1da8d3df64","Could not save the period.") ?? "Could not save the period."), (globalThis.PlatformLanguage?.text("stats","m_7e784f9b5540ab","error") ?? "error"));
      }
    }

    // ── The dashboard (docs/architecture/dashboards.md) ──────────────────────
    // The view's widgets are drawn by the shared dashboard renderer (platform-dashboard), as the CRM overview is: rows
    // on a 12-column grid, minimize, the ⋯ menu, settings, edit mode and the widget library. Stats supplies its kinds
    // (STATS_KINDS, one per chart type, drawn by Stats' own renderers) and owns the data and the saving: a layout
    // change is saved through the view, as the assistant's update_widget writes it. A widget's type is its kind.
    let dash = null, dashViewId = null, dashHost = null;
    const toDashWidget = (widget) => ({ ...object(widget), kind: clean(object(widget).type) });
    const fromDashWidget = (widget) => {
      const { kind, ...rest } = object(widget);
      const next = { ...rest, type: clean(kind) || clean(rest.type) };
      if (!clean(next.style)) delete next.style;
      if (next.minimized !== true) delete next.minimized;
      // "Same as dashboard" in its settings: the widget follows the view's period again, as set_widget_period does.
      if (next.time_preset === '') return followDashboard(next);
      return next;
    };

    // A card's period (GP-487): its own shows by name; one following the dashboard is a quiet calendar icon.
    const periodButton = (widget) => {
      const period = clean(widget.id) && hasMetric(widget) ? widgetPeriod(widget, currentRange()) : null;
      if (!period) return '';
      const label = periodLabel(period.key);
      const tip = period.own ? label : `${(globalThis.PlatformLanguage?.text("stats","m_8212469476b4d3","Same as dashboard") ?? "Same as dashboard")} · ${esc(periodLabel(period.key))}`;
      return `<button type="button" class="st-period${period.own ? ' own' : ''}" data-st-period="${esc(widget.id)}" aria-haspopup="menu" aria-expanded="false" title="${esc(tip)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("stats","m_7bae24f08527ba","Time period") ?? "Time period")}: ${esc(label)}">`
        + (period.own ? `<span>${esc(label)}</span>` : '<i class="fas fa-calendar-days" aria-hidden="true"></i>')
        + '<i class="fas fa-chevron-down st-period-caret" aria-hidden="true"></i></button>';
    };

    // "Ask the assistant to set this up": the assistant opens with the widget's id in the composer, highlighted as context.
    let highlighted = [];
    async function askToSetUp(widget){
      if (!workspace || !assistantOn()) {
        showToast(T('m_stdash_noassist', 'Turn the assistant on in Settings to set up widgets by asking.'), 'error');
        return;
      }
      highlighted = [clean(widget.id)];
      setChatOpen(true);
      const surface = workspace.surface;
      if (!surface) return;
      await Promise.resolve(surface.ready).catch(() => null);
      if (state.destroyed || workspace.surface !== surface) return;
      const what = KIND_LABEL[clean(widget.type)]?.toLowerCase() || 'widget';
      surface.setDraft?.(T('m_stdash_setup_draft', 'Set up the new {what} ({id}) to show ', { what, id: clean(widget.id) }));
    }

    // Layout changes save through the view, one at a time; numbers are read again when what a widget asks for changed.
    let layoutSave = Promise.resolve();
    function onDashChange(nextWidgets, { action } = {}){
      const view = activeView();
      if (!view) return;
      const previous = view.definition;
      const before = JSON.stringify(widgetQueries(view, currentRange()).queries);
      const definition = { ...object(previous), widgets: nextWidgets.map(fromDashWidget) };
      view.definition = definition;
      dash?.update();
      if (JSON.stringify(widgetQueries(view, currentRange()).queries) !== before) loadWidgetData({ background: true });
      layoutSave = layoutSave.catch(() => {}).then(async () => {
        if (view.definition !== definition) return;
        try {
          const saved = await api.views.save(state.orgId, view.id, { title: view.title, description: view.description, icon: view.icon, color: view.color, definition });
          if (saved?.view && view.definition === definition) Object.assign(view, saved.view);
        } catch (error) {
          if (view.definition !== definition) return;
          view.definition = previous;
          dash?.update();
          showToast(clean(error && error.message) || T('m_stdash_save_failed', 'Could not save the layout.'), (globalThis.PlatformLanguage?.text("stats","m_7e784f9b5540ab","error") ?? "error"));
        }
      });
    }

    function syncEditButton(){
      const button = root.querySelector('[data-st="edit-layout"]');
      if (!button) return;
      const on = !!dash?.editing?.();
      button.setAttribute('aria-pressed', String(on));
      button.classList.toggle('primary', on);
      button.hidden = !activeView() || !window.FirstMateDashboard;
    }

    function mountDashboard(main){
      const view = activeView();
      if (!window.FirstMateDashboard || !main) return null;
      if (dash && dashViewId === clean(view?.id) && dashHost?.isConnected) return dash;
      dash?.destroy();
      dashHost = main.querySelector('[data-st="dash"]');
      if (!dashHost) return null;
      dashViewId = clean(view?.id);
      dash = window.FirstMateDashboard.mount(dashHost, {
        kinds: statsKinds(),
        className: 'st-dash',
        // The view provides its organization and its period: the picker offers the kinds that take a period.
        host: 'stats', scope: () => ({ organization: state.orgId, period: currentRange() }),
        widgets: () => array(object(activeView()?.definition).widgets).map(toDashWidget),
        onChange: onDashChange,
        context: () => ({ statsData: state.widgetData, statsLoading: state.loading, statsLabels: state.labels, periodButton, setUp: askToSetUp }),
        L: dashL,
        max: 24,
        // Ids the assistant can be told about: the kind and a number ("table_2").
        newId: (list) => {
          const ids = new Set(list.map((widget) => clean(widget.id)));
          let n = list.length + 1;
          while (ids.has(`widget_${n}`)) n += 1;
          return `widget_${n}`;
        },
        onEdit: () => { syncEditButton(); renderMain(); }
      });
      syncEditButton();
      return dash;
    }

    function renderMain(){
      const main = root.querySelector('[data-st="main"]');
      if (!main) return;
      if (!main.querySelector('[data-st="dash"]')) {
        main.innerHTML = '<div data-st-block="banner"></div><div data-st-block="empty"></div><div data-st="dash"></div>';
        dash?.destroy(); dash = null;
      }
      const view = activeView();
      const bannerEl = main.querySelector('[data-st-block="banner"]'), emptyEl = main.querySelector('[data-st-block="empty"]');
      const banner = state.sync && state.sync.backfill_done === false
        ? `<div class="st-banner"><i class="fas fa-rotate fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("stats","m_254672ac54bfa8"," Building your stats warehouse — numbers may be incomplete for a minute…") ?? " Building your stats warehouse — numbers may be incomplete for a minute…")}</div>`
        : '';
      if (bannerEl.innerHTML !== banner) bannerEl.innerHTML = banner;
      const widgets = array(object(view?.definition).widgets);
      const editing = !!dash?.editing?.();
      const empty = !view
        ? "<div class=\"st-empty-view\"><h3>" + (globalThis.PlatformLanguage?.htmlText("stats","m_cd4d9d5b397b33","No stats views yet") ?? "No stats views yet") + "</h3><p>" + (globalThis.PlatformLanguage?.htmlText("stats","m_e7c73800d52870","Create a view or ask the assistant to build one for you.") ?? "Create a view or ask the assistant to build one for you.") + "</p></div>"
        : !widgets.length && !editing
          ? ("<div class=\"st-empty-view\"><h3>" + ((v1) => globalThis.PlatformLanguage?.htmlText("stats","m_02ca24837389af",`${v1} is empty`,{v1}) ?? `${v1} is empty`)(esc(view.title)) + "</h3>")
            + `<p>${(globalThis.PlatformLanguage?.htmlText("stats","m_c52e1e28af7e4e","Open the assistant and describe what you want to see — it will build the widgets for you.") ?? "Open the assistant and describe what you want to see — it will build the widgets for you.")}</p>`
            + (window.FirstMateDashboard ? `<button type="button" class="st-btn" data-st="add-first"><i class="fas fa-plus"></i>${esc(T('m_stdash_add_widget', 'Add a widget'))}</button>` : '') + '</div>'
          : '';
      if (emptyEl.innerHTML !== empty) {
        emptyEl.innerHTML = empty;
        emptyEl.querySelector('[data-st="add-first"]')?.addEventListener('click', () => { mountDashboard(main)?.edit(true); dash?.openLibrary(); });
      }
      if (!view) { dash?.destroy(); dash = null; dashViewId = null; syncEditButton(); return; }
      if (!window.FirstMateDashboard) {
        main.querySelector('[data-st="dash"]').innerHTML = `<div class="st-empty">${(globalThis.PlatformLanguage?.htmlText("stats","m_d2da77452877dd","Loading…") ?? "Loading…")}</div>`;
        loadDashboardLibrary().then(() => { if (!state.destroyed) { main.querySelector('[data-st="dash"]').innerHTML = ''; renderMain(); } });
        return;
      }
      if (!mountDashboard(main)) return;
      dash.update();
      syncEditButton();
    }

    // ── View modal ─────────────────────────────────────────────────────────

    function closeModal(){
      const modal = state.modal;
      state.modal = null;
      if (modal) modal.remove();
    }

    // On a phone the view dialog is the platform's phone sheet, rising from the bottom (GP-131); dragging its top
    // down, tapping the page above it or its close button puts it away. Elsewhere it is the one settings window every
    // app's gear opens (AppChrome.settingsModal, GP-620): its title in the bar, the X at its end, Escape closes it.
    function openSheet(title, content){
      const element = document.createElement('aside');
      element.className = 'st-sheet';
      element.hidden = true;
      element.innerHTML = `<header class="st-sheet-head"><h3 class="st-sheet-title"></h3></header><div class="st-sheet-main"><div class="st-sheet-scroll">${content}</div></div>`;
      element.querySelector('.st-sheet-title').textContent = title;
      document.body.append(element);
      const win = window.FirstMateWindows.attach({
        element,
        header:element.querySelector('.st-sheet-head'),
        title:element.querySelector('.st-sheet-title'),
        body:element.querySelector('.st-sheet-main'),
        host:document.body,
        name:'stats-view',
        label:title,
        mode:'fullscreen',
        mobileSheet:true,
        titleMenu:false,
        onClose:() => { if (state.modal?.element === element) closeModal(); }
      });
      win.setVisible(true);
      return { element, remove(){ win.destroy(); } };
    }

    function openViewModal(view){
      closeModal();
      const isNew = !view;
      const selected = {
        icon: viewIcon(view?.icon),
        color: clean(view?.color) || '#175cd3'
      };
      const heading = isNew
        ? (globalThis.PlatformLanguage?.text("stats","m_e8c6320181f800","New stats view") ?? "New stats view")
        : (globalThis.PlatformLanguage?.text("stats","m_551e1ad0a3a732","View settings") ?? "View settings");
      const content = `
          <div class="st-field"><label>${(globalThis.PlatformLanguage?.htmlText("stats","m_29dbd3d8b69f55","Title") ?? "Title")}</label><input data-m="title" maxlength="60" value="${String(esc(view?.title || ''))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("stats","m_94556c446164c0","e.g. Sales Overview") ?? "e.g. Sales Overview")}"></div>
          <div class="st-field"><label>${(globalThis.PlatformLanguage?.htmlText("stats","m_aa136ecb65672f","Description") ?? "Description")}</label><input data-m="description" maxlength="140" value="${String(esc(view?.description || ''))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("stats","m_a3f9a6b065b2d8","Optional") ?? "Optional")}"></div>
          <div class="st-field"><label>${(globalThis.PlatformLanguage?.htmlText("stats","m_3e4ee0ace818e7","Icon") ?? "Icon")}</label><div class="st-swatches" data-m="icons">${String(VIEW_ICONS.map((icon) =>
            `<span class="st-swatch ${icon === selected.icon ? 'selected' : ''}" data-icon="${esc(icon)}"><i class="fas ${esc(icon)}"></i></span>`).join(''))}</div></div>
          <div class="st-field"><label>${(globalThis.PlatformLanguage?.htmlText("stats","m_db7002926d9977","Color") ?? "Color")}</label><div class="st-swatches" data-m="colors">${String(VIEW_COLORS.map((color) =>
            `<span class="st-swatch color ${color === selected.color ? 'selected' : ''}" data-color="${esc(color)}" style="background:${esc(color)}"></span>`).join(''))}</div></div>
          ${String(isNew ? `<div class="st-field"><label>${(globalThis.PlatformLanguage?.htmlText("stats","m_1ceddb8b63f512","Start from") ?? "Start from")}</label><div class="st-preset-list" data-m="presets">
            <div class="st-preset-item" data-preset=""><i class="fas fa-wand-magic-sparkles"></i><div><div class="name">${(globalThis.PlatformLanguage?.htmlText("stats","m_7860b2aaae1cb5","Blank") ?? "Blank")}</div><div class="desc">${(globalThis.PlatformLanguage?.htmlText("stats","m_21bf131164f9a0","Create an empty view, then tell the assistant what you want to see.") ?? "Create an empty view, then tell the assistant what you want to see.")}</div></div></div>
            ${array(object(state.schema).view_presets).map((preset) =>
              `<div class="st-preset-item" data-preset="${esc(preset.id)}"><i class="fas ${esc(viewIcon(preset.icon))}"></i><div><div class="name">${esc(preset.title)}</div><div class="desc">${esc(preset.description)}</div></div></div>`).join('')}
          </div></div>` : '')}
          <div class="st-modal-actions">
            ${String(!isNew ? `<button class="st-btn danger" data-m="delete">${(globalThis.PlatformLanguage?.htmlText("stats","m_5934f6da3456df","Delete view") ?? "Delete view")}</button>` : '')}
            <button class="st-btn" data-m="cancel">${(globalThis.PlatformLanguage?.htmlText("stats","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
            ${String(!isNew ? `<button class="st-btn primary" data-m="save">${(globalThis.PlatformLanguage?.htmlText("stats","m_5bab3e72de1ebf","Save") ?? "Save")}</button>` : '')}
          </div>`;
      const phone = typeof window.FirstMateWindows?.attach === 'function' && window.matchMedia?.('(max-width: 760px)').matches;
      let overlay;
      if (phone) {
        state.modal = openSheet(heading, content);
        overlay = state.modal.element;
      } else {
        const modal = window.AppChrome.settingsModal({
          id: 'stats-view', size: 'small', title: heading,
          render: (body) => { body.innerHTML = content; },
          onClose: () => { if (state.modal?.modal === modal) closeModal(); }
        });
        state.modal = { modal, remove(){ modal.close(); } };
        overlay = modal.body;
      }
      const pick = (holder, attr) => {
        overlay.querySelectorAll(`[data-m="${holder}"] .st-swatch`).forEach((el) => el.addEventListener('click', () => {
          overlay.querySelectorAll(`[data-m="${holder}"] .st-swatch`).forEach((s) => s.classList.remove('selected'));
          el.classList.add('selected');
          selected[attr === 'data-icon' ? 'icon' : 'color'] = clean(el.getAttribute(attr));
        }));
      };
      pick('icons', 'data-icon');
      pick('colors', 'data-color');
      overlay.querySelector('[data-m="cancel"]')?.addEventListener('click', closeModal);

      const readForm = () => ({
        title: clean(overlay.querySelector('[data-m="title"]')?.value),
        description: clean(overlay.querySelector('[data-m="description"]')?.value),
        icon: selected.icon,
        color: selected.color
      });

      if (isNew) {
        overlay.querySelectorAll('[data-m="presets"] .st-preset-item').forEach((el) => el.addEventListener('click', () => {
          createView(clean(el.getAttribute('data-preset')), readForm());
        }));
      } else {
        overlay.querySelector('[data-m="save"]')?.addEventListener('click', async () => {
          const form = readForm();
          try {
            await api.views.save(state.orgId, view.id, {
              title: form.title || view.title, description: form.description,
              icon: form.icon, color: form.color, definition: object(view.definition)
            });
            closeModal();
            await loadViews();
            renderShell();
          } catch (error) {
            showToast(clean(error && error.message) || 'Could not save the view.', (globalThis.PlatformLanguage?.text("stats","m_7e784f9b5540ab","error") ?? "error"));
          }
        });
        overlay.querySelector('[data-m="delete"]')?.addEventListener('click', async () => {
          if (!window.confirm(((v0) => globalThis.PlatformLanguage?.text("stats","m_5de0b9876cb373",`Delete the "${v0}" view? This cannot be undone.`,{v0}) ?? `Delete the "${v0}" view? This cannot be undone.`)(view.title))) return;
          try {
            await api.views.remove(state.orgId, view.id);
            closeModal();
            state.activeViewId = '';
            await loadViews();
            renderShell();
            await loadWidgetData();
          } catch (error) {
            showToast(clean(error && error.message) || 'Could not delete the view.', (globalThis.PlatformLanguage?.text("stats","m_7e784f9b5540ab","error") ?? "error"));
          }
        });
      }
    }

    // ── The assistant ──────────────────────────────────────────────────────
    // The core assistant in its standard workspace (GP-311): the conversation on the left, the dashboard on the right.
    // Each view has the person's own conversation (POST /v1/stats/.../conversation, subject stats:<view id>,
    // stats/assistant.ts); it answers with charts and changes the views, which are read again after each turn.
    let workspace = null;
    let mountedViewId = null;
    // The conversation here is the Stats Agent (a feature of Stats), or the company-wide assistant (GP-326): either
    // one opens it, as the server allows (assistant/api.ts conversationAuth).
    const statsAgentOnly = () => {
      const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
      return !!capabilities?.current?.() && capabilities.can?.('apps.assistant') !== true && capabilities.can?.('platform.stats_agent') === true;
    };
    const assistantOn = () => {
      const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
      if (capabilities?.current?.()) return capabilities.can?.('platform.stats_agent') === true || capabilities.can?.('apps.assistant') === true;
      const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
      return !flags?.current?.() || flags.has?.('apps', 'assistant') === true;
    };

    function buildAssistant(){
      const body = root.querySelector('.st-body'), main = root.querySelector('[data-st="main"]');
      if (typeof window.PlatformAssistant?.workspace !== 'function') { root.querySelector('[data-st="chat-toggle"]')?.closest('.st-controls')?.remove(); return; }
      workspace = window.PlatformAssistant.workspace(body, { side: 'left', content: main, chatWidth: 32, widthKey: 'stats', className: 'st-ws', label: (globalThis.PlatformLanguage?.text("stats","m_8a1a2ff14a50f1","Assistant") ?? "Assistant") });
      // The tour points at the conversation and its composer.
      workspace.element.querySelector('.fma-ws-chat').dataset.st = 'chat';
      workspace.compose.dataset.st = 'chat-send';
      root.querySelector('[data-st="chat-toggle"]')?.addEventListener('click', () => setChatOpen(!state.chatOpen));
      // With the assistant docked beside the page (GP-338), the top bar's button is this one: Stats drops its own toggle,
      // the conversation goes on the docked side, and it still opens with Stats until the person closes it.
      releaseDock = window.PlatformAssistant.dock?.host?.(root, {
        isOpen: () => state.chatOpen,
        toggle: () => setChatOpen(!state.chatOpen),
        setSide: () => syncDock()
      }) || null;
      window.addEventListener('fm:assistant:dock', syncDock);
      syncDock();
      setChatOpen(state.chatOpen, { remember: false });
    }

    let releaseDock = null;
    function syncDock(){
      const side = window.PlatformAssistant?.dock?.side?.() || 'tray';
      const docked = side === 'left' || side === 'right';
      root.querySelector('.st-shell')?.toggleAttribute('data-docked', docked);
      workspace?.setSide(side === 'right' ? 'right' : 'left');
    }

    function setChatOpen(open, { remember = true } = {}){
      state.chatOpen = !!open;
      if (remember) rememberChatOpen(open);
      workspace?.setChatHidden(!open);
      workspace?.showChat(!!open);
      const toggle = root.querySelector('[data-st="chat-toggle"]');
      toggle?.classList.toggle('primary', !open);
      toggle?.setAttribute('aria-pressed', String(!!open));
      window.PlatformAssistant?.dock?.syncButton?.();
      if (open) mountAssistant();
    }

    /** The open view's conversation, mounted the first time the assistant shows and again when the view changes. */
    function mountAssistant(){
      if (!workspace || !state.chatOpen || state.destroyed) return;
      const view = activeView();
      const viewId = view ? clean(view.id) : '';
      if (mountedViewId === viewId && workspace.surface) return;
      try { workspace.surface?.destroy?.(); } catch (_) {}
      workspace.surface = null;
      workspace.chat.replaceChildren();
      mountedViewId = viewId;
      if (!assistantOn()) {
        workspace.chat.innerHTML = `<p class="st-agent-off">${esc('The assistant is off for your company. Turn it on in Settings to ask about your numbers and build stats by asking.')}</p>`;
        return;
      }
      const surface = workspace.mount({
        orgId: state.orgId,
        // The Stats Agent holds this conversation where the company-wide assistant is off (GP-326).
        ...(statsAgentOnly() ? { capability: 'platform.stats_agent' } : {}),
        conversations: false,
        intro: true,
        // A widget the person asked to have set up is highlighted as context for that message (stats/assistant.ts).
        getContext: () => ({ surface: 'stats', view_id: mountedViewId || undefined, ...(highlighted.length ? { highlighted_widgets: highlighted } : {}) }),
        loadContext: async () => {
          const { thread } = await api.conversation(state.orgId, { view_id: viewId });
          return { main_thread: thread, threads: [thread], agents: [], dashboard: [] };
        },
        // A turn may have changed the views: read them and their numbers again.
        onTurn: (phase) => {
          if (phase !== 'done' || state.destroyed) return;
          highlighted = [];
          void loadViews().then(() => { renderShell(); return loadWidgetData(); }).catch(() => {});
        }
      });
      Promise.resolve(surface?.ready).then(() => null, (error) => error).then((error) => {
        if (error && !state.destroyed && workspace.surface === surface) workspace.chat.innerHTML = `<p class="st-agent-off">${esc(clean(error.message) || 'The assistant is unavailable.')}</p>`;
      });
    }

    // ── Boot / lifecycle ───────────────────────────────────────────────────

    const refreshEvents = ['fm:projects:refresh', 'fm:money:updated', 'fm:work:updated'];
    let refreshTimer = null;
    const onExternalRefresh = () => {
      if (state.destroyed || !state.active) return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => loadWidgetData({ background:true }), 1200);
    };
    refreshEvents.forEach((name) => window.addEventListener(name, onExternalRefresh));

    // The styled hover card for chart marks and table cells ([data-tip], GP-538): one per app, at the pointer.
    const tip = document.createElement('div');
    tip.className = 'st-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let tipTarget = null;
    const hideTip = () => { if (!tipTarget) return; tipTarget = null; tip.classList.remove('on'); };
    const onTipMove = (event) => {
      const el = event.target?.closest?.('[data-tip]');
      if (!el || !root.contains(el)) { hideTip(); return; }
      if (el !== tipTarget) {
        tipTarget = el;
        const [head = '', ...rest] = String(el.getAttribute('data-tip') || '').split('\n');
        tip.innerHTML = `<b>${esc(head)}</b>${rest.map(esc).join('\n')}`;
        tip.classList.add('on');
      }
      const box = tip.getBoundingClientRect();
      let left = event.clientX + 14, top = event.clientY + 14;
      if (left + box.width > window.innerWidth - 8) left = event.clientX - box.width - 14;
      if (top + box.height > window.innerHeight - 8) top = event.clientY - box.height - 14;
      tip.style.left = `${Math.max(8, left)}px`;
      tip.style.top = `${Math.max(8, top)}px`;
    };
    root.addEventListener('pointermove', onTipMove);
    root.addEventListener('pointerdown', onTipMove);
    root.addEventListener('pointerleave', hideTip);
    root.addEventListener('scroll', hideTip, true);
    const onDocumentClick = (event) => {
      // The path as dispatched: the picker redraws on its own click, which detaches the target.
      const path = event.composedPath();
      if (state.viewsOpen && !path.some((el) => el?.dataset?.st === 'views')) setViewsOpen(false);
      if (periodMenu && !path.includes(periodMenu.el) && !path.includes(periodMenu.anchor)) closePeriodMenu();
    };
    document.addEventListener('click', onDocumentClick);
    const onKeyDown = (event) => {
      if (periodMenu) {
        if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); closePeriodMenu(true); return; }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); movePeriodFocus(event.key === 'ArrowDown' ? 1 : -1); return; }
        if (event.key === 'Tab') closePeriodMenu();
      }
      if (event.key !== 'Escape' || !state.viewsOpen) return;
      event.stopPropagation();
      setViewsOpen(false);
      root.querySelector('[data-st="view-pick"]')?.focus?.();
    };
    document.addEventListener('keydown', onKeyDown, true);
    // The Stats tour shows the assistant tray and ends in it ("Try it out"), so the tray opens when the tour plays.
    const onGuidePlaying = (event) => { if (clean(event?.detail?.id) === 'stats.tab_tutorial' && !state.chatOpen) setChatOpen(true, { remember:false }); };
    window.addEventListener('fm:guides:playing', onGuidePlaying);

    state.active = true;
    const booted = reloadAll().then(() => mountAssistant());
    // The tour is told in this conversation (an agentic tutorial, GP-326): once the views are in, the open view's
    // conversation shows and the tour speaks there. With the assistant off there is none, and the tour plays as the overlay.
    const releaseChat = window.FirstMateGuides?.registerChat?.('portal.stats', async () => {
      await booted.catch(() => null);
      if (state.destroyed || !workspace || !assistantOn()) return null;
      setChatOpen(true, { remember:false });
      const surface = workspace.surface;
      if (!surface) return null;
      await surface.ready;
      return !state.destroyed && workspace.surface === surface ? surface : null;
    }) || (() => {});

    return {
      destroy(){
        state.destroyed = true;
        tip.remove();
        if (state.syncPollTimer) clearTimeout(state.syncPollTimer);
        if (refreshTimer) clearTimeout(refreshTimer);
        dash?.destroy();
        refreshEvents.forEach((name) => window.removeEventListener(name, onExternalRefresh));
        document.removeEventListener('click', onDocumentClick);
        document.removeEventListener('keydown', onKeyDown, true);
        closePeriodMenu();
        window.removeEventListener('fm:guides:playing', onGuidePlaying);
        releaseChat();
        releaseDock?.();
        window.removeEventListener('fm:assistant:dock', syncDock);
        workspace?.destroy();
        closeModal();
        state.faqs?.handle?.destroy?.();
        root.innerHTML = '';
      },
      setActive(active){
        state.active = active !== false;
      },
      update(nextContext){
        if (clean(nextContext?.orgId) && clean(nextContext.orgId) !== state.orgId) {
          state.orgId = clean(nextContext.orgId);
          state.activeViewId = '';
          reloadAll();
        }
      },
      refresh(){ return loadWidgetData({ background:true }); }
    };
  }

  runtime.registerApp({
    id: 'portal.stats',
    package: 'stats',
    kind: 'portal_tab',
    title: (globalThis.PlatformLanguage?.text("stats","m_bd451534def6c4","Stats") ?? "Stats"),
    terminologyKey: 'stats.portal_tab',
    icon: 'fa-chart-column',
    order: 53,
    surfaces: ['portal_tab'],
    regions: ['main'],
    visible: true,
    fullBleed: true,
    mount: createApp
  });
})();

/* Declarative content contract shared by entity windows. Domain renderers retain
 * their nodes, state and authorization; this module only owns presentation. */
(function(root){
  'use strict';
  if(root.FirstMateWindowShell)return;
  let trayTabSequence=0,sidebarSequence=0;
  function styles(){
    if(document.getElementById('fm-window-shell-style'))return;
    const style=document.createElement('style');style.id='fm-window-shell-style';
    style.textContent=`
.fm-entity-window .fm-shell-identity{display:flex!important;align-items:center;gap:8px;min-width:0;font-size:16px!important;font-weight:800!important;padding-left:16px!important;overflow:hidden}
.fm-shell-identity>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-entity-window .fm-shell-header{position:relative;flex:none;background:#fff;color:#101828;border-bottom:1px solid #e4e7ec}
.fm-entity-window .fm-shell-header .fm-window-controls{height:32px!important;gap:0!important}
.fm-entity-window .fm-shell-header .fm-window-controls button{width:30px!important;height:32px!important;min-height:32px!important;border:0!important;border-radius:6px}
.fm-shell-tabs{display:flex!important;align-items:stretch;gap:0!important;padding:0!important;margin:0!important;min-height:32px;overflow:auto;border-bottom:1px solid #e4e7ec;background:#fff}
.fm-entity-window .fm-shell-tabs.single-tab,.fm-entity-window .fm-shell-tabs[hidden],.fm-entity-window .fm-shell-tabs:empty,.fm-entity-window .fm-project-tray-tabs:empty{display:none!important}
.fm-shell-tabs>button{box-sizing:border-box;flex:none;height:32px!important;min-height:32px!important;padding:4px 12px!important;border:0!important;border-radius:0!important;background:transparent!important;color:#667085;font-family:inherit;font-size:11px;font-weight:800;cursor:pointer}
.fm-shell-tabs[data-tab-style=underline]>button:is([aria-selected=true],[data-pane-open=true]){color:var(--primary-readable,var(--primary,#d93025))!important;box-shadow:inset 0 -3px 0 var(--primary,#d93025)!important}
.fm-shell-tabs[data-tab-style=pills]{gap:4px!important;padding:3px!important}
.fm-shell-tabs[data-tab-style=pills]>button{border-radius:6px!important}
.fm-shell-tabs[data-tab-style=pills]>button:is([aria-selected=true],[data-pane-open=true]){background:var(--primary-light,#eef2ff)!important;box-shadow:none!important}
.fm-shell-panes{display:flex;flex:1;min-height:0;min-width:0;overflow:auto}
.fm-shell-pane{display:flex;flex-direction:column;min-width:160px;min-height:0;overflow:hidden}
.fm-shell-pane[hidden],.fm-shell-sidebar[hidden]{display:none!important}
.fm-shell-divider{flex:0 0 6px;border:0;padding:0;background:#d0d5dd;cursor:col-resize;touch-action:none}
.fm-shell-divider:focus-visible{outline:2px solid #175cd3;outline-offset:-2px}
.fm-shell-tray-tabs{display:flex;margin-left:auto;align-items:center;flex:none}
.fm-shell-tray-tabs[hidden]{display:none}.fm-shell-tray-tabs button{width:32px;height:30px;border:0;background:none;cursor:pointer}
.fm-shell-tray{display:flex;flex-direction:column;flex:0 0 min(380px,45%);min-width:0;overflow:auto;border-left:1px solid #e4e7ec}
.fm-shell-tray[hidden]{display:none}.fm-shell-tray>header{display:flex;justify-content:space-between;padding:8px;border-bottom:1px solid #e4e7ec}
.fm-shell-tray-content{flex:1;min-height:0;overflow:auto}
.fm-entity-window>.fm-shell-header[data-header-rows="1"]{height:36px!important;min-height:36px!important;padding:0!important;display:flex;align-items:center}
.fm-shell-header[data-header-rows="1"]>.fm-shell-identity{flex:1}
.fm-entity-window[data-window=minimized]>.fm-shell-header{height:30px!important;min-height:30px!important}
.fm-shell-toolbar{display:flex;flex:none;min-width:0;background:#fff;border-bottom:1px solid #e4e7ec}
.fm-shell-toolbar>.fm-shell-tabs{flex:1;min-width:0;border-bottom:0}
.fm-entity-window .fm-shell-header[data-header-rows="2"]{display:grid!important;grid-template-columns:minmax(0,1fr) auto auto auto;grid-template-rows:36px auto;height:auto!important;min-height:36px!important;padding:0;box-sizing:content-box}
.fm-shell-header[data-header-rows="2"]>.fm-shell-identity{grid-row:1;grid-column:1 / -1;padding:0 224px 0 16px}
.fm-shell-header[data-header-rows="2"]>.r-window-bar-actions{position:absolute;top:0;right:0;width:auto;border:0}
.fm-shell-header[data-header-rows="2"]>.fm-shell-tabs{grid-row:2;grid-column:1;min-width:0;min-height:0;height:32px;box-sizing:border-box;border-bottom:0!important;overflow:hidden}
.fm-shell-header[data-header-rows="2"]>.fm-project-tray-tabs{grid-row:2;grid-column:4;display:flex;align-items:center;gap:2px;padding:0 4px}
.fm-shell-header[data-header-rows="2"]>.fm-project-tray-tabs button{position:static;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:32px;height:30px;padding:0;border:0;border-radius:5px;background:none;color:#667085;font-family:inherit;font-size:13.3333px;font-weight:400;line-height:normal}
/* Minimized, an entity window is one bar: its icon and name, then restore and close (GP-125), in the shared minimized
   look (window-manager.js variables, GP-153). The open header's
   second row (tabs, tray buttons) and the identity's room for the floating controls would leave the name no width; its
   36px min-height would push the name below the bar's middle. */
.fm-entity-window[data-window=minimized]>.fm-shell-header{display:flex!important;align-items:center;gap:4px;box-sizing:border-box!important;height:30px!important;min-height:30px!important;padding:0 2px 0 8px!important;border-bottom:0!important;overflow:hidden}
.fm-entity-window[data-window=minimized]>.fm-shell-header>:not(.fm-shell-identity,.r-window-bar-actions){display:none!important}
.fm-entity-window[data-window=minimized]>.fm-shell-header>.fm-shell-identity{flex:1;gap:var(--fm-min-gap);padding:0!important;font-size:var(--fm-min-font-size)!important;font-weight:var(--fm-min-font-weight)!important;color:var(--fm-min-color)}
.fm-entity-window[data-window=minimized]>.fm-shell-header>.fm-shell-identity :is(i,.fm-contact-title-icon){display:grid;place-items:center;flex:none;width:18px;height:18px;padding:0;border-radius:0;background:none;color:var(--primary,#d93025);font-size:var(--fm-min-icon-size)}
.fm-entity-window[data-window=minimized]>.fm-shell-header>.r-window-bar-actions{position:static!important;flex:none;height:28px}
.fm-entity-window[data-window=minimized]>.fm-shell-header .fm-window-controls{height:28px!important}
.fm-entity-window[data-window=minimized]>.fm-shell-header .fm-window-controls button{width:var(--fm-min-button-width)!important;height:28px!important;min-height:28px!important;border:0!important;border-radius:6px!important;color:var(--fm-min-color)}
.fm-shell-tabs.fm-tabs-revealing>button{position:relative}
.fm-shell-tabs.fm-tabs-revealing>button:first-child{z-index:1;background:#fff!important}
.fm-entity-window .fm-shell-header:is([data-window-mobile=true],[data-window-narrow=true]){display:grid!important;grid-template-columns:minmax(0,1fr) auto;grid-template-rows:60px auto;height:auto!important;min-height:60px!important;padding-top:var(--fm-window-safe-top,env(safe-area-inset-top,0px))!important}
.fm-entity-window .fm-shell-header:is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-identity{grid-column:1;grid-row:1!important;padding:0 4px 0 16px!important;font-size:18px!important;align-self:stretch}
.fm-entity-window .fm-shell-header:is([data-window-mobile=true],[data-window-narrow=true])>.r-window-bar-actions{position:static;grid-row:1;grid-column:2;align-self:center}
.fm-entity-window .fm-shell-header[data-window-mobile=true] .fm-window-controls{height:60px!important}
.fm-entity-window .fm-shell-header[data-window-mobile=true] .fm-window-controls button[data-window-action=close]{width:44px!important;height:44px!important;min-height:44px!important;border:1px solid #e4e7ec!important;border-radius:14px!important}
.fm-entity-window .fm-shell-header:is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs{grid-row:2;grid-column:1 / -1}
.fm-entity-window .fm-shell-header:is([data-window-mobile=true],[data-window-narrow=true])>.fm-project-tray-tabs{grid-column:2;grid-row:2}
/* Phone project window (and the contact window, FM-547): one tight title row (identity, header action, close) over tabs that use the full width; the trays are a footer bar. */
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true]){grid-template-columns:minmax(0,1fr) auto auto!important;grid-template-rows:48px auto!important;min-height:48px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-identity{grid-column:1!important;grid-row:1!important;padding:0 12px 0 14px!important;gap:7px;font-size:16px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-identity>i{font-size:15px}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true]) :is(#rWindowProjectTitle,.r-window-project-title){font-size:16px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.modal-shell-actions{grid-column:2!important;grid-row:1!important;align-self:center;border-left:0!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.r-window-bar-actions{grid-column:3!important;grid-row:1!important;position:static!important;align-self:center}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header)[data-window-mobile=true] .fm-window-controls{height:48px!important;padding:0 8px 0 2px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header)[data-window-mobile=true] .fm-window-controls button[data-window-action=close]{width:36px!important;height:36px!important;min-height:36px!important;border-radius:11px!important;font-size:16px}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs{grid-row:2!important;grid-column:1 / -1!important;display:grid!important;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);width:100%;height:42px!important;min-height:42px!important;border-top:1px solid #f2f4f7;overflow:hidden}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button{display:flex;align-items:center;justify-content:center;width:100%;min-width:0!important;height:42px!important;min-height:42px!important;padding:0 2px!important;transition:color .18s ease,box-shadow .2s ease}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button i{font-size:17px}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]) :is(#rMeasureTabs,#rOpeningReportTabs){height:42px!important;min-height:42px!important;border-top:1px solid #f2f4f7}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]) :is(#rMeasureTabs,#rOpeningReportTabs) .r-measure-tab{height:42px!important;min-height:42px!important}
/* Phone project window (2026-10-26): tabs that name themselves, a tiny label under each icon. The 48px title row stays: the
   route precover in portal/index.php paints the same geometry before scripts load. */
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs{height:42px!important;min-height:42px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button{position:relative;flex-direction:column;gap:2px!important;height:42px!important;min-height:42px!important;padding:3px 2px 2px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button i{font-size:15px;line-height:16px}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button .pv-tab-label{display:block!important;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px!important;line-height:12px;font-weight:600;letter-spacing:0}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button .pv-tab-badge{position:absolute;top:2px;right:3px;margin:0;font-size:8px;line-height:12px;padding:0 4px}
/* New and Setup are a round badge on the icon's top-right corner (tab-guides.js, FM-362). */
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs>button .pv-tab-badge:is(.pv-tab-badge--new,.pv-tab-badge--setup){top:0;right:auto;left:50%;margin:0 0 0 3px}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]) :is(#rMeasureTabs,#rOpeningReportTabs){height:40px!important;min-height:40px!important}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]) :is(#rMeasureTabs,#rOpeningReportTabs) .r-measure-tab{height:40px!important;min-height:40px!important;flex-direction:column;gap:2px!important}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]) :is(#rMeasureTabs,#rOpeningReportTabs) .r-measure-tab i{font-size:14px!important}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]) :is(#rMeasureTabs,#rOpeningReportTabs) .r-measure-tab .pv-tab-label{display:block!important;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px!important;line-height:12px;font-weight:600}
/* On a phone the trays are a footer bar along the bottom of the window (project-trays.js). The loading
   window paints the same bar from its placeholder buttons so nothing moves when the project arrives. */
.fm-entity-window .fm-project-loading-header[data-window-mobile=true]>.fm-project-tray-tabs{position:fixed!important;left:0;right:0;bottom:0;top:auto;z-index:5;display:flex!important;align-items:stretch;justify-content:space-around;gap:0;height:auto;min-height:0!important;margin:0;padding:0 6px var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px))!important;background:#fff!important;border:0!important;border-top:1px solid #e4e7ec!important;box-shadow:0 -1px 2px #1018280a}
.fm-entity-window .fm-project-loading-header[data-window-mobile=true]>.fm-project-tray-tabs>button{display:flex!important;flex:1 1 0;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;max-width:112px;width:auto!important;height:52px!important;padding:5px 2px 4px!important;border:0;background:none!important;color:#98a2b3!important;opacity:1}
.fm-entity-window .fm-project-loading-header[data-window-mobile=true]>.fm-project-tray-tabs>button>i{display:grid;place-items:center;width:48px;height:26px;font-size:16px}
.fm-entity-window .fm-project-loading-header[data-window-mobile=true]>.fm-project-tray-tabs>button::after{content:attr(aria-label);display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;line-height:13px;font-weight:600}
/* A narrow desktop window (GP-525) lays its header out like the phone's but its loading header sits in the page, where a fixed
   footer would span the screen: its placeholder tray buttons wait hidden until the project's own footer bar arrives. */
.fm-entity-window .fm-project-loading-header[data-window-narrow=true]:not([data-window-mobile=true])>.fm-project-tray-tabs{display:none!important}
.fm-project-tray-tabs .fm-tray-label{display:none}
@media(max-width:760px){.fm-shell-tray{position:absolute;right:0;top:36px;bottom:0;width:min(380px,100%);background:white;z-index:5}}
/* A collapsible sidebar (sidebarToggle, GP-152) works as the project window's details tray: the title opens and closes it,
   with arrows beside it pointing the way it will go. Open, it starts under the title row, joins the header into one white
   column and pushes the tabs and the content right. A phone keeps the owner's own layout. */
.fm-shell-sidebar-toggle{display:flex;align-items:center;gap:8px;min-width:0;max-width:100%;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.fm-shell-sidebar-toggle>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-shell-sidebar-toggle::after{content:'\\f101';flex:none;font-family:'Font Awesome 6 Free','Font Awesome 5 Free';font-weight:900;font-size:12px;line-height:1;color:#98a2b3;transition:color .16s ease}
.fm-shell-sidebar-toggle[aria-expanded=true]::after{content:'\\f100'}
@media(hover:hover){.fm-shell-sidebar-toggle:hover::after{color:var(--primary-readable,var(--primary,#d93025))}}
.fm-shell-sidebar-toggle:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px;border-radius:4px}
.fm-entity-window:is([data-window-mobile=true],[data-window=minimized]) .fm-shell-sidebar-toggle{cursor:inherit}
.fm-entity-window:is([data-window-mobile=true],[data-window=minimized]) .fm-shell-sidebar-toggle::after{display:none}
.fm-entity-window[data-window=minimized] .fm-shell-sidebar-toggle{flex:1;gap:var(--fm-min-gap);pointer-events:none}
.fm-entity-window[data-window=minimized] .fm-shell-sidebar-toggle>i{display:grid;place-items:center;flex:none;width:18px;height:18px;font-size:var(--fm-min-icon-size)}
@media(min-width:761px){
.fm-entity-window.fm-shell-collapsible:not([data-window-mobile=true]) .fm-shell-sidebar{position:absolute!important;z-index:6;left:0;top:36px;bottom:0;width:var(--fm-shell-sidebar-w,420px)!important;height:auto!important;max-width:none!important;border-right:0!important;transform:translateX(-101%);visibility:hidden;transition:transform .34s var(--fm-shell-sidebar-ease),visibility 0s linear .34s}
.fm-entity-window.fm-shell-collapsible:not([data-window-mobile=true]) .fm-shell-sidebar::after{content:'';position:absolute;right:0;top:33px;bottom:0;width:1px;background:#e4e7ec;pointer-events:none}
.fm-entity-window.fm-shell-collapsible.fm-sidebar-open:not([data-window-mobile=true]) .fm-shell-sidebar{transform:none;visibility:visible;transition:transform .34s var(--fm-shell-sidebar-ease),visibility 0s}
.fm-entity-window.fm-shell-collapsible:not([data-window-mobile=true]) .fm-shell-tabs{transition:margin-left .34s var(--fm-shell-sidebar-ease)}
.fm-entity-window.fm-shell-collapsible.fm-sidebar-open:not([data-window-mobile=true]) .fm-shell-tabs{margin-left:var(--fm-shell-sidebar-w,420px)!important}
.fm-entity-window.fm-shell-collapsible:not([data-window-mobile=true]) .fm-shell-sidebar-host{transition:padding-left .34s var(--fm-shell-sidebar-ease)}
.fm-entity-window.fm-shell-collapsible.fm-sidebar-open:not([data-window-mobile=true]) .fm-shell-sidebar-host{padding-left:var(--fm-shell-sidebar-w,420px)}
}
.fm-entity-window.fm-shell-collapsible{--fm-shell-sidebar-ease:cubic-bezier(.22,1,.36,1)}
@media(prefers-reduced-motion:reduce){.fm-entity-window.fm-shell-collapsible :is(.fm-shell-sidebar,.fm-shell-tabs,.fm-shell-sidebar-host){transition:none!important}}
`;document.head.append(style);
  }
  function trayStyles(){
    if(document.getElementById('fm-tray-shell-style'))return;
    const style=document.createElement('style');style.id='fm-tray-shell-style';style.textContent=`
.fm-tray-shell{--fm-tray-line:var(--border,#e4e7ec);--fm-tray-accent:var(--primary-readable,var(--primary,#d93025));display:flex;flex-direction:column;min-height:0;background:var(--panel,#fff);color:var(--text,#101828)}
.fm-tray-shell>.fm-tray-header{box-sizing:border-box;display:flex;align-items:center;flex:none;gap:8px;min-height:44px;padding:5px 10px;border-bottom:1px solid var(--fm-tray-line);background:var(--panel,#fff)}
.fm-tray-shell .fm-tray-title{display:flex;align-items:center;gap:8px;flex:1;min-width:0;overflow:hidden;font-size:13px;font-weight:650;white-space:nowrap}
.fm-tray-shell .fm-tray-title>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-tray-shell .fm-tray-title>i{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:7px;background:color-mix(in srgb,var(--primary,#d93025) 9%,white);color:var(--fm-tray-accent);font-size:13px}
.fm-tray-shell>.fm-tray-header .fm-window-controls{gap:2px;margin-left:auto}.fm-tray-shell>.fm-tray-header .fm-window-controls button{width:28px;height:28px;min-height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:#667085;font-size:12px}
.fm-tray-shell>.fm-tray-header .fm-window-controls button:hover{background:#f2f4f7}.fm-tray-shell>.fm-tray-header .fm-window-controls button[data-window-action=close]:hover{background:#d92d20;color:#fff}
.fm-tray-content{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column;overflow:hidden}.fm-tray-tabs{display:flex;align-items:center;flex:none;gap:4px;min-height:39px;padding:4px 8px;border-bottom:1px solid var(--fm-tray-line);background:var(--panel,#fff);overflow-x:auto;scrollbar-width:thin}
.fm-tray-tabs[hidden]{display:none!important}.fm-tray-tabs button{display:inline-flex;align-items:center;justify-content:center;flex:1;min-width:0;min-height:30px;padding:5px 8px;border:0;border-radius:6px;background:transparent;color:#667085;font-family:inherit;font-size:11px;font-weight:600;white-space:nowrap;cursor:pointer}.fm-tray-tabs button:hover{background:#f2f4f7}.fm-tray-tabs button[aria-selected=true]{background:color-mix(in srgb,var(--primary,#d93025) 9%,white);color:var(--fm-tray-accent)}.fm-tray-tabs button:focus-visible{outline:2px solid var(--fm-tray-accent);outline-offset:-2px}
.fm-tray-panes{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column;overflow:hidden}.fm-tray-pane{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column;overflow:auto}.fm-tray-pane[hidden]{display:none!important}
.fm-tray-shell[data-window=minimized]>.fm-tray-content{display:none!important}.fm-tray-shell[data-window=minimized]>.fm-tray-header{height:30px;min-height:30px;padding:0 2px 0 8px;border-bottom:0}.fm-tray-shell[data-window=minimized]>.fm-tray-header .fm-window-controls button{color:var(--fm-min-color)}.fm-tray-shell[data-window-mobile=true]>.fm-tray-header{min-height:60px;padding-left:16px}
`;document.head.append(style);
  }
  // A tray gets the same header and tab/panel contract regardless of its app.
  // Panels retain their nodes when selected so media and drafts are not recreated.
  function trayWindow({element,header,title,body,tabs=[],label='Tray tabs',onSelect}){
    if(!element||!header||!body||!Array.isArray(tabs)||!tabs.length)throw Error('Tray window needs a header, body, and at least one tab.');
    trayStyles();element.classList.add('fm-tray-shell');header.classList.add('fm-tray-header');title?.classList.add('fm-tray-title','fm-window-minimized-identity');
    const content=document.createElement('div'),bar=document.createElement('nav'),panes=document.createElement('div'),entries=new Map();let selected='';
    content.className='fm-tray-content';bar.className='fm-tray-tabs';bar.setAttribute('role','tablist');bar.setAttribute('aria-label',label);panes.className='fm-tray-panes';content.append(bar,panes);element.replaceChild(content,body);
    function refresh(){bar.hidden=[...entries.values()].filter(entry=>!entry.button.hidden).length<2;for(const [id,entry] of entries){entry.button.setAttribute('aria-selected',String(id===selected));entry.button.tabIndex=id===selected?0:-1;entry.panel.hidden=id!==selected;entry.panel.inert=id!==selected;}}
    function select(id,{notify=true,focus=false}={}){if(!entries.has(id))throw Error('Unavailable tray tab: '+id);const changed=selected!==id;selected=id;refresh();if(focus)entries.get(id).button.focus();if(changed&&notify)onSelect?.(id);return entries.get(id).panel;}
    function register({id,label:tabLabel,element:node}){if(!id||!tabLabel||entries.has(id))throw Error('Tray tab needs a unique id and label.');
      const button=document.createElement('button'),panel=document.createElement('section');button.type='button';button.dataset.trayTab=id;button.id=`fm-tray-tab-${++trayTabSequence}`;button.setAttribute('role','tab');button.textContent=tabLabel;panel.className='fm-tray-pane';panel.dataset.trayPanel=id;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-label',tabLabel);panel.setAttribute('aria-labelledby',button.id);if(node)panel.append(node);bar.append(button);panes.append(panel);entries.set(id,{button,panel});if(!selected)selected=id;refresh();return panel;
    }
    bar.addEventListener('click',event=>{const button=event.target.closest('[data-tray-tab]');if(button&&bar.contains(button))select(button.dataset.trayTab);});
    bar.addEventListener('keydown',event=>{const ids=[...entries.keys()].filter(id=>!entries.get(id).button.hidden||id===selected),index=ids.indexOf(selected);let next;if(event.key==='ArrowRight')next=ids[(index+1)%ids.length];if(event.key==='ArrowLeft')next=ids[(index+ids.length-1)%ids.length];if(event.key==='Home')next=ids[0];if(event.key==='End')next=ids.at(-1);if(next){event.preventDefault();select(next,{focus:true});}});
    tabs.forEach(register);
    // hide(id): the tab's button only; its pane still shows when selected (an owner that hides the selected tab picks another).
    return {body:content,tabs:bar,select,register,hide(id,hidden=true){const entry=entries.get(id);if(entry&&entry.button.hidden!==!!hidden){entry.button.hidden=!!hidden;refresh();}},panel:id=>entries.get(id)?.panel||null,get selected(){return selected;},unregister(id){const entry=entries.get(id);if(!entry)return;entry.button.remove();entry.panel.remove();entries.delete(id);if(selected===id){selected='';if(entries.size)select(entries.keys().next().value);}refresh();}};
  }
  // Reveal newly available tabs behind the first tab without delaying access
  // or animating their layout widths. Retained tabs never replay the entrance.
  function revealTabs(tabs, known = ['map']){
    if(!tabs || root.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
    const buttons=[...tabs.querySelectorAll('button[data-tab]')];
    const anchor=buttons[0]?.getBoundingClientRect();
    if(!anchor)return;
    const existing=new Set(known),animations=[];
    for(const button of buttons.slice(1)){
      if(existing.has(button.dataset.tab) || !button.animate)continue;
      const offset=Math.min(0,anchor.right-button.getBoundingClientRect().right);
      animations.push(button.animate([{transform:`translateX(${offset}px)`,opacity:0},{transform:'translateX(0)',opacity:1}],{duration:240,delay:Math.min(120,animations.length*25),easing:'cubic-bezier(.2,.7,.2,1)',fill:'backwards'}));
    }
    if(!animations.length)return;
    tabs.classList.add('fm-tabs-revealing');
    Promise.allSettled(animations.map(a=>a.finished)).then(()=>tabs.classList.remove('fm-tabs-revealing'));
  }
  // Yield a real paint opportunity, not an animation-length loading delay.
  // Hidden/minimized documents must still complete opening in the background.
  function afterPaint(){return new Promise(resolve=>{
    const fallback=root.setTimeout(resolve,100);
    root.requestAnimationFrame(()=>root.setTimeout(()=>{root.clearTimeout(fallback);resolve();},0));
  });}
  function normalizePanes(panes,available){
    if(!Array.isArray(panes)||!panes.length)throw Error('Layout panes must be a nonempty array.');
    const ids=new Set();
    const result=panes.map(p=>{
      if(!p||!available.includes(p.tab)||ids.has(p.tab))throw Error('Unavailable or duplicate window tab: '+p?.tab);
      ids.add(p.tab);const weight=p.weight===undefined?1:p.weight;
      if(typeof weight!=='number'||!Number.isFinite(weight)||weight<=0)throw Error('Pane weights must be positive finite numbers.');
      return {tab:p.tab,weight};
    });
    const total=result.reduce((sum,p)=>sum+p.weight,0);
    if(!Number.isFinite(total))throw Error('Pane weights are too large.');
    if(result.some(p=>p.weight/total===0))throw Error('Pane weights differ too much.');
    return result.map(p=>({...p,weight:p.weight/total}));
  }
  // sidebarToggle: {open, onChange(open)} makes the sidebar collapsible behind the window's title (GP-152), as the project
  // window's details tray is. open is where it starts; onChange hears a person's toggle, so the owner can remember it.
  function collapsibleSidebar({element,header,identity,sidebar,open=true,onChange}){
    element.classList.add('fm-shell-collapsible');sidebar.parentElement?.classList.add('fm-shell-sidebar-host');
    if(!sidebar.id)sidebar.id='fm-shell-sidebar-'+(++sidebarSequence);
    // A button, so the header's drag gesture leaves the press to it (window-manager.js, GP-90).
    const toggle=document.createElement('button');toggle.type='button';toggle.className='fm-shell-sidebar-toggle';toggle.setAttribute('aria-controls',sidebar.id);
    toggle.append(...identity.childNodes);identity.append(toggle);
    let isOpen=!!open;
    const covers=()=>element.dataset.windowMobile==='true'||root.matchMedia?.('(max-width:760px)').matches;
    function sync(){
      const shown=isOpen&&!sidebar.hidden;
      element.classList.toggle('fm-sidebar-open',shown);
      if(covers())toggle.removeAttribute('aria-expanded');else toggle.setAttribute('aria-expanded',String(shown));
    }
    function set(next,{user=false}={}){
      isOpen=!!next;sync();if(user)onChange?.(isOpen);
      // Panes that size themselves (maps, galleries) measure again once the slide has finished.
      root.setTimeout(()=>root.dispatchEvent(new Event('resize')),360);
    }
    toggle.addEventListener('click',event=>{
      if(element.dataset.window==='minimized'||covers())return;
      event.stopPropagation();set(!isOpen,{user:true});
    });
    // The column is the project tray's width: 30% of the window, from 300px to 420px, and never more than half of it.
    const width=()=>{const w=element.clientWidth;if(w)element.style.setProperty('--fm-shell-sidebar-w',Math.round(Math.min(420,Math.max(300,w*.3),w*.5))+'px');};
    if(root.ResizeObserver)new ResizeObserver(width).observe(element);width();
    new MutationObserver(sync).observe(element,{attributes:true,attributeFilter:['data-window-mobile']});
    sync();
    return {set,sync,toggle,get open(){return isOpen;}};
  }
  function mount({element,header,identity,tabs=null,sidebar=null,panes,trays=null,tabStyle='underline',headerRows=1,sidebarToggle=null}){
    styles();header.dataset.headerRows=String(headerRows);element.classList.add('fm-entity-window');header.classList.add('fm-shell-header');identity?.classList.add('fm-shell-identity');
    tabs?.classList.add('fm-shell-tabs');sidebar?.classList.add('fm-shell-sidebar');
    const collapse=sidebar&&identity&&sidebarToggle?collapsibleSidebar({element,header,identity,sidebar,...sidebarToggle}):null;
    function validate(layout={}){
      if(!layout||typeof layout!=='object'||Array.isArray(layout))throw Error('Window layout must be an object.');
      const next={...layout};
      if(next.panes!==undefined)next.panes=normalizePanes(next.panes,(panes?.available() || []));
      if(next.tabStyle!==undefined&&!['underline','pills'].includes(next.tabStyle))throw Error('Unknown window tab style.');
      for(const key of ['tabs','sidebar'])if(next[key]!==undefined&&typeof next[key]!=='boolean')throw Error(key+' must be a boolean.');
      if(next.sidebar===true&&!sidebar)throw Error('This window has no persistent sidebar.');
      if(next.tabs===true&&!tabs)throw Error('This window has no tab bar.');
      if(next.tray!==undefined&&next.tray!==null&&!trays?.available().includes(next.tray))throw Error('Unavailable window tray: '+next.tray);
      for(const key of Object.keys(next))if(!['panes','tabStyle','tabs','sidebar','tray'].includes(key))throw Error('Unknown window layout option: '+key);
      return next;
    }
    function apply(layout={}){
      const next=validate(layout);
      if(next.panes)panes.apply(next.panes);
      if(tabs){if(next.tabs!==undefined)tabs.hidden=!next.tabs;if(next.tabStyle!==undefined)tabs.dataset.tabStyle=next.tabStyle;}
      if(sidebar&&next.sidebar!==undefined){sidebar.hidden=!next.sidebar;collapse?.sync();}
      if(next.tray!==undefined)return trays?.select(next.tray);
    }
    if(tabs)tabs.dataset.tabStyle=tabStyle;
    return {apply,validate,reset(){return apply({tabs:!!tabs,sidebar:!!sidebar,tabStyle,tray:null});},
      // A collapsible sidebar's open state (sidebarToggle); a sidebar the layout hides stays hidden while open.
      get sidebarOpen(){return collapse?collapse.open:!!sidebar&&!sidebar.hidden;},
      setSidebarOpen(open){if(!collapse)throw Error('This window has no collapsible sidebar.');collapse.set(open);}};
  }
  // In-document apps (e.g. Contacts) retain exactly one mounted node per tab.
  function localPanes({container,definitions,onChange}){
    styles();
    container.classList.add('fm-shell-panes');
    let current=[],dividers=[];
    for(const item of definitions){item.element.classList.add('fm-shell-pane');container.append(item.element);}
    function apply(next){
      current=normalizePanes(next,definitions.map(d=>d.tab));
      dividers.forEach(d=>d.remove());dividers=[];
      for(const item of definitions)item.element.hidden=!current.some(p=>p.tab===item.tab);
      current.forEach((pane,index)=>{
        const element=definitions.find(d=>d.tab===pane.tab).element;element.style.order=String(index*2);element.style.flex=`${pane.weight} 1 0px`;
        if(index===current.length-1)return;
        const other=current[index+1],right=definitions.find(d=>d.tab===other.tab).element;
        const divider=document.createElement('div');divider.className='fm-shell-divider';divider.tabIndex=0;divider.role='separator';divider.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","resize_panes","Resize panes") ?? "Resize panes"));divider.setAttribute('aria-orientation','vertical');divider.setAttribute('aria-valuemin','0');divider.setAttribute('aria-valuemax','100');divider.style.order=String(index*2+1);
        const update=ratio=>{const total=pane.weight+other.weight;pane.weight=total*ratio;other.weight=total*(1-ratio);element.style.flex=`${pane.weight} 1 0px`;right.style.flex=`${other.weight} 1 0px`;divider.setAttribute('aria-valuenow',String(Math.round(ratio*100)));root.dispatchEvent(new Event('resize'));};
        update(pane.weight/(pane.weight+other.weight));
        const resize=ratio=>update(Math.max(.15,Math.min(.85,ratio)));
        divider.onkeydown=e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();resize(pane.weight/(pane.weight+other.weight)+(e.key==='ArrowLeft'?-.05:.05));};
        divider.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();divider.setPointerCapture(e.pointerId);const start=e.clientX,width=element.getBoundingClientRect().width+right.getBoundingClientRect().width,ratio=pane.weight/(pane.weight+other.weight);divider.onpointermove=ev=>resize(ratio+(ev.clientX-start)/width);};
        divider.onpointerup=divider.onpointercancel=divider.onlostpointercapture=()=>{divider.onpointermove=null;};container.append(divider);dividers.push(divider);
      });onChange?.(current.map(p=>p.tab));root.dispatchEvent(new Event('resize'));
    }
    // A view registered after the window was built (an organization's own app) joins the same set, hidden until chosen.
    function add(item){if(!item?.tab||!item.element||definitions.some(d=>d.tab===item.tab))return false;item.element.classList.add('fm-shell-pane');item.element.hidden=true;container.append(item.element);definitions.push(item);return true;}
    return {apply,add,available:()=>definitions.map(d=>d.tab),get state(){return current.map(p=>({...p}));}};
  }
  // Optional tray declarations use trusted application renderers, never raw HTML
  // from an open request. Each entity owns its context and access checks.
  function trayHost({container,header,getContext}){
    styles();
    const definitions=new Map(),handles=new Map(),panels=new Map();let selected=null;
    const buttons=document.createElement('nav');buttons.className='fm-shell-tray-tabs';buttons.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","window_trays","Window trays") ?? "Window trays"));header.append(buttons);
    const aside=document.createElement('aside');aside.className='fm-shell-tray';aside.hidden=true;
    const bar=document.createElement('header'),title=document.createElement('strong'),close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","close_tray","Close tray") ?? "Close tray"));bar.append(title,close);aside.append(bar);container.append(aside);
    const available=(context=getContext())=>[...definitions.values()].filter(d=>!d.available||d.available(context)).map(d=>d.id);
    function refresh(){
      const ids=available();if(selected&&!ids.includes(selected))select(null);
      buttons.hidden=!ids.length;buttons.replaceChildren();for(const id of ids){const d=definitions.get(id),button=document.createElement('button');button.type='button';button.title=d.label;button.setAttribute('aria-label',d.label);button.setAttribute('aria-pressed',String(selected===id));if(d.icon){const icon=document.createElement('i');icon.className=d.icon;icon.setAttribute('aria-hidden','true');button.append(icon);}else button.textContent=d.label;button.onclick=()=>select(selected===id?null:id);buttons.append(button);}
    }
    // A tray may open inside the window's content instead (GP-338, the agent with the assistant docked): its definition's
    // inline(context) returns {host, panel(), bounds()} for PlatformAssistant.dock.inline, or nothing for the tray.
    const docks=new Map();
    const inlineFor=id=>{if(id===null||typeof root.PlatformAssistant?.dock?.inline!=='function')return null;try{return definitions.get(id)?.inline?.(getContext())||null;}catch(_){return null;}};
    function syncInline(id,inline){
      for(const [key,dock] of docks){if(key===id&&inline)continue;dock.setVisible(false);if(key!==id||!inline){const panel=panels.get(key);if(key===id&&panel){dock.destroy();docks.delete(key);aside.append(panel);}}}
      if(!inline)return;
      const panel=panels.get(id);if(!panel)return;
      if(panel.parentElement!==inline.host)inline.host.append(panel);
      if(!docks.has(id))docks.set(id,root.PlatformAssistant.dock.inline(panel,inline));
      docks.get(id).setVisible(true);
    }
    function select(id){
      if(id!==null&&!available().includes(id))throw Error('Unavailable window tray: '+id);
      const inline=inlineFor(id);
      // A tray docked inside the window slides out: its dock hides its panel once the column has gone (GP-338).
      selected=id;aside.hidden=id===null||!!inline;aside.inert=id===null||!!inline;panels.forEach((node,key)=>{if(key!==id&&docks.get(key)?.visible)return;node.hidden=key!==id;});
      if(id!==null){const d=definitions.get(id);title.textContent=d.label;if(!panels.has(id)){const panel=document.createElement('div');panel.className='fm-shell-tray-content';panels.set(id,panel);aside.append(panel);syncInline(id,inline);try{handles.set(id,d.mount(panel,getContext())||{});}catch(error){docks.get(id)?.destroy();docks.delete(id);panels.delete(id);panel.remove();selected=null;aside.hidden=true;refresh();throw error;}}}
      syncInline(id,inline);
      refresh();
    }
    const capabilityChanged=()=>refresh();root.addEventListener('fm:capabilities:updated',capabilityChanged);
    // The assistant's placement changed (GP-338): an open tray that can sit inside the window moves there, or back.
    const dockChanged=()=>{if(selected!==null)try{select(selected);}catch(_){}};root.addEventListener('fm:assistant:dock',dockChanged);
    close.onclick=()=>select(null);aside.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();select(null);}};
    function reset(){select(null);docks.forEach(dock=>dock.destroy());docks.clear();handles.forEach(h=>h.destroy?.());handles.clear();panels.forEach(p=>p.remove());panels.clear();refresh();}
    return {available,select,refresh,reset,get selected(){return selected;},register(definition){if(!definition?.id||typeof definition.mount!=='function'||definitions.has(definition.id))throw Error('Tray requires a unique id and mount function.');definitions.set(definition.id,definition);refresh();return ()=>{if(selected===definition.id)select(null);handles.get(definition.id)?.destroy?.();handles.delete(definition.id);panels.get(definition.id)?.remove();panels.delete(definition.id);definitions.delete(definition.id);refresh();};},destroy(){reset();root.removeEventListener('fm:capabilities:updated',capabilityChanged);root.removeEventListener('fm:assistant:dock',dockChanged);buttons.remove();aside.remove();definitions.clear();}};
  }
  root.FirstMateWindowShell={mount,normalizePanes,localPanes,trayHost,trayWindow,ensureStyles:styles,revealTabs,afterPaint};
})(window);

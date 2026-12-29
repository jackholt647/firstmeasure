(function () {
  "use strict";
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const enc = encodeURIComponent;
  async function request(org, path, body) {
    const session = String(
      window.__APP?.platformSessionCookieName || "fm_platform_session",
    );
    const csrf = document.cookie
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(session + "_csrf="));
    const response = await fetch(
      `/v1/integrations/organizations/${enc(org)}${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        headers: {
          ...(body !== undefined
            ? {
                "Content-Type": "application/json",
                "X-CSRF-Token": csrf
                  ? decodeURIComponent(csrf.slice(csrf.indexOf("=") + 1))
                  : "",
              }
            : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.message || "Could not complete this request.");
    return result;
  }
  // Display marks are never account credentials or evidence of an OAuth grant. Every connection shows its own
  // brand (GP-667); a key without a file here falls back to a generic glyph.
  const SERVICE_ICONS={calendar:"calendar.png",ads:"ads.png",google:"google_my_business.png",youtube:"youtube.png",
    facebook:"facebook.svg",instagram:"instagram.svg",threads:"threads.svg",linkedin:"linkedin.svg",tiktok:"tiktok.svg",quickbooks:"quickbooks.svg",outlook_calendar:"outlook_calendar.svg",apple_calendar:"apple_calendar.svg"};
  const TILE_ICONS=new Set(["threads","tiktok"]);
  function serviceMark(key) {
    if (key === "api_access") return '<span class="ic-mark" aria-hidden="true"><img alt="" src="/images/logo_square.png"></span>';
    if (key === "meta") return '<span class="ic-mark ic-duo" aria-hidden="true"><img alt="" src="/libraries/service-icons/facebook.svg"><img alt="" src="/libraries/service-icons/instagram.svg"></span>';
    if (key === "x") return '<span class="ic-mark" aria-hidden="true"><img class="ic-x" alt="" src="/libraries/service-icons/x.svg"></span>';
    const image = SERVICE_ICONS[key];
    const glyph = {inbox:"inbox",book:"book"}[key];
    return `<span class="ic-mark" aria-hidden="true">${image ? `<img${TILE_ICONS.has(key)?' class="ic-tile"':""} alt="" src="/libraries/service-icons/${image}">` : `<i class="fas fa-${glyph||"plug"}"></i>`}</span>`;
  }
  // GP-668: what each built-in service is for, in one short line, and the parts of FirstMate it feeds (tags). A tag
  // names where the connection's data shows up, so a service that only posts to social media says so.
  const SERVICES={
    google_calendar:{description:"Your FirstMate schedule in Google Calendar, both ways",tags:["Schedule"]},
    outlook_calendar:{description:"Your FirstMate schedule in Outlook, both ways",tags:["Schedule"]},
    apple_calendar:{description:"Your FirstMate schedule in Apple Calendar on iPhone, iPad and Mac, both ways",tags:["Schedule"]},
    google_ads:{description:"Local Services leads and lead form leads from your Google ads",tags:["Leads","Call recordings"]},
    meta:{description:"Posts to Facebook, Instagram and Threads, and leads from your lead forms",tags:["Social posts","Leads"]},
    quickbooks:{description:"Keeps your books in step with FirstMate",tags:["Customers","Invoices","Payments","Purchasing"]},
    social:{description:"You share posts from your device",tags:["Social posts"]},
  };
  // A connection made with the assistant, in the same words as the rest (STATES).
  const customState=c=>c.enabled?"Connected":c.activeVersion?"Paused":"Finish setup";
  const tagList=tags=>(tags||[]).length?`<span class="ic-tags">${tags.map(t=>`<span class="ic-tag">${esc(t)}</span>`).join("")}</span>`:"";
  // The top of every connection screen: back to the list, then the service, its tags and one line on what it does.
  // The top of a connection screen in Settings: back to the list, then (for screens that are not a connection panel of
  // their own) the same one header every connection has.
  const detailTop=({mark="",title,description="",badge="",actions=""})=>`<nav class="ic-nav"><button type="button" class="ic-back" data-back><i class="fas fa-chevron-left" aria-hidden="true"></i>Connections</button></nav>${title?`<div class="cx" data-size="full"><header class="cx-head${mark?"":" cx-nomark"}">${mark}<div class="cx-id"><div class="cx-title"><h2>${esc(title)}</h2>${badge}</div>${description?`<p class="cx-meta">${esc(description)}</p>`:""}</div>${actions?`<div class="cx-actions">${actions}</div>`:""}</header></div>`:""}`;
  function styles() {
    cxStyles();
    if (document.getElementById("fm-connections-style")) return;
    const style = document.createElement("style");
    style.id = "fm-connections-style";
    style.textContent = `.ic-root [data-lead-history],.ic-root .ic-row{overflow-wrap:anywhere;min-width:0}.ic-root form[data-review-form]{display:grid;gap:8px}
    .ic-root{--ic-line:#e4e7ec;color:#182230;font:inherit;width:100%;height:100%;min-height:0;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr);max-width:none;margin:0}.ic-root *{box-sizing:border-box}.ic-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}.ic-root h2:not(.ic-chat *){font-size:24px;letter-spacing:-.6px;margin:0}.ic-root h3:not(.ic-chat *){font-size:17px;margin:0 0 6px}.ic-muted{color:#667085}.ic-root p:not(.ic-chat *){margin:5px 0 14px}.ic-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.ic-root button:not(.ic-chat *),.ic-credentials button{font:inherit;border:1px solid #d0d5dd;border-radius:9px;padding:9px 14px;background:white;color:#344054;cursor:pointer}.ic-root button:not(.ic-chat *):hover,.ic-credentials button:hover{background:#f8fafc}.ic-root button:not(.ic-chat *):disabled,.ic-credentials button:disabled{opacity:.55;cursor:wait}.ic-root .ic-primary:not(.ic-chat *),.ic-credentials .ic-primary{background:var(--primary,#175cd3);border-color:transparent;color:white}.ic-root button:not(.ic-chat *):focus-visible,.ic-root input:not(.ic-chat *):focus-visible,.ic-credentials input:focus-visible{outline:3px solid #84adff;outline-offset:2px}.ic-root input:not(.ic-chat *),.ic-root textarea:not(.ic-chat *),.ic-root select:not(.ic-chat *),.ic-credentials input{font:inherit;width:100%;padding:10px 12px;border:1px solid #d0d5dd;border-radius:8px;background:white;color:#182230}.ic-root textarea:not(.ic-chat *){min-height:160px;resize:vertical}.ic-root label:not(.ic-chat *),.ic-credentials label{display:grid;gap:5px;margin:12px 0}.ic-search{max-width:420px;margin-bottom:20px}.ic-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}.ic-card{border:1px solid var(--ic-line);border-radius:14px;padding:20px;background:white;text-align:left;box-shadow:0 2px 4px #10182804}.ic-grid button.ic-card{padding:20px;text-align:left}.ic-brand{display:flex;align-items:center;gap:12px;margin-bottom:14px}.ic-logo{height:44px;width:44px;border-radius:11px;background:#eef4ff;color:#3538cd;display:grid;place-items:center;font-size:20px;font-weight:700;object-fit:contain;padding:5px}.ic-badge{display:inline-block;border-radius:20px;padding:3px 9px;font-size:12px;background:#f2f4f7;color:#475467}.ic-badge.active{background:#ecfdf3;color:#027a48}.ic-badge.failed,.ic-error{background:#fef3f2;color:#b42318}.ic-status{padding:8px 0}.ic-status:empty{display:none}.ic-error{padding:12px;border-radius:8px}.ic-empty{padding:32px 20px;text-align:center;border:1px dashed #d0d5dd;border-radius:16px;background:#fafbfc}.ic-empty .ic-logo{margin:0 auto 16px;height:60px;width:60px;font-size:26px}.ic-tabs{display:flex;gap:5px;border-bottom:1px solid var(--ic-line);margin:24px 0 20px;overflow:auto}.ic-tabs button{border:0;border-radius:0;white-space:nowrap}.ic-tabs button[aria-selected=true]{color:var(--primary,#175cd3);border-bottom:2px solid var(--primary,#175cd3);font-weight:650}.ic-row{display:flex;justify-content:space-between;gap:15px;padding:15px 0;border-bottom:1px solid var(--ic-line)}.ic-row:last-child{border:0}.ic-row input[type=checkbox]{width:18px;height:18px}.ic-main{min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px}.ic-workspace{grid-template-columns:minmax(300px,1fr) minmax(360px,46%)}.ic-chat{height:100%;min-height:0;position:relative;border-left:1px solid var(--ic-line);overflow:hidden;background:white}.ic-chat:empty{display:none}.ic-root details:not(.ic-chat *){margin:12px 0}.ic-root summary:not(.ic-chat *){cursor:pointer;color:#475467}.ic-root pre:not(.ic-chat *){white-space:pre-wrap;overflow-wrap:anywhere;max-height:350px;overflow:auto;background:#f8fafc;padding:14px;border-radius:8px}.ic-credentials{border:1px solid #d0d5dd;border-radius:12px;padding:18px;background:#fff;color:#182230;font:14px/1.5 system-ui;max-width:520px;margin:12px 0}.ic-credentials h3{margin:0 0 6px}.ic-credentials [role=status]{margin-top:10px}.ic-credentials .ic-destination{overflow-wrap:anywhere;color:#475467}.ic-library{margin-top:18px}.ic-root .ic-small{font-size:12px}.ic-upload{max-width:350px}
    .ic-root .ic-primary:not(.ic-chat *):hover,.ic-root .ic-primary:not(.ic-chat *):active,.ic-credentials .ic-primary:hover,.ic-credentials .ic-primary:active{background:var(--primary,#175cd3);color:white;filter:brightness(.9)}
    #tab_company_settings[data-cs-tab=connections],#tab_company_settings[data-cs-tab=connections]>.cs-wrap,#tab_company_settings[data-cs-tab=connections] .cs-layout,#tab_company_settings[data-cs-tab=connections] .cs-main{height:100%;min-height:0;overflow:hidden;box-sizing:border-box}
    .cs-main>.cs-card:has(>#csPaneConnections.active){height:100%;min-height:0;overflow:hidden;padding:0}
    #csPaneConnections.active{display:grid;height:100%;min-height:0}#csPaneConnections:not(.active){display:none}
    /* GP-668: on phones Settings runs edge to edge (company.js pulls .cs-wrap 12px past the portal's padding). Clipping the
       tab here cut that off again and left a grey frame round Connections and Lead import. */
    @media(max-width:820px){#tab_company_settings:is([data-cs-tab=connections],[data-cs-tab=lead_import]){overflow:visible}#tab_company_settings:is([data-cs-tab=connections],[data-cs-tab=lead_import])>.cs-wrap{height:calc(100% + 24px)}}
    /* Under 1100px Settings stacks its title, categories and card (company.js: .cs-layout display:block); the card then
       takes what is left of the height, so a workspace in it (Custom connections) keeps its message box on screen. */
    @media(max-width:1100px){#tab_company_settings[data-cs-tab=connections] .cs-layout{display:flex;flex-direction:column}#tab_company_settings[data-cs-tab=connections] .cs-main{flex:1 1 0;height:auto;min-height:0}}
    @media(max-width:900px){.ic-workspace{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.ic-workspace>.ic-main{max-height:35dvh;padding:12px}.ic-chat{border-left:0;border-top:1px solid var(--ic-line)}.ic-header{align-items:flex-start;flex-wrap:wrap}.ic-root h2:not(.ic-chat *){font-size:21px}.ic-row{flex-wrap:wrap}}

  `;
    style.textContent += `
    /* Lead intake uses the same bounded workspace as Connections. Settings marks the open category on the tab
       (data-cs-tab: company.js), GP-446; Lead Import is its own category since GP-588. */
    #tab_company_settings[data-cs-tab=lead_import],#tab_company_settings[data-cs-tab=lead_import]>.cs-wrap,#tab_company_settings[data-cs-tab=lead_import] .cs-layout,#tab_company_settings[data-cs-tab=lead_import] .cs-main{height:100%;min-height:0;overflow:hidden;box-sizing:border-box}
    .cs-main>.cs-card:has(>#csPaneLeadImport.active){height:100%;min-height:0;overflow:hidden;padding:0}
    #csPaneLeadImport.active{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden}
    #liPanelEmail.active{display:flex;flex:1;height:auto;min-height:0;overflow:hidden}
    #liPanelEmail>[data-lead-sources-panel]{flex:1;min-height:0;min-width:0}
    .il-root{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;overflow:hidden}.il-home{display:grid;grid-template-columns:minmax(0,1fr) minmax(340px,40%);flex:1;min-height:0;overflow:hidden}.il-home.ls-solo{grid-template-columns:minmax(0,1fr)}
    .il-main{overflow:auto;min-width:0;min-height:0;padding:22px 24px;overscroll-behavior:contain}
    .il-mobile-nav{display:none}.il-detail{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}.il-detail-toolbar{padding:8px 16px;border-bottom:1px solid var(--fm-border,#e4e7ec)}.il-detail-host{flex:1;min-height:0}.il-root [hidden]{display:none!important}.il-chat-note{padding:20px;color:var(--fm-text-muted,#667085);font-size:13px}
    /* Lead import (GP-585): one type scale for the page, its tiles and the widget. Every size is set here, so nothing
       inherits the settings card's larger text or the portal's heading sizes. */
    .ls{--ls-line:var(--fm-border,#e4e7ec);--ls-muted:var(--fm-text-muted,#667085);--ls-text:var(--fm-text,#101828);color:var(--ls-text);font-size:14px;line-height:1.45}
    .ls *{box-sizing:border-box}
    .ls h2,.ls h3,.ls p{font-family:inherit;margin:0}
    .ls .ls-head{margin:0 0 6px}.ls .ls-head p{color:var(--ls-muted);font-size:13px}
    .ls .ls-section{padding:16px 0 4px}.ls .ls-section+.ls-section,.ls [data-ls-home]+.ls-section,.ls [data-ls-open]+.ls-section{border-top:1px solid var(--ls-line)}
    .ls .ls-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}
    .ls .ls-label{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--ls-muted);margin:0 0 10px}.ls .ls-section-head .ls-label{margin:0}
    .ls .ls-meta{color:var(--ls-muted);font-size:12.5px;line-height:1.45;margin:0}.ls .ls-error,.ls p.ls-error{color:#b42318;font-size:12.5px;margin:4px 0 0}
    .ls .ls-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin-bottom:12px}
    .ls button.ls-tile{all:unset;box-sizing:border-box;display:grid;grid-template-columns:40px minmax(0,1fr);grid-template-rows:auto auto;gap:6px 12px;padding:14px;border:1px solid var(--ls-line);border-radius:12px;background:var(--fm-surface,#fff);cursor:pointer;min-width:0;transition:border-color .15s,box-shadow .15s}
    .ls button.ls-tile:hover{border-color:var(--fm-border-strong,#c4cad3);box-shadow:0 2px 8px rgba(16,24,40,.06)}.ls button.ls-tile:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .ls .ls-tile .ls-mark{grid-row:1/3}.ls .ls-tile-text{display:flex;flex-direction:column;gap:2px;min-width:0}.ls .ls-tile-text strong{font-size:14px;font-weight:650;line-height:1.3;color:var(--ls-text);overflow-wrap:anywhere}.ls .ls-tile-text span{font-size:12.5px;color:var(--ls-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .ls .ls-tile .ls-badge{grid-column:2;justify-self:start}.ls .ls-tile[data-status=off]{background:var(--fm-surface-muted,#f9fafb)}.ls .ls-tile[data-status=off] .ls-mark{filter:grayscale(.6);opacity:.75}
    .ls .ls-mark{--ls-brand:var(--primary,#d93025);width:40px;height:40px;border-radius:10px;display:grid;place-items:center;background:color-mix(in srgb,var(--ls-brand) 12%,var(--fm-surface,#fff));color:var(--ls-brand);font-size:18px;flex:none}
    .ls .ls-badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;background:var(--fm-surface-muted,#f2f4f7);color:#475467}
    .ls .ls-badge[data-tone=connected]{background:#ecfdf3;color:#067647}.ls .ls-badge[data-tone=attention]{background:#fffaeb;color:#b54708}.ls .ls-badge[data-tone=off]{background:#f2f4f7;color:#667085}
    .ls .ls-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;padding:0 13px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:#344054;font:inherit;font-size:13px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;width:auto;flex:none}
    .ls .ls-btn:hover:not(:disabled){background:var(--fm-surface-muted,#f9fafb)}.ls .ls-btn:disabled{opacity:.6;cursor:default}.ls .ls-btn:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .ls .ls-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.ls .ls-btn.primary:hover:not(:disabled){background:var(--primary,#d93025);filter:brightness(.94)}
    .ls .ls-btn.danger{color:#b42318}.ls .ls-btn.danger:hover:not(:disabled){background:#fef3f2;border-color:#fda29b}
    .ls .ls-badge[data-tone=syncing]{background:#eff8ff;color:#175cd3;display:inline-flex;align-items:center;gap:6px}.ls .ls-badge[data-tone=syncing] .ls-spin{width:10px;height:10px;border-width:1.5px}
    .ls .ls-spin{width:13px;height:13px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:lsSpin .8s linear infinite;flex:none}@keyframes lsSpin{to{transform:rotate(360deg)}}
    .ls button.ls-back{all:unset;cursor:pointer;font-size:13px;font-weight:600;color:var(--ls-muted);margin:0 0 14px;display:inline-block}.ls button.ls-back:hover{color:var(--ls-text)}.ls button.ls-back:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}.il-detail-toolbar button.ls-back{margin:0}
    .ls .ls-source{display:flex;flex-direction:column;gap:14px;min-width:0}.ls .ls-source>button.ls-back{margin:0;align-self:flex-start}
    .ls .ls-source-head{display:grid;grid-template-columns:40px minmax(0,1fr) auto;gap:12px;align-items:start}.ls .ls-source-text h3{font-size:16px;font-weight:650;line-height:1.3}.ls .ls-source-text p{margin-top:3px;font-size:13px;color:var(--ls-muted)}
    .ls .ls-body{display:flex;flex-direction:column;gap:12px;min-width:0}
    .ls .ls-enable{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface-muted,#f9fafb)}.ls .ls-enable p{font-size:13px;color:#475467}
    .ls .ls-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
    .ls .ls-items{display:flex;flex-direction:column;border:1px solid var(--ls-line);border-radius:12px;overflow:hidden}
    .ls .ls-item{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:12px 14px;background:var(--fm-surface,#fff)}.ls .ls-item+.ls-item{border-top:1px solid var(--ls-line)}
    .ls .ls-item-main{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}.ls .ls-item-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}.ls .ls-item-title strong{font-size:13.5px;font-weight:650;overflow-wrap:anywhere}
    .ls .ls-item-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;flex:none;max-width:50%}
    .ls label.ls-check{display:flex;align-items:center;gap:8px;margin:4px 0 0;font-size:12.5px;color:#475467;cursor:pointer}.ls label.ls-check input{width:16px;height:16px;margin:0;padding:0;flex:none;accent-color:var(--primary,#d93025)}.ls .ls-fields label.ls-check{flex-direction:row;align-items:center;gap:8px;font-weight:400;font-size:12.5px}.ls .ls-fields label.ls-check input{min-width:0;width:16px;height:16px;padding:0;border:0}
    .ls .ls-fields{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}.ls .ls-fields label{display:flex;flex-direction:column;gap:4px;margin:0;font-size:12px;font-weight:600;color:#475467}.ls .ls-fields select,.ls .ls-fields input{min-width:200px;height:34px;padding:0 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;font:inherit;font-size:13px;background:var(--fm-surface,#fff);color:var(--ls-text)}
    .ls .ls-copy{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 12px;border:1px solid var(--ls-line);border-radius:10px;background:var(--fm-surface-muted,#f9fafb)}.ls .ls-copy code{flex:1;min-width:0;font-family:inherit;font-size:13.5px;font-weight:600;overflow-wrap:anywhere;color:var(--ls-text)}
    .ls .ls-status{font-size:12.5px;color:#475467;margin:0}.ls .ls-status:empty{display:none}
    .ls .ic-row.ls-delivery{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 12px;padding:11px 0;border-bottom:1px solid var(--ls-line);align-items:start}.ls .ic-row.ls-delivery:last-of-type{border-bottom:0}.ls .ls-delivery-main{display:flex;flex-direction:column;gap:3px;min-width:0}
    .ls .ls-delivery .ls-item-actions{max-width:none}.ls .ls-empty{padding:10px 0}.ls [data-lead-history]>.ls-btn{margin-top:10px}
    .ls form[data-review-form]{grid-column:1/-1;display:grid;gap:8px;padding:12px;background:var(--fm-surface-muted,#f8fafc);border-radius:10px}.ls form[data-review-form] label{display:grid;gap:4px;margin:0;font-size:12px;font-weight:600;color:#475467}.ls form[data-review-form] input,.ls form[data-review-form] select{height:34px;padding:0 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;font:inherit;font-size:13px;width:100%}
    @media(max-width:900px){.il-home{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}.il-mobile-nav{display:flex;gap:4px;padding:8px 12px;border-bottom:1px solid var(--fm-border,#e4e7ec)}.il-mobile-nav button{font:inherit;font-size:13px;font-weight:600;border:1px solid var(--fm-border,#e4e7ec);border-radius:8px;padding:7px 11px;background:var(--fm-surface,#fff);color:#344054;cursor:pointer}.il-mobile-nav button[aria-selected=true]{background:#eef4ff;color:var(--primary,#175cd3);border-color:#b2ccff}.il-home>.ic-chat{border:0}.il-root[data-mobile-view=sources] .il-home>.ic-chat{display:none}.il-root[data-mobile-view=assistant] .il-main{display:none}.il-main{padding:14px}.ls .ls-grid{grid-template-columns:minmax(0,1fr)}.ls .ls-item{flex-direction:column}.ls .ls-item-actions{max-width:none;justify-content:flex-start}.ls .ic-row.ls-delivery{grid-template-columns:minmax(0,1fr)}}
`;
    style.textContent += `
    .ic-root:not(.ic-workspace){--ic-line:var(--fm-border,#e4e7ec);color:var(--fm-text,#182230);container:connections/inline-size}
    .ic-root .ic-main [hidden]{display:none!important}
    .ic-root .ic-services{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,395px),1fr));align-items:start;gap:16px}
    .ic-services section{border:1px solid var(--ic-line);border-radius:14px;background:var(--fm-surface,#fff);overflow:hidden}
    .ic-root .ic-services h3{margin:0;padding:14px 16px}
    .ic-mark img.ic-x{background:#000;padding:6px;border-radius:6px;width:32px;height:32px}.ic-mark img.ic-tile{width:32px;height:32px}
    .ic-root .ic-services :is([data-service],[data-add]){font:inherit;font-size:14px;display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:14px 16px;border:none;border-radius:0;border-top:1px solid var(--ic-line);background:transparent;color:inherit}
    .ic-root .ic-services button:is([data-service],[data-add]):hover{background:var(--fm-hover,#f8fafc)}
    .ic-services .ic-info{flex:1;min-width:0;overflow-wrap:anywhere}
    .ic-services .ic-info small{display:block;color:var(--fm-text-2,#475467);font-size:13px;line-height:1.45;margin-top:3px}
    .ic-services .ic-state{font-size:12px;font-weight:600;text-align:center;line-height:1.4;border-radius:20px;background:var(--fm-bg,#f2f4f7);padding:4px 9px;max-width:35%}
    .ic-services [data-tone=active] .ic-state{color:var(--fm-success,#067647);background:var(--fm-success-soft,#ecfdf3)}
    .ic-services [data-tone=attention] .ic-state{color:var(--fm-warning,#93370d);background:var(--fm-warning-soft,#fffaeb)}
    .ic-services [data-tone=sample] .ic-state{color:var(--fm-info,#175cd3);background:var(--fm-info-soft,#eff8ff)}
    .ic-root .ic-mark,.ls .ic-mark{display:grid;place-items:center;flex:0 0 36px;width:36px;height:36px;font-size:18px;border-radius:10px;background:var(--fm-bg,#f2f4f7)}
    .ic-mark img{width:26px;height:26px;object-fit:contain}
    .ic-root:not(.ic-workspace) :is(.ic-card,.ic-search){background:var(--fm-surface,#fff);color:var(--fm-text,#182230);border-color:var(--ic-line)}
    .ic-root:not(.ic-workspace) .ic-muted{color:var(--fm-text-2,#667085)}
    .ic-root:not(.ic-workspace) button.ic-primary{color:var(--on-primary,#fff);background:var(--primary,#175cd3)}
    @container connections (max-width:460px){
      .ic-root .ic-services :is([data-service],[data-add]){gap:9px;padding:12px;flex-wrap:wrap}
      .ic-services .ic-info{flex-basis:calc(100% - 50px)}
      .ic-services .ic-state{margin-left:45px;max-width:none}
      .ic-root .ic-grid{grid-template-columns:minmax(0,1fr)}
    }
    /* GP-668: search and New in one row; tags for what a connection feeds; one compact top for every connection screen;
       long explanations fold into a "details" a person opens. */
    .ic-root .ic-bar{position:sticky;top:-16px;z-index:2;display:flex;align-items:center;gap:8px;margin:-16px -16px 16px;padding:12px 16px;background:var(--fm-surface,#fff);border-bottom:1px solid var(--ic-line)}
    .ic-root label.ic-find{position:relative;display:block;flex:1;min-width:0;margin:0}
    .ic-find>i{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:var(--fm-text-2,#667085);font-size:13px;pointer-events:none}
    .ic-root label.ic-find>input{height:40px;padding:0 12px 0 34px;border-radius:10px;max-width:none;margin:0}
    .ic-root button.ic-new{display:inline-flex;align-items:center;gap:7px;height:40px;padding:0 16px;font-weight:600;flex:none;white-space:nowrap}
    .ic-root .ic-services h3{font-size:12px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--fm-text-2,#667085);padding:10px 16px}
    .ic-services .ic-info strong{display:block;font-weight:600;line-height:1.3}
    .ic-services .ic-info small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .ic-services .ic-state{flex:none;white-space:nowrap}
    .ic-services :is([data-service],[data-add])>.fa-chevron-right{color:var(--fm-text-2,#98a2b3);font-size:12px}
    .ic-root .ic-custom{margin-top:16px}
    .ic-root .ic-mark .ic-logo{width:100%;height:100%;border-radius:inherit;padding:3px;font-size:16px}
    .ic-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
    .ic-tag{display:inline-block;font-size:11.5px;font-weight:600;line-height:18px;padding:0 7px;border-radius:6px;white-space:nowrap;border:1px solid var(--ic-line,#e4e7ec);background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467)}
    .ic-root .ic-nav{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:-4px 0 12px}
    .ic-root button.ic-back{display:inline-flex;align-items:center;gap:7px;border:0;background:none;padding:6px 8px 6px 0;color:var(--primary-readable,var(--primary,#175cd3));font-weight:600}
    .ic-root button.ic-back:hover{background:none;text-decoration:underline}
    .ic-nav .ic-actions{flex-wrap:nowrap}.ic-root .ic-nav .ic-actions button{display:inline-flex;align-items:center;gap:7px;padding:7px 12px;white-space:nowrap}
    .ic-root .ic-nav button.ic-icon{width:36px;height:36px;padding:0;justify-content:center}
    .ic-root .ic-head{display:flex;gap:12px;align-items:flex-start;margin:0 0 16px}
    .ic-root .ic-head>.ic-mark,.ic-root .ic-head>.ic-logo{flex:0 0 44px;width:44px;height:44px}
    .ic-root .ic-head-text{min-width:0;flex:1}
    .ic-root .ic-head h2{font-size:20px;letter-spacing:-.3px;line-height:1.25;margin:0;overflow-wrap:anywhere}
    .ic-root .ic-head p.ic-muted{margin:3px 0 0;font-size:13.5px;line-height:1.45}
    .ic-head-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}.ic-head-meta .ic-tags{margin:0}
    .ls .ls-source-text .ic-tags{margin-top:8px}
    .ic-root .ls>.ls-section:first-child{padding-top:0}
    .ic-root .ls>.ls-section>.ls-item{border:1px solid var(--ls-line);border-radius:12px}
    :is(.ic-root,.ls) details.ic-more{margin:0 0 12px}
    :is(.ic-root,.ls) details.ic-more>summary{list-style:none;display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--fm-text-2,#475467);cursor:pointer;padding:4px 0}
    .ic-more>summary::-webkit-details-marker{display:none}
    .ic-more>summary::after{content:"";width:6px;height:6px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:translateY(-2px) rotate(45deg);transition:transform .15s}
    .ic-more[open]>summary::after{transform:translateY(1px) rotate(-135deg)}
    :is(.ic-root,.ls) details.ic-more p{margin:6px 0 0}
    .ic-root [data-library]{border:1px solid var(--ic-line);border-radius:12px;overflow:hidden;margin:12px 0}.ic-root [data-library]:empty{display:none}
    .ic-root [data-library]>p{margin:0;padding:12px 14px}
    .ic-root button.ic-pick{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;align-items:center;width:100%;text-align:left;margin:0;padding:12px 14px;border:0;border-radius:0;border-top:1px solid var(--ic-line);background:transparent;color:inherit}
    .ic-root button.ic-pick:first-child{border-top:0}.ic-pick>i{grid-column:2;grid-row:1/3;color:var(--fm-text-2,#98a2b3);font-size:12px}
    .ic-root .ic-library{margin-top:0}

    /* Custom connections (external-connections.md): the agentic flow fills the pane; its widget is the connection. */
    .ic-flowing{width:100%;height:100%;min-height:0;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr)}.ic-flowing>.ic-flow{height:100%;min-height:0;position:relative;overflow:hidden}
    .ic-qbtabs{display:flex;gap:4px;margin:0 0 16px;border-bottom:1px solid var(--fm-border,#e4e7ec)}.ic-qbtabs:empty{display:none}
    .ic-root .ic-qbtabs button{height:36px;margin:0 0 -1px;padding:0 12px;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--fm-text-3,#667085);font-weight:600}.ic-root .ic-qbtabs button[aria-selected=true]{border-color:var(--primary,#d93025);color:var(--fm-text,#101828)}
    .ic-root .ic-services+.ic-add{margin-top:16px}.ic-root .ic-add [data-add]>.ic-mark>i{color:var(--primary-readable,var(--primary,#175cd3));font-size:16px}
    .icb{display:flex;flex-direction:column;gap:4px;padding:2px 2px 16px;color:var(--fm-text,#101828);font-size:14px;min-width:0}
    .icb h3{margin:0;font-size:16px;font-weight:700;line-height:1.3}.icb h4{margin:0 0 8px;font-size:12px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--fm-text-2,#667085)}
    .icb p{margin:0}.icb .ic-muted{color:var(--fm-text-2,#667085);font-size:13px;line-height:1.45}
    .icb .icb-empty{display:flex;flex-direction:column;gap:10px}
    .icb .icb-examples{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;margin:4px 0 6px}
    .icb button.icb-example{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);cursor:pointer;min-width:0;transition:border-color .15s,box-shadow .15s}
    .icb button.icb-example:hover{border-color:var(--fm-border-strong,#c4cad3);box-shadow:0 2px 8px rgba(16,24,40,.06)}.icb button.icb-example:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .icb .icb-example strong{display:block;font-size:13.5px;font-weight:650;color:var(--fm-text,#101828)}.icb .icb-example small{display:block;font-size:12.5px;color:var(--fm-text-2,#667085);line-height:1.35}
    .icb .icb-ico{flex:none;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:color-mix(in srgb,var(--primary,#d93025) 10%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#d93025));font-size:15px}
    .icb .icb-head{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:12px;align-items:start;padding-bottom:12px}
    .icb .icb-logo{width:44px;height:44px;border-radius:11px;display:grid;place-items:center;overflow:hidden;background:var(--fm-surface-muted,#f2f4f7);color:var(--fm-text,#344054);font-weight:700;font-size:18px}.icb .icb-logo img{width:100%;height:100%;object-fit:contain}
    .icb .icb-head .ic-muted{margin-top:2px}
    .icb .icb-state,.icb .icb-pill{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;background:var(--fm-surface-muted,#f2f4f7);color:var(--fm-text-2,#475467)}
    .icb [data-tone=active],.icb [data-tone=ok]{background:#ecfdf3;color:#067647}.icb [data-tone=todo]{background:#fffaeb;color:#b54708}.icb .icb-pill[data-tone=write]{background:#eff8ff;color:#175cd3}
    .icb .icb-section{padding:12px 0;border-top:1px solid var(--fm-border,#e4e7ec)}
    .icb .icb-line{display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:13.5px;line-height:1.45;overflow-wrap:anywhere}.icb .icb-line>i{color:var(--fm-text-2,#98a2b3);width:16px;text-align:center}
    .icb .icb-ok{color:#079455!important}.icb .icb-bad{color:#d92d20!important}
    .icb .icb-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
    .icb .icb-ops{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
    .icb .icb-ops li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:start}.icb .icb-ops strong{display:block;font-size:13.5px;font-weight:600}.icb .icb-ops small{display:block;font-size:12.5px;color:var(--fm-text-2,#667085)}
    .icb .icb-on{font-size:12px;color:var(--fm-text-2,#667085)}
    .icb label.icb-copy{display:grid;gap:4px;margin-top:10px;font-size:12px;font-weight:600;color:var(--fm-text-2,#475467)}.icb label.icb-copy input{height:34px;padding:0 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;font:inherit;font-size:13px;background:var(--fm-surface-muted,#f9fafb);color:var(--fm-text,#101828)}
    .icb details.icb-secret{margin:10px 0 0}.icb .ic-credentials{margin:10px 0 0;max-width:none}
    .icb .ic-error{padding:10px 12px;border-radius:8px;background:#fef3f2;color:#b42318;font-size:13px;margin-bottom:8px}
    @container connections (max-width:460px){
      .ic-root .ic-main{padding:12px}
      .ic-root .ic-bar{top:-12px;margin:-12px -12px 12px;padding:10px 12px}
      .ic-root .ic-services{gap:12px}
      .ic-root .ic-services :is([data-service],[data-add]){flex-wrap:nowrap;align-items:center;padding:12px}
      .ic-services .ic-info{flex-basis:auto}
      .ic-services .ic-state{margin-left:0;max-width:110px;overflow:hidden;text-overflow:ellipsis}
      .ic-root .ic-services h3{padding:10px 12px}
      .ic-root .ic-head h2{font-size:18px}
      .ic-root .ic-nav .ic-actions button:not(.ic-icon){padding:7px 10px}
    }`;
    document.head.append(style);
  }
  async function mountCredential(container, org, requestId, options = {}) {
    styles();
    container.classList.add("ic-credentials");
    container.textContent = "Loading secure form…";
    try {
      const { request: r } = await request(
        org,
        `/credential-requests/${enc(requestId)}`,
      );
      container.innerHTML = `<h3>Connect ${esc(r.name)}</h3><p class="ic-destination">Credentials will be used for <strong>${esc(r.destination)}</strong>.</p><p>These values are stored securely and are never sent to the assistant.</p><form autocomplete="off">${r.fields.map((f) => `<label>${esc(f.label)}<input name="${esc(f.key)}" aria-label="${esc(f.label)}" type="${f.secret ? "password" : "text"}" ${f.required ? "required" : ""} maxlength="16000" autocomplete="off" spellcheck="false"></label>`).join("")}<button class="ic-primary" type="submit">Save credentials securely</button></form><div role="status" aria-live="polite"></div>`;
      if(options.signal?.aborted){container.replaceChildren();return;}
      options.signal?.addEventListener('abort',()=>container.replaceChildren(),{once:true});
      if(options.allowFile){for(const field of r.fields){const input=container.querySelector(`[name="${CSS.escape(field.key)}"]`);const file=document.createElement('input');file.type='file';file.setAttribute('aria-label','Upload '+field.label+' securely');file.onchange=async()=>{const selected=file.files[0];if(!selected)return;if(selected.size>16000){container.querySelector('[role=status]').textContent='Choose a credential file up to 16 KB.';file.value='';return;}input.value=await selected.text();file.value='';};input.after(file);}}
      container.querySelector("form").onsubmit = async (event) => {
        event.preventDefault();
        const form = event.currentTarget,
          button = form.querySelector("button"),
          status = container.querySelector("[role=status]");
        button.disabled = true;
        status.textContent = "Saving…";
        const values = Object.fromEntries(new FormData(form));
        try {
          const kind=options.valueType||'string';
          if(!['string','ssh-key'].includes(kind))for(const value of Object.values(values)){let parsed;try{parsed=JSON.parse(value);}catch{throw Error('Enter valid JSON for the secure value.');}if(kind==='number'&&typeof parsed!=='number'||kind==='integer'&&!Number.isInteger(parsed)||kind==='boolean'&&typeof parsed!=='boolean'||kind==='array'&&!Array.isArray(parsed)||kind==='object'&&(!parsed||typeof parsed!=='object'||Array.isArray(parsed)))throw Error('The secure value does not match its declared type.');}
          await request(org, `/credential-requests/${enc(requestId)}`, {
            values,
          });
          form.reset();
          if(!options.signal?.aborted)options.onSaved?.({credential_request_id:requestId,stored:true});
          form.remove();
          status.textContent =
            "Credentials saved securely. You can ask the assistant to test the connection.";
          window.dispatchEvent(new CustomEvent("fm:connection-updated"));
        } catch (error) {
          status.textContent = error.message;
          button.disabled = false;
        } finally {
          for (const key of Object.keys(values)) values[key] = "";
        }
      };
    } catch (error) {
      container.textContent = error.message;
    }
  }
  // ── Custom connections: the agentic flow and its widget ─────────────────────────────────────────────────────────
  const CUSTOM_FLOW = "connection_custom", CUSTOM_WIDGET = "connection";
  // What people connect by hand most often. A tap says it to the assistant, which starts from there. No product is
  // assumed to have an API the company can use: the assistant reads the provider's own documentation first.
  const CUSTOM_EXAMPLES = [
    { icon: "truck", title: "ABC Supply", detail: "Orders and pricing from your supplier", say: "I want to connect ABC Supply so I can send material orders and see my pricing." },
    { icon: "warehouse", title: "SRS Distribution", detail: "Orders and pricing from your distributor", say: "I want to connect SRS Distribution for material orders and pricing." },
    { icon: "ruler-combined", title: "EagleView", detail: "Measurement reports into your jobs", say: "I want to connect EagleView so finished measurement reports come into my jobs." },
    { icon: "cube", title: "Hover", detail: "Measurements and photos from Hover jobs", say: "I want to connect Hover so its measurements and photos come into my jobs." },
    { icon: "hand-holding-dollar", title: "A financing provider", detail: "Application status from your lender's API", say: "I want to connect my financing provider's API so I can see where each application stands." },
    { icon: "bolt", title: "Zapier or Make", detail: "Send events in or out by webhook", say: "I want to connect Zapier with a webhook." },
    { icon: "code", title: "Any REST API", detail: "Anything with an API key", say: "I want to connect a REST API that uses an API key." },
  ];
  const AUTH_LABEL = { none: "No sign-in", bearer: "API key (bearer token)", header: "API key in a header", basic: "Username and password", oauth2: "Sign in with the service (OAuth)" };
  function loadScript(src, ready) {
    if (ready()) return Promise.resolve(true);
    return new Promise((resolve) => { const tag = document.createElement("script"); tag.src = src; tag.onload = () => resolve(ready()); tag.onerror = () => resolve(false); document.head.append(tag); });
  }
  /** The agentic flow player with the assistant, or null where the assistant is off (lazy-apps.md: the assistant waits until needed). */
  async function customPlayer(orgId) {
    try {
      const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
      if (flags?.current?.() && flags.has?.("apps", "assistant") !== true && flags.value?.("apps", "assistant", false) !== true) return null;
    } catch (_) {}
    if (window.FirstMateAgenticFlow?.open && window.PlatformAssistant?.workspace) return window.FirstMateAgenticFlow;
    try {
      if (!window.PlatformAssistant?.workspace) await window.FirstMateEmbeddableApps?.need?.("PlatformAssistant");
      if (!window.PlatformAssistant?.workspace) return window.FirstMateAgenticFlow?.open ? window.FirstMateAgenticFlow : null;
      if (!(await loadScript("/libraries/flows/agentic.js?v=20261218-connections", () => !!window.FirstMateAgenticFlow?.open))) return null;
      return window.FirstMateAgenticFlow;
    } catch (_) { return null; }
  }
  /**
   * The widget `connection`: the custom connection as it is built. Before it has a draft, what people connect (the
   * examples). Then what it reaches and how it signs in (the secure form for its credentials: never the chat), what it can
   * do, its last test (a Test button runs the first read operation), and what it feeds. Read again on every refresh.
   */
  function mountBuild(host, { orgId, key, connectionId = "", ctx = null, prompt = "", onConnection = () => {} } = {}) {
    styles();
    host.classList.add("icb", "ls");
    const first = ctx?.render?.set || {};
    let id = connectionId || String(first.connection_id || ""), data = null, gone = false, credential = null, testing = false, generation = 0;
    const say = (text) => ctx?.say ? ctx.say(text) : null;
    if (prompt) setTimeout(() => { if (!gone) say(prompt); }, 0);
    const onUpdated = () => load();
    window.addEventListener("fm:connection-updated", onUpdated);
    const note = '<details class="ic-more icb-secret"><summary>Passwords and API keys</summary><p class="ic-muted">Never type them in the chat. The assistant opens a secure form for them here; what you type there goes straight to secure storage and the assistant never sees it.</p></details>';
    function empty() {
      host.innerHTML = `<div class="icb-empty"><h3>What do you want to connect?</h3><p class="ic-muted">Pick one, or tell the assistant about any service with an API or webhooks. It reads the service's own documentation and builds the connection with you.</p>
        <div class="icb-examples">${CUSTOM_EXAMPLES.map((e, i) => `<button type="button" class="icb-example" data-example="${i}"><span class="icb-ico" aria-hidden="true"><i class="fas fa-${e.icon}"></i></span><span><strong>${esc(e.title)}</strong><small>${esc(e.detail)}</small></span></button>`).join("")}</div>${note}</div>`;
      host.querySelectorAll("[data-example]").forEach((b) => b.onclick = () => say(CUSTOM_EXAMPLES[Number(b.dataset.example)].say));
    }
    const section = (label, body) => `<section class="icb-section"><h4>${esc(label)}</h4>${body}</section>`;
    function draw() {
      const { connection: c, definition: d } = data;
      const reads = d.operations.filter((o) => o.effect === "read");
      const needsKeys = (d.credentialFields || []).length > 0, keysSaved = !!data.hasCredentials;
      const t = data.lastTest;
      const tone = c.enabled ? "active" : c.activeVersion ? "paused" : "draft";
      const feeds = [d.leadImport ? "Leads" : "", ...d.resources.map((r) => r.title), ...(data.automations || []).map((a) => `Automation: ${a.title}`)].filter(Boolean);
      const logo = c.logo && /^data:image\/(png|jpeg|webp);base64,/.test(c.logo) ? `<img alt="" src="${esc(c.logo)}">` : esc(String(c.name || "?").slice(0, 1).toUpperCase());
      host.innerHTML = `<header class="icb-head"><span class="icb-logo" aria-hidden="true">${logo}</span><div><h3>${esc(c.name)}</h3><p class="ic-muted">${esc(c.description || d.description || "")}</p></div><span class="icb-state" data-tone="${tone}">${c.enabled ? "Connected" : c.activeVersion ? "Paused" : "Finish setup"}</span></header>
        ${section("Reaches", `<p class="icb-line"><i class="fas fa-globe" aria-hidden="true"></i><span>${esc(new URL(d.baseUrl).origin)}</span></p>`)}
        ${section("Sign-in", `<p class="icb-line"><i class="fas fa-key" aria-hidden="true"></i><span>${esc(AUTH_LABEL[d.auth.kind] || d.auth.kind)}</span>${needsKeys ? `<span class="icb-pill" data-tone="${keysSaved ? "ok" : "todo"}">${keysSaved ? "Saved securely" : "Not entered"}</span>` : ""}</p>${needsKeys ? `<div class="icb-actions"><button type="button" class="ls-btn${keysSaved ? "" : " primary"}" data-keys>${keysSaved ? "Replace credentials" : "Enter credentials"}</button>${d.auth.kind === "oauth2" ? '<button type="button" class="ls-btn" data-oauth>Authorize account</button>' : ""}</div><div data-secure></div>` : ""}${needsKeys ? note : ""}`)}
        ${section("What it can do", d.operations.length ? `<ul class="icb-ops">${d.operations.map((o) => `<li><span class="icb-pill" data-tone="${o.effect}">${o.effect === "read" ? "Reads" : "Writes"}</span><span><strong>${esc(o.title)}</strong>${o.description ? `<small>${esc(o.description)}</small>` : ""}</span><span class="icb-on">${c.enabled && (c.enabledOperations || []).includes(o.id) ? "On" : "Off"}</span></li>`).join("")}</ul>` : `<p class="ic-muted">${d.webhook ? "It receives webhooks only." : "Nothing yet."}</p>`)}
        ${section("Test", `<p class="icb-line" data-test-result>${t ? (t.ok ? `<i class="fas fa-circle-check icb-ok" aria-hidden="true"></i><span>${esc(opTitle(d, t.operation))} worked${t.kind === "list" ? `: ${esc(t.count)} ${t.count === 1 ? "record" : "records"}` : ""}${t.fields?.length ? `, with ${esc(t.fields.slice(0, 8).join(", "))}` : ""} · ${esc(ago(t.at))}</span>` : `<i class="fas fa-circle-exclamation icb-bad" aria-hidden="true"></i><span>${esc(opTitle(d, t.operation))} failed: ${esc(t.error)} · ${esc(ago(t.at))}</span>`) : `<i class="far fa-circle" aria-hidden="true"></i><span>Not tested yet.</span>`}</p>${reads.length ? `<div class="icb-actions"><button type="button" class="ls-btn" data-test ${needsKeys && !keysSaved ? "disabled" : ""}>${testing ? "Testing…" : `Test ${esc(reads[0].title)}`}</button></div>` : ""}`)}
        ${section("Feeds", `${feeds.length ? tagList(feeds) : '<p class="ic-muted">Nothing in FirstMate uses it yet.</p>'}${data.webhookUrl ? `<label class="icb-copy">Webhook URL<input readonly value="${esc(new URL(data.webhookUrl, location.origin).href)}"></label>` : ""}`)}`;
      host.querySelector("[data-keys]")?.addEventListener("click", () => openSecure().catch((e) => fail(e)));
      host.querySelector("[data-oauth]")?.addEventListener("click", async () => { try { const r = await request(orgId, `/connections/${enc(id)}/oauth`, {}); if (r.authorizationUrl) window.open(r.authorizationUrl, "_blank", "noopener"); } catch (e) { fail(e); } });
      host.querySelector("[data-test]")?.addEventListener("click", async () => {
        testing = true; draw();
        try { await request(orgId, `/connections/${enc(id)}/preview`, { operation: reads[0].id, input: {} }); } catch (_) {}
        testing = false; await load();
      });
      if (credential) host.querySelector("[data-secure]")?.append(credential.el);
    }
    const opTitle = (d, op) => d.operations.find((o) => o.id === op)?.title || op;
    const fail = (error) => { const p = document.createElement("p"); p.className = "ic-error"; p.textContent = error?.message || String(error); host.prepend(p); };
    async function openSecure(requestId = "") {
      const rid = requestId || (await request(orgId, `/connections/${enc(id)}/credentials`, {})).request.id;
      credential?.abort.abort();
      const el = document.createElement("div"), abort = new AbortController();
      credential = { el, abort, id: rid };
      host.querySelector("[data-secure]")?.append(el);
      await mountCredential(el, orgId, rid, { signal: abort.signal, onSaved: () => { credential = null; say("I entered the credentials in the secure form."); load(); } });
    }
    async function load() {
      const n = ++generation;
      try {
        if (!id && key) id = (await request(orgId, `/custom-connections/${enc(key)}`)).connectionId || "";
        if (gone || n !== generation) return;
        if (!id) { data = null; return empty(); }
        onConnection(id);
        const next = await request(orgId, `/connections/${enc(id)}`);
        if (gone || n !== generation) return;
        data = next; draw();
      } catch (error) { if (!gone && n === generation) { host.innerHTML = ""; fail(error); } }
    }
    load().then(() => { if (first.secure_form && !gone) openSecure(String(first.secure_form)).catch((e) => fail(e)); });
    return {
      async refresh(render) {
        const set = render?.set || {};
        if (set.connection_id) id = String(set.connection_id);
        await load();
        if (set.secure_form && set.secure_form !== credential?.id) await openSecure(String(set.secure_form)).catch((e) => fail(e));
      },
      destroy() { gone = true; credential?.abort.abort(); window.removeEventListener("fm:connection-updated", onUpdated); },
    };
  }
  async function mount(root, { orgId, connectionId = "", embedded = false, ask: askAgent = null } = {}) {
    styles();
    root.classList.add("ic-root");
    // Embedded (the widget connections.connection): one connection, without the way back to the list.
    root.classList.toggle("ic-embedded", !!embedded);
    root.dataset.settingsAutosave = "off";
    let items = [],
      current = null,
      tab = "overview",
      assistant = null,
      disposed = false;
    const status = (message, error = false) => {
      const el = root.querySelector("[data-status]");
      if (el) {
        el.textContent = message;
        el.classList.toggle("ic-error", error);
      }
    };
    const guarded = (fn) => async () => {
      try {
        await fn();
      } catch (error) {
        status(error.message, true);
      }
    };
    const logo = (c) =>
      c.logo && /^data:image\/(png|jpeg|webp);base64,/.test(c.logo)
        ? `<img class="ic-logo" src="${esc(c.logo)}" alt="">`
        : `<span class="ic-logo" aria-hidden="true">${esc(c.name.slice(0, 1).toUpperCase())}</span>`;
    let agentController = null;
    let leadController = null;
    function shell(withAssistant = false) {
      agentController?.destroy();agentController=null;
      leadController?.destroy();leadController=null;
      assistant?.destroy();
      assistant = null;
      if (customFlow) { const flow = customFlow; customFlow = null; try { flow.close?.({ quiet: true }); } catch (_) {} }
      root.classList.remove("ic-flowing");
      root.classList.add("ic-root");
      root.classList.toggle("ic-workspace", withAssistant);
      root.innerHTML = `<div class="ic-main"><div data-main></div><div class="ic-status" data-status role="status" aria-live="polite"></div><div data-content></div></div>${withAssistant ? '<aside class="ic-chat" data-chat aria-label="Connection assistant"></aside>' : ""}`;
    }
    async function refresh() {
      const result = await request(orgId, "/connections");
      if (disposed) return;
      items = result.connections;
      current ? await detail(current.connection.id) : home();
    }
    function home() {
      current = null;
      shell();
      const main = root.querySelector("[data-main]");
      // GP-668: one row, search and New. The settings page already says where you are, so no title or subtitle.
      main.innerHTML = `<header class="ic-bar"><label class="ic-find"><i class="fas fa-search" aria-hidden="true"></i><input type="search" class="ic-search" data-search aria-label="Search connections" placeholder="Search connections"></label><button type="button" class="ic-primary ic-new" data-new><i class="fas fa-plus" aria-hidden="true"></i>Custom</button></header>
        <div class="ic-services" data-services></div><div class="ic-services ic-add" data-add-list hidden></div>`;
      const search = main.querySelector("[data-search]");
      const services = main.querySelector("[data-services]");
      const has = (group,key) => !!window.PlatformAPI?.appFlags?.has?.(group,key);
      const enabled = key => has("platform",key);
      const content = root.querySelector("[data-content]");
      const groups = new Map();
      const query = () => search.value.toLowerCase().trim();
      const capabilities = c => c.enabled && Array.isArray(c.enabledOperations)
        ? c.enabledOperations.map(id=>String(id).replace(/[._-]+/g," ")).join(", ") : "";
      let lastList;
      // Custom connections: the services a person can add, from the server's library (integrations/library.ts). A built-in
      // service (`service`) is its own row here; a search that names it (an alias too: "twitter" is X) shows that row.
      let library = [];
      const addList = main.querySelector("[data-add-list]");
      const libraryMatch = (e,q) => JSON.stringify([e.name,e.aliases,e.domain,e.description||""]).toLowerCase().includes(q);
      /** The services a row stands for: one, or all of Meta's. */
      const serves = r => (r.dataset.serves||r.dataset.channel||r.dataset.service).split(" ");
      const paintAdd = (q,named) => {
        if(!q){addList.hidden=true;addList.replaceChildren();return;}
        const rows=new Set(Array.from(services.querySelectorAll("[data-service]")).flatMap(serves));
        const entries=library.filter(e=>libraryMatch(e,q)&&!(e.service&&rows.has(e.service))&&!items.some(c=>c.name.toLowerCase()===String(e.name).toLowerCase()));
        const pick=(name,detail,attrs)=>`<button type="button" ${attrs}><span class="ic-mark" aria-hidden="true">${attrs.includes('data-add="custom"')?'<i class="fas fa-wand-magic-sparkles"></i>':serviceMark(String(attrs.match(/data-mark="([^"]*)"/)?.[1]||""))}</span><span class="ic-info"><strong>${esc(name)}</strong><small>${esc(detail)}</small></span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
        addList.innerHTML=`<section><h3>Add a connection</h3>${entries.map((e,i)=>pick(e.name,e.description||(e.connector?"Ready to connect with the assistant":"Connect it with the assistant"),`data-add="${i}" data-mark="${esc(e.service||"")}"`)).join("")}${pick("Custom…","Connect any other service with the assistant",'data-add="custom"')}</section>`;
        addList.hidden=false;
        addList.querySelectorAll("[data-add]").forEach(b=>b.onclick=guarded(()=>{
          const e=b.dataset.add==="custom"?null:entries[Number(b.dataset.add)];
          return custom("",e?`Help me connect ${e.name}.`:"");
        }));
      };
      const filter = () => {
        const q = query();
        const named = new Set(q ? library.filter(e=>e.service&&libraryMatch(e,q)).map(e=>e.service) : []);
        for(const group of groups.values()){
          const rows = Array.from(group.querySelectorAll("[data-service]"));
          rows.forEach(row => row.hidden = !(serves(row).some(s=>named.has(s)) || (group.dataset.provider+" "+row.textContent+" "+row.dataset.service+" "+serves(row).join(" ").replace(/_/g," ")).toLowerCase().includes(q)));
          group.hidden = rows.every(row => row.hidden);
        }
        paintAdd(q,named);
        const filtered = items.filter(c => [c.name,c.description,capabilities(c),customState(c)].join(" ").toLowerCase().includes(q));
        const found = Array.from(groups.values()).some(g=>!g.hidden);
        // Background status reads must not replace a focused custom connection.
        const listKey = JSON.stringify([q,filtered.length ? true : found]);
        if(lastList===listKey)return;
        lastList=listKey;
        // Connections made with the assistant: the same rows as the built-in services, under their own heading.
        content.innerHTML = filtered.length ? `<div class="ic-services ic-custom"><section><h3>Your connections</h3>${filtered.map(c=>`<button type="button" data-id="${esc(c.id)}" data-service="custom" data-tone="${c.enabled?"active":""}"><span class="ic-mark" aria-hidden="true">${logo(c)}</span><span class="ic-info"><strong>${esc(c.name)}</strong><small>${esc(c.description || "Made with the assistant")}</small>${tagList([c.leadImport?"Leads":"",c.enabledOperations?.length?"Data":""].filter(Boolean))}</span><span class="ic-state">${customState(c)}</span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`).join("")}</section></div>`
          : found || q ? "" : `<p class="ic-muted ic-none">Choose Custom to connect a service with the assistant.</p>`;
        content.querySelectorAll("[data-id]").forEach(b=>b.onclick=guarded(()=>custom(b.dataset.id)));
      };
      search.oninput = filter;
      request(orgId,"/library").then(r=>{if(!disposed&&root.contains(main)){library=Array.isArray(r.entries)?r.entries:[];lastList=undefined;filter();}}).catch(()=>{});
      main.querySelector("[data-new]").onclick = guarded(()=>custom(""));
      function row(provider,name,description,icon,action,key="",tags=[]){
        if(!groups.has(provider)){
          const group=document.createElement("section");
          group.dataset.provider=provider;
          group.innerHTML=`<h3>${esc(provider)}</h3>`;
          services.append(group);
          groups.set(provider,group);
        }
        const el=document.createElement(action?"button":"div");
        el.dataset.service=key;
        if(key==="social")el.dataset.channel=icon;
        if(action){el.type="button";el.onclick=guarded(action);}
        el.innerHTML=`${serviceMark(icon)}<span class="ic-info"><strong>${esc(name)}</strong><small></small>${tagList(tags)}</span><span class="ic-state"></span>${action?'<i class="fas fa-chevron-right" aria-hidden="true"></i>':""}`;
        groups.get(provider).append(el);
        const update=(state,detail=description,tone="")=>{
          // Not connected: the name, what it feeds and the state. The rest is on its setup screen.
          const small=el.querySelector("small");small.textContent=state==="Not connected"?"":detail;small.hidden=!small.textContent;
          el.querySelector(".ic-state").textContent=state;
          el.dataset.tone=tone;
        };
        update("Checking…");
        return {el,update};
      }
      // Cache the signed-in person's results for this render only. A previous tab's
      // slow request must never populate a different company's settings.
      const load = (promise,success,failure) => promise.then(result=>{
        if(!disposed && root.contains(main)){success(result);filter();}
      }).catch(()=>{if(!disposed && root.contains(main)){failure();filter();}});
      const rowTone = key => ({connected:"active",off:""})[STATES[key][0]] ?? STATES[key][0];
      function account(provider,name,icon,key,call,open){
        if(!enabled(key))return;
        const calendar=key in CALENDAR_SERVICES,{description,tags}=SERVICES[key];
        const {el,update}=row(provider,name,description,icon,open,key,tags);
        el.setAttribute(calendar?`data-${CALENDAR_SERVICES[key].path}`:"data-quickbooks","");
        load(calendar?call(orgId,"GET","",undefined,CALENDAR_SERVICES[key].path):call(orgId,"GET",""),({account:a})=>{
          if(!a||a.status==="authorizing")return update("Not connected");
          const sample=a.mode==="sample",sandbox=a.environment==="sandbox";
          const lost=/sign-in|reconnect|authoriz/i.test(a.lastError||"");
          const say=(key,detail)=>update(STATES[key][1],detail,rowTone(key));
          const identity=calendar ? a.email||a.googleEmail||a.calendarName : a.companyName;
          const feature=calendar ? (a.events==="all"?"All events":"My events")+" · two-way sync" :
            ["Customers","invoices","payments",a.settings?.projects==="sub_customer"?"projects":""].filter(Boolean).join(", ");
          const label=[sandbox?"Sandbox":"",identity,feature].filter(Boolean).join(" · ");
          if(a.lastError||a.status==="error")return say(lost?"signin":"problem",label);
          if(!a.enabled)return say(!calendar&&a.status==="setup"?"setup":"paused",label);
          say(sample?"sample":"on",label);
        },()=>update("Status unavailable",description,"attention"));
      }
      for(const [key,c] of Object.entries(CALENDAR_SERVICES))account(c.brand,c.title,c.mark,key,calendarCall,()=>calendarView(key));
      // A lead connection opens as the widget connections.connection, the same panel the assistant shows.
      const openConnection = async key=>{
        shell();
        root.querySelector("[data-main]").innerHTML=detailTop({});
        root.querySelector("[data-back]").onclick=guarded(refresh);
        const body=root.querySelector("[data-content]");
        body.innerHTML='<div data-lead-panel></div>';
        const handle=mountConnectionWidget(body.querySelector("[data-lead-panel]"),{orgId,connection:key});
        if(disposed||!root.contains(body))handle.destroy();else leadController=handle;
      };
      // Google Ads (Local Services leads and lead forms): its own state, read from the connection.
      if(enabled("lead_import")){
        const {el,update}=row("Google","Google Ads",SERVICES.google_ads.description,"ads",()=>openConnection("google_ads"),"google_ads",SERVICES.google_ads.tags);
        el.setAttribute("data-google-ads","");
        load(adsCall(orgId,"GET",""),({connection:c})=>{const {key,label}=adsState(c);update(label,adsFacts(c),rowTone(key));},()=>update("Status unavailable",SERVICES.google_ads.description,"attention"));
      }
      // Facebook, Instagram, Facebook Lead Ads and Threads are one connection, so one row, with the panel's own state.
      const planner=has("apps","crm") && has("crm","views");
      if(planner||enabled("lead_import")){
        const {el,update}=row("Social networks",SETUP.meta.name,SERVICES.meta.description,"meta",()=>openConnection("meta"),"meta",SERVICES.meta.tags);
        el.dataset.serves="facebook instagram threads facebook_lead_ads";
        load(metaCall(orgId,"GET",""),state=>{const {key,detail}=metaSummary(state);update(STATES[key][1],detail||SERVICES.meta.description,rowTone(key));},()=>update("Status unavailable",SERVICES.meta.description,"attention"));
      }
      if(enabled("api_access")){
        const description = "Claude, Codex, ChatGPT, Cursor and other MCP clients";
        const {el,update} = row("AI assistants", "API & agents", description, "api_access", agentView, "api_access", ["MCP", "API keys"]);
        el.dataset.serves = "claude codex chatgpt cursor antigravity openai anthropic mcp api_access";
        load(agentLibrary().then(lib => lib.connected(orgId)), connected =>
          update(connected ? "Connected" : "Not connected", description, connected ? "active" : ""),
          () => update("Status unavailable",description,"attention"));
      }
      account("Accounting","QuickBooks Online","quickbooks","quickbooks",quickbooksCall,quickbooksView);
      // Social networks: posting only (social/posts.ts). Planning and sharing posts lives with the schedule, not here
      // (GP-668). A network with a panel in SOCIAL_PANELS is a real connection (social/publishers.ts): its row shows the
      // state `social-post.inspect` reports in `connections` and opens its panel as `social_<channel>`. The rest are
      // shared by hand.
      const api=window.PlatformAPI;
      if(planner && api?.publication?.invoke){
        load(api.publication.invoke(orgId,"social-post.inspect",{scope:"organization",organizationId:orgId},{}),({value})=>{
          if(!Array.isArray(value?.checks))return;
          const links=new Map((value.connections||[]).map(c=>[c.channel,c]));
          for(const c of value.checks){
            if(META_CHANNELS.includes(c.channel))continue;
            const provider=["google","youtube"].includes(c.channel)?"Google":"Social networks";
            if(!SOCIAL_PANELS.has(c.channel)){row(provider,c.name,SERVICES.social.description,c.channel,null,"social",SERVICES.social.tags).update("Manual");continue;}
            const link=links.get(c.channel)||{};
            const {el,update}=row(provider,c.name,"Posts for you from Social posts",c.channel,()=>socialView(`social_${c.channel}`),"social",SERVICES.social.tags);
            el.setAttribute("data-social-connection",c.channel);
            const name=String(link.account||""),sample=/ · Sample$/.test(name);
            const key=link.issue==="choose"?"setup":link.reconnect?"signin":link.issue==="error"?"problem":link.connected?(sample?"sample":"on"):"off";
            update(STATES[key][1],name.replace(/ · Sample$/,"")||"Posts for you from Social posts",rowTone(key));
          }
        },()=>{});
      }
      filter();
    }
    async function agentView() {
      shell();
      root.querySelector("[data-main]").innerHTML = detailTop({});
      root.querySelector("[data-back]").onclick = home;
      const host = root.querySelector("[data-content]");
      const controller = await mountAgents(host, {orgId});
      if(disposed || !root.contains(host)) controller.destroy();
      else agentController = controller;
    }
    let socialController = null;
    function socialView(key) {
      current = null;
      shell();
      root.querySelector("[data-main]").innerHTML = detailTop({});
      root.querySelector("[data-back]").onclick = () => { socialController?.destroy(); socialController = null; refresh().catch((e) => status(e.message, true)); };
      const host = document.createElement("div");
      host.className = "ls";
      root.querySelector("[data-content]").append(host);
      socialController?.destroy();
      socialController = mountConnectionWidget(host, { orgId, connection: key });
    }
    let calendarController = null;
    function calendarView(service) {
      current = null;
      shell();
      root.querySelector("[data-main]").innerHTML = detailTop({});
      root.querySelector("[data-back]").onclick = () => { calendarController?.destroy(); calendarController = null; refresh().catch((e) => status(e.message, true)); };
      const host = document.createElement("div");
      host.className = "ls";
      root.querySelector("[data-content]").append(host);
      calendarController?.destroy();
      calendarController = mountConnectionWidget(host, { orgId, connection: service });
    }
    let quickbooksController = null;
    let quickbooksFlow = null;
    // QuickBooks as two columns (docs/architecture/quickbooks.md, "The page"): the assistant in the flow
    // `quickbooks_connection`, and beside it the widgets Sync, Customers and Settings, which any conversation can show
    // too. Where the assistant is off, the same widgets under their own tabs.
    async function quickbooksView() {
      current = null;
      shell();
      quickbooksFlow?.close?.({quiet:true});quickbooksFlow=null;
      quickbooksController?.destroy();quickbooksController=null;
      root.querySelector("[data-main]").innerHTML = detailTop({});
      root.querySelector("[data-back]").onclick = guarded(refresh);
      status("Opening QuickBooks…");
      const [found, Flow] = await Promise.all([quickbooksCall(orgId, "GET", ""), customPlayer(orgId), loadScript(QUICKBOOKS_WIDGETS, () => !!window.FirstMateQuickBooks)]);
      if (disposed) return;
      status("");
      let account = found.account;
      const linked = () => !!account && !["authorizing", ""].includes(account.status || "");
      const ids = () => linked() && window.FirstMateQuickBooks ? ["records", "customers", "settings"] : ["settings"];
      const first = () => linked() && account.enabled ? ids()[0] : "settings";
      const LABELS = { records: "Sync", customers: "Customers", settings: "Settings" };
      // Sync opens on what is in QuickBooks, or on everything while nothing is.
      const sent = () => Object.values(account?.counts || {}).some((c) => Number(c?.synced || 0) + Number(c?.matched || 0) > 0);
      const opens = (id) => id === "records" && sent() ? { state: "connected" } : {};
      const open = {};
      let showTab = () => {}, tabsChanged = () => {};
      const changed = (id) => { for (const [other, view] of Object.entries(open)) if (other !== id) view?.refresh?.(); };
      const mountView = (id, box, config) => id === "settings"
        ? mountQuickBooks(box, { orgId, onShow: (to, filters) => showTab(to, filters), onAccount(next) { const before = ids().length; account = next; if (ids().length !== before) tabsChanged(); } })
        : window.FirstMateQuickBooks[id === "records" ? "mountRecords" : "mountCustomers"](box, { orgId, config, onChanged: () => changed(id) });
      if (!Flow) {
        const box = document.createElement("div");
        root.querySelector("[data-content]").append(box);
        let current = "", view = null;
        const draw = () => { box.querySelector("[data-tabs]").innerHTML = ids().length < 2 ? "" : ids().map((id) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === current}">${LABELS[id]}</button>`).join(""); };
        box.innerHTML = '<div class="ic-qbtabs" role="tablist" aria-label="QuickBooks" data-tabs></div><div data-view></div>';
        showTab = (id, filters = opens(id)) => { view?.destroy?.(); delete open[current]; current = id; draw(); const host = document.createElement("div"); box.querySelector("[data-view]").replaceChildren(host); view = open[id] = mountView(id, host, filters); };
        tabsChanged = draw;
        box.addEventListener("click", (e) => { const tab = e.target.closest("[data-tab]"); if (tab && tab.dataset.tab !== current) showTab(tab.dataset.tab); });
        showTab(first());
        quickbooksController = { destroy() { view?.destroy?.(); } };
        return;
      }
      root.classList.remove("ic-root");
      root.classList.add("ic-flowing");
      root.innerHTML = '<div class="ic-flow" data-flow></div>';
      const el = root.querySelector("[data-flow]");
      const back = () => { const flow = quickbooksFlow; quickbooksFlow = null; root.classList.remove("ic-flowing"); root.classList.add("ic-root"); flow?.close?.({quiet:true}); refresh().catch((e) => status(e.message, true)); };
      // What to filter to, from the assistant (quickbooks_show: its `set`, marked `filtered`) or from another tab.
      const wanted = {};
      const filtersOf = (render) => { const { filtered, ...filters } = render?.set || {}; return filtered ? filters : null; };
      const widget = (id) => ({ label: LABELS[id], size: "normal", mount(host, ctx) {
        host.replaceChildren(); const box = document.createElement("div"); host.append(box);
        let last = ctx?.render || null;
        const config = wanted[id] || filtersOf(last) || opens(id); delete wanted[id];
        const view = open[id] = mountView(id, box, config);
        return {
          refresh(render) {
            const filters = wanted[id] || (render && render !== last ? filtersOf(render) : null); delete wanted[id];
            if (render) last = render;
            return filters && view.show ? view.show(filters) : view.refresh?.();
          },
          destroy() { if (open[id] === view) delete open[id]; view.destroy?.(); }
        };
      } });
      showTab = (id, filters = {}) => { wanted[id] = filters; const held = open[id]; quickbooksFlow?.show?.(id); if (held?.show && wanted[id]) { delete wanted[id]; void held.show(filters); } };
      tabsChanged = () => quickbooksFlow?.refreshTabs?.();
      quickbooksFlow = Flow.open(el, {
        orgId, flowId: "quickbooks_connection", subject: { connection_key: "quickbooks" }, card: el.getBoundingClientRect().width > 900, open: first(),
        back: { label: "Connections", run: back }, tabs: ids,
        widgets: { records: widget("records"), customers: widget("customers"), settings: widget("settings") },
        // After every reply the lists are read again: the assistant may have matched, sent or synced something.
        onReply: () => changed(""),
        onClose: () => { if (quickbooksFlow) back(); },
        onError: (error) => { if (!disposed) { shell(); root.querySelector("[data-main]").innerHTML = detailTop({}); root.querySelector("[data-back]").onclick = guarded(refresh); status(error?.message || "The assistant could not open.", true); } },
      });
    }
    // ── Custom connections (docs/architecture/external-connections.md, "Custom connections") ─────────────────────
    // The agentic flow `connection_custom`: the shared assistant on the left builds the connection with the connection
    // tools; the widget `connection` on the right is the connection as it stands (mountBuild). One conversation per
    // person and connection: `key` is the connection's id, or a new key until its first draft (custom-flow.ts links them).
    let customFlow = null;
    async function custom(connectionKey = "", prompt = "") {
      current = null;
      shell();
      customFlow?.close?.({quiet:true});customFlow=null;
      root.querySelector("[data-main]").innerHTML = detailTop({});
      root.querySelector("[data-back]").onclick = guarded(refresh);
      status("Opening the assistant…");
      let key = connectionKey, connectionId = "";
      if (key) { const found = await request(orgId, `/connections/${enc(key)}`); connectionId = found.connection.id; key = found.conversationKey || connectionId; }
      else key = `new_${Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("")}`;
      const Flow = await customPlayer(orgId);
      if (disposed) return;
      if (!Flow) { status("The assistant is unavailable for this account. Check assistant access in settings.", true); return; }
      status("");
      // While the workflow is open the pane is not an .ic-root: the list's rules (buttons, inputs, headings) stay off the
      // player and its widgets. shell() puts it back.
      root.classList.remove("ic-root");
      root.classList.add("ic-flowing");
      root.innerHTML = '<div class="ic-flow" data-flow></div>';
      const el = root.querySelector("[data-flow]");
      const back = () => { const flow = customFlow; customFlow = null; root.classList.remove("ic-flowing"); root.classList.add("ic-root"); flow?.close?.({quiet:true}); refresh().catch((e) => status(e.message, true)); };
      let build = null, settings = null, built = connectionId;
      const wide = el.getBoundingClientRect().width > 900;
      customFlow = Flow.open(el, {
        orgId, flowId: CUSTOM_FLOW, subject: { connection_key: key }, card: wide, open: CUSTOM_WIDGET,
        back: { label: "Connections", run: back },
        tabs: () => built ? [CUSTOM_WIDGET, "connection_settings"] : [CUSTOM_WIDGET],
        widgets: {
          [CUSTOM_WIDGET]: { label: "Connection", size: "normal", mount(host, ctx) {
            build = mountBuild(host, { orgId, key, connectionId: built, ctx, prompt, onConnection(id) { if (id && id !== built) { built = id; customFlow?.refreshTabs?.(); } } });
            prompt = "";
            return build;
          } },
          connection_settings: { label: "Settings", size: "normal", mount(host, ctx) {
            host.replaceChildren(); const box = document.createElement("div"); host.append(box);
            let gone = false;
            const p = built ? mount(box, { orgId, connectionId: built, embedded: true, ask: (text) => ctx.say(text) }) : Promise.resolve(null);
            p.then((h) => { settings = h; if (gone) h?.destroy(); }).catch((e) => { box.textContent = e.message; });
            return { refresh() { settings?.refresh?.(); }, destroy() { gone = true; settings?.destroy?.(); settings = null; } };
          } },
        },
        // After every reply the connection is read again: the agent may have changed it.
        onReply: () => build?.refresh?.(),
        onClose: () => { if (customFlow) back(); },
        onError: (error) => { if (!disposed) { shell(); root.querySelector("[data-main]").innerHTML = detailTop({}); root.querySelector("[data-back]").onclick = guarded(refresh); status(error?.message || "The assistant could not open.", true); } },
      });
    }
    async function detail(key) {
      const data = await request(orgId, `/connections/${enc(key)}`);
      if (disposed) return;
      current = data;
      shell();
      const c = data.connection;
      root.querySelector("[data-main]").innerHTML =
        detailTop({mark:`<span class="ic-mark">${logo(c)}</span>`,title:c.name,description:c.description || data.definition.description,
          badge:`<span class="ic-badge ${c.enabled ? "active" : ""}">${customState(c)}</span>`,
          actions:`<button type="button" class="ic-icon" data-refresh aria-label="Refresh" data-fm-tooltip="Refresh"><i class="fas fa-rotate-right" aria-hidden="true"></i></button>${embedded?"":`<button type="button" data-assistant><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>Ask assistant</button>`}`})+`<nav class="ic-tabs" role="tablist">${["overview", "data", "automations", "access", "activity", "setup"].map((t) => `<button role="tab" aria-selected="${tab === t}" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</nav>`;
      root.querySelector("[data-back]").onclick = () => {
        current = null;
        refresh().catch((e) => status(e.message, true));
      };
      root.querySelector("[data-assistant]")?.addEventListener("click", guarded(() => custom(key)));
      root.querySelector("[data-refresh]").onclick = guarded(() => detail(key));
      root.querySelectorAll("[data-tab]").forEach(
        (b) =>
          (b.onclick = () => {
            tab = b.dataset.tab;
            detail(key).catch((e) => status(e.message, true));
          }),
      );
      renderTab();
    }
    function renderTab() {
      const area = root.querySelector("[data-content]"),
        {
          connection: c,
          definition: d,
          automations,
          resources,
          runs,
          summary,
        } = current;
      const ask = (prompt) => askAgent ? askAgent(prompt) : custom(c.id, prompt);
      if (d.leadImport) { area.insertAdjacentHTML("beforebegin", `<div class="ic-card" data-intake-summary><h3>Lead intake</h3><p>${esc(d.leadImport.mode === "webhook" ? "Webhook delivery" : "API polling")} · ${esc(d.leadImport.provider || d.name)} · ${esc(d.leadImport.branchId)}</p>${current.webhookUrl ? `<label>Webhook URL<input readonly value="${esc(new URL(current.webhookUrl,location.origin).href)}"></label>` : ""}<p>Activating this draft enables lead creation. Pausing stops intake.</p></div>`); }
      if (tab === "overview") {
        const uses = current.uses || automations;
        const valid =
          summary &&
          uses.every((a) => summary.versions?.[a.id] === a.revision) &&
          Object.keys(summary.versions || {}).length === uses.length;
        const groups = valid
          ? summary.groups
          : uses.map((a) => ({
              description: a.description || a.title,
              ruleIds: [a.id],
            }));
        area.innerHTML = `<div class="ic-card"><h3>What this connection does</h3>${
          groups.length
            ? groups
                .map(
                  (g) =>
                    `<details><summary>${esc(g.description)}</summary>${g.ruleIds
                      .map((id) => {
                        const a = uses.find((x) => x.id === id);
                        return a
                          ? `<p>${esc(a.title)} · ${a.enabled ? "Active" : "Paused"}<br><span class="ic-muted">${esc(a.events.join(", ") || "Scheduled")}</span></p>`
                          : "";
                      })
                      .join("")}</details>`,
                )
                .join("")
            : '<p class="ic-muted">No automations yet. Your published data and actions can also be used in documents, calculations, and Stats.</p>'
        }<button data-explain>Explain or add a workflow</button></div><div class="ic-grid" style="margin-top:18px"><div class="ic-card"><h3>${d.resources.length} data sources</h3><p class="ic-muted">Available through the shared data layer.</p></div><div class="ic-card"><h3>${c.enabledOperations.length} enabled operations</h3><p class="ic-muted">Access is checked on every request.</p></div></div>`;
        area.querySelector("[data-explain]").onclick = guarded(() =>
          ask(
            "Inspect this connection, explain where it is used, and update its grouped usage descriptions.",
          ),
        );
      } else if (tab === "data") {
        area.innerHTML = `<div class="ic-card"><h3>Published data</h3>${
          d.resources
            .map((r) => {
              const s = resources.find((x) => x.id === c.id + ":" + r.id),
                health = (current.health || []).find(
                  (x) => x.id === c.id + ":" + r.id,
                );
              return `<div class="ic-row"><div><strong>${esc(r.title)}</strong><p class="ic-muted">${esc(r.description)}</p><span class="ic-small">${r.mode === "live" ? "Fetched when requested" : s ? "Last complete sync: " + esc(new Date(s.observedAt).toLocaleString()) : "Waiting for first sync"}</span>${health ? `<p class="ic-error">${esc(health.message)} The last complete result remains available.</p>` : ""}</div>${r.mode === "sync" ? `<button data-sync="${esc(r.id)}" ${!c.enabled ? "disabled" : ""}>Sync now</button>` : ""}</div>`;
            })
            .join("") ||
          '<p class="ic-muted">Ask the assistant to publish a data source.</p>'
        }</div>`;
        area.querySelectorAll("[data-sync]").forEach(
          (b) =>
            (b.onclick = guarded(async () => {
              b.disabled = true;
              status("Synchronizing…");
              try {
                const response = await request(
                  orgId,
                  `/connections/${enc(c.id)}/sync`,
                  { resource: b.dataset.sync },
                );
                await detail(c.id);
                status(
                  response.result.ran
                    ? "Sync step completed. Larger imports continue in the background."
                    : "A sync is already running or waiting to retry. Your last complete result remains available.",
                );
              } finally {
                b.disabled = false;
              }
            })),
        );
      } else if (tab === "automations") {
        area.innerHTML = `<div class="ic-actions" style="margin-bottom:16px"><button class="ic-primary" data-add>Add automation with assistant</button></div><div class="ic-card">${automations.map((a) => `<div class="ic-row"><div><strong>${esc(a.title)}</strong><p class="ic-muted">${esc(a.description)}</p><span class="ic-badge ${a.enabled ? "active" : ""}">${a.enabled ? "Active" : "Paused"}</span><details><summary>View rule</summary><p>${esc(a.events.join(", ") || "Scheduled")}</p><pre>${esc(a.source)}</pre></details></div><button data-edit="${esc(a.id)}">Edit with assistant</button></div>`).join("") || '<p class="ic-muted">Use an event, a schedule, and a few instructions to connect your workflows.</p>'}</div>`;
        area.querySelector("[data-add]").onclick = guarded(() =>
          ask(
            "Help me create an automation using this connection. Ask what should trigger it and what it should do.",
          ),
        );
        area
          .querySelectorAll("[data-edit]")
          .forEach(
            (b) =>
              (b.onclick = guarded(() =>
                ask(`Help me review and edit automation ${b.dataset.edit}.`),
              )),
          );
      } else if (tab === "activity") {
        area.innerHTML = `<div class="ic-card"><h3>Recent runs</h3>${runs.map((r) => `<div class="ic-row"><div><strong>${esc(r.title || d.operations.find((o) => o.id === r.operation)?.title || r.kind)}</strong><p class="ic-muted">${esc(new Date(r.createdAt).toLocaleString())}</p>${r.message ? `<p>${esc(r.message)}</p>` : ""}</div><span class="ic-badge ${r.state === "succeeded" ? "active" : r.state === "running" ? "" : "failed"}">${esc(r.state)}</span></div>`).join("") || '<p class="ic-muted">No requests yet. Start with a read-only test.</p>'}</div>`;
        if(d.leadImport)area.insertAdjacentHTML("beforeend",`<div class="ic-card"><h3>Lead deliveries</h3>${(current.leadDeliveries||[]).map(r=>`<div class="ic-row"><div><strong>${esc(r.state)}</strong> · ${esc(r.external_id)}<p>${esc(r.reason||"")}</p><span>${esc(r.attempts)} attempts · ${esc(r.project_id||"")}</span></div></div>`).join("")||"<p>No lead deliveries yet.</p>"}</div>`);
      } else if (tab === "access") {
        area.innerHTML = `<div class="ic-card"><h3>Available operations</h3><p class="ic-muted">Choose what this connection can do. Write operations can change the external service.</p>${d.operations.map((o) => `<label class="ic-row" style="display:flex"><div><strong>${esc(o.title)}</strong><p class="ic-muted">${esc(o.description)}</p><span class="ic-badge">${o.effect === "read" ? "Read data" : "Change external data"}</span></div><input type="checkbox" data-operation="${esc(o.id)}" ${c.enabledOperations.includes(o.id) ? "checked" : ""}></label>`).join("")}<button class="ic-primary" data-enable>${c.activeVersion !== c.draftVersion ? "Activate reviewed draft" : "Save access & enable"}</button><p class="ic-small ic-muted">Owner and authorized company administrators manage this connection. Individual grants can be configured with the assistant.</p><button data-grants>Manage individual access with assistant</button></div>`;
        area.querySelector("[data-enable]").onclick = guarded(async () => {
          if(d.leadImport && !await (window.PlatformUI?.confirm?.("Enable this connection to create projects from incoming leads?",{title:"Enable lead intake",okLabel:"Enable"}) || Promise.resolve(window.confirm("Enable this connection to create projects from incoming leads?"))))return;
          const operations = [
            ...area.querySelectorAll("[data-operation]:checked"),
          ].map((x) => x.dataset.operation);
          await request(orgId, `/connections/${enc(c.id)}/activate`, {
            expectedRevision: c.revision,
            operations,
            grants: c.grants,
          });
          await detail(c.id);
          status("Connection enabled with the selected operations.");
        });
        area.querySelector("[data-grants]").onclick = guarded(() =>
          ask(
            "Help me configure individual read and action grants for this connection.",
          ),
        );
      } else {
        area.innerHTML = `<div class="ic-card"><h3>Connection setup</h3><p class="ic-muted">${esc(new URL(d.baseUrl).origin)} · ${esc(d.auth.kind === "none" ? "No credentials required" : d.auth.kind + " authentication")}</p><div class="ic-actions">${(d.credentialFields || []).length > 0 ? "<button data-credentials>Enter or replace credentials</button>" : ""}${d.auth.kind === "oauth2" ? "<button data-oauth>Authorize account</button>" : ""}<button data-test>Test a read operation</button>${c.enabled ? "<button data-pause>Pause connection</button>" : ""}<button data-disconnect>Disconnect & remove credentials</button></div><div data-credential-host></div><div data-sample></div><label>Display name<input data-name value="${esc(c.name)}"></label><label>Logo<input class="ic-upload" type="file" data-logo accept="image/png,image/jpeg,image/webp"></label><button data-appearance>Save appearance</button><details><summary>Advanced connector definition</summary><p class="ic-muted">Saved as a new draft. Review before activation.</p><textarea data-definition aria-label="Connector definition" spellcheck="false">${esc(JSON.stringify(d, null, 2))}</textarea><button data-draft>Save draft</button></details></div>`;
        area.querySelector("[data-credentials]")?.addEventListener(
          "click",
          guarded(async () => {
            const result = await request(
              orgId,
              `/connections/${enc(c.id)}/credentials`,
              {},
            );
            await mountCredential(
              area.querySelector("[data-credential-host]"),
              orgId,
              result.request.id,
            );
          }),
        );
        area.querySelector("[data-test]").onclick = guarded(async () => {
          const op = d.operations.find((o) => o.effect === "read");
          if (!op)
            throw Error("Ask the assistant to add a read operation first.");
          status("Testing a read operation…");
          const sample = await request(
            orgId,
            `/connections/${enc(c.id)}/preview`,
            { operation: op.id, input: {} },
          );
          area.querySelector("[data-sample]").innerHTML =
            `<details open><summary>Read-only test response</summary><pre>${esc(JSON.stringify(sample.sample, null, 2))}</pre></details>`;
          status("Read-only test succeeded.");
        });
        area.querySelector("[data-oauth]")?.addEventListener(
          "click",
          guarded(async () => {
            const popup = window.open("about:blank", "_blank");
            if (popup) popup.opener = null;
            try {
              const result = await request(
                orgId,
                `/connections/${enc(c.id)}/oauth`,
                {},
              );
              if (popup) popup.location.href = result.url;
              else
                throw new Error(
                  "Allow pop-ups for this site, then authorize again.",
                );
            } catch (error) {
              popup?.close();
              throw error;
            }
          }),
        );
        area.querySelector("[data-pause]")?.addEventListener(
          "click",
          guarded(async () => {
            await request(orgId, `/connections/${enc(c.id)}/pause`, {
              expectedRevision: c.revision,
            });
            await detail(c.id);
          }),
        );
        area.querySelector("[data-disconnect]").onclick = guarded(async () => {
          if (
            !window.confirm(
              "Disconnect this account and remove stored credentials? Imported data and run history will be retained.",
            )
          )
            return;
          await request(orgId, `/connections/${enc(c.id)}/pause`, {
            expectedRevision: c.revision,
            disconnect: true,
          });
          await detail(c.id);
        });
        area.querySelector("[data-draft]").onclick = guarded(async () => {
          await request(orgId, "/connections", {
            id: c.id,
            expectedRevision: c.revision,
            definition: JSON.parse(
              area.querySelector("[data-definition]").value,
            ),
          });
          await detail(c.id);
          status("Draft saved. Review operations in Access before activating.");
        });
        area.querySelector("[data-appearance]").onclick = guarded(async () => {
          const file = area.querySelector("[data-logo]").files[0];
          let logo;
          if (file) {
            if (file.size > 1000000) throw Error("Choose an image under 1 MB.");
            logo = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = reject;
              reader.readAsDataURL(file);
            });
          }
          await request(orgId, `/connections/${enc(c.id)}/appearance`, {
            name: area.querySelector("[data-name]").value,
            logo,
            expectedRevision: c.revision,
          });
          await detail(c.id);
        });
      }
    }
    if(connectionId)await detail(connectionId);
    else await refresh();
    return {
      destroy() {
        disposed = true;
        agentController?.destroy();leadController?.destroy();calendarController?.destroy();quickbooksController?.destroy();socialController?.destroy();
        assistant?.destroy();customFlow?.close?.({quiet:true});customFlow=null;quickbooksFlow?.close?.({quiet:true});quickbooksFlow=null;
      },
      refresh,
      refreshOverview() {
        if (!disposed && root.querySelector("[data-services]")) return refresh();
      },
    };
  }
  // ── Lead import (GP-585; docs/architecture/lead-import.md, "Sources") ───────────────────────────────────────────────
  // The page is a grid of source tiles: the config library's `lead_source` entries, read with what the company has
  // connected from `lead-import.sources` (leads/sources.ts). A tile opens its source on its own (mountLeadSource), and the
  // same view is the widget `leads.source` the assistant shows (platform-widgets/lead-source-widgets.js). How each kind
  // of source is set up is LEAD_SETUPS below; a source whose switch is off turns it on right there.
  const csrfToken=()=>{const session=String(window.__APP?.platformSessionCookieName||"fm_platform_session"),cookie=document.cookie.split(";").map(v=>v.trim()).find(v=>v.startsWith(session+"_csrf="));return cookie?decodeURIComponent(cookie.slice(cookie.indexOf("=")+1)):"";};
  async function readLeadSources(orgId){
    const source={provider:"lead-import",export:"sources",target:{scope:"organization",organizationId:orgId}};
    let result;
    if(window.PlatformAPI?.publication?.read){result=await window.PlatformAPI.publication.read(orgId,source);result=result?.result??result;}
    else{const response=await fetch(`/v1/publication/organizations/${enc(orgId)}/data/read`,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken()},body:JSON.stringify(source)});result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.message||"Lead sources could not be loaded.");}
    if(result?.status&&result.status!=="ready")throw new Error(result.message||"Lead sources could not be loaded.");
    return Array.isArray(result?.value?.sources)?result.value.sources:[];
  }
  const STATUS_LABEL={connected:"Connected",attention:"Needs attention",available:"Not set up",off:"Off"};
  const ITEM_LABEL={active:"Importing",paused:"Paused",attention:"Needs attention",setup:"Finish setup"};
  const badge=(tone,label)=>`<span class="ls-badge" data-tone="${esc(tone)}">${esc(label)}</span>`;
  const mark=s=>s.setup==="google_ads"?serviceMark("ads"):(s.id==="facebook_lead_ads"||s.setup==="meta_lead_ads")?serviceMark("facebook"):`<span class="ls-mark"${s.color?` style="--ls-brand:${esc(s.color)}"`:""} aria-hidden="true"><i class="${esc(s.icon||"fa-solid fa-inbox")}"></i></span>`;
  const sourceBadge=s=>s.status==="available"?"":badge(s.status,s.status==="off"?`Needs ${s.requires.filter(r=>!r.on).map(r=>r.label).join(" and ")}`:s.status==="connected"&&s.items.length>1?`${s.items.length} connected`:STATUS_LABEL[s.status]||s.status);
  const offNote=s=>`Needs ${s.requires.filter(r=>!r.on).map(r=>r.label).join(" and ")}, which ${s.requires.filter(r=>!r.on).length>1?"are":"is"} off for your company.`;
  const ago=v=>{if(!v)return"never";const m=Math.round((Date.now()-Date.parse(v))/60000);return m<1?"just now":m<60?`${m} min ago`:new Date(v).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});};
  /** Turns organization switches on where the source is (capabilities write, as the person), then reads flags again. */
  async function turnOn(orgId,keys){
    const values=Object.fromEntries(keys.map(k=>[k,true]));
    if(window.Portal?.capabilities?.update)await window.Portal.capabilities.update(values);
    else if(window.PlatformAPI?.capabilities?.update)await window.PlatformAPI.capabilities.update(orgId,values);
    else throw new Error("Switches can't be changed from here. Turn it on in Settings › Apps.");
    await Promise.resolve(window.Portal?.appFlags?.load?.({refresh:true})).catch(()=>null);
  }
  function busyButton(button,label){if(!button)return()=>{};const html=button.innerHTML;button.disabled=true;button.innerHTML=`<span class="ls-spin" aria-hidden="true"></span>${esc(label)}`;return()=>{if(button.isConnected){button.disabled=false;button.innerHTML=html;}};}

  // Google Calendar two-way sync (integrations/google-calendar.ts). Each person connects their own Google account;
  // FirstMate makes a calendar there and keeps it in step with the events they are on. A sample calendar stands in for
  // Google on dev hosts, with a small editor that plays the part of Google Calendar.
  async function calendarCall(orgId,method,path,body,service="google-calendar"){
    const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/${service}${path}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":csrfToken()}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.message||"Could not complete this request.");return result;
  }
  // ── One look for every connection ──────────────────────────────────────────────────────────────────────────────
  // Google Calendar, QuickBooks, lead sources and connections made with the assistant all open as one panel: a single
  // header (the service's mark, its name, its state, one line of facts and its buttons, with what it does behind the
  // info button), then its sections. The same panel is the widget connections.connection, which Settings mounts too.
  function cxStyles(){
    if(document.getElementById("fm-cx-styles"))return;
    const style=document.createElement("style");style.id="fm-cx-styles";
    style.textContent=`
    .cx{container-type:inline-size;display:flex;flex-direction:column;gap:0;min-width:0}
    .cx [hidden]{display:none!important}
    .cx .cx-head{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:4px 14px;align-items:start;padding:0 0 16px}
    .cx .cx-head>.ic-mark,.cx .cx-head>.ls-mark,.cx .cx-head>.cx-logo{width:44px;height:44px;flex:none;border-radius:11px}
    .cx .cx-id{min-width:0}
    .cx .cx-head.cx-nomark{grid-template-columns:minmax(0,1fr) auto}
    .ic-embedded .ic-nav{display:none}
    .cx .cx-title .ic-badge{margin:0}
    .cx .cx-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;min-width:0}
    .cx.cx .cx-title h2{margin:0;font-size:19px;font-weight:650;letter-spacing:-.2px;line-height:1.3;overflow-wrap:anywhere}
    .cx.cx button.cx-info{display:inline-grid;place-items:center;width:22px;height:22px;padding:0;border:0;border-radius:50%;background:none;color:#98a2b3;cursor:help;font-size:14px}
    .cx.cx button.cx-info:hover,.cx.cx button.cx-info:focus-visible{color:#475467;background:#f2f4f7}
    .cx .cx-meta{margin:4px 0 0;font-size:13px;line-height:1.45;color:#667085;overflow-wrap:anywhere}
    .cx .cx-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
    .cx .cx-actions:empty{display:none}
    .cx .cx-setup,.cx[data-setup] .cx-note{width:100%;max-width:440px;margin-inline:auto}
    .cx[data-setup]>.cx-head{display:none}
    .cx .cx-setup{padding:8px 0 16px}
    .cx .cx-setup-top{display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center}
    .cx.cx .cx-setup-top>.ic-mark{flex:none;width:60px;height:60px;min-height:60px;border-radius:15px;margin:0}
    .cx.cx .cx-setup-top>.ic-mark img{width:34px;height:34px}.cx.cx .cx-setup-top>.ic-mark img.ic-tile{width:100%;height:100%}
    .cx.cx .cx-setup-top h2{margin:0;font-size:22px;font-weight:650;letter-spacing:-.3px;line-height:1.25}
    .cx .cx-setup-go{display:grid;gap:8px;margin:20px 0 22px}
    .cx.cx .cx-setup-go .ls-btn{width:100%;height:44px;margin:0;font-size:14.5px}
    .cx.cx .cx-setup-go p{margin:6px 0 0;font-size:13px;text-align:center;color:#667085}
    .cx .cx-password{display:grid;gap:12px}
    .cx .cx-password label{display:grid;gap:5px;font-size:13px;font-weight:600;color:#344054}
    .cx .cx-password input{height:42px;padding:0 12px;border:1px solid #d0d5dd;border-radius:8px;font:inherit;font-size:14.5px;font-weight:400}
    .cx .cx-password input:focus{outline:2px solid #2563eb;outline-offset:-1px;border-color:#2563eb}
    .cx .cx-password-go{display:grid;gap:8px;margin-top:4px}
    .cx.cx .cx-password-go .ls-btn{width:100%;height:42px;margin:0;display:inline-flex;align-items:center;justify-content:center;gap:7px}
    .cx .cx-password-card{padding:18px;max-width:420px}
    .cx .cx-setup dl{margin:0;border-top:1px solid #eaecf0}
    .cx .cx-setup dl>div{display:grid;grid-template-columns:112px minmax(0,1fr);gap:12px;padding:13px 0;border-bottom:1px solid #eaecf0}
    .cx .cx-setup dt{margin:0;font-size:13px;font-weight:600;line-height:1.5;color:#344054}
    .cx .cx-setup dd{margin:0;font-size:13.5px;line-height:1.5;color:#475467}
    .cx .cx-progress{height:6px;border-radius:3px;background:#eaecf0;overflow:hidden;margin:-6px 0 14px}
    .cx .cx-progress>span{display:block;height:100%;background:#2e90fa;transition:width .4s}
    .cx .cx-alert{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin:0 0 14px;padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.45;background:#eff8ff;color:#175cd3}
    .cx .cx-alert[data-tone=attention]{background:#f9fafb;color:#475467;border:1px solid #eaecf0}.cx .cx-alert[data-tone=error]{background:#fef3f2;color:#b42318}
    .cx .cx-alert>span{flex:1 1 240px}
    .cx .cx-body>section,.cx .cx-sec{border-top:1px solid var(--ls-line,#eaecf0);padding:16px 0}
    .cx .cx-sec-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 10px}
    .cx.cx .cx-sec-head h3{display:flex;align-items:center;gap:4px;margin:0;font-size:12px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:#667085}
    .cx .cx-note:empty{display:none}.cx .cx-note{margin:8px 0 0;font-size:13px;color:#475467}.cx .cx-note.ls-error{color:#b42318}
    .cx .ls-badge[data-tone=syncing]{background:#eff8ff;color:#175cd3;gap:6px}.cx .ls-badge[data-tone=syncing] .ls-spin{width:10px;height:10px;border-width:1.5px}

    .cx.cx .gcal-what{display:grid;gap:10px}
    .cx .gcal-row{display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:10px}
    .cx .gcal-label{font-size:13px;font-weight:600;color:#344054}
    .cx .gcal-field{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}
    .cx.cx .gcal-field select{width:auto;max-width:100%;height:36px;padding:0 32px 0 12px;margin:0}
    .cx .gcal-hint{margin:-4px 0 0 90px;font-size:12.5px;color:#667085}
    .cx.cx .gcal-what>.ls-meta{margin:0}
    @container (max-width:420px){.cx .gcal-row{grid-template-columns:minmax(0,1fr);gap:6px}.cx .gcal-hint{margin-left:0}}
    .cx .gcal-back{position:relative;flex:1;min-width:0}
    .cx.cx input.gcal-back-input{width:100%;height:36px;margin:0;padding:0 34px 0 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;font-size:14px;color:#101828}
    .cx.cx input.gcal-back-input:focus{border-color:#84caff;outline:none;box-shadow:0 0 0 3px #d1e9ff}
    .cx.cx button.gcal-back-toggle{position:absolute;top:0;right:0;display:grid;place-items:center;width:34px;height:36px;margin:0;padding:0;border:0;background:none;color:#667085;cursor:pointer;font-size:12px}
    .cx .gcal-back-list{position:absolute;z-index:30;top:calc(100% + 4px);left:0;right:0;min-width:180px;padding:6px;border:1px solid #eaecf0;border-radius:10px;background:#fff;box-shadow:0 12px 24px -4px rgba(16,24,40,.14)}
    .cx.cx .gcal-back-list button{display:flex;align-items:center;justify-content:space-between;width:100%;margin:0;padding:8px 10px;border:0;border-radius:6px;background:none;font-size:13.5px;color:#344054;text-align:left;cursor:pointer}
    .cx.cx .gcal-back-list button:hover,.cx.cx .gcal-back-list button.is-active{background:#f2f4f7}
    .cx.cx .gcal-back-list button[aria-selected=true]{font-weight:650;color:#101828}
    .cx .gcal-back-list hr{margin:4px 2px;border:0;border-top:1px solid #eaecf0}
    .cx .gcal-back-list p{margin:0;padding:6px 10px 4px;font-size:12px;color:#98a2b3}
    .cx.cx .ls-btn.gcal-resync{height:36px}
    .cx .gcal-board{position:relative;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;margin:0 0 12px}
    .cx .gcal-col{display:flex;flex-direction:column;min-width:0;min-height:120px;border:1px solid #eaecf0;border-radius:12px;background:#f9fafb;transition:border-color .15s,background .15s}
    .cx .gcal-col.is-over{border-color:#2e90fa;background:#eff8ff}
    .cx .gcal-off{background:transparent;border-style:dashed;border-color:#d0d5dd}
    .cx .gcal-col-head{display:flex;align-items:center;gap:4px;padding:8px 6px 2px 12px;min-height:40px}
    .cx.cx input.gcal-col-name{flex:1;min-width:0;width:auto;height:30px;margin:0 0 0 2px;padding:0 6px;border:1px solid transparent;border-radius:6px;background:transparent;font-size:13.5px;font-weight:650;color:#101828}
    .cx.cx input.gcal-col-name:hover{border-color:#d0d5dd;background:#fff}.cx.cx input.gcal-col-name:focus{border-color:#84caff;background:#fff;outline:none}
    .cx .gcal-col-title{flex:1;padding:0 6px;font-size:13.5px;font-weight:650;color:#475467}
    .cx.cx .gcal-icon{display:inline-grid;place-items:center;flex:none;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:6px;background:none;color:#98a2b3;cursor:pointer;text-decoration:none;font-size:12px}
    .cx.cx .gcal-icon:hover{background:#eaecf0;color:#344054}
    .cx .gcal-drop{display:flex;flex-direction:column;gap:6px;flex:1;padding:6px 10px 12px}
    .cx.cx button.gcal-chip{display:flex;align-items:center;gap:8px;width:100%;margin:0;padding:8px 10px;border:1px solid #eaecf0;border-radius:8px;background:#fff;font-size:13px;font-weight:500;color:#344054;text-align:left;cursor:grab;box-shadow:0 1px 2px rgba(16,24,40,.05)}
    .cx.cx button.gcal-chip:hover{border-color:#d0d5dd;background:#fff}.cx.cx button.gcal-chip.is-dragging{opacity:.4}
    .cx .gcal-dot{width:10px;height:10px;border-radius:3px;flex:none}
    .cx .gcal-empty{margin:0;padding:10px 2px;font-size:12.5px;color:#98a2b3}
    .cx .gcal-menu{position:absolute;z-index:30;min-width:210px;padding:6px;border:1px solid #eaecf0;border-radius:10px;background:#fff;box-shadow:0 12px 24px -4px rgba(16,24,40,.14)}
    .cx .gcal-menu p{margin:2px 8px 6px;font-size:11.5px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:#98a2b3}
    .cx.cx .gcal-menu button{display:flex;align-items:center;gap:8px;width:100%;margin:0;padding:8px;border:0;border-radius:6px;background:none;font-size:13px;color:#344054;text-align:left;cursor:pointer}
    .cx.cx .gcal-menu button:hover,.cx.cx .gcal-menu button:focus-visible{background:#f2f4f7}.cx.cx .gcal-menu button[aria-current]{font-weight:650}
    .cx{width:100%;max-width:760px;margin-inline:auto}.cx[data-size=wide]{max-width:1080px}.cx[data-size=full]{max-width:none}
    .cx .cx-head{align-items:center;padding-bottom:20px}
    .cx .cx-body>section.cx-card,.cx .cx-card{margin:0 0 22px;padding:0;border:0}
    .cx .cx-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;margin:0 0 8px}
    .cx.cx .cx-card-head h3{display:flex;align-items:center;gap:4px;margin:0;font-size:13.5px;font-weight:650;letter-spacing:0;text-transform:none;color:#344054}
    .cx.cx .cx-card-head .ls-btn{height:30px;padding:0 10px;font-size:12.5px}.cx .cx-card-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}
    .cx .cx-items{border:1px solid var(--ls-line,#eaecf0);border-radius:12px;background:var(--fm-surface,#fff)}
    .cx .cx-item{display:flex;align-items:center;gap:8px 14px;min-height:64px;padding:12px 16px}
    .cx .cx-item+.cx-item{border-top:1px solid var(--ls-line,#eaecf0)}
    .cx.cx .cx-item>.ic-mark{flex:none;width:36px;height:36px;min-height:36px;border-radius:9px;margin:0}
    .cx .cx-item-text{flex:1 1 0;min-width:0}
    .cx .cx-item-text strong{display:flex;align-items:center;gap:4px;font-size:14px;font-weight:600;line-height:1.35;color:var(--ls-text,#101828);overflow-wrap:anywhere}
    .cx.cx .cx-item-text p{margin:2px 0 0;font-size:13px;line-height:1.45;color:#667085;overflow-wrap:anywhere}
    .cx .cx-item-side{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;max-width:60%}
    .cx .cx-item[data-wide] .cx-item-side{width:min(300px,50%)}
    .cx.cx .cx-item-side select,.cx.cx .cx-item-side input:not([type=checkbox]){width:100%;min-width:0;height:36px;margin:0;padding:0 12px;border:1px solid #d0d5dd;border-radius:8px;background-color:#fff;font:inherit;font-size:13.5px;color:#101828}.cx.cx .cx-item-side select{padding-right:30px}
    .cx .cx-item-side .ls-copy{width:100%;min-width:0}.cx .cx-item-side .ls-copy code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cx a.ls-btn{text-decoration:none}
    .cx .cx-avatar{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:9px;background:color-mix(in srgb,var(--primary,#d93025) 12%,#fff);color:var(--primary,#d93025);font-size:15px;font-weight:650}
    .cx.cx input.cx-switch{appearance:none;-webkit-appearance:none;position:relative;flex:none;width:40px;height:24px;min-width:0;margin:0;padding:0;border:0;border-radius:12px;background:#d0d5dd;cursor:pointer;transition:background .15s}
    .cx.cx input.cx-switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.25);transition:transform .15s}
    .cx.cx input.cx-switch:checked{background:var(--primary,#d93025)}.cx.cx input.cx-switch:checked::after{transform:translateX(16px)}
    .cx.cx input.cx-switch:disabled{opacity:.5;cursor:default}.cx.cx input.cx-switch:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .cx .cx-setup-error,.cx .cx-setup-empty{margin:18px 0 0;font-size:13.5px;line-height:1.5;text-align:center;color:#475467}
    .cx.cx .cx-setup-error{padding:10px 12px;border-radius:10px;background:#fef3f2;color:#b42318}
    .cx .cx-choose{margin:20px 0 0}.cx .cx-setup-more{display:flex;flex-wrap:wrap;gap:8px}.cx.cx .cx-setup-more .ls-btn{flex:1 1 140px;min-width:max-content;width:auto;height:40px;font-size:13.5px}
    .cx .cx-who{margin:20px 0 0;border:1px solid var(--ls-line,#eaecf0);border-radius:12px;background:var(--fm-surface,#fff)}.cx .cx-who p i{margin-right:5px;color:#039855}.cx .cx-who+.cx-choose{margin-top:12px}
    .cx.cx input.cx-choose-find{width:100%;height:40px;margin:0 0 10px;padding:0 12px;border:1px solid #d0d5dd;border-radius:9px;font-size:14px}
    .cx .cx-options{display:grid;max-height:420px;overflow:auto;border:1px solid var(--ls-line,#eaecf0);border-radius:12px;background:var(--fm-surface,#fff)}
    .cx.cx label.cx-option{display:flex;align-items:center;gap:12px;margin:0;padding:11px 14px;cursor:pointer}
    .cx.cx label.cx-option+label.cx-option{border-top:1px solid var(--ls-line,#eaecf0)}
    .cx.cx label.cx-option:hover{background:#f9fafb}.cx.cx label.cx-option:has(input:checked){background:color-mix(in srgb,var(--primary,#d93025) 6%,#fff)}
    .cx .cx-option-text{display:flex;flex-direction:column;flex:1;min-width:0}.cx .cx-option-text strong{font-size:14px;font-weight:600;line-height:1.35;color:#101828;overflow-wrap:anywhere}.cx .cx-option-text span{font-size:13px;font-weight:400;color:#667085}
    .cx.cx label.cx-option input{flex:none;width:18px;height:18px;margin:0;accent-color:var(--primary,#d93025)}
    .cx .ls-badge[data-tone=sample]{background:#eff8ff;color:#175cd3}
    .cx .cx-save{display:flex;justify-content:flex-end;gap:8px;margin:0 0 22px}.cx .cx-checks{display:grid;gap:6px;width:100%}
    .ic-mark.ic-duo.ic-duo{position:relative;display:block}.ic-mark.ic-duo.ic-duo.ic-duo img{position:absolute;width:56%;height:56%}.ic-mark.ic-duo img:first-child{left:10%;top:10%}.ic-mark.ic-duo img:last-child{right:10%;bottom:10%;border-radius:26%;background:#f2f4f7;box-shadow:0 0 0 2px #f2f4f7}
    @container (max-width:520px){.cx .cx-item{padding:12px}.cx .cx-item[data-wide]{flex-wrap:wrap}.cx .cx-item[data-wide] .cx-item-text{flex-basis:100%}.cx .cx-item[data-wide] .cx-item-side{width:100%;max-width:none;justify-content:flex-start}}
    @container (max-width:380px){.cx .cx-setup dl>div{grid-template-columns:minmax(0,1fr);gap:2px}}
    @container (max-width:600px){
      .cx .gcal-board{grid-template-columns:1fr}
      .cx .cx-head{grid-template-columns:40px minmax(0,1fr)}
      .cx .cx-head>.ic-mark,.cx .cx-head>.ls-mark,.cx .cx-head>.cx-logo{width:40px;height:40px}
      .cx .cx-actions{grid-column:1/-1;justify-content:flex-start;margin-top:8px}
      .cx.cx .cx-title h2{font-size:17px}
    }`;
    document.head.append(style);
  }
  // Not connected yet: one screen for every connection. The service, its Connect button, then the facts someone needs
  // before they click it, always in that order, so the button is in the same place on all of them. A sign-in that was
  // started and abandoned is still "not connected" and shows this screen again. Keep each fact to a sentence.
  const SETUP_FACTS=[["does","What it does"],["need","You'll need"],["know","Good to know"]];
  const SETUP={
    outlook_calendar:{name:"Outlook",does:"Puts your FirstMate events in Outlook. A change in either place updates the other.",need:"Your Microsoft account, personal or work. Each person connects their own.",know:"FirstMate makes its own calendars and never sees your other ones."},
    apple_calendar:{name:"Apple Calendar",does:"Puts your FirstMate events in Apple Calendar on your iPhone, iPad and Mac. A change in either place updates the other.",need:"Your Apple ID and an app-specific password made for FirstMate. Each person connects their own.",know:"FirstMate makes its own calendars in iCloud and never sees your other ones."},
    google_calendar:{name:"Google Calendar",does:"Puts your FirstMate events in Google Calendar. A change in either place updates the other.",need:"Your Google account. Each person connects their own.",know:"FirstMate makes its own calendars and never sees your other ones."},
    google_ads:{name:"Google Ads",does:"Brings in Local Services calls, messages and bookings as leads, with call recordings.",need:"The Google account that runs your ads, or your agency's manager account.",know:"Lead forms work without signing in."},
    quickbooks:{name:"QuickBooks Online",does:"Sends customers, invoices, payments and job costs to QuickBooks, and brings invoice balances back.",need:"An admin sign-in for your QuickBooks company.",know:"Nothing is sent until you check the settings and turn it on."},
    meta:{name:"Facebook & Instagram",does:"Publishes the posts you share or schedule to your company Page and Instagram, and brings in leads from your Facebook and Instagram lead forms.",need:"A Facebook account that manages your company Page. For Instagram, a professional account linked to that Page.",know:"One sign-in covers all of it. Threads signs in separately, from the same screen."},
    google:{name:"Google Business Profile",does:"Publishes the posts you share or schedule in FirstMate to your profile on Google Search and Maps.",need:"A Google account that manages the profile.",know:"Each post carries one photo. Google can take a few minutes to show it."},
    youtube:{name:"YouTube",does:"Uploads the videos you share or schedule in FirstMate to your channel.",need:"The Google account your channel belongs to.",know:"Videos are unlisted unless you choose otherwise."},
    linkedin:{name:"LinkedIn",does:"Publishes the posts you share or schedule in FirstMate to your company Page.",need:"A LinkedIn account that administers the Page.",know:"You choose the Page after signing in."},
    x:{name:"X",does:"Publishes the posts you share or schedule in FirstMate to your X account.",need:"The sign-in for the X account you post from.",know:"A post can have up to four photos or one video."},
    tiktok:{name:"TikTok",does:"Publishes the videos you share or schedule in FirstMate to your TikTok account.",need:"The sign-in for the TikTok account you post from.",know:"Photo posts are still shared from the TikTok app."},
  };
  // ── The connected screen: the same parts on every connection ──────────────────────────────────────────────────────
  // A connection moves through three screens, all drawn by connectionPanel: setup (not connected), choose (which Page,
  // location, channel or account to use) and connected (the header, then cards of rows). Its state is one of these, in
  // its row in the list and in its header alike.
  const STATES={off:["off","Not connected"],setup:["attention","Finish setup"],signin:["attention","Sign in again"],problem:["attention","Needs attention"],paused:["off","Paused"],on:["connected","Connected"],sample:["sample","Sample"]};
  const SAVED="Saved.";
  const cxTip=text=>`<button type="button" class="cx-info" data-fm-tooltip="${esc(text)}" aria-label="${esc(text)}"><i class="fas fa-circle-info" aria-hidden="true"></i></button>`;
  const cxAvatar=name=>`<span class="cx-avatar" aria-hidden="true">${esc((String(name||"").replace(/^[^\p{L}\p{N}]+/u,"")[0]||"?").toUpperCase())}</span>`;
  const cxOn=(label="On")=>`<span class="ls-badge" data-tone="connected">${esc(label)}</span>`;
  const cxSwitch=(attr,on,label,disabled=false)=>`<input type="checkbox" role="switch" class="cx-switch" ${attr} aria-label="${esc(label)}"${on?" checked":""}${disabled?" disabled":""}>`;
  /** One row: what it is on the left, its value or control on the right. `text` and `side` are HTML; `wide` gives the
   *  control its own line on a narrow screen. */
  /** The other things to do on a setup or choose screen: real buttons, side by side under the main one. */
  const cxMore=more=>more.length?`<div class="cx-setup-more">${more.map(([attr,label])=>`<button type="button" class="ls-btn" ${attr}>${esc(label)}</button>`).join("")}</div>`:"";
  const cxVia=name=>name?` · signed in as ${esc(name)}`:"";
  const cxItem=({mark="",title,text="",tip="",side="",wide=false,attrs=""})=>`<div class="cx-item"${wide?" data-wide":""} ${attrs}>${mark}<div class="cx-item-text"><strong>${esc(title)}${tip?cxTip(tip):""}</strong>${text?`<p>${text}</p>`:""}</div>${side?`<div class="cx-item-side">${side}</div>`:""}</div>`;
  const cxCard=(title,items,{tip="",action=""}={})=>{const rows=items.filter(Boolean);return rows.length?`<section class="cx-card"><div class="cx-card-head"><h3>${esc(title)}${tip?cxTip(tip):""}</h3>${action}</div><div class="cx-items">${rows.join("")}</div></section>`:"";};
  const cxWhen=v=>{if(!v)return"not yet";const s=Math.round((Date.now()-Date.parse(v))/1000);return s<60?"just now":s<3600?`${Math.round(s/60)} min ago`:s<86400?`${Math.round(s/3600)} h ago`:new Date(v).toLocaleDateString([],{month:"short",day:"numeric",year:"numeric"});};
  /** The last thing posted, on every network that posts. */
  const cxLastPost=a=>cxItem({title:"Last post",text:a.lastPostAt?esc(cxWhen(a.lastPostAt)):"Nothing posted yet",side:a.lastPostUrl?`<a class="ls-btn" href="${esc(a.lastPostUrl)}" target="_blank" rel="noopener">Open</a>`:""});
  const cxConfirm=(message,title,okLabel="Disconnect")=>window.PlatformUI?.confirm?window.PlatformUI.confirm(message,{title,okLabel}):Promise.resolve(window.confirm(message));
  function connectionPanel(host,{mark="",title,about=""}){
    styles();cxStyles();
    host.classList.add("ls");
    host.innerHTML=`<section class="cx" data-connection-panel><header class="cx-head">${mark}<div class="cx-id"><div class="cx-title"><h2>${esc(title)}</h2>${about?`<button type="button" class="cx-info" data-fm-tooltip="${esc(about)}" aria-label="${esc(about)}"><i class="fas fa-circle-info" aria-hidden="true"></i></button>`:""}<span data-cx-status></span></div><p class="cx-meta" data-cx-meta></p></div><div class="cx-actions" data-cx-actions></div></header><div class="cx-progress" data-cx-progress hidden><span></span></div><div class="cx-alert" data-cx-alert hidden></div><div class="cx-body" data-cx-body></div><div class="cx-setup" data-cx-setup hidden></div><p class="cx-note" data-cx-note role="status" aria-live="polite"></p></section>`;
    const q=s=>host.querySelector(s);
    const panel={
      root:q("[data-connection-panel]"),body:q("[data-cx-body]"),
      /** status: [tone, label, busy]; meta: HTML; actions: HTML; progress: {done,total} or null; alert: {tone,html} or null. */
      set({status,meta,actions,progress,alert}={}){
        panel.root.removeAttribute("data-setup");q("[data-cx-setup]").hidden=true;q("[data-cx-setup]").innerHTML="";
        if(status!==undefined)q("[data-cx-status]").innerHTML=status?`<span class="ls-badge" data-tone="${esc(status[0])}">${status[2]?'<span class="ls-spin" aria-hidden="true"></span>':""}${esc(status[1])}</span>`:"";
        if(meta!==undefined){q("[data-cx-meta]").innerHTML=meta||"";q("[data-cx-meta]").hidden=!meta;}
        if(actions!==undefined)q("[data-cx-actions]").innerHTML=actions||"";
        if(progress!==undefined){const bar=q("[data-cx-progress]");bar.hidden=!(progress&&progress.total);if(!bar.hidden){bar.setAttribute("role","progressbar");bar.setAttribute("aria-valuemax",progress.total);bar.setAttribute("aria-valuenow",progress.done);bar.firstElementChild.style.width=`${Math.min(100,Math.round(100*progress.done/Math.max(1,progress.total)))}%`;}}
        if(alert!==undefined){const box=q("[data-cx-alert]");box.hidden=!alert;box.dataset.tone=alert?.tone||"";box.innerHTML=alert?.html||"";}
      },
      /** Not connected: the one setup screen. `key` is its entry in SETUP; `connect` the button's data attribute; `ready`
       *  whether this server can sign in; `know` replaces that fact; `more` is [attribute, label] for quieter choices. */
      setup(key,{connect,ready=true,know="",more=[],error=""}){
        const s=SETUP[key],facts={...s,...(know?{know}:{})};
        panel.set({status:null,meta:"",actions:"",progress:null,alert:null});
        panel.body.innerHTML="";panel.root.dataset.setup=key;
        const box=q("[data-cx-setup]");box.hidden=false;
        box.innerHTML=`<div class="cx-setup-top">${mark}<h2>${esc(s.name)}</h2></div>${error?`<p class="cx-setup-error">${esc(error)}</p>`:""}
          <div class="cx-setup-go"><button type="button" class="ls-btn primary" ${ready?connect:"disabled"}>Connect ${esc(s.name)}</button>${ready?"":`<p>Signing in isn't available on this server yet.</p>`}${cxMore(more)}</div>
          <dl>${SETUP_FACTS.filter(([k])=>facts[k]).map(([k,label])=>`<div><dt>${label}</dt><dd>${esc(facts[k])}</dd></div>`).join("")}</dl>`;
      },
      /** Connected, but nothing chosen yet (or choosing again): which Page, location, channel or account to use.
       *  options: [{id,name,detail}]; `multi` allows several; `onChoose(ids,button)` saves; `more` as in setup. `who` is the
       *  sign-in being chosen from: {service,name,change}, `change` the attribute of its Switch button. With no options,
       *  `none` is the title, `empty` why, and the first of `more` the main button. */
      choose({title,who,options,selected=[],multi=false,button,none=title,empty="",more=[],error="",onChoose}){
        panel.set({status:null,meta:"",actions:"",progress:null,alert:null});
        panel.body.innerHTML="";panel.root.dataset.setup="choose";
        const on=new Set(selected),box=q("[data-cx-setup]");box.hidden=false;
        const any=options.length>0,signedIn=`<div class="cx-who">${cxItem({mark:cxAvatar(who.name||who.service),title:who.name||`${who.service} account`,text:`<i class="fas fa-circle-check" aria-hidden="true"></i>Signed in to ${esc(who.service)}`,side:any&&who.change?`<button type="button" class="ls-btn" ${who.change}>Switch</button>`:""})}</div>`;
        box.innerHTML=`<div class="cx-setup-top">${mark}<h2>${esc(any?title:none)}</h2></div>${error?`<p class="cx-setup-error">${esc(error)}</p>`:""}${!any&&empty&&!error?`<p class="cx-setup-empty">${esc(empty)}</p>`:""}${signedIn}
          ${any?`<form class="cx-choose" data-cx-choose>${options.length>8?`<input type="search" class="cx-choose-find" placeholder="Search" aria-label="Search" data-cx-find>`:""}<div class="cx-options" role="${multi?"group":"radiogroup"}" aria-label="${esc(title)}">${options.map(o=>`<label class="cx-option">${cxAvatar(o.name)}<span class="cx-option-text"><strong>${esc(o.name)}</strong>${o.detail?`<span>${esc(o.detail)}</span>`:""}</span><input type="${multi?"checkbox":"radio"}" name="choice" value="${esc(o.id)}"${on.has(o.id)?" checked":""}></label>`).join("")}</div>
            <div class="cx-setup-go"><button type="submit" class="ls-btn primary">${esc(button)}</button>${cxMore(more)}</div></form>`
            :`<div class="cx-setup-go"><button type="button" class="ls-btn primary" ${more[0][0]}>${esc(more[0][1])}</button>${cxMore(more.slice(1))}</div>`}`;
        const form=box.querySelector("[data-cx-choose]");if(!form)return;
        const submit=form.querySelector("[type=submit]"),ids=()=>[...form.querySelectorAll("[name=choice]:checked")].map(i=>i.value);
        const paint=()=>{submit.disabled=!ids().length;};paint();form.onchange=paint;
        form.querySelector("[data-cx-find]")?.addEventListener("input",e=>{const t=e.target.value.trim().toLowerCase();form.querySelectorAll(".cx-option").forEach(o=>{o.hidden=!!t&&!o.textContent.toLowerCase().includes(t);});});
        form.onsubmit=e=>{e.preventDefault();if(ids().length)onChoose(ids(),submit);};
      },
      note(message,error=false){const n=q("[data-cx-note]");if(!n)return;n.textContent=message||"";n.classList.toggle("ls-error",!!error);},
    };
    return panel;
  }
  // Google Calendar (integrations/google-calendar.ts; docs/architecture/google-calendar-sync.md). One panel: the header
  // says whether it is up to date and holds the buttons; below it, what goes to Google and the calendars it goes into,
  // as a board of columns. Each column is a calendar in Google; each chip a kind of event (an event type, a layer of
  // planned actions, Other events). Drag a chip to another column, or tap it and choose, to move it.
  // The calendar services: one panel for all three (integrations/calendar-sync.ts). `path` is the service's routes.
  const CALENDAR_SERVICES={
    google_calendar:{path:"google-calendar",mode:"google",brand:"Google",title:"Google Calendar",mark:"calendar"},
    outlook_calendar:{path:"outlook-calendar",mode:"outlook",brand:"Outlook",title:"Outlook",mark:"outlook_calendar"},
    apple_calendar:{path:"apple-calendar",mode:"apple",brand:"Apple",title:"Apple Calendar",mark:"apple_calendar",sign:"password",passwordUrl:"https://account.apple.com/account/manage/section/security"},
  };
  for(const c of Object.values(CALENDAR_SERVICES))c.about=`Your FirstMate schedule in your ${c.title}, both ways. Events go into calendars FirstMate makes in your ${c.brand} account, from as far back as you choose (30 days to start) to a year ahead, each with its project, customer and people. A change to the title, time or notes in ${c.brand} comes back here with the same checks as a change made in FirstMate, and an event you add to one of those calendars comes onto your schedule. FirstMate never sees your other calendars.`;
  const CALENDAR_COLORS=["#2563eb","#16a34a","#db2777","#f97316","#7c3aed","#0891b2","#ca8a04","#64748b"];
  function mountCalendarSync(host,{orgId,service="google_calendar"}){
    const P=CALENDAR_SERVICES[service]||CALENDAR_SERVICES.google_calendar,B=P.brand;
    const call=(method,path,body)=>calendarCall(orgId,method,path,body,P.path);
    let state=null,disposed=false,signingIn=false,samples=[],sampleCalendars=[],editing=null,timer=0,draft=null,menu=null,dragging=false,saving=false,pastDraft=null,resync=false,backOpen=false,accountFacts="";
    const panel=connectionPanel(host,{mark:serviceMark(P.mark),title:P.title,about:P.about});
    panel.root.dataset.size="wide";
    const status=(m,e)=>panel.note(m,e);
    const body=panel.body;
    const ago=v=>{if(!v)return"not yet";const s=Math.round((Date.now()-Date.parse(v))/1000);return s<60?"just now":s<3600?`${Math.round(s/60)} min ago`:s<86400?`${Math.round(s/3600)} h ago`:new Date(v).toLocaleString();};
    const pill=(tone,label)=>`<span class="ls-badge" data-tone="${esc(tone)}">${esc(label)}</span>`;
    const local=v=>{if(!v)return"";const d=new Date(v);if(isNaN(d))return"";const p=n=>String(n).padStart(2,"0");return`${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;};
    const when=e=>{const s=e.start||{},en=e.end||{};if(s.date)return`${s.date}${en.date&&en.date!==s.date?` – ${en.date} (all day)`:" (all day)"}`;const a=new Date(s.dateTime),b=new Date(en.dateTime);return`${a.toLocaleString([], {weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})} – ${b.toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})}`;};
    const userNotes=d=>{const t=String(d||""),i=t.indexOf("──────── FirstMate ────────");return(i>=0?t.slice(0,i):t).trim();};
    const act=async(button,label,work)=>{const done=busyButton(button,label);status("");try{await work();}catch(error){status(error.message,true);}finally{done();}};
    const openSignIn=url=>{const w=window.open(url,`fm-${P.path}`,"width=520,height=680");if(!w)location.assign(url);};
    // How far back: a field you can type in ("45 days", "3 months", "forever") or pick from, saved as days or "all".
    const BACK_OPTIONS=[7,30,90,182,365,730,"all"];
    const monthsOf=v=>{for(let n=1;n<12;n++)if(Math.round(n*30.4)===v)return n;return 0;};
    const backLabel=v=>v==="all"?"Forever":v===0?"Today only":v%365===0?`${v/365} ${v===365?"year":"years"}`:v!==30&&v!==90&&monthsOf(v)?`${monthsOf(v)} ${monthsOf(v)===1?"month":"months"}`:v%7===0&&v>7&&v<60?`${v/7} weeks`:`${v} ${v===1?"day":"days"}`;
    const parseBack=t=>{
      t=String(t||"").trim().toLowerCase();if(!t)return null;
      if(/^(forever|all|all time|everything|always|∞)$/.test(t))return"all";
      if(/^today( only)?$/.test(t))return 0;
      const m=t.match(/^(\d+(?:\.\d+)?)\s*(d|days?|w|wks?|weeks?|m|mos?|months?|y|yrs?|years?)?$/);if(!m)return null;
      const n=Number(m[1]),u=(m[2]||"d")[0],days=Math.round(n*(u==="w"?7:u==="m"?30.4:u==="y"?365:1));
      return days>36500?"all":days;
    };
    const pastDays=()=>pastDraft??state?.account?.pastDays??30;
    const backPicker=v=>`<div class="gcal-back" data-gcal-back><input class="gcal-back-input" data-gcal-back-input role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="gcal-back-list" aria-label="Go back" value="${esc(backLabel(v))}" autocomplete="off" spellcheck="false"><button type="button" class="gcal-back-toggle" data-gcal-back-toggle tabindex="-1" aria-label="Show choices"><i class="fas fa-chevron-down" aria-hidden="true"></i></button></div>`;
    const info=text=>`<button type="button" class="cx-info" data-fm-tooltip="${esc(text)}" aria-label="${esc(text)}"><i class="fas fa-circle-info" aria-hidden="true"></i></button>`;
    const layout=()=>draft||state?.layout||{calendars:[],assign:{}};
    const groups=()=>state?.groups||[];

    async function saveLayout(next){
      draft=next;renderBoard();
      if(!state?.account)return; // Not connected yet: the layout goes with the connection.
      saving=true;
      try{await call("PATCH","",{layout:next});}
      catch(error){status(error.message,true);}
      finally{saving=false;draft=null;}
      await load();
    }
    const moveKind=(kind,calendar)=>{const l=layout();if((l.assign[kind]||"")===calendar)return;saveLayout({calendars:l.calendars,assign:{...l.assign,[kind]:calendar}});};

    function boardHtml(){
      const l=layout(),a=state?.account,google=new Map((a?.google||[]).map(c=>[c.calendar,c]));
      const chip=g=>`<button type="button" class="gcal-chip" draggable="true" data-gcal-kind="${esc(g.id)}" aria-haspopup="menu" title="${esc(g.kind==="layer"?"Planned actions":g.kind==="other"?"Events of no known type":"Event type")}"><span class="gcal-dot" style="background:${esc(g.color||"#64748b")}"></span>${esc(g.title)}</button>`;
      const kindsIn=id=>groups().filter(g=>(l.assign[g.id]||"")===id);
      const column=c=>{const url=google.get(c.id)?.url;const items=kindsIn(c.id);
        return `<div class="gcal-col" data-gcal-col="${esc(c.id)}"><div class="gcal-col-head"><span class="gcal-dot" style="background:${esc(c.color)}"></span><input class="gcal-col-name" data-gcal-rename="${esc(c.id)}" value="${esc(c.name)}" maxlength="60" aria-label="Calendar name">${url?`<a class="gcal-icon" href="${esc(url)}" target="_blank" rel="noopener" data-fm-tooltip="Open in ${esc(P.title)}" aria-label="Open ${esc(c.name)} in ${esc(P.title)}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>`:""}<button type="button" class="gcal-icon" data-gcal-drop-cal="${esc(c.id)}" data-fm-tooltip="Remove this calendar" aria-label="Remove ${esc(c.name)}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>
          <div class="gcal-drop" data-gcal-drop="${esc(c.id)}">${items.map(chip).join("")||`<p class="gcal-empty">Drag event types here</p>`}</div></div>`;};
      const off=kindsIn("");
      return `<div class="gcal-board">${l.calendars.map(column).join("")}
        <div class="gcal-col gcal-off" data-gcal-col=""><div class="gcal-col-head"><span class="gcal-col-title">Not in ${esc(B)}</span></div><div class="gcal-drop" data-gcal-drop="">${off.map(chip).join("")||`<p class="gcal-empty">Drag here to leave out</p>`}</div></div></div>
        <button type="button" class="ls-btn" data-gcal-add-cal${l.calendars.length>=12?" disabled":""}><i class="fas fa-plus" aria-hidden="true"></i>Add a calendar</button>`;
    }
    function renderBoard(){
      const box=body.querySelector("[data-gcal-board]");if(!box)return;
      closeMenu();box.innerHTML=boardHtml();wireBoard(box);
    }
    function closeMenu(){menu?.remove();menu=null;}
    function openMenu(chipEl){
      closeMenu();
      const kind=chipEl.dataset.gcalKind,l=layout(),here=l.assign[kind]||"";
      menu=document.createElement("div");menu.className="gcal-menu";menu.setAttribute("role","menu");
      menu.innerHTML=`<p>Move to</p>${l.calendars.map(c=>`<button type="button" role="menuitem" data-to="${esc(c.id)}"${c.id===here?" aria-current=\"true\"":""}><span class="gcal-dot" style="background:${esc(c.color)}"></span>${esc(c.name)}</button>`).join("")}<button type="button" role="menuitem" data-to=""${here===""?" aria-current=\"true\"":""}><span class="gcal-dot" style="background:#d0d5dd"></span>Not in ${esc(B)}</button>`;
      const board=body.querySelector(".gcal-board");board.append(menu);
      const b=board.getBoundingClientRect(),r=chipEl.getBoundingClientRect();
      menu.style.left=`${Math.max(0,Math.min(r.left-b.left,b.width-menu.offsetWidth))}px`;menu.style.top=`${r.bottom-b.top+4}px`;
      menu.querySelectorAll("[data-to]").forEach(btn=>btn.onclick=()=>{closeMenu();moveKind(kind,btn.dataset.to);});
      menu.querySelector("[data-to]")?.focus();
    }
    function wireBoard(box){
      box.querySelectorAll("[data-gcal-kind]").forEach(chipEl=>{
        chipEl.onclick=e=>{e.stopPropagation();menu&&menu.dataset.for===chipEl.dataset.gcalKind?closeMenu():(openMenu(chipEl),menu.dataset.for=chipEl.dataset.gcalKind);};
        chipEl.ondragstart=e=>{dragging=true;closeMenu();e.dataTransfer.setData("text/x-gcal-kind",chipEl.dataset.gcalKind);e.dataTransfer.effectAllowed="move";chipEl.classList.add("is-dragging");};
        chipEl.ondragend=()=>{dragging=false;chipEl.classList.remove("is-dragging");box.querySelectorAll(".is-over").forEach(n=>n.classList.remove("is-over"));};
      });
      box.querySelectorAll("[data-gcal-col]").forEach(col=>{
        col.ondragover=e=>{if(!e.dataTransfer.types.includes("text/x-gcal-kind"))return;e.preventDefault();col.classList.add("is-over");};
        col.ondragleave=e=>{if(!col.contains(e.relatedTarget))col.classList.remove("is-over");};
        col.ondrop=e=>{e.preventDefault();col.classList.remove("is-over");const kind=e.dataTransfer.getData("text/x-gcal-kind");dragging=false;if(kind)moveKind(kind,col.dataset.gcalCol);};
      });
      box.querySelectorAll("[data-gcal-rename]").forEach(input=>{
        const commit=()=>{const name=input.value.trim(),l=layout(),c=l.calendars.find(x=>x.id===input.dataset.gcalRename);if(!c)return;if(!name){input.value=c.name;return;}if(name===c.name)return;saveLayout({calendars:l.calendars.map(x=>x.id===c.id?{...x,name}:x),assign:l.assign});};
        input.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();input.blur();}else if(e.key==="Escape"){input.value=layout().calendars.find(x=>x.id===input.dataset.gcalRename)?.name||"";input.blur();}};
        input.onblur=commit;
      });
      box.querySelectorAll("[data-gcal-drop-cal]").forEach(btn=>btn.onclick=()=>act(btn,"",async()=>{
        const l=layout(),c=l.calendars.find(x=>x.id===btn.dataset.gcalDropCal);if(!c)return;
        const inService=(state?.account?.google||[]).some(g=>g.calendar===c.id);
        if(inService){const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm(`Remove ${c.name}? Its calendar is deleted from ${B} with the events on it, and what was in it is left out of ${B} until you drag it somewhere else. Your FirstMate schedule stays as it is.`,{title:"Remove calendar",okLabel:"Remove"}):Promise.resolve(window.confirm(`Remove ${c.name}?`)));if(!ok)return;}
        await saveLayout({calendars:l.calendars.filter(x=>x.id!==c.id),assign:Object.fromEntries(Object.entries(l.assign).map(([k,v])=>[k,v===c.id?"":v]))});
      }));
      box.querySelector("[data-gcal-add-cal]")?.addEventListener("click",()=>{
        const l=layout(),used=new Set(l.calendars.map(c=>c.id));let n=1;while(used.has(`calendar_${n}`))n++;
        const color=CALENDAR_COLORS.find(c=>!l.calendars.some(x=>x.color===c))||CALENDAR_COLORS[n%CALENDAR_COLORS.length];
        draft={calendars:[...l.calendars,{id:`calendar_${n}`,name:`Calendar ${n}`,color}],assign:l.assign};renderBoard();
        const input=body.querySelector(`[data-gcal-rename="calendar_${n}"]`);input?.focus();input?.select();
        // Saved when named (blur); an empty new calendar is not made in the service until something is in it.
        if(state?.account)input?.addEventListener("blur",()=>{if(draft)saveLayout(layout());},{once:true});
      });
    }
    const sampleEditor=()=>{
      const e=editing&&editing!=="new"?samples.find(x=>x.id===editing):null,allDay=!!e?.start?.date;
      return `<form class="ls-fields" data-gcal-form style="display:grid;gap:8px;margin-top:10px;padding:12px;border:1px solid var(--ls-line);border-radius:10px">
        <strong>${e?`Change this event in “${esc(B)}”`:`Add an event in “${esc(B)}”`}</strong>
        <label>Title<input name="summary" value="${esc(e?.summary||"")}" required></label>
        ${e?"":`<label>Calendar<select name="calendarId">${sampleCalendars.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select></label>`}
        <label style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="allDay" style="min-width:0;width:16px;height:16px"${allDay?" checked":""}><span>All day</span></label>
        <label>Starts<input name="start" type="${allDay?"date":"datetime-local"}" value="${esc(allDay?e.start.date:local(e?.start?.dateTime||new Date(Date.now()+86400000).setMinutes(0,0,0)))}" required></label>
        <label>Ends<input name="end" type="${allDay?"date":"datetime-local"}" value="${esc(allDay?e.end.date:local(e?.end?.dateTime||new Date(Date.now()+90000000).setMinutes(0,0,0)))}" required></label>
        <label>Notes<textarea name="description" rows="3">${esc(userNotes(e?.description))}</textarea></label>
        ${e?`<p class="ls-meta">FirstMate's part of the description stays as it is.</p>`:""}
        <div class="ls-actions"><button class="ls-btn primary" type="submit">Save in “${esc(B)}”</button><button class="ls-btn" type="button" data-gcal-cancel>Cancel</button></div></form>`;
    };
    function header(){
      const a=state?.account,configured=!!state?.configured?.oauth;
      if(!a||a.status==="authorizing"){
        panel.setup(service,{ready:configured,connect:a?"data-gcal-reauth":"data-gcal-connect",more:!a&&state?.samplesAllowed?[["data-gcal-sample","Try a sample calendar"]]:[]});
        if(signingIn)passwordForm(false);
        return;
      }
      const c=a.counts||{},sync=a.syncing,first=!a.lastSyncAt&&a.enabled&&a.status==="active",signInLost=/sign-in expired|Reconnect/i.test(a.lastError||"");
      const tone=!a.enabled?STATES.paused:sync?["syncing",sync.total?`Syncing ${sync.done} of ${sync.total}`:"Syncing",true]:first?["syncing","Starting",true]:a.lastError?(signInLost?STATES.signin:STATES.problem):a.mode==="sample"?STATES.sample:STATES.on;
      const linked=Number(c.linked||0);
      const facts=[first?`making your calendars in ${esc(B)}`:"",a.lastSyncAt?`${linked} ${linked===1?"event":"events"} in ${esc(B)}`:"",a.lastSyncAt&&c.in?`${esc(c.in)} ${Number(c.in)===1?"change":"changes"} from ${esc(B)}`:"",a.lastSyncAt&&!sync?`synced ${esc(ago(a.lastSyncAt))}`:""].filter(Boolean).join(" · ");
      let alert=null;
      if(a.lastError)alert={tone:"error",html:`<span>${esc(a.lastError)}</span>`};
      // The facts sit in the Account row; a poll that does not redraw the body still brings them up to date.
      accountFacts=facts||"Starting";const at=host.querySelector("[data-gcal-account] .cx-item-text p");if(at)at.innerHTML=accountFacts;
      panel.set({status:tone,meta:"",progress:sync||null,alert,
        actions:`${a.mode===P.mode&&signInLost?`<button type="button" class="ls-btn primary" data-gcal-reauth>Sign in again</button>`:""}${a.enabled?`<button type="button" class="ls-btn" data-gcal-sync${sync||first?" disabled":""}>Sync now</button><button type="button" class="ls-btn" data-gcal-pause>Pause</button>`:`<button type="button" class="ls-btn primary" data-gcal-resume>Resume</button>`}<button type="button" class="ls-btn danger" data-gcal-remove>Disconnect</button>`});
    }
    function wireBack(account,patch){
      const box=host.querySelector("[data-gcal-back]");if(!box)return;
      const input=box.querySelector("input"),toggle=box.querySelector("[data-gcal-back-toggle]");
      let list=null,active=-1,typed=false;
      const current=()=>pastDays();
      const options=()=>{
        const t=input.value.trim().toLowerCase(),guess=typed?parseBack(t):null;
        const base=BACK_OPTIONS.filter(v=>!typed||!t||backLabel(v).toLowerCase().includes(t)||String(v)===t);
        return guess!==null&&!base.includes(guess)?[guess,...base]:base.length?base:BACK_OPTIONS;
      };
      const close=()=>{list?.remove();list=null;active=-1;backOpen=false;input.setAttribute("aria-expanded","false");};
      const draw=()=>{
        if(!list){list=document.createElement("div");list.className="gcal-back-list";list.id="gcal-back-list";list.setAttribute("role","listbox");box.append(list);}
        backOpen=true;input.setAttribute("aria-expanded","true");
        const opts=options(),now=current();
        list.innerHTML=opts.map((v,i)=>`${v==="all"&&i>0?"<hr>":""}<button type="button" role="option" data-v="${v}" aria-selected="${v===now}"${i===active?' class="is-active"':""}><span>${esc(backLabel(v))}</span>${v===now?'<i class="fas fa-check" aria-hidden="true"></i>':""}</button>`).join("")+`<p>Or type a number of days, weeks, months or years</p>`;
        list.querySelectorAll("[data-v]").forEach(b=>{b.onmousedown=e=>e.preventDefault();b.onclick=()=>choose(b.dataset.v==="all"?"all":Number(b.dataset.v));});
      };
      const choose=async v=>{
        close();typed=false;
        if(v===null){input.value=backLabel(current());status("Type a number of days, weeks, months or years, or Forever.",true);return;}
        input.value=backLabel(v);status("");
        const before=current();if(v===before)return;
        const wider=v==="all"?before!=="all":before!=="all"&&v>before;
        if(!account){pastDraft=v;return;}
        saving=true;
        try{await patch({pastDays:v});pastDraft=null;resync=resync||wider;}catch(error){input.value=backLabel(before);status(error.message,true);}
        finally{saving=false;}
        await load();
      };
      input.addEventListener("focus",()=>{input.select();typed=false;draw();});
      input.addEventListener("pointerdown",()=>{if(!list)draw();});
      input.addEventListener("click",()=>{if(!list)draw();});
      input.addEventListener("input",()=>{typed=true;active=-1;draw();});
      input.addEventListener("keydown",e=>{
        const opts=options();
        if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();if(!list)draw();active=(active+(e.key==="ArrowDown"?1:-1)+opts.length)%opts.length;draw();}
        else if(e.key==="Enter"){e.preventDefault();choose(active>=0?opts[active]:typed?parseBack(input.value):current());input.blur();}
        else if(e.key==="Escape"){input.value=backLabel(current());typed=false;close();input.blur();}
      });
      input.addEventListener("blur",()=>{if(!list&&!typed)return;const v=typed?parseBack(input.value):current();if(typed)choose(v);else close();});
      toggle.addEventListener("mousedown",e=>e.preventDefault());
      toggle.addEventListener("click",()=>{if(list){close();}else{input.focus();}});
    }
    // Apple: the sign-in is an Apple ID and an app-specific password, typed here and sent once; it is never shown again.
    function passwordForm(again){
      const go=host.querySelector("[data-cx-setup]:not([hidden]) .cx-setup-go");
      const box=go||(()=>{panel.set({alert:null});const el=document.createElement("div");el.className="cx-card cx-password-card";body.prepend(el);return el;})();
      const email=state?.account?.email||"";
      box.innerHTML=`<form class="cx-password" data-cal-password autocomplete="off">
        <label>${esc(B)} ID<input type="email" name="username" value="${esc(email)}" required autocomplete="username" spellcheck="false"></label>
        <label>App-specific password<input type="password" name="password" required minlength="4" autocomplete="new-password" data-fmr-mask placeholder="xxxx-xxxx-xxxx-xxxx"></label>
        <div class="cx-password-go"><button type="submit" class="ls-btn primary">${again?"Sign in again":`Connect ${esc(P.title)}`}</button><a class="ls-btn" href="${esc(P.passwordUrl)}" target="_blank" rel="noopener">Make an app-specific password<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a><button type="button" class="ls-btn" data-cal-password-cancel>Cancel</button></div></form>`;
      const form=box.querySelector("[data-cal-password]");
      form.elements[email?"password":"username"].focus();
      form.querySelector("[data-cal-password-cancel]").onclick=()=>{signingIn=false;render();};
      form.onsubmit=ev=>{ev.preventDefault();const username=form.elements.username.value.trim(),password=form.elements.password.value;
        act(form.querySelector("[type=submit]"),again?"Signing in…":"Connecting…",async()=>{
          if(again)await call("POST","/password",{username,password});else await call("POST","",{mode:P.mode,username,password,...chosen()});
          form.elements.password.value="";signingIn=false;draft=null;await load();});};
    }
    const render=()=>{
      if(disposed||!host.isConnected)return;
      closeMenu();header();
      const a=state?.account;
      const c=a?.counts||{},none=a?.lastSyncAt&&!a.syncing&&Number(c.linked||0)===0&&a.events!=="all"&&Number(c.elsewhere)>0&&state?.canSyncAll;
      // Until it is connected there is only the setup screen; what to send is chosen here afterwards.
      const linked=!!a&&a.status!=="authorizing";
      if(linked)body.innerHTML=`${none?`<div class="cx-alert" data-tone="attention" data-gcal-none><span>Nothing is going to ${esc(B)}: you aren't assigned to any of the ${esc(c.elsewhere)} events on the schedule.</span><button type="button" class="ls-btn" data-gcal-send-all>Send every event</button></div>`:""}${cxCard("Account",[cxItem({mark:cxAvatar(a.mode==="sample"?"S":a.email||a.googleEmail||B),title:a.mode==="sample"?"Sample calendar":a.email||a.googleEmail||`${B} account`,text:accountFacts,attrs:"data-gcal-account"})])}
        ${cxCard("Events",[
          cxItem({title:"Send",tip:"Events I'm on: events you're assigned to, directly or through a group you're in, and actions you planned. Every event I can see: the whole schedule you can see in FirstMate.",wide:true,
            side:`<select data-gcal-events aria-label="Send"><option value="mine"${a?.events!=="all"?" selected":""}>Events I'm on</option>${state?.canSyncAll?`<option value="all"${a?.events==="all"?" selected":""}>Every event I can see</option>`:""}</select>`}),
          cxItem({title:"Go back",tip:`How far back events go to ${B}. Everything from then to a year ahead stays in step. Events that fall out of the window stay in ${B} as they were.`,wide:true,
            side:`<button type="button" class="ls-btn gcal-resync" data-gcal-resync${resync?"":" hidden"}><i class="fas fa-rotate" aria-hidden="true"></i>Resync</button>${backPicker(pastDays())}`}),
          state?.canEdit===false?cxItem({title:`Changes in ${B}`,text:`You can't change the schedule, so changes made in ${esc(B)} are undone and events added there stay in ${esc(B)}.`}):""])}
        <section class="cx-card"><div class="cx-card-head"><h3>Calendars ${info(`Each column is a calendar in your ${B} account, named after your company, which you can show, hide and colour there. Drag an event type to the calendar it belongs in, or to Not in Google to leave it out. Click a calendar's name to rename it.`)}</h3></div><div data-gcal-board></div></section>
        ${(a?.notices||[]).length?cxCard("Recent notes",a.notices.slice().reverse().map(n=>cxItem({title:n.message,text:esc(ago(n.at))}))):""}
        ${a?.mode==="sample"?`<section class="cx-card"><div class="cx-card-head"><h3>Sample calendars ${info(`These stand in for ${P.title} on this development server. Change or add an event here, then Sync now (or wait two minutes) and check the schedule.`)}</h3><button type="button" class="ls-btn" data-gcal-add>Add an event</button></div>
            ${editing==="new"?sampleEditor():""}
            <div class="ls-items">${samples.length?samples.map(e=>`<div class="ls-item" data-gcal-sample-row="${esc(e.id)}"><div class="ls-item-main"><div class="ls-item-title"><strong>${esc(e.summary||"(no title)")}</strong>${e.extendedProperties?.private?.fm_event?pill("muted","From FirstMate"):pill("connected",`Made in ${B}`)}</div><p class="ls-meta">${esc(sampleCalendars.find(c=>c.id===e.calendarId)?.name||"")} · ${esc(when(e))}${e.location?` · ${esc(e.location)}`:""}</p>${userNotes(e.description)?`<p class="ls-meta">${esc(userNotes(e.description))}</p>`:""}${editing===e.id?sampleEditor():""}</div><div class="ls-item-actions"><button type="button" class="ls-btn" data-gcal-edit>Change</button><button type="button" class="ls-btn" data-gcal-delete>Delete</button></div></div>`).join(""):`<p class="ls-meta">Nothing yet. Events appear here after the first sync.</p>`}</div></section>`:""}`;
      if(linked)renderBoard();
      const q=s=>host.querySelector(s);
      // No expected revision: the sync saves the connection every few minutes, and these are the owner's own choices.
      const patch=b=>call("PATCH","",b);
      // What to send is not asked before connecting: the server starts with what suits the person.
      const chosen=()=>({...(pastDraft!==null?{pastDays:pastDraft}:{}),...(draft||state?.layout?{layout:layout()}:{})});
      if(P.sign==="password"){
        // Apple has no sign-in window: the person types their Apple ID and an app-specific password made for FirstMate.
        for(const attr of ["data-gcal-connect","data-gcal-reauth"])q(`[${attr}]`)?.addEventListener("click",()=>{signingIn=true;passwordForm(attr==="data-gcal-reauth"&&state?.account?.status==="active");});
      }else{
        q("[data-gcal-connect]")?.addEventListener("click",e=>act(e.currentTarget,`Opening ${B}…`,async()=>{const r=await call("POST","",{mode:P.mode,...chosen()});draft=null;await load();if(r.authorizeUrl)openSignIn(r.authorizeUrl);}));
        q("[data-gcal-reauth]")?.addEventListener("click",e=>act(e.currentTarget,`Opening ${B}…`,async()=>{openSignIn((await call("POST","/authorize",{})).url);}));
      }
      q("[data-gcal-sample]")?.addEventListener("click",e=>act(e.currentTarget,"Connecting…",async()=>{await call("POST","",{mode:"sample",...chosen()});draft=null;await load();}));
      q("[data-gcal-sync]")?.addEventListener("click",e=>act(e.currentTarget,"Syncing…",async()=>{const pending=call("POST","/sync",{});setTimeout(load,800);await pending;await load();}));
      q("[data-gcal-pause]")?.addEventListener("click",e=>act(e.currentTarget,"Pausing…",async()=>{await patch({enabled:false});await load();}));
      q("[data-gcal-resume]")?.addEventListener("click",e=>act(e.currentTarget,"Resuming…",async()=>{await patch({enabled:true});await load();}));
      if(a)q("[data-gcal-events]")?.addEventListener("change",e=>act(null,"",async()=>{await patch({events:e.target.value});await load();}));
      q("[data-gcal-send-all]")?.addEventListener("click",e=>act(e.currentTarget,"Sending…",async()=>{await patch({events:"all"});await load();}));
      wireBack(a,patch);
      q("[data-gcal-resync]")?.addEventListener("click",e=>act(e.currentTarget,"Resyncing…",async()=>{const pending=call("POST","/sync",{full:true});setTimeout(load,800);await pending;resync=false;await load();}));
      q("[data-gcal-remove]")?.addEventListener("click",e=>act(e.currentTarget,"Disconnecting…",async()=>{
        const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm(`Stop syncing with ${P.title}? Your FirstMate schedule stays as it is. The calendars stay in your ${B} account until you delete them there.`,{title:`Disconnect ${P.title}`,okLabel:"Disconnect"}):Promise.resolve(window.confirm(`Stop syncing with ${P.title}?`)));
        if(!ok)return;await call("DELETE","");editing=null;draft=null;await load();}));
      q("[data-gcal-add]")?.addEventListener("click",()=>{editing="new";render();});
      host.querySelectorAll("[data-gcal-sample-row]").forEach(row=>{const key=row.dataset.gcalSampleRow;
        row.querySelector("[data-gcal-edit]")?.addEventListener("click",()=>{editing=key;render();});
        row.querySelector("[data-gcal-delete]")?.addEventListener("click",e=>act(e.currentTarget,"Deleting…",async()=>{await call("DELETE",`/sample/events/${enc(key)}`);await load();}));});
      const form=q("[data-gcal-form]");
      if(form){
        form.querySelector("[data-gcal-cancel]").onclick=()=>{editing=null;render();};
        form.elements.allDay.onchange=()=>{const t=form.elements.allDay.checked?"date":"datetime-local";for(const n of ["start","end"]){const v=form.elements[n].value;form.elements[n].type=t;form.elements[n].value=t==="date"?v.slice(0,10):v.length===10?`${v}T09:00`:v;}};
        form.onsubmit=ev=>{ev.preventDefault();const f=form.elements,allDay=f.allDay.checked;
          const e=editing!=="new"?samples.find(x=>x.id===editing):null,footer=String(e?.description||"").indexOf("──────── FirstMate ────────");
          const description=f.description.value.trim()+(e&&footer>=0?`\n\n${String(e.description).slice(footer)}`:"");
          act(form.querySelector("[type=submit]"),"Saving…",async()=>{
            const payload={summary:f.summary.value,description,allDay,...(f.calendarId?{calendarId:f.calendarId.value}:{}),start:allDay?f.start.value:new Date(f.start.value).toISOString(),end:allDay?f.end.value:new Date(f.end.value).toISOString()};
            if(editing==="new")await call("POST","/sample/events",payload);else await call("PATCH",`/sample/events/${enc(editing)}`,payload);
            editing=null;await load();status("Saved in the sample calendar. FirstMate picks it up on the next sync (Sync now, or within two minutes).");});};
      }
    };
    async function load(){
      try{state=await call("GET","");const sample=state.account?.mode==="sample"?await call("GET","/sample/events"):{events:[],calendars:[]};samples=sample.events||[];sampleCalendars=sample.calendars||[];}
      catch(error){state=state||{};status(error.message,true);}
      // A poll never redraws under someone typing, dragging or choosing; the header still follows the sync.
      const busy=editing||dragging||menu||saving||draft||backOpen||signingIn||host.querySelector("input:focus,select:focus,textarea:focus");
      if(!busy)render();else header();
      schedule();
    }
    function schedule(){
      clearTimeout(timer);if(disposed)return;
      const a=state?.account,busy=!!a&&a.enabled&&a.status==="active"&&(!!a.syncing||!a.lastSyncAt);
      timer=setTimeout(()=>{if(!host.isConnected){disposed=true;return;}load();},busy?2000:60000);
    }
    const onMessage=e=>{if(e.origin===location.origin&&String(e.data?.type||"").startsWith(`fm-${P.path}-`))load();};
    const onDocClick=e=>{if(menu&&!menu.contains(e.target))closeMenu();};
    const onKey=e=>{if(e.key==="Escape")closeMenu();};
    window.addEventListener("message",onMessage);document.addEventListener("click",onDocClick);document.addEventListener("keydown",onKey);
    body.innerHTML='<p class="ls-meta">Loading…</p>';load();
    return {destroy(){disposed=true;clearTimeout(timer);closeMenu();window.removeEventListener("message",onMessage);document.removeEventListener("click",onDocClick);document.removeEventListener("keydown",onKey);},refresh:load};
  }
  // QuickBooks Online (integrations/quickbooks/): one company per organization, signed in through FirstMate's Intuit app.
  // A sample company stands in for QuickBooks on dev hosts, and its books are listed here so what was sent can be seen.
  async function quickbooksCall(orgId,method,path,body){
    const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/quickbooks${path}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":csrfToken()}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.message||"Could not complete this request.");return result;
  }
  const QUICKBOOKS_WIDGETS="/libraries/platform-widgets/quickbooks-widgets.js?v=20261227-gp744b";
  // The widget quickbooks.settings. `onShow(tab,filters)` opens its neighbours where it stands beside them (the records that
  // need attention, the customers); `onAccount(account)` says the connection changed.
  function mountQuickBooks(host,{orgId,onShow=null,onAccount=()=>{}}){
    const panel=connectionPanel(host,{mark:serviceMark("quickbooks"),title:"QuickBooks Online",about:"Customers, each project as a sub-customer, invoices, payments, refunds and processor payouts go to your QuickBooks company, with job costs: accepted estimates, material orders as purchase orders, supplier bills and what you paid on them, receipts and project expenses. Payments and paid bills entered in QuickBooks come back here. Your chart of accounts and items stay as they are; customers already in QuickBooks are matched, not duplicated."});
    const body=panel.body,status=(m,e)=>panel.note(m,e);
    let state=null,disposed=false,attention=0,books=null,openSetup=false;
    const ago=v=>{if(!v)return"not yet";const s=Math.round((Date.now()-Date.parse(v))/1000);return s<60?"just now":s<3600?`${Math.round(s/60)} min ago`:s<86400?`${Math.round(s/3600)} h ago`:new Date(v).toLocaleString();};
    const pill=(tone,label)=>`<span class="ls-badge" data-tone="${esc(tone)}">${esc(label)}</span>`;
    const act=async(button,label,work)=>{const done=busyButton(button,label);status("");try{await work();}catch(error){status(error.message,true);}finally{done();}};
    const openIntuit=url=>{const w=window.open(url,"fm-quickbooks","width=560,height=720");if(!w)location.assign(url);};
    const KINDS={customer:"Customers",project:"Projects",invoice:"Invoices",credit:"Credits and write-offs",payment:"Payments",refund:"Refunds",deposit:"Deposits",payment_in:"Payments from QuickBooks",estimate:"Estimates",vendor:"Vendors",purchase_order:"Purchase orders",bill:"Bills",bill_payment:"Bill payments",bill_payment_in:"Bills paid in QuickBooks",receipt:"Receipts",expense:"Expenses"};
    const SENDS={customers:"Customer changes",invoices:"Invoices",payments:"Payments",refunds:"Refunds",deposits:"Processor deposits and fees",estimates:"Estimates",purchaseOrders:"Purchase orders (suppliers as vendors)",bills:"Supplier bills and receipts",billPayments:"Payments on supplier bills",expenses:"Project expenses"};
    const option=(list,value,label="Choose…")=>`<option value="">${esc(label)}</option>${list.map(x=>`<option value="${esc(x.id)}"${String(x.id)===String(value||"")?" selected":""}>${esc(x.name)}</option>`).join("")}`;
    const counted=c=>Object.keys(KINDS).filter(k=>c?.[k]).map(k=>[k,c[k]]).map(([k,v])=>`${esc(KINDS[k])}: ${esc((v.synced||0)+(v.matched||0))}${v.failed?` (${esc(v.failed)} not sent)`:""}`).join(" · ");
    const costs=["Cost of Goods Sold","Expense","Other Expense"];
    const setupForm=a=>{
      const s=a.settings,ref=a.reference||{},acc=ref.accounts||[],items=ref.items||[];
      const of=(...types)=>acc.filter(x=>types.includes(x.type));
      const branches=state.branches||[],places=s.branches==="location"?(ref.locations||[]):s.branches==="class"?(ref.classes||[]):[];
      const pick=(name,title,html,text="")=>cxItem({title,text,wide:true,side:`<select name="${name}" aria-label="${esc(title)}">${html}</select>`});
      const oneOf=(value,list)=>list.map(([v,l])=>`<option value="${v}"${v===value?" selected":""}>${esc(l)}</option>`).join("");
      const types=(state.documentTypes||[]).filter(t=>["proposal","change_order","contract","scope_of_work","generic"].includes(t.id)||s.estimates.documentTypes.includes(t.id));
      return `<form data-qb-setup>
        ${cxCard("What to send",Object.keys(SENDS).map(k=>cxItem({title:SENDS[k],side:cxSwitch(`name="send.${k}"`,s.send[k],SENDS[k])})))}
        ${cxCard("How records are kept",[
          cxItem({title:"Start from",text:"Older records are usually in your books already, so they're left alone",wide:true,side:`<input type="date" name="startDate" aria-label="Send records dated on or after" value="${esc(s.startDate)}">`}),
          pick("projects","Projects",oneOf(s.projects,[["sub_customer","A sub-customer of the customer"],["none","Bill the customer directly"]])),
          pick("tax","Sales tax",oneOf(s.tax,[["line","Our tax, as its own line"],["quickbooks","Let QuickBooks work it out"]]),"Our tax keeps QuickBooks totals the same as ours"),
          pick("paymentsFromQuickBooks","Payments entered in QuickBooks",oneOf(s.paymentsFromQuickBooks,[["record","Record them here too"],["show","Only show the balance"]]),"Customer payments, and supplier bills paid there"),
          branches.length>1?pick("branches","Branches",oneOf(s.branches,[["none","Not tracked"],["location","QuickBooks locations"],["class","QuickBooks classes"]])):"",
          ...(branches.length>1&&s.branches!=="none"?branches.map(b=>pick(`locations.${esc(b.id)}`,b.name,option(places,s.locations[b.id],"Not tracked"))):[])])}
        ${cxCard("Invoices and payments",[
          pick("items.sales","Invoice lines",option(items,s.items.sales)),
          cxItem({title:"Sales tax lines",text:s.items.tax||s.tax!=="line"?"":"Nothing for sales tax in QuickBooks yet? Create it adds a Sales Tax item and the liability account it's kept in.",wide:true,
            side:`<select name="items.tax" aria-label="Sales tax lines">${option(items,s.items.tax,"None")}</select>${s.items.tax||s.tax!=="line"?"":`<button type="button" class="ls-btn" data-qb-tax-item>Create it</button>`}`}),
          pick("items.writeOffs","Write-offs",option(items,s.items.writeOffs,"Same as invoice lines")),
          pick("items.retainage","Retainage held back",option(items,s.items.retainage,"Same as invoice lines")),
          pick("accounts.deposit","Payments are deposited to",option(of("Other Current Asset","Bank"),s.accounts.deposit)),
          pick("accounts.bank","Card payouts arrive in",option(of("Bank"),s.accounts.bank)),
          pick("accounts.fees","Processing fees",option(of("Expense","Other Expense","Cost of Goods Sold"),s.accounts.fees)),
          pick("accounts.refunds","Refunds are paid from",option(of("Bank","Other Current Asset"),s.accounts.refunds))],
          {tip:"The items and accounts in your QuickBooks company that each kind of record is kept under.",action:`<button type="button" class="ls-btn" data-qb-reference data-fm-tooltip="Read your items and accounts from QuickBooks again. Last read ${esc(cxWhen(a.referenceAt))}.">Refresh lists</button>`})}
        ${cxCard("Job costs",[
          pick("estimates.when","Estimates are sent",oneOf(s.estimates.when,[["accepted","Once accepted"],["sent","Once sent"]])),
          types.length?cxItem({title:"Documents that are estimates",wide:true,side:`<div class="cx-checks">${types.map(t=>`<label class="ls-check"><input type="checkbox" data-qb-estimate-type value="${esc(t.id)}"${s.estimates.documentTypes.includes(t.id)?" checked":""}><span>${esc(t.label)}</span></label>`).join("")}</div>`}):"",
          pick("items.estimates","Estimate lines",option(items,s.items.estimates)),
          pick("accounts.purchaseOrders","Purchase orders",option(of(...costs),s.accounts.purchaseOrders)),
          pick("accounts.bills","Supplier bills and receipts",option(of(...costs),s.accounts.bills)),
          pick("accounts.expenses","Project expenses",option(of(...costs),s.accounts.expenses)),
          pick("accounts.billsPaidFrom","Supplier bills are paid from",option(of("Bank","Credit Card"),s.accounts.billsPaidFrom)),
          pick("accounts.expensesPaidFrom","Expenses and receipts are paid from",option(of("Bank","Credit Card"),s.accounts.expensesPaidFrom))],
          {tip:"Every cost line goes on the project's sub-customer, so QuickBooks' job costing reports show what each job cost. Payroll and subcontractor bills and hours are not sent: pay reaches your books through the payroll exports."})}
        <div class="cx-save">${a.enabled?`<button type="button" class="ls-btn" data-qb-toggle>Cancel</button><button type="submit" class="ls-btn primary">Save</button>`:`<button type="submit" class="ls-btn">Save</button><button type="button" class="ls-btn primary" data-qb-start>Save and start sending</button>`}</div></form>`;
    };
    const readSetup=form=>{
      const out={accounts:{},items:{},locations:{},send:{},estimates:{}};
      for(const el of form.elements){if(!el.name)continue;const [group,key]=el.name.split(".");
        if(key){out[group][key]=el.type==="checkbox"?el.checked:el.value;}else out[group]=el.value;}
      out.estimates.documentTypes=[...form.querySelectorAll("[data-qb-estimate-type]:checked")].map(el=>el.value);
      if(!Object.keys(out.locations).length)delete out.locations;
      return out;
    };
    const render=()=>{
      if(disposed||!host.isConnected)return;
      const a=state?.account,configured=!!state?.configured?.oauth;
      if(!a||a.status==="authorizing"){
        panel.setup("quickbooks",{ready:configured,connect:a?"data-qb-reauth":"data-qb-connect",more:!a&&state?.samplesAllowed?[["data-qb-sample","Try a sample company"]]:[]});
      }else{
        const key=a.status==="error"?"problem":!a.enabled?(a.status==="setup"?"setup":"paused"):a.lastError?"problem":a.mode==="sample"?"sample":"on";
        const showSetup=openSetup||!a.enabled;
        const signInLost=/sign-in|reconnect|authoriz/i.test(a.lastError||"");
        const notes=[a.lastError?`<span>${esc(a.lastError)}</span>`:"",(a.problems||[]).length&&!a.enabled?`<span>${esc(a.problems[0])}</span>`:"",...(a.waitingOn||[]).map(w=>`<span>${esc(w.kind==="receipts"?"Receipts":SENDS[w.kind]||w.kind)} wait: ${esc(w.message)}</span>`)].filter(Boolean);
        panel.set({status:signInLost?STATES.signin:STATES[key],progress:null,meta:"",
          alert:notes.length?{tone:a.lastError?"error":"attention",html:notes.join("")}:null,
          actions:`${a.mode==="quickbooks"&&signInLost?`<button type="button" class="ls-btn primary" data-qb-reauth>Sign in again</button>`:""}${a.enabled?`<button type="button" class="ls-btn" data-qb-sync>Send now</button><button type="button" class="ls-btn" data-qb-pause>Pause</button>`:""}<button type="button" class="ls-btn danger" data-qb-remove>Disconnect</button>`});
        // Changing what is sent takes the widget's place, with the way back on top.
        body.innerHTML=(a.enabled&&openSetup?`<button type="button" class="ls-btn" data-qb-toggle style="align-self:flex-start;margin-bottom:14px"><i class="fas fa-arrow-left" aria-hidden="true"></i> Back</button>`:cxCard("Account",[cxItem({mark:cxAvatar(a.companyName||"Q"),title:a.companyName||"QuickBooks company",text:`${a.mode==="sample"?"Sample company · ":a.environment==="sandbox"?"Intuit sandbox · ":""}${counted(a.counts)||"Nothing sent yet"} ${a.lastSyncAt?` · checked ${esc(cxWhen(a.lastSyncAt))}`:""}`}),
            attention?cxItem({title:`${attention} ${attention===1?"record needs":"records need"} attention`,text:"QuickBooks didn't accept them, or something should be checked",side:onShow?`<button type="button" class="ls-btn" data-qb-attention>Show</button>`:""}):"",
            onShow?cxItem({title:"Customers",text:"Match QuickBooks customers with your contacts so nobody is entered twice",side:`<button type="button" class="ls-btn" data-qb-customers>Open</button>`}):"",
            a.enabled?cxItem({title:"What's sent and where it goes",text:esc(Object.keys(SENDS).filter(k=>a.settings.send[k]).map(k=>SENDS[k].replace(/ \(.*/,"")).join(", ")||"Nothing"),side:`<button type="button" class="ls-btn" data-qb-toggle>Change</button>`}):""]))
          +(showSetup?setupForm(a):"")
          +(a.mode==="sample"&&!(a.enabled&&openSetup)?cxCard("Sample books",[cxItem({title:"The sample company's books",text:"Stands in for QuickBooks on this development server",side:`<button type="button" class="ls-btn" data-qb-books>${books?"Reload":"Show"}</button>`}),
            ...(books?Object.entries(books).map(([entity,rows])=>cxItem({title:`${entity} (${rows.length})`,text:rows.slice(-12).map(r=>`#${esc(r.Id)} ${esc(r.DisplayName||r.DocNumber||r.PrivateNote||"")}${r.TotalAmt!=null?` · ${esc(Number(r.TotalAmt).toFixed(2))}`:""}${r.Balance!=null&&entity==="Invoice"?` · balance ${esc(Number(r.Balance).toFixed(2))}`:""}${r.Job?" · sub-customer":""}${r.TxnStatus?` · ${esc(r.TxnStatus)}`:""}${r.Line?.some(l=>l.LinkedTxn?.some(t=>t.TxnType==="PurchaseOrder"))?" · against a purchase order":""}`).join("<br>")})):[])]):"");
      }
      const patch=b=>quickbooksCall(orgId,"PATCH","",b);
      host.querySelector("[data-qb-connect]")?.addEventListener("click",e=>act(e.currentTarget,"Opening QuickBooks…",async()=>{const r=await quickbooksCall(orgId,"POST","",{mode:"quickbooks"});await load();if(r.authorizeUrl)openIntuit(r.authorizeUrl);}));
      host.querySelector("[data-qb-sample]")?.addEventListener("click",e=>act(e.currentTarget,"Connecting…",async()=>{await quickbooksCall(orgId,"POST","",{mode:"sample"});await load();}));
      host.querySelector("[data-qb-reauth]")?.addEventListener("click",e=>act(e.currentTarget,"Opening QuickBooks…",async()=>{openIntuit((await quickbooksCall(orgId,"POST","/authorize",{})).url);}));
      host.querySelector("[data-qb-sync]")?.addEventListener("click",e=>act(e.currentTarget,"Sending…",async()=>{await quickbooksCall(orgId,"POST","/sync",{});await load();}));
      host.querySelector("[data-qb-pause]")?.addEventListener("click",e=>act(e.currentTarget,"Pausing…",async()=>{await patch({enabled:false});await load();}));
      host.querySelectorAll("[data-qb-toggle]").forEach(b=>b.addEventListener("click",()=>{openSetup=!openSetup;render();host.scrollIntoView({block:"start"});}));
      host.querySelector("[data-qb-attention]")?.addEventListener("click",()=>onShow("records",{state:"attention"}));
      host.querySelector("[data-qb-customers]")?.addEventListener("click",()=>onShow("customers",{state:"to_match"}));
      host.querySelector("[data-qb-reference]")?.addEventListener("click",e=>act(e.currentTarget,"Refreshing…",async()=>{await quickbooksCall(orgId,"POST","/reference",{});await load();}));
      const form=host.querySelector("[data-qb-setup]");
      if(form){
        // What is already chosen on the form is kept: adding the item reads the lists and draws the form again.
        form.querySelector("[data-qb-tax-item]")?.addEventListener("click",e=>act(e.currentTarget,"Creating…",async()=>{await patch({settings:readSetup(form)});await quickbooksCall(orgId,"POST","/tax-item",{});await load();}));
        form.querySelector("[name=branches]")?.addEventListener("change",()=>act(null,"",async()=>{await patch({settings:{branches:form.elements.branches.value}});await load();}));
        form.onsubmit=ev=>{ev.preventDefault();act(form.querySelector("[type=submit]"),"Saving…",async()=>{await patch({settings:readSetup(form)});openSetup=false;await load();status(SAVED);});};
        form.querySelector("[data-qb-start]")?.addEventListener("click",e=>act(e.currentTarget,"Starting…",async()=>{await patch({settings:readSetup(form),enabled:true});openSetup=false;await quickbooksCall(orgId,"POST","/sync",{});await load();status("Sending to QuickBooks. Records appear there within a few minutes.");}));
      }
      host.querySelector("[data-qb-books]")?.addEventListener("click",e=>act(e.currentTarget,"Loading…",async()=>{books={};for(const entity of ["Customer","Invoice","Payment","RefundReceipt","Deposit","Estimate","Vendor","PurchaseOrder","Bill","BillPayment","Purchase"])books[entity]=(await quickbooksCall(orgId,"GET",`/sample/${entity}`)).rows;render();}));
      host.querySelector("[data-qb-remove]")?.addEventListener("click",e=>act(e.currentTarget,"Disconnecting…",async()=>{
        const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm("Stop sending to QuickBooks? What is already in your books stays there.",{title:"Disconnect QuickBooks",okLabel:"Disconnect"}):Promise.resolve(window.confirm("Stop sending to QuickBooks?")));
        if(!ok)return;await quickbooksCall(orgId,"DELETE","");books=null;await load();}));
    };
    async function load(){
      try{state=await quickbooksCall(orgId,"GET","");attention=state.account&&state.account.status!=="authorizing"?(await quickbooksCall(orgId,"GET","/records?state=attention&limit=1")).total:0;if(!disposed)onAccount(state.account||null);}
      catch(error){state=state||{};status(error.message,true);}
      render();
    }
    const onMessage=e=>{if(e.origin===location.origin&&/^fm-app-intuit-/.test(String(e.data?.type||"")))load();};
    window.addEventListener("message",onMessage);
    body.innerHTML='<p class="ls-meta">Loading…</p>';load();
    // Not while the setup form is open: drawing it again would drop choices that are not saved yet.
    const timer=setInterval(()=>{if(!disposed&&host.isConnected&&!host.querySelector(":focus,[data-qb-setup]"))load();else if(!host.isConnected)clearInterval(timer);},60000);
    return {destroy(){disposed=true;clearInterval(timer);window.removeEventListener("message",onMessage);},refresh:load};
  }
  // Google Ads (integrations/google-ads.ts; docs/architecture/lead-import.md, "Google Ads"). One connection, two kinds of
  // lead: Local Services leads through a Google sign-in and the Ads accounts it reaches, and lead form submissions,
  // which Google sends to a FirstMate URL with a key the person pastes into each lead form. A sample account on dev.
  async function adsCall(orgId,method,path,body){
    const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/google-ads${path}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":csrfToken()}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.message||"Could not complete this request.");return result;
  }
  // Meta (integrations/meta/; docs/architecture/meta-connections.md): one Facebook Page per organization, with the
  // Instagram professional account linked to it and its lead forms, and one Threads profile on its own sign-in.
  async function metaCall(orgId,method,path,body){
    const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/meta${path}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":csrfToken()}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.message||"Could not complete this request.");return result;
  }
  const openMeta=(url,name)=>{const w=window.open(url,name,"width=600,height=720");if(!w)location.assign(url);};
  // Facebook, Instagram, Facebook Lead Ads and Threads are one connection, "Facebook & Instagram"
  // (integrations/meta/): one Facebook sign-in and one company Page carry the first three; Threads is a second sign-in
  // on the same screen. Every way in (the list, Lead import, an assistant) opens this screen.
  const metaLive=x=>x&&!["authorizing","disconnected"].includes(x.status)?x:null;
  /** The whole connection's state and one line on what it is connected to, for its row and its header. */
  function metaSummary(state){
    const a=metaLive(state?.account),t=metaLive(state?.threads);
    const key=!a&&!t?"off":[a,t].some(x=>x?.status==="reconnect")?"signin":a?.status==="choose_page"?"setup":a?.lastError||t?.lastError?"problem":"on";
    return{a,t,key,detail:[a?.pageName||a?.signedInAs,a?.instagramUsername?`@${a.instagramUsername}`:"",t?`Threads${t.username?` @${t.username}`:""}`:""].filter(Boolean).join(" · ")};
  }
  function mountMeta(host,{orgId,leadAds=false}){
    const panel=connectionPanel(host,{mark:serviceMark("meta"),title:SETUP.meta.name,about:"One Facebook sign-in and one company Page. FirstMate posts to the Page and to the Instagram professional account linked to it when you share or schedule a post, and can bring the Page's lead form submissions in as leads. It never posts anything you did not share or schedule."});
    const body=panel.body,note=(m,e)=>panel.note(m,e);
    let state=null,disposed=false,choosing=false;
    const act=async(button,label,work)=>{const done=busyButton(button,label);note("");try{await work();}catch(error){note(error.message,true);}finally{done();}};
    const changed=()=>window.dispatchEvent(new CustomEvent("fm:connection-updated",{detail:{connection:"meta"}}));
    const leadsOffered=()=>{const flags=window.PlatformAPI?.appFlags;return !flags?.has||flags.has("platform","lead_import");};
    const draw=()=>{
      const {a,t,key}=metaSummary(state),ready=!!state?.configured?.meta,threadsReady=!!state?.configured?.threads;
      if(key==="off"){
        panel.setup("meta",{ready,connect:"data-meta-connect",error:state?.account?.lastError||state?.threads?.lastError||"",more:threadsReady?[["data-meta-threads-connect","Connect Threads only"]]:[]});
        return;
      }
      if(a&&(a.status==="choose_page"||choosing)){
        panel.choose({title:"Choose your company Page",who:{service:"Facebook",name:a.signedInAs},none:"No Page found",button:"Use this Page",selected:a.pageId?[a.pageId]:[],
          options:a.pages.map(p=>({id:p.id,name:p.name,detail:p.instagram?`Instagram @${p.instagram.username}`:"No Instagram account linked"})),
          empty:"Facebook didn't share any Page with FirstMate. Sign in again and allow your company Page.",
          more:[["data-meta-reauth",a.pages.length?"My Page isn't listed":"Sign in again"],a.pageId&&choosing?["data-meta-cancel","Cancel"]:["data-meta-remove","Disconnect"]],
          onChoose:([pageId],button)=>act(button,"Saving…",async()=>{await metaCall(orgId,"PATCH","",{pageId,...(leadAds?{leads:true}:{}),expectedRevision:state.account.revision});choosing=false;await load();changed();})});
        return;
      }
      const live=a?.status==="reconnect"?badge("off","Paused"):cxOn();
      const error=a?.lastError||t?.lastError||"",page=esc(a?.pageName||"");
      panel.set({status:STATES[key],progress:null,meta:"",alert:error?{tone:"error",html:`<span>${esc(error)}</span>`}:null,
        actions:`${a?.status==="reconnect"?`<button type="button" class="ls-btn primary" data-meta-reauth>Sign in again</button>`:""}<button type="button" class="ls-btn danger" data-meta-remove>Disconnect</button>`});
      body.innerHTML=cxCard("Account",[a?cxItem({mark:cxAvatar(a.pageName),title:a.pageName||"Facebook Page",text:`Your company Page${cxVia(a.signedInAs)}`,side:`<button type="button" class="ls-btn" data-meta-change>Change</button>`})
          :cxItem({mark:serviceMark("facebook"),title:"Facebook Page",text:"Not connected",side:`<button type="button" class="ls-btn" data-meta-connect${ready?"":" disabled"}>Connect</button>`})])
        +cxCard("What it does",[
          a&&cxItem({mark:serviceMark("facebook"),title:"Facebook posts",text:`Posts you share go to ${page}`,side:live}),
          a&&(a.instagramUsername?cxItem({mark:serviceMark("instagram"),title:"Instagram posts",text:`Posts you share go to @${esc(a.instagramUsername)}`,side:live})
            :cxItem({mark:serviceMark("instagram"),title:"Instagram posts",text:`No Instagram professional account is linked to ${page}. Link one in the Page's settings on Facebook, then check again.`,side:`<button type="button" class="ls-btn" data-meta-reauth>Check again</button>`})),
          a&&(leadsOffered()||a.leads)&&cxItem({mark:serviceMark("inbox"),title:"Lead forms",text:"New Facebook and Instagram form submissions come in as leads",side:cxSwitch("data-meta-leads",a.leads,"Bring lead form submissions in as leads",a.status==="reconnect")}),
          t?cxItem({mark:serviceMark("threads"),title:"Threads posts",text:t.status==="reconnect"?"Sign in again to keep posting":t.username?`Posts you share go to @${esc(t.username)}`:"Posts you share go to your profile",
              side:`<button type="button" class="ls-btn" data-meta-threads-remove>Disconnect</button>${t.status==="reconnect"?`<button type="button" class="ls-btn" data-meta-threads-connect>Sign in again</button>`:cxOn()}`})
            :threadsReady&&cxItem({mark:serviceMark("threads"),title:"Threads posts",text:"Threads has its own sign-in",side:`<button type="button" class="ls-btn" data-meta-threads-connect>Connect</button>`}),
        ]);
    };
    const render=()=>{
      if(disposed||!host.isConnected)return;
      draw();
      const on=(sel,work)=>host.querySelectorAll(sel).forEach(b=>b.addEventListener("click",work));
      on("[data-meta-connect]",e=>act(e.currentTarget,"Opening Facebook…",async()=>{const r=await metaCall(orgId,"POST","",{});await load();if(r.authorizeUrl)openMeta(r.authorizeUrl,"fm-meta");}));
      on("[data-meta-reauth]",e=>act(e.currentTarget,"Opening Facebook…",async()=>{openMeta((await metaCall(orgId,"POST","/authorize",{})).url,"fm-meta");}));
      on("[data-meta-change]",()=>{choosing=true;note("");render();});
      on("[data-meta-cancel]",()=>{choosing=false;note("");render();});
      host.querySelector("[data-meta-leads]")?.addEventListener("change",e=>act(null,"",async()=>{try{await metaCall(orgId,"PATCH","",{leads:e.target.checked,expectedRevision:state.account.revision});}finally{await load();changed();}}));
      on("[data-meta-remove]",e=>act(e.currentTarget,"Disconnecting…",async()=>{
        const {a,t}=metaSummary(state);
        if(!await cxConfirm(`FirstMate stops posting to ${[a?"Facebook and Instagram":"",t?"Threads":""].filter(Boolean).join(" and ")}${a?", and lead form submissions stop coming in":""}. Posts already published stay where they are.`,`Disconnect ${SETUP.meta.name}`))return;
        if(a)await metaCall(orgId,"DELETE","");
        if(t)await metaCall(orgId,"DELETE","/threads");
        choosing=false;await load();changed();}));
      on("[data-meta-threads-connect]",e=>act(e.currentTarget,"Opening Threads…",async()=>{const r=await metaCall(orgId,"POST","/threads",{});await load();if(r.authorizeUrl)openMeta(r.authorizeUrl,"fm-threads");}));
      on("[data-meta-threads-remove]",e=>act(e.currentTarget,"Disconnecting…",async()=>{
        if(!await cxConfirm("FirstMate stops posting to Threads. Posts already published stay there.","Disconnect Threads"))return;
        await metaCall(orgId,"DELETE","/threads");await load();changed();}));
    };
    async function load(){try{state=await metaCall(orgId,"GET","");}catch(error){state=state||{configured:{}};note(error.message,true);}render();}
    const onMessage=e=>{if(e.origin===location.origin&&/^fm-app-(meta|threads)-/.test(String(e.data?.type||""))){choosing=false;load().then(changed);}};
    window.addEventListener("message",onMessage);
    body.innerHTML='<p class="ls-meta">Loading…</p>';load();
    return {destroy(){disposed=true;window.removeEventListener("message",onMessage);},refresh:load};
  }
  const adsId=v=>String(v||"").replace(/(\d{3})(\d{3})(\d{4})/,"$1-$2-$3");
  // A sign-in that was started and never finished, with nothing else turned on, is still not connected.
  const adsUnstarted=c=>c.status==="authorizing"&&!c.signedIn&&!c.forms?.enabled&&!c.forms?.url;
  /** The state of a Google Ads connection in a word or two, for its row in Connections and its panel header. */
  function adsState(c){
    const forms=c?.forms||{};
    const as=key=>({key,tone:STATES[key][0],label:STATES[key][1]});
    if(!c||adsUnstarted(c))return as("off");
    if(c.lastError||forms.lastError)return as(/sign-in|sign in/i.test(c.lastError||"")?"signin":"problem");
    if(c.mode!=="sample"&&c.signedIn&&!(c.accounts||[]).length&&!forms.enabled)return as("setup");
    if(c.lsaEnabled||forms.enabled)return as(c.mode==="sample"?"sample":"on");
    return as("paused");
  }
  function adsFacts(c){
    if(!c)return SERVICES.google_ads.description;
    const counts=c.counts||{},names=(c.accounts||[]).map(a=>a.name||adsId(a.customerId)),n=v=>Number(v||0);
    return [c.mode==="sample"?"Sample account":"",c.lsaEnabled&&names.length?names.join(", "):"",
      c.lsaEnabled?`${n(counts.leads)} Local Services ${n(counts.leads)===1?"lead":"leads"}`:"",c.forms?.enabled?`${n(counts.formLeads)} lead form ${n(counts.formLeads)===1?"lead":"leads"}`:""].filter(Boolean).join(" · ")||c.signedInAs||SERVICES.google_ads.description;
  }
  function mountGoogleAds(host,{orgId,branchId="default"}){
    const panel=connectionPanel(host,{mark:serviceMark("ads"),title:"Google Ads",
      about:"Leads from your Google ads come straight into your pipeline. Local Services leads (calls, messages and bookings, with call recordings) are read from the Ads accounts you choose after signing in with Google. Lead form submissions are sent by Google to a FirstMate address with a key you paste into each lead form; that part needs no sign-in."});
    const body=panel.body,status=(m,e)=>panel.note(m,e);
    let state=null,disposed=false,choosing=false;
    const ago=v=>{if(!v)return"not yet";const s=Math.round((Date.now()-Date.parse(v))/1000);return s<60?"just now":s<3600?`${Math.round(s/60)} min ago`:s<86400?`${Math.round(s/3600)} h ago`:new Date(v).toLocaleString();};
    const act=async(button,label,work)=>{const done=busyButton(button,label);status("");try{await work();}catch(error){status(error.message,true);}finally{done();}};
    const openGoogle=url=>{const w=window.open(url,"fm-google-ads","width=520,height=680");if(!w)location.assign(url);};
    const copyRow=(value,what)=>`<div class="ls-copy"><code>${esc(value)}</code><button type="button" class="ls-btn" data-ads-copy="${esc(value)}" aria-label="Copy the ${esc(what)}"><i class="fa-solid fa-copy" aria-hidden="true"></i>Copy</button></div>`;
    const changed=()=>window.dispatchEvent(new CustomEvent("fm:connection-updated",{detail:{connection:"google_ads"}}));
    const patch=b=>adsCall(orgId,"PATCH","",{...b,expectedRevision:state?.connection?.revision});
    const done=async()=>{await load();changed();};
    const render=()=>{
      if(disposed||!host.isConnected)return;
      const c=state?.connection,configured=state?.configured||{},samples=!!state?.samplesAllowed;
      const {key}=adsState(c),forms=c?.forms||{},counts=c?.counts||{},sample=c?.mode==="sample",signedIn=!!c?.signedIn,n=v=>Number(v||0);
      const clients=(c?.accessible||[]).filter(a=>!a.manager),managers=new Map((c?.accessible||[]).filter(a=>a.manager).map(a=>[a.id,a.name||adsId(a.id)]));
      const chosen=(c?.accounts||[]).map(a=>a.customerId);
      if(!c||adsUnstarted(c)){
        panel.setup("google_ads",{ready:!!configured.oauth,connect:"data-ads-reauth",error:c?.lastError||"",more:[...(configured.forms?[["data-ads-forms-on","Turn on lead forms only"]]:[]),...(!c&&samples?[["data-ads-sample","Try a sample account"]]:[])]});
      }else if(signedIn&&!sample&&(choosing||!chosen.length&&!forms.enabled)){
        panel.choose({title:"Choose your Ads accounts",who:{service:"Google",name:c.signedInAs,change:"data-ads-reauth"},none:"No Ads account found",button:"Import leads from these",multi:true,selected:chosen,error:c.lastError||"",
          options:clients.map(a=>({id:a.id,name:a.name||"Ads account",detail:`${adsId(a.id)}${a.managerId?` · through ${managers.get(a.managerId)||adsId(a.managerId)}`:""}`})),
          empty:"This Google sign-in reaches no Ads accounts. Give it access to your Ads account in Google Ads, then refresh.",
          more:[["data-ads-refresh","Refresh accounts"],...(clients.length?[]:[["data-ads-reauth","Use another account"]]),choosing?["data-ads-cancel","Cancel"]:["data-ads-remove","Disconnect"]],
          onChoose:(ids,button)=>act(button,"Saving…",async()=>{await patch({accounts:ids.map(customerId=>({customerId})),...(chosen.length?{}:{lsaEnabled:true})});choosing=false;if(!chosen.length)await adsCall(orgId,"POST","/poll",{});await done();})});
      }else{
        const reconnect=/sign-in|sign in/i.test(c.lastError||""),error=c.lastError||forms.lastError||"",names=(c.accounts||[]).map(a=>a.name||adsId(a.customerId));
        panel.set({status:STATES[key],progress:null,meta:"",alert:error?{tone:"error",html:`<span>${esc(error)}</span>`}:null,
          actions:`${reconnect?`<button type="button" class="ls-btn primary" data-ads-reauth>Sign in again</button>`:""}${c.lsaEnabled&&signedIn?`<button type="button" class="ls-btn" data-ads-poll>Check now</button>`:""}<button type="button" class="ls-btn danger" data-ads-remove>Disconnect</button>`});
        body.innerHTML=cxCard("Account",[signedIn
            ?cxItem({mark:cxAvatar(names[0]||"G"),title:names.join(", ")||"No Ads account chosen",text:esc(`${n(counts.leads)} ${n(counts.leads)===1?"lead":"leads"}, ${n(counts.recordings)} call ${n(counts.recordings)===1?"recording":"recordings"}${n(counts.skipped)?`, ${n(counts.skipped)} skipped`:""}${c.lsaEnabled&&c.lastPollAt?` · checked ${cxWhen(c.lastPollAt)}`:""}`)+cxVia(c.signedInAs),side:sample?"":`<button type="button" class="ls-btn" data-ads-change>Change</button>`})
            :cxItem({mark:serviceMark("ads"),title:"Google account",text:"Sign in to bring in Local Services calls, messages and bookings",side:`<button type="button" class="ls-btn" data-ads-reauth${configured.oauth?"":" disabled"}>Sign in</button>`})])
          +(signedIn?cxCard("Local Services leads",[
            cxItem({title:"Import leads",text:"Calls, messages and bookings, with call recordings",side:cxSwitch("data-ads-lsa",c.lsaEnabled,"Import Local Services leads",!chosen.length&&!c.lsaEnabled)}),
            cxItem({title:"Tell Google when a lead is won or lost",tip:"Sends Google's lead feedback once per lead when its opportunity is won (booked) or lost. Only outcomes after you turn this on are sent.",side:cxSwitch("data-ads-feedback",c.feedback?.enabled,"Tell Google when a lead is won or lost")})]):"")
          +cxCard("Lead forms",!forms.url?[cxItem({title:"Import lead forms",text:configured.forms?"Google sends each submission to FirstMate. No sign-in needed.":"Lead forms can't be received on this server.",side:configured.forms?`<button type="button" class="ls-btn" data-ads-forms-on>Turn on</button>`:""})]:[
            cxItem({title:"Import lead forms",text:esc([`${n(counts.formLeads)} received`,forms.lastReceivedAt?`last lead ${cxWhen(forms.lastReceivedAt)}`:"",forms.lastTestAt?`last test ${cxWhen(forms.lastTestAt)}`:"not tested yet"].filter(Boolean).join(" · ")),side:cxSwitch("data-ads-forms",forms.enabled,"Receive lead form leads")}),
            cxItem({title:"Webhook URL",text:"Paste into each lead form's delivery options in Google Ads",wide:true,side:copyRow(forms.url,"webhook URL")}),
            cxItem({title:"Key",text:"Goes with the URL. “Send test data” there checks both.",wide:true,side:copyRow(forms.key,"key")})],
            {action:forms.url?`<span class="cx-card-actions">${samples?`<button type="button" class="ls-btn" data-ads-form-sample>Send a sample lead</button>`:""}<button type="button" class="ls-btn" data-ads-newkey>Get a new key</button></span>`:""});
      }
      host.querySelector("[data-ads-change]")?.addEventListener("click",()=>{choosing=true;status("");render();});
      host.querySelector("[data-ads-cancel]")?.addEventListener("click",()=>{choosing=false;status("");render();});
      host.querySelector("[data-ads-sample]")?.addEventListener("click",e=>act(e.currentTarget,"Importing sample leads…",async()=>{await adsCall(orgId,"POST","",{mode:"sample",branchId});const r=await adsCall(orgId,"POST","/poll",{});await done();
        const n=Number(r.connection?.counts?.leads||0);status(r.result?.busy?"The sample import is still running. Its leads appear in a moment.":`${n} sample lead${n===1?"":"s"} imported. They're in your pipeline.`);}));
      host.querySelectorAll("[data-ads-reauth]").forEach(b=>b.addEventListener("click",e=>act(e.currentTarget,"Opening Google…",async()=>{
        const r=state?.connection?await adsCall(orgId,"POST","/authorize",{}):await adsCall(orgId,"POST","",{mode:"google",branchId});await load();const url=r.url||r.authorizeUrl;if(url)openGoogle(url);})));
      host.querySelectorAll("[data-ads-forms-on]").forEach(b=>b.addEventListener("click",e=>act(e.currentTarget,"Turning on…",async()=>{
        if(state?.connection)await patch({formsEnabled:true});else await adsCall(orgId,"POST","",{mode:"forms",branchId});await done();})));
      host.querySelector("[data-ads-forms]")?.addEventListener("change",e=>act(null,"",async()=>{await patch({formsEnabled:e.target.checked});await done();}));
      host.querySelector("[data-ads-lsa]")?.addEventListener("change",e=>act(null,"",async()=>{await patch({lsaEnabled:e.target.checked});if(e.target.checked)await adsCall(orgId,"POST","/poll",{});await done();}));
      host.querySelector("[data-ads-feedback]")?.addEventListener("change",e=>act(null,"",async()=>{await patch({feedback:{enabled:e.target.checked}});await load();}));
      host.querySelector("[data-ads-refresh]")?.addEventListener("click",e=>act(e.currentTarget,"Reading Google Ads…",async()=>{await adsCall(orgId,"POST","/accounts",{});await load();}));
      host.querySelector("[data-ads-poll]")?.addEventListener("click",e=>act(e.currentTarget,"Checking…",async()=>{await adsCall(orgId,"POST","/poll",{});await done();}));
      host.querySelector("[data-ads-form-sample]")?.addEventListener("click",e=>act(e.currentTarget,"Sending…",async()=>{await adsCall(orgId,"POST","/forms/sample",{});await done();status("A sample lead form lead came in. It's in your pipeline.");}));
      host.querySelector("[data-ads-newkey]")?.addEventListener("click",async e=>{
        const button=e.currentTarget;
        const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm("Get a new key? Lead forms in Google Ads that use the old key stop delivering until you paste in the new one.",{title:"New lead form key",okLabel:"Get new key"}):Promise.resolve(window.confirm("Get a new lead form key?")));
        if(ok)act(button,"Working…",async()=>{await adsCall(orgId,"POST","/forms/key",{});await load();status("New key ready. Paste it into your lead forms in Google Ads.");});});
      host.querySelectorAll("[data-ads-copy]").forEach(b=>b.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(b.dataset.adsCopy);b.innerHTML='<i class="fa-solid fa-check" aria-hidden="true"></i>Copied';setTimeout(()=>{if(b.isConnected)b.innerHTML='<i class="fa-solid fa-copy" aria-hidden="true"></i>Copy';},1400);}catch{status("Select the text to copy it.",true);}}));
      host.querySelector("[data-ads-remove]")?.addEventListener("click",async e=>{
        const button=e.currentTarget;
        const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm("Disconnect Google Ads? Leads already imported stay, with their recordings. Lead forms in Google Ads stop delivering.",{title:"Disconnect Google Ads",okLabel:"Disconnect"}):Promise.resolve(window.confirm("Disconnect Google Ads?")));
        if(ok)act(button,"Disconnecting…",async()=>{await adsCall(orgId,"DELETE","");await done();});});
    };
    async function load(){try{state=await adsCall(orgId,"GET","");}catch(error){state=state||{};status(error.message,true);}render();}
    const onMessage=e=>{if(e.origin===location.origin&&/^fm-app-google-/.test(String(e.data?.type||""))){choosing=false;load().then(changed);}};
    window.addEventListener("message",onMessage);
    body.innerHTML='<p class="ls-meta">Loading…</p>';load();
    // A slow safety net while someone is looking, so new leads and tests show; it waits while a control has focus.
    const poll=window.PlatformAttention?.every?.(60000,()=>{if(!disposed&&host.isConnected&&!host.querySelector(":focus"))return load();})||null;
    return {destroy(){disposed=true;poll?.stop?.();window.removeEventListener("message",onMessage);},refresh:load};
  }
  const LEAD_SETUPS={
    // The branch's unique lead inbox (email/lead-import): any provider that emails leads sends them here.
    email_inbox:{mount(body,ctx){
      const {orgId,branchId,status}=ctx;let disposed=false,settings=null;
      const api={get:()=>window.EmailAPI?.leadImport?.get?window.EmailAPI.leadImport.get(orgId,branchId):fetch(`/v1/email/organizations/${enc(orgId)}/branch/${enc(branchId)}/lead-import`,{credentials:"same-origin"}).then(r=>r.json()),
        regenerate:()=>window.EmailAPI?.leadImport?.patch?window.EmailAPI.leadImport.patch(orgId,branchId,{regenerate:true}):fetch(`/v1/email/organizations/${enc(orgId)}/branch/${enc(branchId)}/lead-import`,{method:"PATCH",credentials:"same-origin",headers:{"Content-Type":"application/json","X-Platform-CSRF":csrfToken()},body:JSON.stringify({regenerate:true})}).then(r=>r.json())};
      const render=()=>{
        if(disposed||!body.isConnected)return;
        const address=String(settings?.inbound_email||"");
        body.innerHTML=address?`<div class="ls-copy"><code data-ls-inbox>${esc(address)}</code><button type="button" class="ls-btn" data-ls-copy><i class="fa-solid fa-copy" aria-hidden="true"></i>Copy</button></div>
          <p class="ls-meta">${settings?.enabled===false?"Email lead import is paused for this branch.":"Give this address to any provider that emails you leads. Each email sent here becomes a new lead for this branch."}</p>
          <div class="ls-actions"><button type="button" class="ls-btn" data-ls-regenerate>Get a new address</button></div>`:'<p class="ls-meta">This branch has no lead inbox address yet.</p>';
        body.querySelector("[data-ls-copy]")?.addEventListener("click",async e=>{const b=e.currentTarget;try{await navigator.clipboard.writeText(address);b.innerHTML='<i class="fa-solid fa-check" aria-hidden="true"></i>Copied';setTimeout(()=>{if(b.isConnected)b.innerHTML='<i class="fa-solid fa-copy" aria-hidden="true"></i>Copy';},1400);}catch{status("Copy the address by selecting it.",true);}});
        body.querySelector("[data-ls-regenerate]")?.addEventListener("click",async e=>{
          const ok=await (window.PlatformUI?.confirm?window.PlatformUI.confirm("Get a new lead inbox address? Providers sending to the old one will need the new address.",{title:"New inbox address",okLabel:"Get new address"}):Promise.resolve(window.confirm("Get a new lead inbox address?")));
          if(!ok)return;const done=busyButton(e.currentTarget,"Working…");try{settings=(await api.regenerate())?.settings||settings;render();status("New address ready.");}catch(error){status(error.message,true);}finally{done();}});
      };
      body.innerHTML='<p class="ls-meta">Loading…</p>';
      Promise.resolve(api.get()).then(r=>{settings=r?.settings||{};render();},error=>status(error.message,true));
      return {destroy(){disposed=true;}};
    }},
    // A provider, webhook or API set up as a connection (integrations/): the assistant builds it with the person.
    connection:{mount(body,ctx){
      const {source,status}=ctx;
      body.innerHTML=`${source.items.length?`<div class="ls-items">${source.items.map(item=>`<div class="ls-item"><div class="ls-item-main"><div class="ls-item-title"><strong>${esc(item.name)}</strong>${badge(item.status==="active"?"connected":item.status==="paused"?"off":"attention",ITEM_LABEL[item.status]||item.status)}</div><p class="ls-meta">${esc(item.detail)}</p></div><div class="ls-item-actions">${ctx.openConnection?`<button type="button" class="ls-btn" data-ls-open="${esc(item.id)}">Open</button>`:""}</div></div>`).join("")}</div>`:""}
        <div class="ls-actions"><button type="button" class="ls-btn${source.items.length?"":" primary"}" data-ls-assist ${ctx.ask?"":"disabled"}><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>${source.items.length?"Add another with the assistant":"Set up with the assistant"}</button></div>
        <p class="ls-meta">${ctx.ask?`The assistant finds how ${esc(source.title==="Webhook"||source.title==="Provider API"?"the provider":source.title)} delivers leads, sets up the ${source.protocol==="api"?"API polling":source.protocol==="webhook"?"webhook":"webhook or API"} and a mapping of its fields, and tests a sample with you before any lead comes in.`:"The assistant isn't available for your account, so this can't be set up here."}</p>`;
      body.querySelectorAll("[data-ls-open]").forEach(b=>b.addEventListener("click",()=>ctx.openConnection(b.dataset.lsOpen)));
      body.querySelector("[data-ls-assist]")?.addEventListener("click",()=>{try{ctx.ask(source);}catch(error){status(error.message,true);}});
      return {destroy(){}};
    }}
  };
  /**
   * One lead source on its own: its tile header, then its setup (LEAD_SETUPS), or a button that turns on what it needs.
   * Settings › Lead import opens a tile with it, and the widget `leads.source` is it.
   * Options: orgId, branchId, source (an id), sources (already read), onBack, onChanged, openConnection(id), ask(source).
   */
  async function mountLeadSource(host,options={}){
    styles();
    const {orgId,branchId="default",onBack=null,onChanged=()=>{}}=options;
    let disposed=false,setup=null,sources=options.sources||null;
    host.classList.add("ls");
    const ask=options.ask||(window.PlatformAssistant?.sendWithFiles?(s=>{window.PlatformAssistant.open?.();window.PlatformAssistant.sendWithFiles(`${s.prompt||`Help me set up ${s.title} as a lead source.`} Use branch ${branchId}.`,[]);}):null);
    async function render(){
      if(!sources)sources=await readLeadSources(orgId);
      if(disposed)return;
      const s=sources.find(x=>x.id===options.source);
      setup?.destroy?.();setup=null;
      if(!s){host.innerHTML=`<article class="ls-source">${onBack?'<button type="button" class="ls-back" data-ls-back>← All sources</button>':""}<p class="ls-meta">This lead source isn't available.</p></article>`;host.querySelector("[data-ls-back]")?.addEventListener("click",onBack);return;}
      host.innerHTML=`<article class="ls-source cx" data-ls-view="${esc(s.id)}">${onBack?'<button type="button" class="ls-back" data-ls-back>← All sources</button>':""}
        <header class="cx-head">${mark(s)}<div class="cx-id"><div class="cx-title"><h2>${esc(s.title)}</h2>${sourceBadge(s)}</div><p class="cx-meta">${esc(s.description)}</p></div></header>
        <div class="ls-body" data-ls-body>${s.ready?"":`<div class="ls-enable"><p>${esc(offNote(s))}</p><button type="button" class="ls-btn primary" data-ls-enable>Turn on ${esc(s.requires.filter(r=>!r.on).map(r=>r.label).join(" and "))}</button></div>`}</div>
        <p class="ls-status" data-ls-status aria-live="polite"></p></article>`;
      host.querySelector("[data-ls-back]")?.addEventListener("click",onBack);
      const statusNode=host.querySelector("[data-ls-status]");
      const status=(message,error=false)=>{if(!statusNode.isConnected)return;statusNode.textContent=message||"";statusNode.classList.toggle("ls-error",!!error);};
      host.querySelector("[data-ls-enable]")?.addEventListener("click",async e=>{
        const done=busyButton(e.currentTarget,"Turning on…");
        try{await turnOn(orgId,s.requires.filter(r=>!r.on).map(r=>r.key));sources=null;await render();onChanged({enabled:true});}catch(error){done();status(error.message,true);}
      });
      if(!s.ready)return;
      // Google Ads and Facebook Lead Ads are connections with their own panel: the tile shows that, not a second header.
      if(s.setup==="google_ads"||s.setup==="meta_lead_ads"){
        host.querySelector(".ls-source>.cx-head")?.remove();host.querySelector("[data-ls-status]")?.remove();
        // Its changes announce themselves (fm:connection-updated), which the lead import page listens for.
        const at=host.querySelector("[data-ls-body]");
        setup=s.setup==="google_ads"?mountGoogleAds(at,{orgId,branchId}):mountMeta(at,{orgId,leadAds:true});
        return;
      }
      const prompt=s.setup==="connection"?(s.prompt||""):"";
      setup=LEAD_SETUPS[s.setup]?.mount(host.querySelector("[data-ls-body]"),{orgId,branchId,source:s,status,
        changed:()=>{sources=null;readLeadSources(orgId).then(next=>{if(disposed)return;sources=next;const now=next.find(x=>x.id===s.id);const b=host.querySelector(".cx-head .ls-badge");if(now&&b)b.outerHTML=sourceBadge(now);}).catch(()=>{});onChanged({});},
        openConnection:options.openConnection||null,ask:ask?()=>ask({...s,prompt}):null})||null;
    }
    try{await render();}catch(error){if(!disposed)host.innerHTML=`<p class="ls-error">${esc(error.message)}</p>`;}
    return {destroy(){disposed=true;setup?.destroy?.();},refresh:async()=>{sources=null;await render();}};
  }
  async function mountLeadSources(root,{orgId,branchId="default",inboxElement=null}={}){
    styles();root.classList.add("il-root","ls");root.dataset.settingsAutosave="off";root.dataset.mobileView="sources";
    // The inbox address is the Lead inbox tile's own now: Settings' copy of it is taken out.
    inboxElement?.remove();
    const connectAllowed=!!window.PlatformAPI?.appFlags?.has?.('platform','connections');
    const withAssistant=connectAllowed&&!!window.PlatformAssistant?.mountSurface;
    root.innerHTML=`${withAssistant?'<nav class="il-mobile-nav" aria-label="Lead import workspace"><button type="button" data-view="sources" aria-selected="true">Sources & deliveries</button><button type="button" data-view="assistant" aria-selected="false">Assistant</button></nav>':""}<div class="il-home${withAssistant?"":" ls-solo"}" data-lead-home><div class="il-main"><header class="ls-head"><p>Where your new leads come from. Each source sends leads straight into your pipeline.</p></header><div data-ls-home><section class="ls-section" data-ls-group="mine" hidden><h3 class="ls-label">Your sources</h3><div class="ls-grid" data-ls-grid="mine"></div></section><section class="ls-section"><h3 class="ls-label" data-ls-add-label>Add a source</h3><div class="ls-grid" data-ls-grid="add"><p class="ls-meta">Loading sources…</p></div></section></div><div data-ls-open hidden></div><section class="ls-section"><div class="ls-section-head"><h3 class="ls-label">Recent deliveries <span class="fm-ui-help" tabindex="0" role="button" aria-label="About lead deliveries" data-fm-tooltip="Every lead a source sends, and what happened to it. Review uncertain outcomes before retrying an import.">i</span></h3><button type="button" class="ls-btn" data-history-refresh aria-label="Refresh deliveries">Refresh</button></div><div data-lead-history aria-live="polite"></div></section></div>${withAssistant?'<aside class="ic-chat" data-chat aria-label="Lead import assistant"><div class="il-chat-note">Loading assistant…</div></aside>':""}</div><section class="il-detail" data-lead-detail hidden><div class="il-detail-toolbar"><button type="button" class="ls-back" data-back-leads>← Lead import</button></div><div class="il-detail-host" data-detail-host></div></section>`;
    let next="",items=[],generation=0,disposed=false,assistant=null,detailController=null,openController=null,sources=[],openId="";
    const switchView=view=>{root.dataset.mobileView=view;root.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.view===view)));};
    root.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>switchView(b.dataset.view));
    const chat=root.querySelector('[data-chat]');
    if(withAssistant){
      chat.replaceChildren();
      assistant=window.PlatformAssistant.mountSurface(chat,{orgId,
        suggestions:["Connect a lead provider.","Set up a lead webhook.","Import leads from an API."],
        welcome:"Tell me where your leads come from. We can set up a webhook or API connection, map the lead fields, and test a sample together.",
        loadContext:async()=>{const {thread}=await request(orgId,'/connections/setup/conversation',{});return {main_thread:thread,threads:[thread],agents:[],dashboard:[]};}
      });
      Promise.resolve(assistant.ready).catch(error=>{if(!disposed)chat.textContent=error.message;});
    }
    const ask=assistant?async s=>{switchView('assistant');await assistant.ready;assistant.setDraft(`${s.prompt||`Help me set up ${s.title} as a lead source.`} Use branch ${branchId}.`);chat.querySelector('textarea')?.focus();}:null;
    const home=root.querySelector('[data-ls-home]'),openHost=root.querySelector('[data-ls-open]');
    async function openConnection(id){
      detailController?.destroy();root.querySelector('[data-lead-home]').hidden=true;root.querySelector('[data-lead-detail]').hidden=false;const nav=root.querySelector('.il-mobile-nav');if(nav)nav.hidden=true;
      detailController=await mount(root.querySelector('[data-detail-host]'),{orgId,connectionId:id});
      if(disposed)detailController.destroy();
    }
    root.querySelector('[data-back-leads]').onclick=()=>{detailController?.destroy();detailController=null;root.querySelector('[data-detail-host]').replaceChildren();root.querySelector('[data-lead-home]').hidden=false;root.querySelector('[data-lead-detail]').hidden=true;const nav=root.querySelector('.il-mobile-nav');if(nav)nav.hidden=false;loadSources();refresh();};
    const closeSource=()=>{openController?.destroy();openController=null;openId="";openHost.replaceChildren();openHost.hidden=true;home.hidden=false;loadSources();paintDeliveries();};
    async function openSource(id){
      openController?.destroy();home.hidden=true;openHost.hidden=false;openHost.replaceChildren();openId=id;paintDeliveries();
      const host=document.createElement('div');openHost.append(host);
      openController=await mountLeadSource(host,{orgId,branchId,source:id,sources,onBack:closeSource,
        onChanged:({enabled}={})=>{refresh();if(enabled&&!assistant&&window.PlatformAPI?.appFlags?.has?.('platform','connections'))remount(id);},
        openConnection:id=>openConnection(id).catch(error=>{openHost.textContent=error.message;}),ask});
      if(disposed)openController.destroy();
    }
    // Turning Connections on brings the assistant: the page draws again, on the same source.
    let remounted=null;
    function remount(id){if(disposed)return;disposed=true;openController?.destroy();assistant?.destroy();window.removeEventListener('fm:connection-updated',onConnectionUpdated);
      remounted=mountLeadSources(root,{orgId,branchId}).then(c=>{c.open?.(id);return c;});}
    const tile=s=>`<button type="button" class="ls-tile" data-ls-source="${esc(s.id)}" data-status="${esc(s.status)}">${mark(s)}<span class="ls-tile-text"><strong>${esc(s.title)}</strong><span>${esc(s.status==="connected"||s.status==="attention"?s.items.map(i=>i.name===s.title?i.detail:i.name).join(", "):s.description)}</span></span>${sourceBadge(s)}</button>`;
    async function loadSources(){
      const mine=root.querySelector('[data-ls-grid="mine"]'),add=root.querySelector('[data-ls-grid="add"]');
      try{
        sources=await readLeadSources(orgId);if(disposed)return;
        const connected=sources.filter(s=>s.status==="connected"||s.status==="attention"),rest=sources.filter(s=>!connected.includes(s));
        const paint=(el,html)=>{if(window.PlatformUI?.patchChildren)window.PlatformUI.patchChildren(el,html);else el.innerHTML=html;};
        paint(mine,connected.map(tile).join(''));root.querySelector('[data-ls-group="mine"]').hidden=!connected.length;
        paint(add,rest.map(tile).join('')||'<p class="ls-meta">Every source is set up.</p>');
        root.querySelectorAll('[data-ls-source]').forEach(b=>b.onclick=()=>openSource(b.dataset.lsSource).catch(error=>{openHost.textContent=error.message;}));
        if(items.length)paintDeliveries();
      }catch(error){if(!disposed)add.innerHTML=`<p class="ls-error">${esc(error.message)}</p>`;}
    }
    // A delivery names its source as the tiles do: the account or connection it came through.
    const sourceName=id=>{const [kind,key]=String(id||'').split(':');
      if(kind==='google-ads'){const s=sources.find(x=>x.setup==='google_ads');return `${s?.title||'Google Ads'} · ${key==='form'?'Lead forms':'Local Services'}`;}
      if(kind==='email')return sources.find(x=>x.setup==='email_inbox')?.title||'Lead inbox';
      if(kind==='connection'){for(const s of sources){const item=s.items.find(i=>i.id===key);if(item)return item.name;}return 'Connection';}
      if(kind==='publication')return 'Imported by an app';
      return String(id||'');};
    const STATE_TONE={imported:'connected',failed:'attention',uncertain:'attention',rejected:'off',dismissed:'off'};
    // With a source open, its own deliveries only.
    const fromOpen=r=>{const s=openId&&sources.find(x=>x.id===openId);if(!s)return true;const [kind,key]=String(r.source_id||'').split(':');
      return s.setup==='google_ads'?kind==='google-ads':s.setup==='email_inbox'?kind==='email':kind==='connection'&&s.items.some(i=>i.id===key);};
    function paintDeliveries(){
      const area=root.querySelector('[data-lead-history]');
      area.innerHTML=items.filter(fromOpen).map(r=>`<div class="ic-row ls-delivery"><div class="ls-delivery-main"><div class="ls-item-title">${badge(STATE_TONE[r.state]||'muted',r.state)}<strong>${esc(sourceName(r.source_id))}</strong></div><p class="ls-meta" title="${esc(r.source_id)} · ${esc(r.external_id)}">Lead ${esc(r.external_id)} · ${esc(ago(r.updated_at))}${Number(r.attempts)>1?` · ${esc(r.attempts)} attempts`:''}</p>${r.reason?`<p class="ls-meta">${esc(r.reason)}</p>`:''}</div><div class="ls-item-actions">${r.project_id?`<button type="button" class="ls-btn" data-project="${esc(r.project_id)}">Open project</button>`:''}${r.state==='uncertain'?`<button type="button" class="ls-btn" data-review="${esc(r.id)}">Review</button>`:''}</div></div>`).join('')||`<p class="ls-meta ls-empty">${openId?'No deliveries from this source yet.':'No deliveries yet. Leads appear here as soon as a source sends one.'}</p>`;
      if(next)area.insertAdjacentHTML('beforeend','<button type="button" class="ls-btn" data-more>Load more</button>');
      area.querySelector('[data-more]')?.addEventListener('click',()=>refresh(true));
      area.querySelectorAll('[data-project]').forEach(b=>b.onclick=()=>window.FirstMateProjectWindows?.open({id:b.dataset.project}));
      area.querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{
        const row=b.closest('.ic-row');
        if(row.querySelector('[data-review-form]'))return;
        row.insertAdjacentHTML('beforeend','<form data-review-form><label>Outcome<select name="decision"><option value="imported">Project and workflow verified</option><option value="dismissed">Dismiss delivery</option></select></label><label>Review note<input name="note" required maxlength="1000"></label><div class="ls-actions"><button type="submit" class="ls-btn primary">Save review</button><button type="button" class="ls-btn" data-cancel>Cancel</button></div></form>');
        const form=row.querySelector('[data-review-form]');form.querySelector('[data-cancel]').onclick=()=>form.remove();
        form.onsubmit=async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));
          try{const response=await fetch(`/v1/email/organizations/${enc(orgId)}/lead-deliveries/${enc(b.dataset.review)}/review`,{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-platform-csrf':csrfToken()},body:JSON.stringify(values)});if(!response.ok)throw new Error((await response.json()).message||'Review failed.');await refresh();}catch(error){area.textContent=error.message;}
        };
      });
    }
    async function refresh(more=false){
      const n=++generation,area=root.querySelector('[data-lead-history]');
      try{
        const response=await fetch(`/v1/email/organizations/${enc(orgId)}/branch/${enc(branchId)}/lead-import/deliveries?limit=25${more&&next?'&after='+enc(next):''}`,{credentials:"include"});
        const data=await response.json();if(!response.ok)throw new Error(data.message||'Could not load deliveries.');
        if(disposed||n!==generation||!area.isConnected)return;
        items=more?[...items,...data.items]:data.items;next=data.next;
        paintDeliveries();
      }catch(error){if(!disposed&&n===generation&&area.isConnected)area.textContent=error.message;}
    }
    root.querySelector('[data-history-refresh]').onclick=()=>refresh();
    const onConnectionUpdated=()=>{loadSources();refresh();};
    window.addEventListener('fm:connection-updated',onConnectionUpdated);
    await loadSources();
    await refresh();
    const controller={destroy(){disposed=true;generation++;openController?.destroy();assistant?.destroy();detailController?.destroy();window.removeEventListener('fm:connection-updated',onConnectionUpdated);remounted?.then(c=>c.destroy());},
      refresh:()=>remounted?remounted.then(c=>c.refresh()):Promise.all([loadSources(),refresh()]),open:id=>openSource(id)};
    return controller;
  }
  // ── Social networks that post for the organization (social/publishers.ts) ───────────────────────────────────────
  // One panel per network, keyed by channel: (host,{orgId,channel}) -> {destroy,refresh}, drawn with connectionPanel.
  // The Settings row and the widget (`social_<channel>`) open it.
  const SOCIAL_PANELS=new Map();
  // Google Business Profile and YouTube (integrations/google-social.ts): one account of each, signed in through Google
  // with only that network's permission; the person picks the location or channel, then the defaults posts use.
  const GOOGLE_SOCIAL={
    google:{title:"Google Business Profile",mark:"google",thing:"location",things:"locations",about:"Posts from Social posts appear on your Business Profile in Google Search and Maps as updates: the text, one photo and a button you choose. Google may take a few minutes to show a post and can turn one down under its content rules."},
    youtube:{title:"YouTube",mark:"youtube",thing:"channel",things:"channels",about:"Videos from Social posts are uploaded to your YouTube channel with the post's title and text as the description. Uploads are unlisted unless you choose otherwise, here or on the post."},
  };
  const GBP_BUTTONS=[["NONE","No button"],["LEARN_MORE","Learn more"],["BOOK","Book"],["ORDER","Order online"],["SHOP","Buy"],["SIGN_UP","Sign up"],["CALL","Call now"]];
  const YT_PRIVACY=[["unlisted","Unlisted: only people with the link"],["public","Public"],["private","Private: only you"]];
  async function googleSocialCall(orgId,channel,method,path,body){
    const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/google-social/${enc(channel)}${path}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":csrfToken()}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.message||result.error||"The request failed.");
    return result;
  }
  function mountGoogleSocial(host,{orgId,channel}){
    const info=GOOGLE_SOCIAL[channel],call=(m,p,b)=>googleSocialCall(orgId,channel,m,p,b);
    const panel=connectionPanel(host,{mark:serviceMark(info.mark),title:info.title,about:info.about});
    const body=panel.body,status=(m,e)=>panel.note(m,e);
    let state=null,disposed=false,choosing=false;
    const act=async(button,label,work)=>{const done=busyButton(button,label);status("");try{await work();}catch(error){status(error.message,true);}finally{done();}};
    const openGoogle=url=>{const w=window.open(url,"fm-google-social","width=520,height=680");if(!w)location.assign(url);};
    const options=(list,value)=>list.map(([v,l])=>`<option value="${esc(v)}"${v===value?" selected":""}>${esc(l)}</option>`).join("");
    function render(){
      if(disposed||!host.isConnected)return;
      const a=state?.account,ready=!!state?.configured?.oauth;
      if(!a||a.status==="authorizing"){
        panel.setup(channel,{ready,connect:"data-gs-connect",error:a?.lastError||"",more:!a&&state?.samplesAllowed?[["data-gs-sample",`Try a sample ${info.thing}`]]:[]});
      }else if(a.status==="choose"||!a.chosen||choosing){
        const things=a.choices||[],unread=a.lastError&&!/^This Google account/.test(a.lastError)?a.lastError:"";
        panel.choose({title:`Choose your ${info.thing}`,who:{service:"Google",name:a.signedInAs,change:"data-gs-reauth"},none:unread?`Couldn't read your ${info.thing}s`:`No ${info.thing} found`,button:`Use this ${info.thing}`,selected:a.chosen?[a.chosen.id]:[],
          options:(a.choices||[]).map(c=>({id:c.id,name:c.title,detail:c.detail})),empty:channel==="youtube"?"This account has no YouTube channel. If your channel is a brand account, pick it when Google asks which account to use.":"This account manages no Business Profile locations. Sign in with the account that does.",error:unread,
          more:[...(things.length?[]:[...(unread?[["data-gs-choices","Try again"]]:[]),["data-gs-reauth","Use another Google account"]]),choosing&&a.chosen?["data-gs-cancel","Cancel"]:["data-gs-remove","Disconnect"]],
          onChoose:([choice],button)=>act(button,"Saving…",async()=>{state.account=(await call("PATCH","",{choice})).account;choosing=false;render();})});
      }else{
        const sample=a.mode==="sample",s=a.settings||{},key=a.reconnect?"signin":a.lastError?"problem":sample?"sample":"on";
        panel.set({status:STATES[key],progress:null,meta:"",alert:a.lastError?{tone:"error",html:`<span>${esc(a.lastError)}</span>`}:null,
          actions:`${a.reconnect?`<button type="button" class="ls-btn primary" data-gs-reauth>Sign in again</button>`:""}<button type="button" class="ls-btn danger" data-gs-remove>Disconnect</button>`});
        const needsUrl=!["NONE","CALL",""].includes(s.action||"");
        body.innerHTML=cxCard("Account",[cxItem({mark:cxAvatar(a.chosen.title),title:a.chosen.title,text:esc(a.chosen.detail||`Your ${info.title} ${info.thing}`)+cxVia(a.signedInAs),side:sample?"":`<button type="button" class="ls-btn" data-gs-choices>Change</button>`}),cxLastPost(a)])
          +`<form data-gs-form>${cxCard("New posts",channel==="google"?[
            cxItem({title:"Button",text:"Each post can choose its own",wide:true,side:`<select name="action" aria-label="Button on posts">${options(GBP_BUTTONS,s.action||"NONE")}</select>`}),
            cxItem({title:"Button opens",wide:true,attrs:`data-gs-url${needsUrl?"":" hidden"}`,side:`<input name="url" type="url" inputmode="url" placeholder="https://" aria-label="Button opens" value="${esc(s.url||"")}" maxlength="500">`})]
            :[cxItem({title:"Who can watch",text:"Each video can choose its own",wide:true,side:`<select name="privacy" aria-label="Who can watch">${options(YT_PRIVACY,s.privacy||"unlisted")}</select>`})])}</form>`;
      }
      const save=async patch=>{status("");try{state.account=(await call("PATCH","",patch)).account;status(SAVED);}catch(error){status(error.message,true);}render();};
      host.querySelector("[data-gs-connect]")?.addEventListener("click",e=>act(e.currentTarget,"Opening Google…",async()=>{const r=await call("POST","",{mode:"google"});await load();if(r.authorizeUrl)openGoogle(r.authorizeUrl);}));
      host.querySelector("[data-gs-sample]")?.addEventListener("click",e=>act(e.currentTarget,"Connecting…",async()=>{await call("POST","",{mode:"sample"});await load();}));
      host.querySelector("[data-gs-reauth]")?.addEventListener("click",e=>act(e.currentTarget,"Opening Google…",async()=>{openGoogle((await call("POST","/authorize",{})).url);}));
      host.querySelector("[data-gs-choices]")?.addEventListener("click",e=>act(e.currentTarget,"Reading Google…",async()=>{state.account=(await call("POST","/choices",{})).account;choosing=true;render();}));
      host.querySelector("[data-gs-cancel]")?.addEventListener("click",()=>{choosing=false;status("");render();});
      host.querySelector("[data-gs-remove]")?.addEventListener("click",e=>act(e.currentTarget,"Disconnecting…",async()=>{
        if(!await cxConfirm(`FirstMate stops posting to ${info.title}. Posts already published stay there.`,`Disconnect ${info.title}`))return;
        await call("DELETE","");choosing=false;await load();}));
      const form=body.querySelector("[data-gs-form]");
      form?.querySelector("[name=privacy]")?.addEventListener("change",e=>save({settings:{privacy:e.target.value}}));
      form?.querySelector("[name=action]")?.addEventListener("change",e=>{const v=e.target.value,needsUrl=!["NONE","CALL"].includes(v);form.querySelector("[data-gs-url]").hidden=!needsUrl;const url=form.querySelector("[name=url]").value.trim();if(!needsUrl||url)save({settings:{action:v,...(needsUrl?{url}:{})}});else{status("Add the web address the button opens.");form.querySelector("[name=url]").focus();}});
      form?.querySelector("[name=url]")?.addEventListener("change",e=>{const url=e.target.value.trim(),action=form.querySelector("[name=action]").value;if(url&&!/^https:\/\//.test(url)){status("Use a web address that starts with https://",true);return;}save({settings:{action,url}});});
    }
    async function load(){
      try{state=await call("GET","");}catch(error){state=state||{};status(error.message,true);}
      render();
    }
    const onMessage=e=>{if(e.origin===location.origin&&/^fm-app-google-/.test(String(e.data?.type||""))){choosing=false;load();}};
    window.addEventListener("message",onMessage);
    body.innerHTML='<p class="ls-meta">Loading…</p>';load();
    return {destroy(){disposed=true;window.removeEventListener("message",onMessage);},refresh:load};
  }
  SOCIAL_PANELS.set("google",mountGoogleSocial);
  SOCIAL_PANELS.set("youtube",mountGoogleSocial);
  // Facebook, Instagram and Threads are one connection and one screen (mountMeta).
  const META_CHANNELS=["facebook","instagram","threads"];
  for(const channel of META_CHANNELS)SOCIAL_PANELS.set(channel,(host,{orgId})=>mountMeta(host,{orgId}));
  // ── One connection on its own: the widget connections.connection (platform-widgets/connection-widgets.js) ─────────
  // `connection` is google_calendar, quickbooks, google_ads, a lead source with a connection of its own
  // (facebook_lead_ads) or the id of a connection made with the assistant. Settings opens a connection through the widget
  // too, so the page and an assistant conversation show the same thing.
  const LEAD_CONNECTIONS=new Set(["facebook_lead_ads"]);
  const currentBranch=()=>String(window.Portal?.branchModules?.currentBranchId?.()||window.__APP?.userBranchId||"default").trim()||"default";
  async function mountConnection(host,{orgId,connection,branchId}={}){
    host.replaceChildren();
    if(connection in CALENDAR_SERVICES)return mountCalendarSync(host,{orgId,service:connection});
    if(connection==="quickbooks")return mountQuickBooks(host,{orgId});
    if(connection==="meta")return mountMeta(host,{orgId});
    if(connection==="google_ads")return mountGoogleAds(host,{orgId,branchId:branchId||currentBranch()});
    if(LEAD_CONNECTIONS.has(connection))return mountLeadSource(host,{orgId,branchId:branchId||currentBranch(),source:connection});
    const social=/^social_([a-z]+)$/.exec(connection||"");
    if(social&&SOCIAL_PANELS.has(social[1]))return SOCIAL_PANELS.get(social[1])(host,{orgId,channel:social[1]});
    return mount(host,{orgId,connectionId:connection,embedded:true});
  }
  /** Mounts the widget when the widget runtime is on the page, else the same view directly. Returns {destroy, refresh}. */
  function mountConnectionWidget(host,{orgId,connection}){
    const W=window.FirstMateWidgets;
    if(W?.mount&&window.FirstMateConnectionWidgets){
      const handle=W.mount(host,{id:"connections.connection",version:"1",target:{scope:"organization",organizationId:orgId},config:{connection}},{surface:"settings",target:{scope:"organization",organizationId:orgId}});
      return {destroy:()=>handle.destroy?.(),refresh:()=>handle.refresh?.()};
    }
    let inner=null,gone=false;
    Promise.resolve(mountConnection(host,{orgId,connection})).then(c=>{inner=c;if(gone)c?.destroy?.();}).catch(error=>{host.innerHTML=`<p class="ls-error">${esc(error.message)}</p>`;});
    return {destroy(){gone=true;inner?.destroy?.();},refresh:()=>inner?.refresh?.()};
  }
  // LinkedIn, X and TikTok (integrations/social/): one account per network, signed in through FirstMate's app for that
  // network. LinkedIn asks which company Page posts go to; X and TikTok post as the account that signed in.
  const SOCIAL_ACCOUNTS={
    linkedin:{about:"Posts from Social posts go to the LinkedIn company Page you choose, with their photos or video. You must be an administrator of the Page."},
    x:{about:"Posts from Social posts go to your X account as posts, with up to four photos or one video."},
    tiktok:{about:"Videos from Social posts are posted to your TikTok account with the post's text as the caption. Photo posts are still shared from the TikTok app."},
  };
  async function socialAccountCall(orgId,channel,method,body){
    const response=await fetch(`/v1/integrations/organizations/${enc(orgId)}/social/${enc(channel)}`,{method,credentials:"same-origin",headers:{...(body!==undefined?{"Content-Type":"application/json"}:{}),...(method!=="GET"?{"X-CSRF-Token":csrfToken()}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.message||"Could not complete this request.");
    return result;
  }
  function mountSocialAccount(host,{orgId,channel}){
    const info=SOCIAL_ACCOUNTS[channel],call=(m,b)=>socialAccountCall(orgId,channel,m,b);
    const names={linkedin:"LinkedIn",x:"X",tiktok:"TikTok"},name=names[channel]||channel;
    const panel=connectionPanel(host,{mark:serviceMark(channel),title:name,about:info.about});
    const body=panel.body,status=(m,e)=>panel.note(m,e);
    let state=null,disposed=false,choosing=false;
    const act=async(button,label,work)=>{const done=busyButton(button,label);status("");try{await work();}catch(error){status(error.message,true);}finally{done();}};
    const open=url=>{const w=window.open(url,`fm-social-${channel}`,"width=560,height=720");if(!w)location.assign(url);};
    function render(){
      if(disposed||!host.isConnected)return;
      const a=state?.account,ready=!!state?.configured,noun=state?.accountNoun||"account";
      if(!a||a.status==="disconnected"||a.status==="authorizing"){
        panel.setup(channel,{ready,connect:"data-sa-connect",know:state?.limits||"",error:a?.lastError||""});
      }else if(a.status==="choose"||choosing){
        panel.choose({title:`Choose your ${noun}`,who:{service:name,name:a.signedInAs,change:"data-sa-connect"},none:`No ${noun} found`,button:`Use this ${noun.split(" ").pop()}`,selected:a.accountId?[a.accountId]:[],
          options:(a.choices||[]).map(c=>({id:c.id,name:c.name})),empty:`This sign-in has no ${noun}.`,
          more:[...((a.choices||[]).length?[]:[["data-sa-connect",`Use another ${name} account`]]),choosing?["data-sa-cancel","Cancel"]:["data-sa-remove","Disconnect"]],
          onChoose:([accountId],button)=>act(button,"Saving…",async()=>{state.account=(await call("PATCH",{accountId})).account;choosing=false;render();})});
      }else{
        const key=a.reconnect?"signin":a.lastError?"problem":"on";
        panel.set({status:STATES[key],progress:null,meta:"",
          alert:a.lastError?{tone:"error",html:`<span>${esc(a.lastError)}</span>`}:state?.limits?{tone:"attention",html:`<span>${esc(state.limits)}</span>`}:null,
          actions:`${a.reconnect?`<button type="button" class="ls-btn primary" data-sa-connect>Sign in again</button>`:""}<button type="button" class="ls-btn danger" data-sa-remove>Disconnect</button>`});
        body.innerHTML=cxCard("Account",[cxItem({mark:cxAvatar(a.accountName),title:a.accountName,text:`Your ${esc(name)} ${esc(noun)}${a.accountUrl?` · <a href="${esc(a.accountUrl)}" target="_blank" rel="noopener">View</a>`:""}`,
          side:(a.choices||[]).length>1?`<button type="button" class="ls-btn" data-sa-change>Change</button>`:""}),cxLastPost(a)]);
      }
      host.querySelector("[data-sa-change]")?.addEventListener("click",()=>{choosing=true;status("");render();});
      host.querySelector("[data-sa-cancel]")?.addEventListener("click",()=>{choosing=false;status("");render();});
      host.querySelectorAll("[data-sa-connect]").forEach(b=>b.addEventListener("click",e=>act(e.currentTarget,`Opening ${name}…`,async()=>{const r=await call("POST");await load();if(r.authorizeUrl)open(r.authorizeUrl);})));
      host.querySelector("[data-sa-remove]")?.addEventListener("click",e=>act(e.currentTarget,"Disconnecting…",async()=>{
        if(!await cxConfirm(`FirstMate stops posting to ${name}. Posts already published stay there.`,`Disconnect ${name}`))return;
        await call("DELETE");choosing=false;await load();}));
    }
    async function load(){
      try{state=await call("GET");}catch(error){state=state||{};status(error.message,true);}
      render();
    }
    const onMessage=e=>{if(e.origin===location.origin&&String(e.data?.type||"").startsWith(`fm-app-${channel}-`)){choosing=false;load();if(/-error$/.test(e.data.type))status(`${name} was not connected. Try again.`,true);}};
    window.addEventListener("message",onMessage);
    body.innerHTML='<p class="ls-meta">Loading…</p>';load();
    return {destroy(){disposed=true;window.removeEventListener("message",onMessage);},refresh:load};
  }
  for(const channel of Object.keys(SOCIAL_ACCOUNTS))SOCIAL_PANELS.set(channel,mountSocialAccount);
  window.FirstMateLeadSources = { mountPage: mountLeadSources, mountSource: mountLeadSource, read: readLeadSources, styles };
  async function agentLibrary() {
    if (!await loadScript("/libraries/apps/settings/api-agents.js?v=20261219-mcp", () => !!window.FirstMateApiAgents)) throw Error("Could not load API & agents.");
    return window.FirstMateApiAgents;
  }
  async function mountAgents(host,{orgId}) {
    const lib = await agentLibrary();
    if (!await loadScript("/libraries/api-access/agent-setup.js?v=20261219-mcp", () => !!window.FirstMateAgentSetup)) throw Error("Could not load setup instructions.");
    const panel = connectionPanel(host,{mark:serviceMark("api_access"),title:"API & agents"});
    return lib.mount(panel.body,{orgId,ui:{panel,card:cxCard,item:cxItem}});
  }
  window.FirstMateConnections = { mountAgents, mount, mountCredential, mountLeadSources, mountLeadSource, mountConnection, mountConnectionWidget, request, services: SERVICES, socialPanels: SOCIAL_PANELS };
})();


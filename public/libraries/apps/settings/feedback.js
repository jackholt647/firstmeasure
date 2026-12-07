(function(root){
  'use strict';
  function readPlatformCsrfToken(){
    const sessionName = String(window.__APP?.platformSessionCookieName || 'fm_platform_session').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    const prefix = sessionName + '_csrf=';
    const value = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
    try { return value ? decodeURIComponent(value.slice(prefix.length)) : ''; }
    catch { return ''; }
  }

  // The settings shell and standalone app both load this shared bundle.
  if (root.FirstMateFeedbackSettings) return;

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = (...values) => String(values.find((value) => value != null && String(value).trim()) ?? '').trim();
  const controllers = new WeakMap();
  /**
   * An (i) holding a heading's explanation, so the screens are not paragraphs of text (FM-548). Hover shows it on a
   * desktop; a tap opens and closes it (onTip in mount). It hangs from the left edge of its `.fb-tip-host`.
   * `html` is already escaped (PlatformLanguage.htmlText).
   */
  const hint = (html) => html ? `<button type="button" class="fb-hint" data-fb-tip aria-expanded="false" aria-label="${html}"><i class="fas fa-circle-info" aria-hidden="true"></i><span class="fb-hint-tip" role="tooltip">${html}</span></button>` : '';

  // Copy in the platform language (new wording, new keys: the catalog's English beats an inline fallback).
  const t = (key, fallback) => globalThis.PlatformLanguage?.text("settings", key, fallback) ?? fallback;
  const th = (key, fallback) => globalThis.PlatformLanguage?.htmlText("settings", key, fallback) ?? esc(fallback);
  const CHANNELS = ['sms', 'email', 'portal'];
  const channelLabel = (key) => key === 'sms' ? t('feedback_channel_text', 'Text') : key === 'email' ? t('feedback_channel_email', 'Email') : t('feedback_channel_portal', 'Portal');
  // The shared header and tab strip (AppChrome, drawn by AppSlots: docs/architecture/app-groups-and-headers.md).
  const sharedChrome = () => root.AppChrome?.header && root.AppChrome?.tabStrip
    ? { header:root.AppChrome.header, strip:root.AppChrome.tabStrip }
    : root.AppSlots?.chrome ? { header:root.AppSlots.chrome.headerHtml, strip:root.AppSlots.chrome.tabStripHtml } : null;
  const VIEWS = () => [
    { id:'delivery', title:t('feedback_tab_delivery', 'Delivery'), icon:'fa-paper-plane' },
    { id:'workflow', title:t('feedback_tab_workflow', 'Workflow'), icon:'fa-route' },
    { id:'responses', title:t('feedback_tab_responses', 'Responses'), icon:'fa-comments' }
  ];
  // A row of choices as the platform's segmented control.
  const segmented = (attribute, selected, items, className = '') => `<div class="fb-segmented ${className}" role="group">${items.map((item) => `<button type="button" ${attribute}="${esc(item.id)}" aria-pressed="${item.id === selected}">${item.icon ? `<i class="fas ${esc(item.icon)}" aria-hidden="true"></i>` : ''}<span>${esc(item.label)}</span></button>`).join('')}</div>`;

  const DESTINATION_PRESETS = [
    { id:'google', label:(globalThis.PlatformLanguage?.text("settings","m_de640c90c8d483","Google") ?? "Google"), icon:'fab fa-google', hint:'https://search.google.com/local/writereview?placeid=…' },
    { id:'facebook', label:(globalThis.PlatformLanguage?.text("settings","m_6050c1a64ac2c3","Facebook") ?? "Facebook"), icon:'fab fa-facebook', hint:'https://www.facebook.com/yourpage/reviews' },
    { id:'yelp', label:(globalThis.PlatformLanguage?.text("settings","m_f68aee335cdec2","Yelp") ?? "Yelp"), icon:'fab fa-yelp', hint:'https://www.yelp.com/biz/your-business' },
    { id:'bbb', label:(globalThis.PlatformLanguage?.text("settings","m_28e8ec64f85ab0","BBB") ?? "BBB"), icon:'fas fa-shield-halved', hint:'https://www.bbb.org/…/customer-reviews' },
    { id:'custom', label:(globalThis.PlatformLanguage?.text("settings","m_cb6d9694bc5c14","Custom link") ?? "Custom link"), icon:'fas fa-star', hint:'https://…' }
  ];

  const MERGE_TAGS = [
    { tag:'{{customer_first_name}}', label:(globalThis.PlatformLanguage?.text("settings","m_ed956bd0cbfa79","First name") ?? "First name") },
    { tag:'{{customer_name}}', label:(globalThis.PlatformLanguage?.text("settings","m_38ccbd6c134964","Full name") ?? "Full name") },
    { tag:'{{company_name}}', label:(globalThis.PlatformLanguage?.text("settings","m_500872d3c049f6","Company") ?? "Company") },
    { tag:'{{project_title}}', label:(globalThis.PlatformLanguage?.text("settings","m_aaebd7ccba0b30","Project") ?? "Project") },
    { tag:'{{link}}', label:(globalThis.PlatformLanguage?.text("settings","m_59c139649e7fda","Feedback link") ?? "Feedback link") }
  ];

  function injectCss(){
    if (document.getElementById('fmFeedbackSettingsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmFeedbackSettingsCss';
    style.textContent = `
      /* Sized by the room the page gets, never the screen (layout-by-available-space): the docked assistant can take 400px
         of a wide window. fbroot is the whole page, fbcol the settings column beside the preview. */
      .fb-root{color:#17212b;container:fbroot/inline-size}.fb-root *{box-sizing:border-box}.fb-root>.fb-loading{min-height:620px}
      .fb-loading{display:grid;place-items:center;min-height:420px;color:#667085;font-size:12px;font-weight:850}
      .fb-error{border:1px solid #fecdca;border-radius:10px;background:#fef3f2;padding:14px;color:#b42318;font-size:12px;font-weight:800}
      .fb-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}
      .fb-head-copy h3{margin:0;font-size:24px;line-height:1.15;letter-spacing:-.02em;display:flex;align-items:center;gap:11px}
      .fb-head-icon{display:grid;place-items:center;width:40px;height:40px;border-radius:11px;background:var(--primary-readable,var(--primary,#d93025));color:#fff;font-size:16px;flex:0 0 auto}
      /* The platform's segmented control (the desktop tab strip, My Contacts' view switch): joined bordered buttons, the
         chosen one tinted with the primary colour. Every Feedback toggle is one. */
      .fb-segmented{display:inline-flex;align-items:stretch;max-width:100%;min-height:38px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;overflow:hidden;flex:none}
      .fb-segmented>button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:0;margin:0;padding:0 14px;border:0;border-right:1px solid #eaecf0;border-radius:0;background:#fff;color:#667085;font:inherit;font-size:12px;font-weight:900;line-height:1.2;white-space:nowrap;cursor:pointer}
      .fb-segmented>button:last-child{border-right:0}
      .fb-segmented>button:hover{background:#f8fafc;color:#344054}
      .fb-segmented>button[aria-pressed=true]{background:#fff linear-gradient(rgba(var(--primary-rgb,217,48,37),.1),rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-segmented>button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      .fb-segmented.fill{display:flex;width:100%}.fb-segmented.fill>button{flex:1 1 0}
      .fb-tabs{margin:16px 0}
      .fb-layout{display:grid;grid-template-columns:minmax(0,1fr) clamp(240px,36%,360px);gap:20px;align-items:start}
      .fb-col{display:grid;grid-template-columns:1fr;gap:14px;min-width:0;align-items:start;container:fbcol/inline-size}
      .fb-card{border:1px solid #e4e7ec;border-radius:14px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.04);padding:18px;min-width:0}
      .fb-card.wide{grid-column:1/-1}
      .fb-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:4px}
      .fb-card-head strong{font-size:13.5px;color:#101828;display:flex;align-items:center;gap:8px}
      .fb-card-head strong i{color:var(--primary-readable,var(--primary,#d93025));font-size:12px}
      .fb-field{margin-top:14px;min-width:0}
      .fb-field label{display:block;font-size:10px;font-weight:950;letter-spacing:.06em;text-transform:uppercase;color:#667085;margin-bottom:6px}
      .fb-field input[type=text], .fb-field input[type=url], .fb-field textarea{width:100%;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:10px 12px;color:#344054;font:700 12.5px/1.5 inherit;outline:0;resize:vertical}
      .fb-field input:focus, .fb-field textarea:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}
      .fb-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
      .fb-tag{appearance:none;border:1px solid rgba(var(--primary-rgb,217,48,37),.28);border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.05);padding:4px 9px;color:var(--primary-readable,var(--primary,#d93025));font:850 10px/1.2 inherit;cursor:pointer}
      .fb-tag:hover{background:rgba(var(--primary-rgb,217,48,37),.11)}
      .fb-pills{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
      .fb-pill{appearance:none;display:inline-flex;align-items:center;gap:8px;border:1.5px solid #e4e7ec;border-radius:11px;background:#fff;padding:10px 14px;color:#475467;font:850 12px/1 inherit;cursor:pointer;transition:border-color .13s ease,box-shadow .13s ease}
      .fb-pill i{font-size:12px}
      .fb-pill.on{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.08)}
      .fb-choice-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px;margin-top:14px}.fb-choice{appearance:none;display:flex;align-items:center;gap:10px;border:1.5px solid #e4e7ec;border-radius:12px;background:#fff;padding:12px;text-align:left;color:#475467;cursor:pointer;transition:.14s ease}.fb-choice:hover{border-color:#cbd3dd;transform:translateY(-1px)}.fb-choice.on{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.045);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.07)}.fb-choice .choice-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:#f2f4f7;color:#667085;flex:0 0 auto}.fb-choice.on .choice-icon{background:var(--primary-readable,var(--primary,#d93025));color:#fff}.fb-choice b{display:block;font-size:12px;color:#101828}.fb-choice .check{margin-left:auto;color:var(--primary-readable,var(--primary,#d93025));font-size:12px}.fb-choice[aria-disabled=true]{cursor:not-allowed;background:#f9fafb;border-color:#eaecf0;color:#98a2b3}.fb-choice[aria-disabled=true]:hover{transform:none;border-color:#eaecf0}.fb-choice[aria-disabled=true] b{color:#98a2b3}.fb-choice[aria-disabled=true] .check{color:#98a2b3}
      .fb-trigger-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:14px}.fb-trigger{appearance:none;display:flex;align-items:center;gap:10px;border:1px solid #e4e7ec;border-radius:11px;background:#fff;padding:12px;text-align:left;cursor:pointer;color:#475467}.fb-trigger:hover{border-color:#cbd3dd}.fb-trigger.on{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.045);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.07)}.fb-trigger i{width:20px;text-align:center;color:#98a2b3}.fb-trigger.on i{color:var(--primary-readable,var(--primary,#d93025))}.fb-trigger b{display:block;color:#101828;font-size:12px}
      .fb-message-list{display:grid;gap:12px}.fb-message-card{border:1px solid #e4e7ec;border-radius:14px;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.04);padding:17px;transition:opacity .16s ease,background .16s ease}.fb-message-card.off{background:#f5f6f8;border-color:#e7eaee;box-shadow:none;opacity:.62}.fb-message-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.fb-message-title{display:flex;align-items:center;gap:9px}.fb-message-title .icon{display:grid;place-items:center;width:31px;height:31px;border-radius:9px;background:#f2f4f7;color:#475467;font-size:11px}.fb-message-title b{font-size:12.5px;color:#101828}.fb-channel-state{display:inline-flex;align-items:center;gap:5px;border-radius:999px;background:#ecfdf3;color:#067647;padding:4px 8px;font-size:8.5px;font-weight:950;text-transform:uppercase;letter-spacing:.04em}.fb-channel-state.off{background:#e9edf2;color:#667085}.fb-message-card.off input,.fb-message-card.off textarea,.fb-message-card.off button{cursor:not-allowed}
      .fb-message-tabs{margin:0 0 16px}.fb-message-card.off .fb-message-tabs button{cursor:pointer}
      .fb-mode{margin-top:12px}
      .fb-threshold{display:flex;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap}
      .fb-threshold-stars{display:inline-flex;gap:3px}
      .fb-tstar{appearance:none;border:0;background:transparent;padding:2px;cursor:pointer;font-size:20px;color:#e4e7ec;transition:transform .1s ease,color .12s ease;line-height:1}
      .fb-tstar.lit{color:#f6b83c}
      .fb-tstar:hover{transform:scale(1.15)}
      .fb-threshold-note{color:#667085;font-size:11.5px;font-weight:750}
      .fb-dest{display:flex;align-items:center;gap:9px;border:1px solid #e4e7ec;border-radius:11px;background:#fbfcfd;padding:9px 10px;margin-top:9px}
      .fb-dest-icon{display:grid;place-items:center;width:30px;height:30px;border-radius:8px;background:#fff;border:1px solid #e4e7ec;color:#475467;font-size:12px;flex:0 0 auto}
      .fb-dest-fields{flex:1;display:grid;grid-template-columns:130px minmax(0,1fr);gap:7px;min-width:0}
      .fb-dest-fields input{width:100%;border:1px solid #d8dde4;border-radius:8px;background:#fff;padding:7px 9px;color:#344054;font:750 11.5px/1.3 inherit;outline:0;min-width:0}
      .fb-dest-fields input:focus{border-color:var(--primary-readable,var(--primary,#d93025))}
      .fb-dest-remove{appearance:none;border:0;background:transparent;color:#98a2b3;cursor:pointer;font-size:12px;padding:6px;border-radius:7px;flex:0 0 auto}
      .fb-dest-remove:hover{color:#b42318;background:#fef3f2}
      .fb-dest-add{display:flex;gap:6px;flex-wrap:wrap;margin-top:11px}
      .fb-dest-add button{appearance:none;display:inline-flex;align-items:center;gap:7px;min-height:34px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;padding:0 11px;color:#475467;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
      .fb-dest-add button:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 14px}
      @container fbcol (max-width:520px){.fb-grid2{grid-template-columns:1fr}}
      .fb-empty{border:1px dashed #ccd4dd;border-radius:10px;padding:16px;text-align:center;color:#7b8794;font-size:11px;font-weight:800;margin-top:12px}
      /* Responses tab */
      .fb-resp-wrap{display:grid;gap:14px}
      .fb-stats{display:grid;grid-template-columns:repeat(5,1fr);gap:10px}
      .fb-stat{border:1px solid #e4e7ec;border-radius:13px;background:#fff;padding:14px 15px;box-shadow:0 1px 3px rgba(16,24,40,.04)}
      .fb-stat b{display:block;font-size:22px;letter-spacing:-.02em;color:#101828}
      .fb-stat b .max{color:#98a2b3;font-size:12px;font-weight:800}
      .fb-stat span{display:block;margin-top:3px;color:#667085;font-size:9.5px;font-weight:900;letter-spacing:.05em;text-transform:uppercase}
      .fb-stat.alert b{color:#b42318}
      .fb-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
      .fb-search{position:relative;flex:1;min-width:220px}
      .fb-search i{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:#98a2b3;font-size:11px}
      .fb-search input{width:100%;border:1px solid #d0d5dd;border-radius:11px;background:#fff;padding:10px 12px 10px 32px;color:#344054;font:750 12px/1.4 inherit;outline:0}
      .fb-search input:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}
      .fb-filters{display:flex;gap:5px;flex-wrap:wrap}
      .fb-chip{appearance:none;border:1px solid #e4e7ec;border-radius:999px;background:#fff;padding:7px 12px;color:#667085;font:850 11px/1 inherit;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
      .fb-chip i{color:#f6b83c;font-size:9px}
      .fb-chip.on{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.06)}
      .fb-chip.attention i{color:#b42318}
      /* Responses rows: one list, a row per request (avatar, who + project + when, stars or where it stands, chips, comment) */
      .fb-resp-wrap{container-type:inline-size}
      .fb-stat b .max{display:inline;margin:0;font-size:12px;letter-spacing:0;text-transform:none}
      @container (max-width:640px){.fb-stats{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.fb-stat{padding:10px 11px;border-radius:11px}.fb-stat b{font-size:18px}.fb-stat span{font-size:8.5px}.fb-search{flex-basis:100%;min-width:0}}
      /* Beside the docked assistant there is still room for the five figures in one row. */
      @container (min-width:480px) and (max-width:640px){.fb-stats{grid-template-columns:repeat(5,minmax(0,1fr))}.fb-stat{padding:10px 9px}}
      .fb-rows{container-type:inline-size;display:grid;border:1px solid #eaecf0;border-radius:14px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04)}
      .fb-rows>.fb-empty{margin:0;border:0;border-radius:0}
      .fb-row{position:relative;display:grid;grid-template-columns:36px minmax(0,1fr);gap:12px;padding:13px 16px;border-top:1px solid #f2f4f7;cursor:pointer;outline:0;transition:background-color .14s ease;-webkit-tap-highlight-color:transparent}
      .fb-row:first-child{border-top:0}
      .fb-row:hover{background:#f9fafb}
      .fb-row:focus-visible{background:#f9fafb;box-shadow:inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.3)}
      .fb-row.attention{background:#fffbfa}
      .fb-row.attention:hover{background:#fef6f5}
      .fb-row.attention::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:#d92d20}
      .fb-row-av{width:36px;height:36px;border-radius:8px;display:grid;place-items:center;background:#eef2f7;color:#182230;font-size:13px;font-weight:1000;letter-spacing:.02em}
      .fb-row.attention .fb-row-av{background:#fee4e2;color:#b42318}
      .fb-row.waiting .fb-row-av{background:#f2f4f7;color:#667085}
      .fb-row-main{min-width:0;display:grid;gap:5px}
      .fb-row-head{display:flex;align-items:baseline;gap:8px;min-width:0}
      .fb-row-name{flex:0 1 auto;min-width:0;font-size:14px;font-weight:1000;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fb-row-proj{flex:0 1 auto;min-width:0;font-size:12.5px;font-weight:800;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fb-row-proj::before{content:'\\00b7';margin-right:8px;color:#c0c7d2}
      .fb-row-when{margin-left:auto;flex:0 0 auto;padding-left:8px;font-size:12px;font-weight:800;color:#98a2b3;white-space:nowrap}
      .fb-row-line{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;min-width:0}
      .fb-row-stars{display:inline-flex;gap:2px;font-size:12px;color:#e4e7ec}
      .fb-row-stars .lit{color:#f5a524}
      .fb-row.attention .fb-row-stars .lit{color:#d92d20}
      .fb-row-score{font-size:12px;font-weight:900;color:#475467;margin-left:-4px}
      .fb-row.attention .fb-row-score{color:#b42318}
      .fb-row-waiting{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:800;color:#667085}
      .fb-row-waiting i{font-size:11px;color:#98a2b3}
      .fb-row-chips{display:inline-flex;flex-wrap:wrap;gap:5px;min-width:0}
      .fb-rchip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border:1px solid #eaecf0;border-radius:6px;background:#f9fafb;color:#475467;font-size:11px;font-weight:850;white-space:nowrap}
      .fb-rchip i{font-size:10px;color:#98a2b3}
      .fb-rchip.alert{border-color:#fecdca;background:#fef3f2;color:#b42318}
      .fb-rchip.alert i{color:#d92d20}
      .fb-rchip.review{border-color:#d1e0ff;background:#eff4ff;color:#3538cd}
      .fb-rchip.review i{color:#444ce7}
      .fb-row-quote{margin:1px 0 0;color:#344054;font-size:13px;line-height:1.5;font-weight:600;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
      .fb-row.attention .fb-row-quote{color:#7a271a}
      .fb-row.open .fb-row-quote{display:block;-webkit-line-clamp:unset}
      .fb-row-timeline{list-style:none;margin:4px 0 0;padding:9px 0 2px;border-top:1px dashed #eaecf0;display:grid;gap:7px}
      .fb-row-timeline li{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:8px;align-items:center;font-size:12px;font-weight:750;color:#475467}
      .fb-row-timeline li i{font-size:10px;color:#98a2b3;text-align:center}
      .fb-row-timeline li.alert,.fb-row-timeline li.alert i{color:#b42318}
      .fb-row-timeline time{color:#98a2b3;font-weight:800;white-space:nowrap}
      @container (max-width:520px){
        .fb-row{grid-template-columns:32px minmax(0,1fr);gap:10px;padding:12px}
        .fb-row-av{width:32px;height:32px;font-size:12px}
        .fb-row-head{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1px 8px}
        .fb-row-name{grid-column:1;grid-row:1}
        .fb-row-proj{grid-column:1;grid-row:2;font-size:12px}
        .fb-row-proj::before{display:none}
        .fb-row-when{grid-column:2;grid-row:1;padding-left:0;font-size:11.5px}
        .fb-row-quote{-webkit-line-clamp:3}
        .fb-row-timeline li{grid-template-columns:16px minmax(0,1fr);gap:2px 8px}
        .fb-row-timeline time{grid-column:2;font-size:11px}
      }
      /* The preview: one component on Delivery and Workflow. A sticky column the height of the page's visible area (set
         from the scroller, sizePreview): the Text / Email / Portal switch on top, the phone filling the middle, the steps
         and Restart under it. */
      .fb-preview{position:sticky;top:0;height:var(--fb-preview-h,720px);min-height:420px;display:flex;flex-direction:column;align-items:center;gap:12px;min-width:0;container:fbpv/inline-size}
      .fb-phone{width:100%;flex:1 1 auto;min-height:0;max-height:820px;border:8px solid #17212b;border-radius:36px;background:#f7f8fa;overflow:hidden;box-shadow:0 18px 44px rgba(16,24,40,.18);display:flex;flex-direction:column}
      .fb-phone-notch{height:20px;background:#17212b;border-radius:0 0 12px 12px;width:46%;margin:0 auto;flex:0 0 auto}
      .fb-screen{flex:1;min-height:0;padding:18px 14px 22px;overflow:auto}
      .fb-pv-open{appearance:none;border:0;background:transparent;padding:0;font:inherit;text-align:inherit;cursor:pointer}
      .fb-preview>.fb-segmented{flex:none}
      .fb-screen{position:relative;scrollbar-width:thin}
      .fb-pv-stage{min-height:100%}
      .fb-pv-stage.fwd{animation:fbPvFwd .28s cubic-bezier(.2,.8,.2,1)}
      .fb-pv-stage.back{animation:fbPvBack .28s cubic-bezier(.2,.8,.2,1)}
      @keyframes fbPvFwd{from{opacity:0;transform:translateX(18px)}to{opacity:1;transform:none}}
      @keyframes fbPvBack{from{opacity:0;transform:translateX(-18px)}to{opacity:1;transform:none}}
      /* The steps: numbered dots on a track that fills up to the current one; each names its step in its tooltip. */
      .fb-pv-nav{flex:none;display:flex;align-items:center;gap:10px;width:100%}
      .fb-pv-steps{--fb-pv-progress:0;position:relative;flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:space-between;margin:0;padding:0;list-style:none}
      .fb-pv-steps::before,.fb-pv-steps::after{content:'';position:absolute;left:13px;top:50%;height:2px;margin-top:-1px;border-radius:2px;background:#e4e7ec;right:13px}
      .fb-pv-steps::after{right:auto;width:calc((100% - 26px) * var(--fb-pv-progress));background:var(--primary-readable,var(--primary,#d93025));transition:width .28s cubic-bezier(.2,.8,.2,1)}
      .fb-pv-steps>li{position:relative;z-index:1;display:flex}
      .fb-pv-step{appearance:none;display:grid;place-items:center;width:26px;height:26px;padding:0;border:1.5px solid #d0d5dd;border-radius:50%;background:#fff;color:#667085;font:inherit;font-size:11px;font-weight:800;line-height:1;cursor:pointer;transition:background-color .2s ease,border-color .2s ease,color .2s ease,transform .2s ease,box-shadow .2s ease}
      .fb-pv-step:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-pv-step.done{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-pv-step[aria-current=step]{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff);transform:scale(1.1);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.14)}
      .fb-pv-step:focus-visible,.fb-pv-restart:focus-visible,.fb-eye:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .fb-pv-restart{appearance:none;flex:none;display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 10px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#475467;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
      .fb-pv-restart:hover{background:#f8fafc;color:#101828}
      .fb-pv-stars.small{margin:10px 0 2px;gap:2px}.fb-pv-stars.small .fb-pv-star{font-size:14px}
      /* Workflow's sections: a question as the heading, the eye on the right shows that step in the preview. */
      .fb-wf-title{font-size:14.5px!important;line-height:1.35}
      .fb-wf-title>span{min-width:0}
      .fb-root .fb-wf-section>.fb-card-head{flex-wrap:nowrap;align-items:flex-start;margin-bottom:0}
      .fb-wf-section>.fb-card-head>.fb-wf-title{min-width:0;align-items:flex-start;padding-top:6px}
      .fb-wf-section>.fb-card-head>.fb-wf-title>i{margin-top:3px}
      .fb-eye{appearance:none;flex:none;display:grid;place-items:center;width:32px;height:32px;padding:0;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#667085;font-size:13px;cursor:pointer;transition:color .15s ease,border-color .15s ease,background-color .15s ease}
      .fb-eye:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05)}
      .fb-wf-section .fb-mode{margin-top:14px}
      @media(prefers-reduced-motion:reduce){.fb-pv-stage.fwd,.fb-pv-stage.back{animation:none}.fb-pv-steps::after,.fb-pv-step{transition:none}}
      .fb-pv-brand{display:flex;flex-direction:column;align-items:center;gap:8px;padding:6px 0 14px}
      .fb-pv-brand img{max-height:34px;max-width:150px;object-fit:contain}
      .fb-pv-brand .nm{font-size:11px;font-weight:900;color:#17212b}
      .fb-pv-card{background:#fff;border:1px solid #e8ebf0;border-radius:16px;padding:20px 15px;box-shadow:0 10px 26px rgba(16,24,40,.08);text-align:center}
      .fb-pv-card h4{margin:0;font-size:15px;letter-spacing:-.01em;color:#101828}
      .fb-pv-sub{margin:7px 0 0;color:#667085;font-size:10.5px;line-height:1.5;font-weight:650}
      .fb-pv-stars{display:flex;justify-content:center;gap:5px;margin:16px 0 5px}
      .fb-pv-star{appearance:none;border:0;background:transparent;padding:2px;cursor:pointer;font-size:23px;color:#e4e7ec;transition:transform .1s ease,color .12s ease;line-height:1}
      .fb-pv-star.lit{color:#f6b83c}
      .fb-pv-star:hover{transform:scale(1.18)}
      .fb-pv-hint{color:#98a2b3;font-size:8.5px;font-weight:900;letter-spacing:.06em;text-transform:uppercase}
      .fb-pv-textarea{width:100%;margin-top:12px;border:1px solid #d8dde4;border-radius:10px;background:#fbfcfd;padding:10px;min-height:54px;color:#98a2b3;font:650 10px/1.5 inherit;text-align:left}
      .fb-pv-cta{appearance:none;border:0;width:100%;margin-top:10px;border-radius:10px;background:var(--fb-pv-brand,var(--primary,#d93025));color:#fff;font:900 11px/1 inherit;padding:12px;letter-spacing:.01em;cursor:pointer}
      .fb-pv-check{width:44px;height:44px;margin:2px auto 12px;border-radius:50%;background:rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.12);display:grid;place-items:center;color:var(--fb-pv-brand,var(--primary,#d93025));font-size:17px}
      .fb-pv-dest{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1.5px solid #e4e7ec;border-radius:11px;background:#fff;padding:10px 12px;margin-top:8px;font:800 11px/1.2 inherit;color:#101828;text-align:left}
      .fb-pv-dest i.brand{color:#475467;font-size:11px}
      .fb-pv-dest .go{color:var(--fb-pv-brand,var(--primary,#d93025));font-size:11px}
      .fb-pv-note{margin-top:12px;color:#667085;font-size:9.5px;line-height:1.55;font-weight:650}
      .fb-pv-warn{margin-top:12px;border:1px dashed #f0c674;background:#fffaeb;border-radius:9px;padding:9px;color:#7a5200;font-size:9.5px;line-height:1.5;font-weight:750;text-align:left}
      /* SMS preview */
      .fb-sms-thread{padding:10px 4px}
      .fb-sms-from{text-align:center;color:#98a2b3;font-size:9px;font-weight:900;letter-spacing:.04em;margin-bottom:10px}
      .fb-sms-bubble{max-width:88%;border-radius:16px;border-bottom-left-radius:5px;background:#e9ebef;color:#17212b;padding:11px 13px;font:650 11.5px/1.55 inherit;white-space:pre-wrap;word-break:break-word}
      .fb-sms-link{display:inline-block;margin-top:2px;color:#1570cd;text-decoration:underline;word-break:break-all}
      .fb-sms-time{color:#98a2b3;font-size:8.5px;font-weight:800;margin:5px 0 0 6px}
      /* Email + portal previews are always available, even when their channel is off. */
      .fb-email{background:#fff;border:1px solid #e4e7ec;border-radius:13px;overflow:hidden;box-shadow:0 8px 22px rgba(16,24,40,.08)}
      .fb-email-bar{display:flex;align-items:center;gap:5px;background:#f2f4f7;border-bottom:1px solid #e4e7ec;padding:9px 11px}.fb-email-bar i{font-size:7px;color:#98a2b3}
      .fb-email-head{padding:12px 13px;border-bottom:1px solid #eef1f4}.fb-email-head b{display:block;color:#101828;font-size:11px;line-height:1.35}.fb-email-head span{display:block;color:#98a2b3;font-size:8.5px;font-weight:750;margin-top:5px}
      .fb-email-body{padding:15px 13px 18px;color:#344054;font:650 10.5px/1.6 inherit;white-space:pre-wrap;word-break:break-word}.fb-email-link{color:#1570cd;text-decoration:underline;word-break:break-all}
      .fb-portal-shell{background:#f4f6f8;border:1px solid #dfe4ea;border-radius:13px;overflow:hidden;min-height:330px}.fb-portal-head{display:flex;align-items:center;gap:8px;background:#fff;border-bottom:1px solid #e4e7ec;padding:12px}.fb-portal-head img{max-width:72px;max-height:22px}.fb-portal-head b{font-size:10px;color:#101828}.fb-portal-nav{display:flex;gap:12px;background:#fff;border-bottom:1px solid #e4e7ec;padding:0 12px 9px;color:#667085;font-size:8px;font-weight:850}.fb-portal-nav span:first-child{color:var(--fb-pv-brand,var(--primary,#d93025))}
      .fb-portal-content{padding:20px 12px}.fb-portal-project{margin:0 0 10px;color:#667085;font-size:8.5px;font-weight:850;text-transform:uppercase;letter-spacing:.05em}.fb-portal-card{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:13px;box-shadow:0 4px 14px rgba(16,24,40,.05)}.fb-portal-stars{color:#f6b83c;font-size:11px;letter-spacing:1px;white-space:nowrap}.fb-portal-copy{flex:1}.fb-portal-copy b{display:block;font-size:10px;color:#101828}.fb-portal-copy span{display:block;margin-top:3px;font-size:8.5px;color:#667085;line-height:1.4}.fb-portal-btn{border:0;font-family:inherit;cursor:pointer;border-radius:8px;background:var(--fb-pv-brand,var(--primary,#d93025));padding:8px;color:#fff;font-size:8px;font-weight:900;white-space:nowrap}
      /* Save bar */
      .fb-savebar{position:sticky;bottom:10px;grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid #e4e7ec;border-radius:13px;background:#fff;box-shadow:0 12px 30px rgba(16,24,40,.14);padding:11px 14px;opacity:0;pointer-events:none;transform:translateY(6px);transition:opacity .16s ease,transform .16s ease;z-index:5}
      .fb-savebar.show{opacity:1;pointer-events:auto;transform:none}
      .fb-savebar span{color:#475467;font-size:11.5px;font-weight:800}
      .fb-savebar .actions{display:flex;gap:8px}
      .fb-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;padding:0 14px;color:#344054;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
      .fb-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fb-btn.primary:hover{filter:brightness(1.06)}
      .fb-btn.primary:disabled{border-color:#e4e7ec;background:#e4e7ec;color:#98a2b3;cursor:default;filter:none}
      .fb-btn:not(.primary):hover{background:#f8fafc;color:#101828}
      /* Too little room for the preview beside the settings: it goes under them, at a phone's size. */
      @container fbroot (max-width:539px){.fb-layout{grid-template-columns:minmax(0,1fr)}.fb-preview{position:static;height:min(600px,calc(100vh - 140px));max-width:340px;margin:0 auto;width:100%}.fb-phone{border-width:6px;border-radius:28px}}
      /* (i) tips (hint): explanations live here, not in paragraphs (FM-548) */
      .fb-tip-host{position:relative}
      .fb-root .fb-hint{appearance:none;display:inline-grid;place-items:center;flex:none;width:26px;height:26px;margin:-6px 0;padding:0;border:0;border-radius:99px;background:none;color:#98a2b3;font:inherit;font-size:13px;cursor:help;vertical-align:middle}
      .fb-root .fb-hint i{color:inherit;font-size:inherit}
      .fb-root .fb-hint:hover,.fb-root .fb-hint[aria-expanded="true"]{color:#475467}
      .fb-hint:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:-2px}
      .fb-hint-tip{display:none;position:absolute;left:0;top:calc(100% + 6px);z-index:20;width:max-content;max-width:min(360px,100%);padding:8px 10px;border-radius:9px;background:#101828;color:#fff;font-size:12px;font-weight:600;line-height:1.45;letter-spacing:0;text-align:left;text-transform:none;white-space:normal;cursor:auto;box-shadow:0 8px 24px rgba(16,24,40,.18)}
      .fb-hint[aria-expanded="true"] .fb-hint-tip,.fb-hint:focus-visible .fb-hint-tip{display:block}
      @media(hover:hover){.fb-hint:hover .fb-hint-tip{display:block}}
      .fb-head-copy h3 .fb-hint{font-size:15px}
      /* Phone (FM-548). In the portal tab the portal's phone header already names the app, so the app's own
         heading goes; each view's intro repeats its sub-tab; option notes give way to labels. */
      @media(pointer:coarse){.fb-root .fb-hint{width:34px;height:34px;margin:-10px -4px;font-size:15px}}
      /* A narrow page (a phone, or beside the docked assistant): tighter spacing, full-width switches. */
      @container fbroot (max-width:600px){
        .fb-head-copy h3{font-size:19px;gap:9px}.fb-head-icon{width:32px;height:32px;border-radius:9px;font-size:13px}
        .fb-tabs{margin:12px 0}.fb-tabs>.fb-segmented{display:flex;width:100%}.fb-tabs>.fb-segmented>button{flex:1 1 0;padding:0 6px}
        .fb-layout,.fb-col,.fb-resp-wrap{gap:12px}
        .fb-resp-wrap{grid-template-columns:minmax(0,1fr)}
        .fb-savebar{padding:9px 10px}.fb-savebar:not(.show){display:none}
        .fb-savebar span{font-size:11px}
        .fb-btn{padding:10px 12px}
        .fb-filters{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;max-width:100%}.fb-filters::-webkit-scrollbar{display:none}
        .fb-chip{flex:none;white-space:nowrap}
      }
      /* A thin settings column: cards tighten, channels become tiles, fields and switches stack. */
      @container fbcol (max-width:440px){
        .fb-card,.fb-message-card{padding:14px;border-radius:12px}
        .fb-card-head{flex-wrap:wrap}
        .fb-trigger-grid{grid-template-columns:repeat(2,minmax(0,1fr));margin-top:12px}
        .fb-trigger{padding:11px 10px;align-items:center}
        .fb-message-tabs{margin:0 0 14px}
        .fb-segmented>button{padding:0 10px}
        .fb-dest-fields{grid-template-columns:1fr}
        .fb-mode{display:flex}.fb-mode>button{flex:1 1 0;padding:0 6px;white-space:normal}
        .fb-threshold{gap:6px 10px}
      }
      /* Channels as tiles (icon over label) once three in a row no longer fit side by side. */
      @container fbcol (max-width:520px){
        .fb-choice-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:12px}
        .fb-choice{position:relative;flex-direction:column;justify-content:center;gap:7px;padding:12px 6px;text-align:center}
        .fb-choice .check{position:absolute;top:6px;right:6px;margin:0}
      }
      @container fbcol (max-width:300px){.fb-trigger-grid{grid-template-columns:1fr}}
      /* A slim preview beside a thin page: the rating page's stars fit the phone. */
      @container fbpv (max-width:280px){.fb-pv-stars{gap:2px}.fb-pv-star{font-size:19px}.fb-screen{padding:16px 10px 20px}.fb-pv-restart{width:32px;padding:0;justify-content:center}.fb-pv-restart>span{display:none}.fb-pv-nav{gap:8px}}
    `;
    document.head.appendChild(style);
  }

  function mount(host, options = {}){
    if (!host || host.dataset.feedbackMounted === '1') return;
    host.dataset.feedbackMounted = '1';
    injectCss();

    const orgId = String(options.orgId || '').trim();
    const branchId = String(options.branchId || 'default').trim() || 'default';
    const toast = options.showToast || (() => {});

    const initialTab = ['delivery','workflow','responses'].includes(options.initialView) ? options.initialView : 'delivery';
    const state = {
      tab:initialTab,        // 'delivery' | 'workflow' | 'responses'
      settings:null,
      revision:0,
      saved:'',
      totals:null,
      requests:[],
      query:'',
      filter:'all',          // 'all' | 'attention' | 'awaiting' | '1'..'10'
      available:{ sms:true, email:true, portal:true }, // the channels this organization has (the settings API's available_channels)
      previewTab:'sms',      // the channel previewed: 'sms' | 'email' | 'portal'
      previewStep:initialTab === 'workflow' ? 'rating' : 'message', // a previewSteps id: Delivery opens on the message, Workflow on the rating page
      previewRating:0,       // the rating the follow-up and closing steps show
      saving:false
    };
    const headerHost = options.headerHost || null;
    let deliveryTimingInsight = null;
    let destroyed = false;
    controllers.set(host, {
      destroy(){
        destroyed = true;
        document.removeEventListener('click', onTip, true);
        previewSizer?.disconnect?.();
        root.removeEventListener('resize', sizePreview);
        if (headerHost) headerHost.innerHTML = '';
        deliveryTimingInsight?.destroy?.();
        controllers.delete(host);
        delete host.dataset.feedbackMounted;
      },
      // Show a step of the preview, on a channel (the preview API; showPreview).
      preview(request){ if (state.settings && rootEl.querySelector('[data-fb-preview]')) showPreview(request || {}); },
      previewSteps(){ return state.settings ? previewSteps() : []; },
      setView(next){
        if (!['delivery','workflow','responses'].includes(next) || state.tab === next) return;
        state.tab = next;
        state.previewStep = next === 'workflow' ? 'rating' : 'message';
        render();
      },
      // What the in-page assistant is told about this page (apps/feedback/app.js, Portal.assistantContext): short values only.
      context(){
        if (!state.settings) return { subtab:state.tab };
        const on = (key) => key === 'portal' ? object(state.settings.channels)[key] === true : object(state.settings.channels)[key] !== false;
        const rev = object(state.settings.review);
        return { subtab:state.tab, timing:text(object(state.settings.delivery).trigger), channels:['sms','email','portal'].filter(on).join(','),
          review_mode:text(rev.mode), review_threshold:rev.threshold ?? '', rating_scale:object(state.settings.survey).scale ?? '',
          review_pages:array(rev.destinations).filter((entry) => object(entry).enabled !== false).length,
          responses:array(state.requests).length, rated:state.totals?.rated ?? '', average_rating:state.totals?.average_rating ?? '',
          unsaved_changes:!!state.saved && JSON.stringify(state.settings) !== state.saved };
      }
    });

    // --- transport: same cookie+CSRF pipeline as every other settings tab ---
    const base = `${location.origin}/v1/feedback`;
    async function api(path, requestOptions = {}){
      if (root.PlatformAPI?.request) return root.PlatformAPI.request(`${base}${path}`, requestOptions);
      const method = String(requestOptions.method || 'GET').toUpperCase();
      const csrf = readPlatformCsrfToken();
      const body = requestOptions.body != null && typeof requestOptions.body !== 'string' ? JSON.stringify(requestOptions.body) : requestOptions.body;
      const response = await fetch(`${base}${path}`, {
        ...requestOptions,
        body,
        credentials:'include',
        headers:{ Accept:'application/json', ...(body ? { 'Content-Type':'application/json' } : {}), ...(!['GET','HEAD','OPTIONS'].includes(method) && csrf ? { 'X-Platform-CSRF':csrf } : {}), ...(requestOptions.headers || {}) }
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.ok === false) throw new Error(text(data?.message, data?.error) || `Request failed (${response.status})`);
      return data;
    }
    const settingsPath = `/organizations/${encodeURIComponent(orgId)}/branches/${encodeURIComponent(branchId)}/settings`;
    const requestsPath = `/organizations/${encodeURIComponent(orgId)}/requests`;

    // --- branding for the live preview ---
    function brandTheme(){
      const theme = object(root.Portal?.currentTheme || root.__APP?.theme);
      const css = getComputedStyle(document.documentElement);
      const primary = text(theme.primary, css.getPropertyValue('--primary'), '#d93025');
      const name = text(theme.name, theme.company_name, object(root.Portal?.org).name, 'Your Company');
      return { primary, logo:text(theme.logo, theme.logo_url), name };
    }
    function hexToRgb(hex){
      const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
      if (!match) return '';
      const value = parseInt(match[1], 16);
      return `${(value >> 16) & 255},${(value >> 8) & 255},${value & 255}`;
    }

    host.innerHTML = `<div class="fb-root ${options.surface === 'settings' ? 'fb-in-settings' : 'fb-in-tab'}"><div class="fb-loading"><span><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_2799365eb998f2"," Loading your feedback system…") ?? " Loading your feedback system…")}</span></div></div>`;
    const rootEl = host.querySelector('.fb-root');
    // A tap on an (i) opens or closes it; a tap anywhere else closes any open one.
    function onTip(event){
      const tip = event.target.closest?.('[data-fb-tip]');
      rootEl.querySelectorAll('[data-fb-tip][aria-expanded="true"]').forEach((open) => { if (open !== tip) open.setAttribute('aria-expanded', 'false'); });
      if (tip && rootEl.contains(tip)) tip.setAttribute('aria-expanded', String(tip.getAttribute('aria-expanded') !== 'true'));
    }
    document.addEventListener('click', onTip, true);
    render();

    async function load(){
      try {
        const [settingsResult, requestsResult] = await Promise.all([
          api(settingsPath),
          api(requestsPath).catch(() => ({ totals:null, requests:[] }))
        ]);
        state.settings = object(settingsResult?.settings);
        state.available = { sms:true, email:true, portal:true, ...object(settingsResult?.available_channels) };
        state.revision = Number(settingsResult?.revision || 0);
        state.saved = JSON.stringify(state.settings);
        state.totals = object(requestsResult?.totals);
        state.requests = array(requestsResult?.requests)
          .sort((a, b) => text(b?.rated_at, b?.last_sent_at, b?.created_at).localeCompare(text(a?.rated_at, a?.last_sent_at, a?.created_at)));
      } catch (error) {
        if (destroyed) return;
        rootEl.innerHTML = `<div class="fb-error">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_0ed9f5595c82be",`Could not load the feedback system. ${v0}`,{v0}) ?? `Could not load the feedback system. ${v0}`)(esc(error?.message || ''))}</div>`;
        return;
      }
      render();
    }

    // ---------------- helpers over state.settings ----------------
    const survey = () => object(state.settings.survey);
    const review = () => object(state.settings.review);
    const channels = () => object(state.settings.channels);
    const messages = () => object(state.settings.messages);
    const delivery = () => object(state.settings.delivery);
    const channelAvailable = (key) => state.available?.[key] !== false;
    // A channel is used when the organization has it and the settings have it on (text and email unless switched off).
    const channelOn = (key) => channelAvailable(key) && (key === 'portal' ? channels()[key] === true : channels()[key] !== false);

    function setDeep(section, key, value){
      state.settings = { ...state.settings, [section]: { ...object(state.settings[section]), [key]: value } };
      updateDirty();
    }

    function isDirty(){
      return JSON.stringify(state.settings) !== state.saved;
    }

    function updateDirty(){
      const bar = rootEl.querySelector('[data-fb-savebar]');
      if (bar) bar.classList.toggle('show', isDirty());
    }

    function mergeSample(template){
      const theme = brandTheme();
      return String(template ?? '')
        .replace(/\{\{\s*customer_first_name\s*\}\}/g, 'Sarah')
        .replace(/\{\{\s*customer_name\s*\}\}/g, 'Sarah Mitchell')
        .replace(/\{\{\s*company_name\s*\}\}/g, theme.name)
        .replace(/\{\{\s*project_title\s*\}\}/g, 'the roof replacement')
        .replace(/\{\{\s*link\s*\}\}/g, previewPublicLink());
    }

    function previewPublicLink(){
      const local = ['127.0.0.1', 'localhost'].includes(String(location.hostname || '').toLowerCase());
      return `${local ? 'http://127.0.0.1:8011' : 'https://app.1m8.ai'}/l/feedback-preview`;
    }

    function previewMessageHtml(template, className){
      const link = previewPublicLink();
      return esc(mergeSample(template)).split(esc(link)).join(`<span class="${className}">${esc(link)}</span>`);
    }

    function starRow(count, lit, className, attr){
      let html = '';
      for (let index = 1; index <= count; index += 1) {
        html += `<button class="${className} ${index <= lit ? 'lit' : ''}" type="button" ${attr}="${index}"><i class="fas fa-star"></i></button>`;
      }
      return html;
    }

    // ---------------- main render ----------------
    function render(){
      if (destroyed) return;
      deliveryTimingInsight?.destroy?.();
      deliveryTimingInsight = null;
      if (!state.settings) {
        rootEl.innerHTML = (String(chrome()) + "<div class=\"fb-loading\"><span><i class=\"fas fa-spinner fa-spin\"></i>" + (globalThis.PlatformLanguage?.htmlText("settings","m_2799365eb998f2"," Loading your feedback system…") ?? " Loading your feedback system…") + "</span></div>");
        bindShell();
        return;
      }
      const scale = Number(survey().scale) || 5;
      rootEl.innerHTML = `${chrome()}
        ${state.tab === 'responses' ? `<div class="fb-resp-wrap">${responsesView(scale)}</div>` : `
        <div class="fb-layout">
          <div class="fb-col">
            ${String(state.tab === 'delivery' ? deliveryView() : workflowView(scale))}
            <div class="fb-savebar" data-fb-savebar>
              <span>${(globalThis.PlatformLanguage?.htmlText("settings","m_4deabcbe613943","You have unsaved changes.") ?? "You have unsaved changes.")}</span>
              <div class="actions">
                <button class="fb-btn ghost" type="button" data-fb-discard>${(globalThis.PlatformLanguage?.htmlText("settings","m_4ab5419992b0f7","Discard") ?? "Discard")}</button>
                <button class="fb-btn primary" type="button" data-fb-save>${(globalThis.PlatformLanguage?.htmlText("settings","m_1d368860f0287e","Save changes") ?? "Save changes")}</button>
              </div>
            </div>
          </div>
          <div class="fb-preview" data-fb-preview></div>
        </div>`}
      `;
      bindShell();
      if (state.tab !== 'responses') {
        bindSetup();
        renderPreview();
        updateDirty();
      } else {
        bindResponses();
      }
    }

    // The app's header. In the portal tab it is the shared app header (AppChrome.header: the icon and title top left,
    // Delivery / Workflow / Responses as the platform tab strip, `options.headerActions` in its tools on the right),
    // drawn into `options.headerHost` above the page. Inside Settings, which has its own page heading, a plain heading
    // and the same strip. Without the shared chrome (a bare page), the platform segmented control stands in.
    function chrome(){
      const library = sharedChrome();
      const strip = library
        ? library.strip({ label:t('feedback_views_label', 'Feedback views'), attribute:'data-fb-tab', selected:state.tab, items:VIEWS() })
        : segmented('data-fb-tab', state.tab, VIEWS().map((view) => ({ id:view.id, label:view.title, icon:view.icon })));
      if (headerHost && library) {
        const actions = typeof options.headerActions === 'function' ? String(options.headerActions() || '') : String(options.headerActions || '');
        headerHost.innerHTML = library.header({ title:globalThis.PlatformLanguage?.text("feedback","m_d77e00c8c3f0b8","Feedback") ?? "Feedback", icon:'fa-star', strip, actions });
        return '';
      }
      // Settings lifts a `.fb-subtabs` row into its own sub-tab bar (company.js, SETTINGS_SUBTAB_SELECTOR).
      const row = options.surface === 'settings'
        ? `<div class="fb-subtabs">${VIEWS().map((view) => `<button type="button" data-fb-tab="${view.id}" class="${state.tab === view.id ? 'on' : ''}"><i class="fas ${view.icon}"></i> ${esc(view.title)}</button>`).join('')}</div>`
        : `<div class="fb-tabs">${strip}</div>`;
      return `
        <div class="fb-head">
          <div class="fb-head-copy fb-tip-host">
            <h3><span class="fb-head-icon"><i class="fas fa-star"></i></span>${(globalThis.PlatformLanguage?.htmlText("settings","m_5ed41495facc6a"," Feedback System") ?? " Feedback System")}</h3>
          </div>
        </div>
        ${row}`;
    }

    // ---------------- setup cards ----------------
    function deliveryView(){
      return `
        ${String(deliveryTimingCard())}
        ${String(channelChooserCard())}
        ${String(channelMessagesCard())}
      `;
    }

    function workflowView(scale){
      return `
        ${String(surveyCard())}
        ${String(reviewCard(scale))}
      `;
    }

    function deliveryTimingCard(){
      const selected = text(delivery().trigger, 'workflow');
      // TODO(feedback-scope-timing): replace these provisional global events
      // with trigger choices derived from the active scope sets and automations.
      const options = [
        { key:'project_completed', icon:'fas fa-flag-checkered', label:(globalThis.PlatformLanguage?.text("settings","m_db872e4acca3f4","When work is completed") ?? "When work is completed") },
        { key:'final_payment', icon:'fas fa-circle-dollar-to-slot', label:(globalThis.PlatformLanguage?.text("settings","m_db9237afcc561c","After final payment") ?? "After final payment") },
        { key:'crew_completed', icon:'fas fa-clipboard-check', label:(globalThis.PlatformLanguage?.text("settings","m_7e8f49260656d9","After crew closeout") ?? "After crew closeout") },
        { key:'manual', icon:'fas fa-hand-pointer', label:(globalThis.PlatformLanguage?.text("settings","m_5832abd7cf0637","Manually only") ?? "Manually only") }
      ];
      return `<div class="fb-card wide">
        <div class="fb-card-head fb-tip-host"><strong><i class="fas fa-clock"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_4dcdaed478d0bf"," When should this be sent?") ?? " When should this be sent?")}${hint((globalThis.PlatformLanguage?.htmlText("settings","m_456f88328e8a58","Choose the event that makes the feedback request available. Each project receives one request, so repeat events will not send duplicates.") ?? "Choose the event that makes the feedback request available. Each project receives one request, so repeat events will not send duplicates."))}</strong><span data-feedback-timing-insight></span></div>
        <div class="fb-trigger-grid">${String(options.map((option) => `<button type="button" class="fb-trigger ${selected === option.key ? 'on' : ''}" data-fb-trigger="${option.key}"><i class="${option.icon}"></i><span><b>${option.label}</b></span></button>`).join(''))}</div>
      </div>`;
    }

    // Text, Email and Customer portal, each only when the organization has it (comms.sms, comms.email,
    // platform.customer_portal; the settings API's available_channels). One it does not have stays in place, greyed and
    // locked, with the platform tooltip saying why; the server refuses switching it on.
    function channelChooserCard(){
      const unavailable = {
        sms:t('feedback_channel_sms_unavailable', 'Text messages are off for your company.'),
        email:t('feedback_channel_email_unavailable', 'Email is off for your company.'),
        portal:t('feedback_channel_portal_unavailable', 'The customer portal is off for your company.')
      };
      const choice = (key, icon, label) => {
        if (!channelAvailable(key)) return `<button class="fb-choice" type="button" data-fb-channel="${key}" aria-disabled="true" aria-pressed="false" aria-label="${esc(`${label}: ${unavailable[key]}`)}" data-fm-tooltip="${esc(unavailable[key])}" title="${esc(unavailable[key])}"><span class="choice-icon"><i class="${icon}"></i></span><span><b>${esc(label)}</b></span><i class="fas fa-lock check" aria-hidden="true"></i></button>`;
        const on = channelOn(key);
        return `<button class="fb-choice ${on ? 'on' : ''}" type="button" data-fb-channel="${key}" aria-pressed="${on}"><span class="choice-icon"><i class="${icon}"></i></span><span><b>${esc(label)}</b></span>${on ? '<i class="fas fa-circle-check check"></i>' : ''}</button>`;
      };
      return `<div class="fb-card wide">
        <div class="fb-card-head fb-tip-host"><strong><i class="fas fa-share-nodes"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9a5412305bd598"," How do you want to send the message?") ?? " How do you want to send the message?")}${hint((globalThis.PlatformLanguage?.htmlText("settings","m_0f43e2feaab957","Use any combination. A channel is only used when the customer has the required contact information or portal access.") ?? "Use any combination. A channel is only used when the customer has the required contact information or portal access."))}</strong></div>
        <div class="fb-choice-grid">
          ${String(choice('sms', 'fas fa-message', t('feedback_choice_text', 'Text message')))}
          ${String(choice('email', 'fas fa-envelope', t('feedback_choice_email', 'Email')))}
          ${String(choice('portal', 'fas fa-window-maximize', t('feedback_choice_portal', 'Customer portal')))}
        </div>
      </div>`;
    }

    function channelMessagesCard(){
      const messageState = messages();
      const enabled = channelOn;
      const status = (key) => `<span class="fb-channel-state ${enabled(key) ? '' : 'off'}"><i class="fas ${enabled(key) ? 'fa-circle-check' : 'fa-circle-pause'}"></i> ${enabled(key) ? 'On' : 'Off'}</span>`;
      const tags = (target, off) => `<div class="fb-tags">${MERGE_TAGS.map((entry) => `<button class="fb-tag" type="button" data-fb-tag="${esc(entry.tag)}" data-fb-tag-target="${target}" ${off ? 'disabled' : ''}>${esc(entry.label)}</button>`).join('')}</div>`;
      const active = CHANNELS.includes(state.previewTab) ? state.previewTab : 'sms';
      const off = !enabled(active);
      const tabs = segmented('data-fb-message-tab', active, CHANNELS.map((key) => ({ id:key, label:channelLabel(key) })), 'fill fb-message-tabs');
      let editor = '';
      if (active === 'email') {
        editor = `<div class="fb-message-head fb-tip-host"><div class="fb-message-title"><span class="icon"><i class="fas fa-envelope"></i></span><b>${(globalThis.PlatformLanguage?.htmlText("settings","m_dd8addd86a5eb5","Email message") ?? "Email message")}</b>${hint((globalThis.PlatformLanguage?.htmlText("settings","m_1c1074d948b624","The subject and full message customers receive in their inbox.") ?? "The subject and full message customers receive in their inbox."))}</div>${String(status('email'))}</div>
          <div class="fb-field"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_bfb9f300f17496","Subject") ?? "Subject")}</label><input type="text" data-fb-set="messages.email_subject" data-fb-input="email_subject" value="${String(esc(messageState.email_subject))}" ${String(off ? 'disabled' : '')}></div>
          <div class="fb-field"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_63ea7578d93f41","Email body") ?? "Email body")}</label><textarea rows="7" data-fb-set="messages.email_body" data-fb-input="email_body" ${String(off ? 'disabled' : '')}>${String(esc(messageState.email_body))}</textarea>${String(tags('email_body', off))}</div>`;
      } else if (active === 'portal') {
        editor = `<div class="fb-message-head fb-tip-host"><div class="fb-message-title"><span class="icon"><i class="fas fa-window-maximize"></i></span><b>${(globalThis.PlatformLanguage?.htmlText("settings","m_8f4e084f019658","Customer portal message") ?? "Customer portal message")}</b>${hint((globalThis.PlatformLanguage?.htmlText("settings","m_fd3cea1c6a9d1b","The feedback card displayed on the customer's project overview.") ?? "The feedback card displayed on the customer's project overview."))}</div>${String(status('portal'))}</div>
          <div class="fb-grid2"><div class="fb-field"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_f2b1764fc05842","Headline") ?? "Headline")}</label><input type="text" data-fb-set="messages.portal_title" data-fb-input="portal_title" value="${String(esc(text(messageState.portal_title, 'How did we do?')))}" ${String(off ? 'disabled' : '')}>${String(tags('portal_title', off))}</div><div class="fb-field"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_f709f2734ba4ad","Button label") ?? "Button label")}</label><input type="text" data-fb-set="messages.portal_cta" value="${String(esc(text(messageState.portal_cta, 'Leave feedback')))}" ${String(off ? 'disabled' : '')}></div></div>
          <div class="fb-field"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_dd88bd427da29a","Supporting message") ?? "Supporting message")}</label><textarea rows="3" data-fb-set="messages.portal_body" data-fb-input="portal_body" ${String(off ? 'disabled' : '')}>${String(esc(text(messageState.portal_body, 'Tell us how everything went — it only takes a few seconds.')))}</textarea>${String(tags('portal_body', off))}</div>`;
      } else {
        editor = `<div class="fb-message-head fb-tip-host"><div class="fb-message-title"><span class="icon"><i class="fas fa-message"></i></span><b>${(globalThis.PlatformLanguage?.htmlText("settings","m_def279b4381c15","Text message") ?? "Text message")}</b>${hint((globalThis.PlatformLanguage?.htmlText("settings","m_8dee195d1a2ca6","Keep it personal and concise. The feedback link is inserted automatically with the link tag.") ?? "Keep it personal and concise. The feedback link is inserted automatically with the link tag."))}</div>${String(status('sms'))}</div>
          <div class="fb-field"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_a16cfd85cfd122","Message") ?? "Message")}</label><textarea rows="6" data-fb-set="messages.sms_text" data-fb-input="sms" ${String(off ? 'disabled' : '')}>${String(esc(messageState.sms_text))}</textarea>${String(tags('sms', off))}</div>`;
      }
      return `<div class="fb-message-card ${off ? 'off' : ''}">${tabs}${editor}</div>`;
    }

    // Workflow is the rating page and what follows it, asked as three questions (2026-12-07, Jack): what we say to ask
    // for a rating, which ratings are asked for a review, and how that ask reads and where it sends them. Each section's
    // eye shows its step in the preview. The third goes when reviews are never asked for.
    function workflowSection(icon, title, step, body, extra = ''){
      return `<section class="fb-card fb-wf-section" ${extra}>
        <div class="fb-card-head"><strong class="fb-wf-title"><i class="fas ${icon}" aria-hidden="true"></i><span>${title}</span></strong>${previewEye(step)}</div>
        ${body}
      </section>`;
    }

    function surveyCard(){
      const surveyState = survey();
      return workflowSection('fa-star', th('feedback_wf_ask_title', 'What should we say to ask for a rating?'), 'rating', `
        <div class="fb-field"><label>${th('feedback_wf_question', 'Rating question')}</label><input type="text" data-fb-set="survey.question" value="${esc(surveyState.question)}"></div>
        <div class="fb-grid2">
          <div class="fb-field"><label>${th('feedback_wf_followup', 'Follow-up question')}</label><input type="text" data-fb-set="survey.comment_prompt" value="${esc(surveyState.comment_prompt)}"></div>
          <div class="fb-field"><label>${th('feedback_wf_followup_low', 'Follow-up after a low rating')}</label><input type="text" data-fb-set="survey.low_comment_prompt" value="${esc(surveyState.low_comment_prompt)}"></div>
        </div>`, 'data-fb-wf="ask"');
    }

    function reviewCard(scale){
      const reviewState = review();
      const mode = reviewMode();
      const threshold = Math.min(scale, Number(reviewState.threshold) || 4);
      const destinations = array(reviewState.destinations);
      const thresholdNote = threshold < scale
        ? ((v0) => globalThis.PlatformLanguage?.htmlText("settings","feedback_wf_threshold_up",`${v0} stars or more`,{v0}) ?? `${v0} stars or more`)(threshold)
        : ((v0) => globalThis.PlatformLanguage?.htmlText("settings","feedback_wf_threshold_only",`${v0} stars only`,{v0}) ?? `${v0} stars only`)(threshold);
      const when = workflowSection('fa-code-branch', th('feedback_wf_when_title', 'When should we ask them to leave a review?'), mode === 'always' ? 'review' : 'private', `
        ${segmented('data-fb-mode-value', mode, [
          { id:'threshold', label:t('feedback_wf_mode_threshold', 'High ratings') },
          { id:'always', label:t('feedback_wf_mode_always', 'Every rating') },
          { id:'never', label:t('feedback_wf_mode_never', 'Never') }
        ], 'fill fb-mode')}
        ${mode === 'threshold' ? `<div class="fb-threshold">
          <span class="fb-threshold-stars" data-fb-threshold>${starRow(scale, threshold, 'fb-tstar', 'data-fb-tstar')}</span>
          <span class="fb-threshold-note">${thresholdNote}</span>
        </div>` : ''}
        <div class="${mode === 'never' ? 'fb-grid2' : ''}">
          ${mode === 'never' ? `<div class="fb-field"><label>${th('feedback_wf_thank_you', 'Thank-you message')}</label><input type="text" data-fb-set="survey.thank_you" value="${esc(survey().thank_you)}"></div>` : ''}
          ${mode !== 'always' ? `<div class="fb-field"><label>${th('feedback_wf_low_note', 'What lower ratings see')}</label><input type="text" data-fb-set="review.low_note" value="${esc(reviewState.low_note)}"></div>` : ''}
        </div>`, 'data-fb-wf="when"');
      if (mode === 'never') return when;
      const destRow = (destination, index) => {
        const preset = DESTINATION_PRESETS.find((entry) => entry.id === text(destination.id).replace(/_\d+$/, '')) || null;
        return `<div class="fb-dest" data-fb-dest="${index}">
          <span class="fb-dest-icon"><i class="${esc(text(destination.icon, 'fas fa-star'))}"></i></span>
          <div class="fb-dest-fields">
            <input type="text" data-fb-dest-label="${index}" value="${esc(destination.label)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_9fd79f4276d659","Label") ?? "Label")}">
            <input type="url" data-fb-dest-url="${index}" value="${esc(destination.url)}" placeholder="${esc(preset?.hint || 'https://…')}">
          </div>
          <button class="fb-dest-remove" type="button" data-fb-dest-remove="${index}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_f643f568915438","Remove") ?? "Remove")}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("settings","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-xmark"></i></button>
        </div>`;
      };
      const how = workflowSection('fa-arrow-up-right-from-square', th('feedback_wf_how_title', 'How should we ask for the review?'), 'review', `
        <div class="fb-field"><label>${th('feedback_wf_review_prompt', 'Review ask')}</label><input type="text" data-fb-set="review.prompt" value="${esc(reviewState.prompt)}"></div>
        <div class="fb-field">
          <label>${th('feedback_wf_review_links', 'Where they leave the review')}</label>
          ${destinations.map((destination, index) => destRow(object(destination), index)).join('') || `<div class="fb-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_1dad4c0b509712","No destinations yet — add where great reviews should go.") ?? "No destinations yet — add where great reviews should go.")}</div>`}
          <div class="fb-dest-add">
            ${DESTINATION_PRESETS.map((preset) => `<button type="button" data-fb-dest-add="${preset.id}"><i class="${preset.icon}"></i> ${preset.label}</button>`).join('')}
          </div>
        </div>`, 'data-fb-wf="how"');
      return when + how;
    }

    // ---------------- responses tab ----------------
    function matchesFilter(request){
      const scale = Number(request.rating_scale) || Number(survey().scale) || 5;
      const threshold = Math.min(scale, Number(review().threshold) || 4);
      const rating = Number(request.rating) || 0;
      if (state.filter === 'awaiting' && rating > 0) return false;
      if (state.filter === 'attention' && (rating === 0 || rating >= threshold)) return false;
      if (/^\d+$/.test(state.filter) && rating !== Number(state.filter)) return false;
      if (state.query) {
        const haystack = [
          object(request.contact).name, object(request.contact).email, object(request.contact).phone,
          request.project_title, request.project_id, request.comment
        ].map((value) => String(value ?? '').toLowerCase()).join(' ');
        if (!haystack.includes(state.query.toLowerCase())) return false;
      }
      return true;
    }

    function responsesView(scale){
      const totals = object(state.totals);
      const threshold = Math.min(scale, Number(review().threshold) || 4);
      const rated = state.requests.filter((request) => Number(request.rating) > 0);
      const attention = rated.filter((request) => Number(request.rating) < threshold).length;
      const filtered = state.requests.filter(matchesFilter);
      const chip = (value, label, icon) => `<button class="fb-chip ${state.filter === value ? 'on' : ''} ${value === 'attention' ? 'attention' : ''}" type="button" data-fb-filter="${value}">${icon || ''}${label}</button>`;
      const starChips = [];
      for (let index = scale; index >= 1; index -= 1) starChips.push(chip(String(index), `${index}`, '<i class="fas fa-star"></i> '));
      return `
        <div class="fb-stats">
          <div class="fb-stat"><b>${String(Number(totals.sent || 0))}</b><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_56fe4e1ce79d70","Requests sent") ?? "Requests sent")}</span></div>
          <div class="fb-stat"><b>${String(Number(totals.rated || 0))}</b><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_00c47f7a0e881d","Ratings") ?? "Ratings")}</span></div>
          <div class="fb-stat"><b>${String(totals.average_rating ? `${Number(totals.average_rating).toFixed(1)}<span class="max"> / ${scale}</span>` : '—')}</b><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_eb12b605c5ff63","Avg rating") ?? "Avg rating")}</span></div>
          <div class="fb-stat ${String(attention ? 'alert' : '')}"><b>${String(attention)}</b><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_aeaf0897bce2d4","Needs attention") ?? "Needs attention")}</span></div>
          <div class="fb-stat"><b>${String(Number(totals.review_clicks || 0))}</b><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_2da71c09981b1e","Review clicks") ?? "Review clicks")}</span></div>
        </div>
        <div class="fb-toolbar">
          <div class="fb-search"><i class="fas fa-magnifying-glass"></i><input type="text" data-fb-search placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_c216b4e1d94213","Search customers, projects, or comments…") ?? "Search customers, projects, or comments…")}" value="${String(esc(state.query))}"></div>
          <div class="fb-filters">
            ${String(chip('all', 'All'))}
            ${String(chip('attention', 'Needs attention', '<i class="fas fa-star"></i> '))}
            ${String(starChips.join(''))}
            ${String(chip('awaiting', 'Awaiting reply'))}
          </div>
        </div>
        <div class="fb-rows">
          ${String(filtered.length ? filtered.map((request) => responseRow(request, threshold)).join('') : responsesEmpty())}
        </div>`;
    }

    function responsesEmpty(){
      return `<div class="fb-empty">${state.requests.length
        ? (globalThis.PlatformLanguage?.htmlText("settings","m_57808e25c6a64e","Nothing matches this filter.") ?? "Nothing matches this filter.")
        : (globalThis.PlatformLanguage?.htmlText("settings","m_fd761807bb4852","Responses will appear here as customers rate their projects.") ?? "Responses will appear here as customers rate their projects.")}</div>`;
    }

    // When something happened, as a list row says it: today, yesterday, 3 days ago, Oct 12, Oct 12, 2025.
    function responseWhen(value){
      const at = new Date(value);
      if (!value || Number.isNaN(at.getTime())) return '';
      const startOf = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
      const days = Math.round((startOf(new Date()) - startOf(at)) / 86400000);
      if (days <= 0) return (globalThis.PlatformLanguage?.htmlText("settings","m_782f998ec39c59","Today") ?? "Today");
      if (days === 1) return (globalThis.PlatformLanguage?.htmlText("settings","m_7dceda89fd3755","Yesterday") ?? "Yesterday");
      if (days < 7) return ((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_03b65389aa7164",`${v0} days ago`,{v0}) ?? `${v0} days ago`)(days);
      const sameYear = at.getFullYear() === new Date().getFullYear();
      return esc(at.toLocaleDateString(undefined, sameYear ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' }));
    }

    function responseChannel(channel){
      const key = text(channel).toLowerCase();
      if (key === 'sms') return { icon:'fa-comment-sms', label:(globalThis.PlatformLanguage?.htmlText("settings","m_ad672e85b5d8e7","Text") ?? "Text") };
      if (key === 'email') return { icon:'fa-envelope', label:(globalThis.PlatformLanguage?.htmlText("settings","m_daf83cbeb8d514","Email") ?? "Email") };
      if (key === 'portal') return { icon:'fa-house-user', label:(globalThis.PlatformLanguage?.htmlText("settings","m_d31222f04e679d","Portal") ?? "Portal") };
      return { icon:'fa-paper-plane', label:esc(key || 'sent') };
    }

    // One response: who and which project first, then the stars (or where the invitation stands), what they wrote,
    // and compact chips for the channel and what happened. A rating under the review threshold needs follow-up.
    // A tap opens the request's timeline.
    function responseRow(request, threshold){
      const scale = Number(request.rating_scale) || Number(survey().scale) || 5;
      const rating = Number(request.rating) || 0;
      const attention = rating > 0 && rating < threshold;
      const contact = object(request.contact);
      const name = text(contact.name) || (globalThis.PlatformLanguage?.htmlText("settings","m_8bddeaba94abbb","Customer") ?? "Customer");
      const initials = text(contact.name).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';
      const sends = array(request.sends).map(object);
      const clicks = array(request.destination_clicks).map(object);
      const channels = [...new Set(sends.map((send) => text(send.channel).toLowerCase()).filter(Boolean))];
      const latest = text(request.rated_at, request.opened_at, request.last_sent_at, request.created_at);
      const open = !!state.openResponses?.has(request.id);
      let stars = '';
      for (let index = 1; index <= scale; index += 1) stars += `<i class="fas fa-star${index <= rating ? ' lit' : ''}"></i>`;
      const standing = rating
        ? `<span class="fb-row-stars" aria-label="${esc(`${rating}/${scale}`)}">${stars}</span><span class="fb-row-score">${rating}/${scale}</span>`
        : `<span class="fb-row-waiting"><i class="fas ${request.opened_at ? 'fa-envelope-open' : 'fa-hourglass-half'}"></i>${request.opened_at
          ? (globalThis.PlatformLanguage?.htmlText("settings","m_5eb27df5bc63ba","Opened, no rating yet") ?? "Opened, no rating yet")
          : sends.length ? (globalThis.PlatformLanguage?.htmlText("settings","m_b34420618f314c","Not opened yet") ?? "Not opened yet") : (globalThis.PlatformLanguage?.htmlText("settings","m_38eb717a14eac4","Waiting for a reply") ?? "Waiting for a reply")}</span>`;
      const chips = [
        attention ? `<span class="fb-rchip alert"><i class="fas fa-flag"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_a30ce8b8024a7e","Needs follow-up") ?? "Needs follow-up")}</span>` : '',
        ...channels.map((channel) => { const c = responseChannel(channel); return `<span class="fb-rchip"><i class="fas ${c.icon}"></i>${c.label}</span>`; }),
        ...[...new Map(clicks.map((click) => [text(click.id, click.label), click])).values()].map((click) => `<span class="fb-rchip review"><i class="${text(click.id) === 'google' ? 'fab fa-google' : text(click.id) === 'facebook' ? 'fab fa-facebook' : 'fas fa-arrow-up-right-from-square'}"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_5e0c841a25a671",`${v0} review link`,{v0}) ?? `${v0} review link`)(esc(text(click.label, click.id, 'Review')))}</span>`)
      ].join('');
      const timeline = [];
      if (open) {
        const step = (at, icon, label, tone = '') => at && timeline.push(`<li class="${tone}"><i class="fas ${icon}"></i><span>${label}</span><time>${esc(new Date(at).toLocaleString(undefined, { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }))}</time></li>`);
        if (sends.length) step(text(sends[0].at, request.last_sent_at), 'fa-paper-plane', ((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_126ca0543b59bf",`Invitation sent by ${v0}`,{v0}) ?? `Invitation sent by ${v0}`)(channels.map((channel) => responseChannel(channel).label).join(' + ')));
        step(request.opened_at, 'fa-envelope-open', (globalThis.PlatformLanguage?.htmlText("settings","m_884aa6c4bcb40b","Opened the invitation") ?? "Opened the invitation"));
        if (rating) step(request.rated_at, 'fa-star', ((v0, v1) => globalThis.PlatformLanguage?.htmlText("settings","m_8f953cf4875fe3",`Rated ${v0} of ${v1}`,{v0, v1}) ?? `Rated ${v0} of ${v1}`)(rating, scale), attention ? 'alert' : '');
        clicks.forEach((click) => step(text(click.at), 'fa-arrow-up-right-from-square', ((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_6c5b0f3daaead8",`Clicked through to ${v0}`,{v0}) ?? `Clicked through to ${v0}`)(esc(text(click.label, click.id)))));
      }
      return `<div class="fb-row${attention ? ' attention' : ''}${rating ? '' : ' waiting'}${open ? ' open' : ''}" role="button" tabindex="0" aria-expanded="${open}" data-fb-response="${esc(request.id)}">
        <span class="fb-row-av" aria-hidden="true">${esc(initials)}</span>
        <div class="fb-row-main">
          <div class="fb-row-head">
            <strong class="fb-row-name">${esc(name)}</strong>
            ${text(request.project_title) ? `<span class="fb-row-proj">${esc(request.project_title)}</span>` : ''}
            <time class="fb-row-when" title="${esc(latest ? new Date(latest).toLocaleString() : '')}">${responseWhen(latest)}</time>
          </div>
          <div class="fb-row-line">${standing}${chips ? `<span class="fb-row-chips">${chips}</span>` : ''}</div>
          ${text(request.comment) ? `<p class="fb-row-quote">${esc(request.comment)}</p>` : ''}
          ${timeline.length ? `<ol class="fb-row-timeline">${timeline.join('')}</ol>` : ''}
        </div>
      </div>`;
    }

    // ---------------- the preview ----------------
    // One component on Delivery and Workflow: the channel switch (Text / Email / Portal) on top, the phone, and under it
    // the steps the customer goes through (numbered, each named in its tooltip; a tap jumps there) with Restart. The
    // customer's own taps work too: the link opens the rating page, a star the follow-up, Send the closing screen.
    //
    // Steps (previewSteps): message (by the channel switched to), rating, comment (the follow-up for the rating chosen),
    // then the closing screens the review mode can reach: review (the review ask), private (a lower rating) and thanks
    // (a high rating when reviews are never asked for). The closing screen is chosen as the live page does
    // (service.ts reviewOutcome), so a step always shows exactly what that rating gets.
    //
    // The API (Delivery and Workflow both use it): showPreview({ channel, step, rating }) inside this file, or
    // FirstMateFeedbackSettings.preview(host, { channel, step, rating }) from outside; previewEye(step, channel) draws a
    // section's eye button, and any [data-fb-show-step] (optional data-fb-show-channel) in the page is bound to it.
    const STEP_IDS = ['message', 'rating', 'comment', 'review', 'private', 'thanks'];
    const reviewMode = () => ['threshold', 'always', 'never'].includes(text(review().mode)) ? text(review().mode) : 'threshold';
    function previewSteps(){
      const mode = reviewMode();
      const label = {
        message:state.previewTab === 'email' ? t('feedback_preview_back_email', 'Email') : state.previewTab === 'portal' ? t('feedback_preview_back_portal', 'Customer portal') : t('feedback_preview_back_text', 'Text message'),
        rating:t('feedback_pv_step_rating', 'Rating page'),
        comment:t('feedback_pv_step_comment', 'Follow-up'),
        review:t('feedback_pv_step_review', 'Review ask'),
        private:t('feedback_pv_step_private', 'Lower rating'),
        thanks:t('feedback_pv_step_thanks', 'Thank you')
      };
      const ids = ['message', 'rating', 'comment', ...(mode === 'always' ? ['review'] : mode === 'never' ? ['thanks', 'private'] : ['review', 'private'])];
      return ids.map((id) => ({ id, label:label[id] }));
    }
    // The rating a step shows when it is jumped to: the one chosen in the phone if it leads there, else a typical one.
    function ratingFor(step, current){
      const scale = Number(survey().scale) || 5;
      const threshold = Math.min(scale, Number(review().threshold) || 4);
      if (step === 'comment') return current || scale;
      if (step === 'private') return current && closingStep(current) === 'private' ? current : Math.max(1, Math.min(threshold - 1, 2));
      if (step === 'review' || step === 'thanks') return current && closingStep(current) === step ? current : scale;
      return 0;
    }
    function closingStep(rating){
      const scale = Number(survey().scale) || 5;
      const threshold = Math.min(scale, Number(review().threshold) || 4);
      const mode = reviewMode();
      if (mode === 'always' || (mode === 'threshold' && rating >= threshold)) return 'review';
      return rating < threshold ? 'private' : 'thanks';
    }
    function showPreview({ channel, step, rating } = {}){
      if (CHANNELS.includes(channel)) state.previewTab = channel;
      if (STEP_IDS.includes(step)) {
        state.previewStep = step;
        state.previewRating = Number(rating) > 0 ? Number(rating) : ratingFor(step, state.previewRating);
      }
      renderPreview();
      // Under the settings (a phone), bring the preview into view.
      const wrap = rootEl.querySelector('[data-fb-preview]');
      const scroller = scrollerOf(rootEl);
      if (wrap && scroller && getComputedStyle(wrap).position !== 'sticky') {
        const box = wrap.getBoundingClientRect(), view = scroller.getBoundingClientRect();
        if (box.top < view.top || box.top > view.bottom - 120) wrap.scrollIntoView({ block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    }
    function previewEye(step, channel = ''){
      const label = th('feedback_show_step', 'Show in preview');
      return `<button type="button" class="fb-eye" data-fb-show-step="${esc(step)}"${channel ? ` data-fb-show-channel="${esc(channel)}"` : ''} aria-label="${label}" data-fm-tooltip="${label}"><i class="fas fa-eye" aria-hidden="true"></i></button>`;
    }

    let shownStep = '';
    function renderPreview(){
      const wrap = rootEl.querySelector('[data-fb-preview]');
      if (!wrap) return;
      if (!CHANNELS.includes(state.previewTab)) state.previewTab = 'sms';
      const steps = previewSteps();
      if (!steps.some((step) => step.id === state.previewStep)) {
        state.previewStep = STEP_IDS.includes(state.previewStep) && state.previewRating ? closingStep(state.previewRating) : 'rating';
        if (!steps.some((step) => step.id === state.previewStep)) state.previewStep = 'rating';
      }
      if (state.previewStep !== 'message' && state.previewStep !== 'rating' && !state.previewRating) state.previewRating = ratingFor(state.previewStep, 0);
      const theme = brandTheme();
      const rgb = hexToRgb(theme.primary);
      const surveyState = survey();
      const reviewState = review();
      const scale = Number(surveyState.scale) || 5;
      const threshold = Math.min(scale, Number(reviewState.threshold) || 4);
      const rating = state.previewRating;
      const brand = `<div class="fb-pv-brand">${theme.logo ? `<img src="${esc(theme.logo)}" alt="">` : ''}<span class="nm">${esc(theme.name)}</span></div>`;
      const step = state.previewStep;
      let screen = '';
      if (step === 'message') {
        if (state.previewTab === 'email') screen = `<div class="fb-email">
          <div class="fb-email-bar"><i class="fas fa-circle"></i><i class="fas fa-circle"></i><i class="fas fa-circle"></i></div>
          <div class="fb-email-head"><b>${esc(mergeSample(text(messages().email_subject)))}</b><span>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_685b5b9075b04a",`${v1} &lt;notifications@firstmatemail.com&gt; &nbsp; to Sarah`,{v1}) ?? `${v1} &lt;notifications@firstmatemail.com&gt; &nbsp; to Sarah`)(esc(theme.name))}</span></div>
          <button type="button" class="fb-pv-open fb-email-body" data-fb-pv-open>${previewMessageHtml(text(messages().email_body), 'fb-email-link')}</button>
        </div>`;
        else if (state.previewTab === 'portal') screen = `<div class="fb-portal-shell">
          <div class="fb-portal-head">${theme.logo ? `<img src="${esc(theme.logo)}" alt="">` : ''}<b>${esc(theme.name)}</b></div>
          <div class="fb-portal-nav"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_b69161f38dacdf","Overview") ?? "Overview")}</span><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_fc05a804bd034c","Schedule") ?? "Schedule")}</span><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_5d7c7ad6033624","Documents") ?? "Documents")}</span></div>
          <div class="fb-portal-content"><p class="fb-portal-project">${(globalThis.PlatformLanguage?.htmlText("settings","m_e582e6c2daa378","Roof replacement") ?? "Roof replacement")}</p><div class="fb-portal-card">
            <div class="fb-portal-stars">★★★★★</div><div class="fb-portal-copy"><b>${esc(mergeSample(text(messages().portal_title, 'How did we do?')))}</b><span>${esc(mergeSample(text(messages().portal_body, 'Tell us how everything went — it only takes a few seconds.')))}</span></div><button type="button" class="fb-portal-btn" data-fb-pv-open>${esc(text(messages().portal_cta, 'Leave feedback'))}</button>
          </div></div>
        </div>`;
        else screen = `<div class="fb-sms-thread">
          <div class="fb-sms-from">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_12629ab4bb91ce",`${v0} &middot; TEXT MESSAGE`,{v0}) ?? `${v0} &middot; TEXT MESSAGE`)(esc(theme.name.toUpperCase()))}</div>
          <button type="button" class="fb-pv-open fb-sms-bubble" data-fb-pv-open>${previewMessageHtml(text(messages().sms_text), 'fb-sms-link')}</button>
          <div class="fb-sms-time">${(globalThis.PlatformLanguage?.htmlText("settings","m_08395ff7aa8e3a","Delivered") ?? "Delivered")}</div>
        </div>`;
      } else if (step === 'rating') {
        screen = `${brand}<div class="fb-pv-card">
          <h4>${esc(surveyState.question)}</h4>
          <p class="fb-pv-sub">${esc(globalThis.PlatformLanguage?.text("settings","m_e93cc15d94a857","Thanks for choosing us, Sarah — it only takes a few seconds.") ?? "Thanks for choosing us, Sarah — it only takes a few seconds.")}</p>
          <div class="fb-pv-stars">${starRow(scale, 0, 'fb-pv-star', 'data-fb-pv-star')}</div>
          <div class="fb-pv-hint">${esc(globalThis.PlatformLanguage?.text("settings","m_bd15ef72c20228","Tap a star") ?? "Tap a star")}</div>
        </div>`;
      } else if (step === 'comment') {
        screen = `${brand}<div class="fb-pv-card">
          <h4>${esc(surveyState.question)}</h4>
          <div class="fb-pv-stars">${starRow(scale, rating, 'fb-pv-star', 'data-fb-pv-star')}</div>
          <div class="fb-pv-hint">${rating}/${scale}</div>
          <div class="fb-pv-textarea">${esc(rating < threshold ? surveyState.low_comment_prompt : surveyState.comment_prompt)}</div>
          <button class="fb-pv-cta" type="button" data-fb-pv-send>${esc(globalThis.PlatformLanguage?.text("settings","m_6653b9d85e7598","Send feedback") ?? "Send feedback")}</button>
        </div>`;
      } else {
        // Exactly one closing message, as the live page (service.ts reviewOutcome): the review ask with its buttons,
        // the private note for a lower rating, or the thank-you.
        const mode = reviewMode();
        const qualifies = mode === 'always' || (mode === 'threshold' && rating >= threshold);
        const linked = array(reviewState.destinations).map(object).filter((destination) => destination.enabled !== false && text(destination.url));
        const showsInvite = qualifies && linked.length > 0;
        const message = showsInvite ? text(reviewState.prompt) : rating < threshold ? text(reviewState.low_note) : text(surveyState.thank_you);
        const buttons = showsInvite ? linked.map((destination) => `<div class="fb-pv-dest"><span><i class="brand ${esc(text(destination.icon, 'fas fa-star'))}"></i>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_0d5439f565ef39",`&nbsp; ${v1}`,{v1}) ?? `&nbsp; ${v1}`)(esc(destination.label))}</span><span class="go">${(globalThis.PlatformLanguage?.htmlText("settings","m_dcba86d629271a","&rarr;") ?? "&rarr;")}</span></div>`).join('') : '';
        const warn = qualifies && !linked.length ? `<div class="fb-pv-warn"><i class="fas fa-circle-info"></i>${th('feedback_pv_no_links', ' Add a review link to show the review ask.')}</div>` : '';
        screen = `${brand}<div class="fb-pv-card">
          <div class="fb-pv-check"><i class="fas fa-check"></i></div>
          <h4>${esc(globalThis.PlatformLanguage?.text("settings","m_1d9048d24b091e","Thank you!") ?? "Thank you!")}</h4>
          <div class="fb-pv-stars small" aria-label="${rating}/${scale}">${starRow(scale, rating, 'fb-pv-star', 'data-fb-pv-star')}</div>
          <p class="fb-pv-sub">${esc(message)}</p>
          ${buttons}${warn}
        </div>`;
      }

      // The frame is drawn once; later calls swap the screen, the switch and the steps in place, so a step change can
      // slide and typing never flickers.
      if (!wrap.querySelector('[data-fb-pv-stage]')) {
        wrap.innerHTML = `
          ${segmented('data-fb-pv-tab', state.previewTab, CHANNELS.map((key) => ({ id:key, label:channelLabel(key) })), 'fill fb-pv-channels')}
          <div class="fb-phone">
            <div class="fb-phone-notch"></div>
            <div class="fb-screen" data-fb-pv-screen><div class="fb-pv-stage" data-fb-pv-stage></div></div>
          </div>
          <div class="fb-pv-nav">
            <ol class="fb-pv-steps" data-fb-pv-steps></ol>
            <button type="button" class="fb-pv-restart" data-fb-pv-restart aria-label="${th('feedback_pv_restart', 'Restart')}" data-fm-tooltip="${th('feedback_pv_restart', 'Restart')}"><i class="fas fa-rotate-left" aria-hidden="true"></i><span>${th('feedback_pv_restart', 'Restart')}</span></button>
          </div>`;
        bindPreview(wrap);
      }
      const phone = wrap.querySelector('.fb-phone');
      phone.style.setProperty('--fb-pv-brand', theme.primary);
      if (rgb) phone.style.setProperty('--fb-pv-brand-rgb', rgb);
      wrap.querySelectorAll('[data-fb-pv-tab]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.fbPvTab === state.previewTab)));
      const index = steps.findIndex((entry) => entry.id === step);
      const list = wrap.querySelector('[data-fb-pv-steps]');
      list.style.setProperty('--fb-pv-progress', steps.length > 1 ? String(index / (steps.length - 1)) : '0');
      const stepsHtml = steps.map((entry, position) => {
        const name = `${position + 1}. ${entry.label}`;
        return `<li><button type="button" class="fb-pv-step${position < index ? ' done' : ''}" data-fb-pv-step="${entry.id}" aria-label="${esc(name)}" data-fm-tooltip="${esc(entry.label)}"${position === index ? ' aria-current="step"' : ''}>${position + 1}</button></li>`;
      }).join('');
      if (list.innerHTML !== stepsHtml) list.innerHTML = stepsHtml;
      const screenEl = wrap.querySelector('[data-fb-pv-screen]');
      const key = `${step}:${state.previewTab}:${step === 'message' || step === 'rating' ? 0 : rating}`;
      const stage = wrap.querySelector('[data-fb-pv-stage]');
      screenEl.dataset.fbPvScreen = step === 'message' ? state.previewTab : step;
      stage.innerHTML = screen;
      if (shownStep && key !== shownStep) {
        const before = STEP_IDS.indexOf(shownStep.split(':')[0]);
        stage.classList.remove('fwd', 'back');
        void stage.offsetWidth;
        stage.classList.add(STEP_IDS.indexOf(step) < before ? 'back' : 'fwd');
        screenEl.scrollTop = 0;
      }
      shownStep = key;
      sizePreview();
    }

    // The frame's controls are bound once, by delegation; what they act on is redrawn.
    function bindPreview(wrap){
      wrap.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target || !wrap.contains(target)) return;
        if (target.dataset.fbPvTab) {
          state.previewTab = target.dataset.fbPvTab;
          state.previewStep = 'message';
          // The message card on Delivery follows the channel previewed.
          if (rootEl.querySelector('[data-fb-message-tab]')) render(); else renderPreview();
        } else if (target.dataset.fbPvStep) {
          showPreview({ step:target.dataset.fbPvStep });
        } else if (target.hasAttribute('data-fb-pv-restart')) {
          state.previewRating = 0;
          showPreview({ step:'message' });
        } else if (target.hasAttribute('data-fb-pv-open')) {
          showPreview({ step:'rating' });
        } else if (target.dataset.fbPvStar) {
          showPreview({ step:'comment', rating:Number(target.dataset.fbPvStar) });
        } else if (target.hasAttribute('data-fb-pv-send')) {
          showPreview({ step:closingStep(state.previewRating), rating:state.previewRating });
        }
      });
    }

    // The preview column is as tall as the page's visible area and sticks to the scroller's top. Chrome already measures
    // a sticky `top` inside the scroller's padding, so the offset is 0: adding the padding again let a gap open above
    // the preview whenever the page was scrolled up (2026-12-07). The scroller is the portal tab's host, Settings' card
    // or the window.
    let previewSizer = null, sizedScroller = null;
    function scrollerOf(element){
      for (let node = element; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        const overflow = getComputedStyle(node).overflowY;
        if ((overflow === 'auto' || overflow === 'scroll') && node.clientHeight) return node;
      }
      return null;
    }
    function sizePreview(){
      if (destroyed || !rootEl.isConnected) return;
      const scroller = scrollerOf(rootEl);
      const style = scroller ? getComputedStyle(scroller) : null;
      const top = style ? parseFloat(style.paddingTop) || 0 : 16;
      const bottom = style ? parseFloat(style.paddingBottom) || 0 : 16;
      const visible = scroller ? scroller.clientHeight : root.innerHeight;
      rootEl.style.setProperty('--fb-preview-h', `${Math.max(420, Math.round(visible - top - bottom))}px`);
      if (scroller !== sizedScroller && typeof ResizeObserver === 'function') {
        previewSizer?.disconnect();
        sizedScroller = scroller;
        previewSizer = new ResizeObserver(() => sizePreview());
        if (scroller) previewSizer.observe(scroller);
      }
    }
    root.addEventListener('resize', sizePreview);

    // ---------------- bindings ----------------
    function bindShell(){
      [...rootEl.querySelectorAll('[data-fb-tab]'), ...(headerHost ? headerHost.querySelectorAll('[data-fb-tab]') : [])].forEach((button) => button.addEventListener('click', () => {
        if (state.tab === button.dataset.fbTab) return;
        const leavingEditor = !!state.settings && state.tab !== 'responses' && button.dataset.fbTab === 'responses';
        if (leavingEditor && isDirty() && !root.confirm((globalThis.PlatformLanguage?.text("settings","m_a821f72dd01473","Leave without saving your feedback changes?") ?? "Leave without saving your feedback changes?"))) return;
        if (leavingEditor && isDirty()) state.settings = JSON.parse(state.saved);
        state.tab = button.dataset.fbTab;
        state.previewStep = state.tab === 'workflow' ? 'rating' : 'message';
        options.onViewChange?.(state.tab);
        render();
        const scroller = host.closest('.cs-card') || scrollerOf(rootEl);
        if (scroller) scroller.scrollTop = 0;
      }));
    }

    function bindResponses(){
      const threshold = () => Math.min(Number(survey().scale) || 5, Number(review().threshold) || 4);
      const search = rootEl.querySelector('[data-fb-search]');
      search?.addEventListener('input', () => {
        state.query = search.value;
        const rows = rootEl.querySelector('.fb-rows');
        const filtered = state.requests.filter(matchesFilter);
        if (rows) rows.innerHTML = filtered.length ? filtered.map((request) => responseRow(request, threshold())).join('') : responsesEmpty();
      });
      rootEl.querySelectorAll('[data-fb-filter]').forEach((button) => button.addEventListener('click', () => {
        state.filter = button.dataset.fbFilter;
        render();
      }));
      // A row opens (and closes) its timeline: sent, opened, rated, review links.
      const rows = rootEl.querySelector('.fb-rows');
      const toggle = (row) => {
        const request = state.requests.find((entry) => String(entry.id) === row.dataset.fbResponse);
        if (!request) return;
        state.openResponses = state.openResponses || new Set();
        if (state.openResponses.has(request.id)) state.openResponses.delete(request.id); else state.openResponses.add(request.id);
        row.outerHTML = responseRow(request, threshold());
        rows.querySelector(`[data-fb-response="${CSS.escape(String(request.id))}"]`)?.focus({ preventScroll:true });
      };
      rows?.addEventListener('click', (event) => {
        const row = event.target.closest('[data-fb-response]');
        if (row && !event.target.closest('a,button,input')) toggle(row);
      });
      rows?.addEventListener('keydown', (event) => {
        const row = event.target.closest?.('[data-fb-response]');
        if (row && event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(row); }
      });
    }

    function bindSetup(){
      const timingInsightHost = rootEl.querySelector('[data-feedback-timing-insight]');
      if (timingInsightHost && root.FirstMateInsights?.mount) {
        deliveryTimingInsight = root.FirstMateInsights.mount(timingInsightHost, {
          id:'feedback_delivery_timing_recommendation',
          title:(globalThis.PlatformLanguage?.text("settings","m_87973863921b2d","Send every customer a feedback request") ?? "Send every customer a feedback request"),
          body:'We recommend automatically sending the feedback request to all customers, even if the job did not go that well, because this gives the customer an opportunity to vent and leave their feedback in private.',
          developerContext:'Explain why consistently requesting private feedback can help a company identify problems, recover customer relationships, and improve its service. Do not imply that private feedback prevents a customer from leaving a public review.',
          preferredSide:'left'
        });
      }

      // A section's eye (previewEye): show its step, on its channel if it names one.
      rootEl.querySelectorAll('[data-fb-show-step]').forEach((button) => button.addEventListener('click', () => {
        showPreview({ step:button.dataset.fbShowStep, channel:button.dataset.fbShowChannel });
      }));

      rootEl.querySelectorAll('[data-fb-message-tab]').forEach((button) => button.addEventListener('click', () => {
        state.previewTab = button.dataset.fbMessageTab;
        state.previewStep = 'message';
        render();
      }));

      rootEl.querySelectorAll('[data-fb-channel]').forEach((button) => button.addEventListener('click', () => {
        const key = button.dataset.fbChannel;
        if (!channelAvailable(key)) return;
        const current = channels()[key];
        setDeep('channels', key, key === 'portal' ? current !== true : current === false);
        render();
      }));

      rootEl.querySelectorAll('[data-fb-trigger]').forEach((button) => button.addEventListener('click', () => {
        setDeep('delivery', 'trigger', button.dataset.fbTrigger);
        render();
      }));

      rootEl.querySelectorAll('[data-fb-set]').forEach((input) => input.addEventListener('input', () => {
        const [section, key] = String(input.dataset.fbSet).split('.');
        setDeep(section, key, input.value);
        // Show what the field changes: the step it is on (a low-rating field with a low rating).
        const low = key === 'low_comment_prompt' || key === 'low_note';
        const step = section === 'messages' ? 'message' : key === 'question' ? 'rating' : /comment_prompt$/.test(key) ? 'comment'
          : key === 'thank_you' ? 'thanks' : key === 'low_note' ? 'private' : key === 'prompt' ? 'review' : '';
        showPreview({ step, rating:step === 'comment' ? (low ? 1 : Number(survey().scale) || 5) : low ? 1 : 0 });
      }));

      rootEl.querySelectorAll('[data-fb-mode-value]').forEach((button) => button.addEventListener('click', () => {
        setDeep('review', 'mode', button.dataset.fbModeValue);
        state.previewRating = 0;
        state.previewStep = button.dataset.fbModeValue === 'always' ? 'review' : 'private';
        render();
      }));

      rootEl.querySelectorAll('[data-fb-tstar]').forEach((button) => button.addEventListener('click', () => {
        setDeep('review', 'threshold', Number(button.dataset.fbTstar));
        // The lowest rating that is asked for a review.
        state.previewStep = 'review';
        state.previewRating = Number(button.dataset.fbTstar);
        render();
      }));

      rootEl.querySelectorAll('[data-fb-dest-add]').forEach((button) => button.addEventListener('click', () => {
        const preset = DESTINATION_PRESETS.find((entry) => entry.id === button.dataset.fbDestAdd) || DESTINATION_PRESETS[DESTINATION_PRESETS.length - 1];
        const destinations = array(review().destinations);
        const suffix = destinations.filter((destination) => text(object(destination).id).replace(/_\d+$/, '') === preset.id).length;
        setDeep('review', 'destinations', [...destinations, {
          id: suffix ? `${preset.id}_${suffix + 1}` : preset.id,
          label: preset.id === 'custom' ? 'Review us' : preset.label,
          url: '',
          icon: preset.icon,
          enabled: true
        }]);
        render();
      }));

      rootEl.querySelectorAll('[data-fb-dest-remove]').forEach((button) => button.addEventListener('click', () => {
        const destinations = array(review().destinations).slice();
        destinations.splice(Number(button.dataset.fbDestRemove), 1);
        setDeep('review', 'destinations', destinations);
        render();
      }));

      const bindDestField = (attr, key) => rootEl.querySelectorAll(`[${attr}]`).forEach((input) => input.addEventListener('input', () => {
        const index = Number(input.getAttribute(attr));
        const destinations = array(review().destinations).map((destination, position) => (
          position === index ? { ...object(destination), [key]: input.value } : destination
        ));
        setDeep('review', 'destinations', destinations);
        showPreview({ step:'review' });
      }));
      bindDestField('data-fb-dest-label', 'label');
      bindDestField('data-fb-dest-url', 'url');

      rootEl.querySelectorAll('[data-fb-tag]').forEach((button) => button.addEventListener('click', () => {
        const target = button.dataset.fbTagTarget;
        const input = rootEl.querySelector(`[data-fb-input="${target}"]`);
        if (!input) return;
        const tag = button.dataset.fbTag;
        const start = Number(input.selectionStart ?? input.value.length);
        const end = Number(input.selectionEnd ?? input.value.length);
        input.value = `${input.value.slice(0, start)}${tag}${input.value.slice(end)}`;
        input.dispatchEvent(new Event('input'));
        input.focus();
        const caret = start + tag.length;
        try { input.setSelectionRange(caret, caret); } catch (error) { /* inputs without selection support */ }
      }));

      rootEl.querySelector('[data-fb-save]')?.addEventListener('click', save);
      rootEl.querySelector('[data-fb-discard]')?.addEventListener('click', () => {
        state.settings = JSON.parse(state.saved);
        state.previewRating = 0;
        state.previewStep = state.tab === 'workflow' ? 'rating' : 'message';
        render();
      });
    }

    async function save(){
      if (state.saving || !isDirty()) return;
      state.saving = true;
      const button = rootEl.querySelector('[data-fb-save]');
      if (button) { button.disabled = true; button.textContent = (globalThis.PlatformLanguage?.text("settings","m_ea600c018fb36c","Saving…") ?? "Saving…"); }
      try {
        const result = await api(settingsPath, { method:'PUT', body:{ ...state.settings, expected_revision: state.revision || undefined } });
        state.settings = object(result?.settings);
        if (result?.available_channels) state.available = { sms:true, email:true, portal:true, ...object(result.available_channels) };
        state.revision = Number(result?.revision || 0);
        state.saved = JSON.stringify(state.settings);
        toast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_bbc21684980ea4","Your feedback system is up to date.") ?? "Your feedback system is up to date."), true);
        render();
      } catch (error) {
        toast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), error?.message || 'Could not save your changes.', false);
        if (button) { button.disabled = false; button.textContent = (globalThis.PlatformLanguage?.text("settings","m_1d368860f0287e","Save changes") ?? "Save changes"); }
      } finally {
        state.saving = false;
      }
    }

    load();
  }

  root.FirstMateFeedbackSettings = { mount, setView:(host, view) => controllers.get(host)?.setView(view),
    preview:(host, request) => controllers.get(host)?.preview(request), previewSteps:(host) => controllers.get(host)?.previewSteps() || [], context:(host) => controllers.get(host)?.context() || null, destroy:(host) => controllers.get(host)?.destroy() };
})(window);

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


  function injectCss(){
    if (document.getElementById('fmFeedbackSettingsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmFeedbackSettingsCss';
    style.textContent = `
      /* Sized by the room the page gets, never the screen (layout-by-available-space): the docked assistant can take 400px
         of a wide window. fbroot is the whole page, fbcol the settings column beside the preview. */
      .fb-root{color:#17212b;container:fbroot/inline-size}.fb-root *{box-sizing:border-box}.fb-root>.fb-loading{min-height:620px}
      .fb-loading{display:grid;place-items:center;min-height:420px;color:var(--fm-text-3,#667085);font-size:12px;font-weight:850}
      .fb-error{border:1px solid #fecdca;border-radius:10px;background:#fef3f2;padding:14px;color:#b42318;font-size:12px;font-weight:800}
      .fb-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}
      .fb-head-copy h3{margin:0;font-size:24px;line-height:1.15;letter-spacing:-.02em;display:flex;align-items:center;gap:11px}
      .fb-head-icon{display:grid;place-items:center;width:40px;height:40px;border-radius:11px;background:var(--primary-readable,var(--primary,#d93025));color:#fff;font-size:16px;flex:0 0 auto}
      /* The platform's segmented control (the desktop tab strip, My Contacts' view switch): joined bordered buttons, the
         chosen one tinted with the primary colour. Every Feedback toggle is one. */
      .fb-segmented{display:inline-flex;align-items:stretch;max-width:100%;min-height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);overflow:hidden;flex:none}
      .fb-segmented>button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:0;margin:0;padding:0 14px;border:0;border-right:1px solid var(--fm-border,#eaecf0);border-radius:0;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font:inherit;font-size:12px;font-weight:900;line-height:1.2;white-space:nowrap;cursor:pointer}
      .fb-segmented>button:last-child{border-right:0}
      .fb-segmented>button:hover{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text-2,#344054)}
      .fb-segmented>button[aria-pressed=true]{background:var(--fm-surface,#fff) linear-gradient(rgba(var(--primary-rgb,217,48,37),.1),rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-segmented>button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      .fb-segmented.fill{display:flex;width:100%}.fb-segmented.fill>button{flex:1 1 0}
      .fb-tabs{margin:16px 0}
      .fb-layout{display:grid;grid-template-columns:minmax(0,1fr) clamp(240px,36%,360px);gap:20px;align-items:start}
      .fb-col{display:grid;grid-template-columns:1fr;gap:14px;min-width:0;align-items:start;container:fbcol/inline-size}
      .fb-card{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 1px 3px rgba(16,24,40,.04);padding:18px;min-width:0}
      .fb-card.wide{grid-column:1/-1}
      .fb-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:4px}
      .fb-card-head strong{font-size:13.5px;color:var(--fm-text,#101828);display:flex;align-items:center;gap:8px}
      .fb-card-head strong i{color:var(--primary-readable,var(--primary,#d93025));font-size:12px}
      .fb-field{margin-top:14px;min-width:0}
      .fb-field label{display:block;font-size:10px;font-weight:950;letter-spacing:.06em;text-transform:uppercase;color:var(--fm-text-3,#667085);margin-bottom:6px}
      .fb-field input[type=text], .fb-field input[type=url], .fb-field textarea{width:100%;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);padding:10px 12px;color:var(--fm-text-2,#344054);font:700 12.5px/1.5 inherit;outline:0;resize:vertical}
      .fb-field input:focus, .fb-field textarea:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}
      .fb-message{margin-top:16px}
      .fb-pills{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
      .fb-pill{appearance:none;display:inline-flex;align-items:center;gap:8px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:11px;background:var(--fm-surface,#fff);padding:10px 14px;color:var(--fm-text-2,#475467);font:850 12px/1 inherit;cursor:pointer;transition:border-color .13s ease,box-shadow .13s ease}
      .fb-pill i{font-size:12px}
      .fb-pill.on{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.08)}
      /* Delivery: when it is sent (one automation rule per preset) and what each message says. */
      .fb-rule-list{display:grid;gap:8px;margin-top:14px}
      .fb-rule{border:1px solid var(--fm-border,#e4e7ec);border-radius:11px;background:var(--fm-surface,#fff);transition:border-color .14s ease,background .14s ease}
      .fb-rule:hover{border-color:var(--fm-border-strong,#cbd3dd)}
      .fb-rule.on{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.035);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.07)}
      .fb-rule-pick{appearance:none;display:flex;align-items:center;gap:10px;width:100%;min-height:44px;border:0;background:none;padding:11px 12px;text-align:left;cursor:pointer;color:var(--fm-text-2,#475467);font:inherit;border-radius:11px}
      .fb-rule-pick:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      .fb-rule-dot{flex:none;width:16px;height:16px;box-sizing:border-box;border-radius:50%;border:1.5px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);transition:border .14s ease}
      .fb-rule.on .fb-rule-dot{border:5px solid var(--primary-readable,var(--primary,#d93025))}
      .fb-rule-pick i{width:18px;text-align:center;color:var(--fm-text-4,#98a2b3)}
      .fb-rule.on .fb-rule-pick i{color:var(--primary-readable,var(--primary,#d93025))}
      .fb-rule-pick b{font-size:12.5px;color:var(--fm-text,#101828)}
      .fb-rule-body{padding:0 12px 12px 38px}
      .fb-rule-text{margin:0;color:var(--fm-text-2,#475467);font-size:12.5px;font-weight:600;line-height:1.55}
      [data-fb-rule-text].typing::after{content:'';display:inline-block;width:2px;height:1.05em;margin-left:1px;vertical-align:-2px;background:var(--primary-readable,var(--primary,#d93025));animation:fb-caret .7s steps(1) infinite}
      @keyframes fb-caret{50%{opacity:0}}
      .fb-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
      .fb-rule-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px}
      .fb-rule-more{appearance:none;display:inline-flex;align-items:center;gap:6px;border:0;background:none;padding:6px 0;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12px;font-weight:800;cursor:pointer}
      .fb-rule-more i{font-size:10px}
      .fb-rule-edit{min-height:32px;padding:0 12px}.fb-rule-edit i{font-size:11px}
      .fb-rule-details{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:7px 14px;margin:10px 0 0;padding:12px;border-radius:10px;background:var(--fm-surface-2,#f8fafc);font-size:12px}
      .fb-rule-details>div{display:contents}
      .fb-rule-details dt{color:var(--fm-text-3,#667085);font-weight:700}
      .fb-rule-details dd{margin:0;color:var(--fm-text,#101828);font-weight:700;min-width:0;overflow-wrap:anywhere}
      .fb-rule-details dd.mono{font:600 11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fm-text-2,#475467)}
      .fb-message-tabs{margin:14px 0 4px}
      .fb-message-tabs>button.locked{color:var(--fm-text-4,#98a2b3)}
      .fb-tab-dot{width:7px;height:7px;border-radius:50%;background:var(--fm-success,#12b76a);flex:none}
      .fb-message-tabs>button.is-off .fb-tab-dot{background:var(--fm-border-strong,#d0d5dd)}
      .fb-channel-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px}
      .fb-channel-row b{font-size:12.5px;color:var(--fm-text,#101828)}
      .fb-onoff{min-height:32px}.fb-onoff>button{padding:0 14px}
      .fb-channel-locked{display:flex;align-items:center;gap:9px;margin-top:14px;padding:12px;border-radius:10px;background:var(--fm-surface-2,#f8fafc);color:var(--fm-text-3,#667085);font-size:12.5px;font-weight:600}
      .fb-channel-locked i{font-size:11px}
      /* A thin settings column (beside the docked assistant, a phone): the rule's words sit under its name, details stack. */
      @container fbcol (max-width:440px){
        .fb-rule-body{padding:0 12px 12px}
        .fb-rule-details{grid-template-columns:minmax(0,1fr);gap:2px}.fb-rule-details dd{margin-bottom:6px}
        .fb-message-tabs>button{padding:0 6px;gap:6px}
      }
      .fb-mode{margin-top:12px}
      .fb-threshold{display:flex;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap}
      .fb-threshold-stars{display:inline-flex;gap:3px}
      .fb-tstar{appearance:none;border:0;background:transparent;padding:2px;cursor:pointer;font-size:20px;color:#e4e7ec;transition:transform .1s ease,color .12s ease;line-height:1}
      .fb-tstar.lit{color:#f6b83c}
      .fb-tstar:hover{transform:scale(1.15)}
      .fb-threshold-note{color:var(--fm-text-3,#667085);font-size:11.5px;font-weight:750}
      .fb-dest{display:flex;align-items:center;gap:9px;border:1px solid var(--fm-border,#e4e7ec);border-radius:11px;background:#fbfcfd;padding:9px 10px;margin-top:9px}
      .fb-dest-icon{display:grid;place-items:center;width:30px;height:30px;border-radius:8px;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);color:var(--fm-text-2,#475467);font-size:12px;flex:0 0 auto}
      .fb-dest-fields{flex:1;display:grid;grid-template-columns:130px minmax(0,1fr);gap:7px;min-width:0}
      .fb-dest-fields input{width:100%;border:1px solid var(--fm-border-strong,#d8dde4);border-radius:8px;background:var(--fm-surface,#fff);padding:7px 9px;color:var(--fm-text-2,#344054);font:750 11.5px/1.3 inherit;outline:0;min-width:0}
      .fb-dest-fields input:focus{border-color:var(--primary-readable,var(--primary,#d93025))}
      .fb-dest-remove{appearance:none;border:0;background:transparent;color:var(--fm-text-3,#98a2b3);cursor:pointer;font-size:12px;padding:6px;border-radius:7px;flex:0 0 auto}
      .fb-dest-remove:hover{color:#b42318;background:#fef3f2}
      .fb-dest-add{display:flex;gap:6px;flex-wrap:wrap;margin-top:11px}
      .fb-dest-add button{appearance:none;display:inline-flex;align-items:center;gap:7px;min-height:34px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);padding:0 11px;color:var(--fm-text-2,#475467);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
      .fb-dest-add button:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 14px}
      @container fbcol (max-width:520px){.fb-grid2{grid-template-columns:1fr}}
      .fb-empty{border:1px dashed #ccd4dd;border-radius:10px;padding:16px;text-align:center;color:#7b8794;font-size:11px;font-weight:800;margin-top:12px}
      .fb-no-review-link{display:flex;align-items:center;gap:8px;margin-top:10px;border:1px solid #fecdca;background:#fef3f2;border-radius:10px;padding:10px 12px;color:#b42318;font-size:12px;font-weight:800;line-height:1.4}
      .fb-no-review-link[hidden]{display:none}
      .fb-no-review-link i{color:#d92d20;font-size:12px}
      /* Responses tab */
      .fb-resp-wrap{display:grid;gap:14px}
      .fb-stats{display:grid;grid-template-columns:repeat(5,1fr);gap:10px}
      .fb-stat{border:1px solid var(--fm-border,#e4e7ec);border-radius:13px;background:var(--fm-surface,#fff);padding:14px 15px;box-shadow:0 1px 3px rgba(16,24,40,.04)}
      .fb-stat b{display:block;font-size:22px;letter-spacing:-.02em;color:var(--fm-text,#101828)}
      .fb-stat b .max{color:var(--fm-text-3,#98a2b3);font-size:12px;font-weight:800}
      .fb-stat span{display:block;margin-top:3px;color:var(--fm-text-3,#667085);font-size:9.5px;font-weight:900;letter-spacing:.05em;text-transform:uppercase}
      .fb-stat.alert b{color:#b42318}
      .fb-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
      .fb-search{position:relative;flex:1;min-width:220px}
      .fb-search i{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:var(--fm-text-3,#98a2b3);font-size:11px}
      .fb-search input{width:100%;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:11px;background:var(--fm-surface,#fff);padding:10px 12px 10px 32px;color:var(--fm-text-2,#344054);font:750 12px/1.4 inherit;outline:0}
      .fb-search input:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}
      .fb-filters{display:flex;gap:5px;flex-wrap:wrap}
      .fb-chip{appearance:none;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;background:var(--fm-surface,#fff);padding:7px 12px;color:var(--fm-text-3,#667085);font:850 11px/1 inherit;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
      .fb-chip i{color:#f6b83c;font-size:9px}
      .fb-chip.on{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.06)}
      .fb-chip.attention i{color:#b42318}
      /* Responses rows: one list, a row per request (avatar, who + project + when, stars or where it stands, chips, comment) */
      .fb-resp-wrap{container-type:inline-size}
      .fb-stat b .max{display:inline;margin:0;font-size:12px;letter-spacing:0;text-transform:none}
      @container (max-width:640px){.fb-stats{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.fb-stat{padding:10px 11px;border-radius:11px}.fb-stat b{font-size:18px}.fb-stat span{font-size:8.5px}.fb-search{flex-basis:100%;min-width:0}}
      /* Beside the docked assistant there is still room for the five figures in one row. */
      @container (min-width:480px) and (max-width:640px){.fb-stats{grid-template-columns:repeat(5,minmax(0,1fr))}.fb-stat{padding:10px 9px}}
      .fb-rows{container-type:inline-size;display:grid;border:1px solid var(--fm-border,#eaecf0);border-radius:14px;background:var(--fm-surface,#fff);overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04)}
      .fb-rows>.fb-empty{margin:0;border:0;border-radius:0}
      .fb-row{position:relative;display:grid;grid-template-columns:36px minmax(0,1fr);gap:12px;padding:13px 16px;border-top:1px solid #f2f4f7;cursor:pointer;outline:0;transition:background-color .14s ease;-webkit-tap-highlight-color:transparent}
      .fb-row:first-child{border-top:0}
      .fb-row:hover{background:var(--fm-surface-2,#f9fafb)}
      .fb-row:focus-visible{background:var(--fm-surface-2,#f9fafb);box-shadow:inset 0 0 0 2px rgba(var(--primary-rgb,217,48,37),.3)}
      .fb-row.attention{background:#fffbfa}
      .fb-row.attention:hover{background:#fef6f5}
      .fb-row.attention::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:#d92d20}
      .fb-row-av{width:36px;height:36px;border-radius:8px;display:grid;place-items:center;background:#eef2f7;color:#182230;font-size:13px;font-weight:1000;letter-spacing:.02em}
      .fb-row.attention .fb-row-av{background:#fee4e2;color:#b42318}
      .fb-row.waiting .fb-row-av{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085)}
      .fb-row-main{min-width:0;display:grid;gap:5px}
      .fb-row-head{display:flex;align-items:baseline;gap:8px;min-width:0}
      .fb-row-name{flex:0 1 auto;min-width:0;font-size:14px;font-weight:1000;color:var(--fm-text,#101828);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fb-row-proj{flex:0 1 auto;min-width:0;font-size:12.5px;font-weight:800;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fb-row-proj::before{content:'\\00b7';margin-right:8px;color:#c0c7d2}
      .fb-row-when{margin-left:auto;flex:0 0 auto;padding-left:8px;font-size:12px;font-weight:800;color:var(--fm-text-3,#98a2b3);white-space:nowrap}
      .fb-row-line{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;min-width:0}
      .fb-row-stars{display:inline-flex;gap:2px;font-size:12px;color:#e4e7ec}
      .fb-row-stars .lit{color:#f5a524}
      .fb-row.attention .fb-row-stars .lit{color:#d92d20}
      .fb-row-score{font-size:12px;font-weight:900;color:var(--fm-text-2,#475467);margin-left:-4px}
      .fb-row.attention .fb-row-score{color:#b42318}
      .fb-row-waiting{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:800;color:var(--fm-text-3,#667085)}
      .fb-row-waiting i{font-size:11px;color:var(--fm-text-3,#98a2b3)}
      .fb-row-chips{display:inline-flex;flex-wrap:wrap;gap:5px;min-width:0}
      .fb-rchip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border:1px solid var(--fm-border,#eaecf0);border-radius:6px;background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467);font-size:11px;font-weight:850;white-space:nowrap}
      .fb-rchip i{font-size:10px;color:var(--fm-text-3,#98a2b3)}
      .fb-rchip.alert{border-color:#fecdca;background:#fef3f2;color:#b42318}
      .fb-rchip.alert i{color:#d92d20}
      .fb-rchip.review{border-color:#d1e0ff;background:#eff4ff;color:#3538cd}
      .fb-rchip.review i{color:#444ce7}
      .fb-row-quote{margin:1px 0 0;color:var(--fm-text-2,#344054);font-size:13px;line-height:1.5;font-weight:600;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
      .fb-row.attention .fb-row-quote{color:#7a271a}
      .fb-row.open .fb-row-quote{display:block;-webkit-line-clamp:unset}
      .fb-row-timeline{list-style:none;margin:4px 0 0;padding:9px 0 2px;border-top:1px dashed var(--fm-border,#eaecf0);display:grid;gap:7px}
      .fb-row-timeline li{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:8px;align-items:center;font-size:12px;font-weight:750;color:var(--fm-text-2,#475467)}
      .fb-row-timeline li i{font-size:10px;color:var(--fm-text-3,#98a2b3);text-align:center}
      .fb-row-timeline li.alert,.fb-row-timeline li.alert i{color:#b42318}
      .fb-row-timeline time{color:var(--fm-text-3,#98a2b3);font-weight:800;white-space:nowrap}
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
      .fb-pv-steps::before,.fb-pv-steps::after{content:'';position:absolute;left:13px;top:50%;height:2px;margin-top:-1px;border-radius:2px;background:var(--fm-surface-3,#e4e7ec);right:13px}
      .fb-pv-steps::after{right:auto;width:calc((100% - 26px) * var(--fb-pv-progress));background:var(--primary-readable,var(--primary,#d93025));transition:width .28s cubic-bezier(.2,.8,.2,1)}
      .fb-pv-steps>li{position:relative;z-index:1;display:flex}
      .fb-pv-step{appearance:none;display:grid;place-items:center;width:26px;height:26px;padding:0;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:50%;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font:inherit;font-size:11px;font-weight:800;line-height:1;cursor:pointer;transition:background-color .2s ease,border-color .2s ease,color .2s ease,transform .2s ease,box-shadow .2s ease}
      .fb-pv-step:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-pv-step.done{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fb-pv-step[aria-current=step]{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff);transform:scale(1.1);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.14)}
      .fb-pv-step:focus-visible,.fb-pv-restart:focus-visible,.fb-eye:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .fb-pv-restart{appearance:none;flex:none;display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
      .fb-pv-restart:hover{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text,#101828)}
      .fb-pv-stars.small{margin:10px 0 2px;gap:2px}.fb-pv-stars.small .fb-pv-star{font-size:14px}
      /* Workflow's sections: a question as the heading, the eye on the right shows that step in the preview. */
      .fb-wf-title{font-size:14.5px!important;line-height:1.35}
      .fb-wf-title>span{min-width:0}
      .fb-root .fb-wf-section>.fb-card-head{flex-wrap:nowrap;align-items:flex-start;margin-bottom:0}
      .fb-wf-section>.fb-card-head>.fb-wf-title{min-width:0;align-items:flex-start;padding-top:6px}
      .fb-wf-section>.fb-card-head>.fb-wf-title>i{margin-top:3px}
      .fb-eye{appearance:none;flex:none;display:grid;place-items:center;width:32px;height:32px;padding:0;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font-size:13px;cursor:pointer;transition:color .15s ease,border-color .15s ease,background-color .15s ease}
      .fb-eye:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05)}
      .fb-wf-section .fb-mode{margin-top:14px}
      @media(prefers-reduced-motion:reduce){.fb-pv-stage.fwd,.fb-pv-stage.back{animation:none}.fb-pv-steps::after,.fb-pv-step{transition:none}}
      .fb-pv-brand{display:flex;flex-direction:column;align-items:center;gap:8px;padding:6px 0 14px}
      .fb-pv-brand img{max-height:34px;max-width:150px;object-fit:contain}
      .fb-pv-brand .nm{font-size:11px;font-weight:900;color:#17212b}
      .fb-pv-card{background:var(--fm-surface,#fff);border:1px solid #e8ebf0;border-radius:16px;padding:20px 15px;box-shadow:0 10px 26px rgba(16,24,40,.08);text-align:center}
      .fb-pv-card h4{margin:0;font-size:15px;letter-spacing:-.01em;color:var(--fm-text,#101828)}
      .fb-pv-sub{margin:7px 0 0;color:var(--fm-text-3,#667085);font-size:10.5px;line-height:1.5;font-weight:650}
      .fb-pv-stars{display:flex;justify-content:center;gap:5px;margin:16px 0 5px}
      .fb-pv-star{appearance:none;border:0;background:transparent;padding:2px;cursor:pointer;font-size:23px;color:#e4e7ec;transition:transform .1s ease,color .12s ease;line-height:1}
      .fb-pv-star.lit{color:#f6b83c}
      .fb-pv-star:hover{transform:scale(1.18)}
      .fb-pv-hint{color:var(--fm-text-3,#98a2b3);font-size:8.5px;font-weight:900;letter-spacing:.06em;text-transform:uppercase}
      .fb-pv-textarea{width:100%;margin-top:12px;border:1px solid var(--fm-border-strong,#d8dde4);border-radius:10px;background:#fbfcfd;padding:10px;min-height:54px;color:var(--fm-text-3,#98a2b3);font:650 10px/1.5 inherit;text-align:left}
      .fb-pv-cta{appearance:none;border:0;width:100%;margin-top:10px;border-radius:10px;background:var(--fb-pv-brand,var(--primary,#d93025));color:#fff;font:900 11px/1 inherit;padding:12px;letter-spacing:.01em;cursor:pointer}
      .fb-pv-check{width:44px;height:44px;margin:2px auto 12px;border-radius:50%;background:rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.12);display:grid;place-items:center;color:var(--fb-pv-brand,var(--primary,#d93025));font-size:17px}
      .fb-pv-dest{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:11px;background:var(--fm-surface,#fff);padding:10px 12px;margin-top:8px;font:800 11px/1.2 inherit;color:var(--fm-text,#101828);text-align:left}
      .fb-pv-dest i.brand{color:var(--fm-text-2,#475467);font-size:11px}
      .fb-pv-dest .go{color:var(--fb-pv-brand,var(--primary,#d93025));font-size:11px}
      .fb-pv-note{margin-top:12px;color:var(--fm-text-3,#667085);font-size:9.5px;line-height:1.55;font-weight:650}
      /* SMS preview */
      .fb-sms-thread{padding:10px 4px}
      .fb-sms-from{text-align:center;color:var(--fm-text-3,#98a2b3);font-size:9px;font-weight:900;letter-spacing:.04em;margin-bottom:10px}
      .fb-sms-bubble{max-width:88%;border-radius:16px;border-bottom-left-radius:5px;background:#e9ebef;color:#17212b;padding:11px 13px;font:650 11.5px/1.55 inherit;white-space:pre-wrap;word-break:break-word}
      .fb-sms-link{display:inline-block;margin-top:2px;color:#1570cd;text-decoration:underline;word-break:break-all}
      .fb-sms-time{color:var(--fm-text-3,#98a2b3);font-size:8.5px;font-weight:800;margin:5px 0 0 6px}
      /* Email + portal previews are always available, even when their channel is off. */
      .fb-email{background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:13px;overflow:hidden;box-shadow:0 8px 22px rgba(16,24,40,.08)}
      .fb-email-bar{display:flex;align-items:center;gap:5px;background:var(--fm-surface-3,#f2f4f7);border-bottom:1px solid var(--fm-border,#e4e7ec);padding:9px 11px}.fb-email-bar i{font-size:7px;color:var(--fm-text-3,#98a2b3)}
      .fb-email-head{padding:12px 13px;border-bottom:1px solid #eef1f4}.fb-email-head b{display:block;color:var(--fm-text,#101828);font-size:11px;line-height:1.35}.fb-email-head span{display:block;color:var(--fm-text-3,#98a2b3);font-size:8.5px;font-weight:750;margin-top:5px}
      .fb-email-body{padding:15px 13px 18px;color:var(--fm-text-2,#344054);font:650 10.5px/1.6 inherit;white-space:pre-wrap;word-break:break-word}.fb-email-link{color:#1570cd;text-decoration:underline;word-break:break-all}
      .fb-portal-shell{background:#f4f6f8;border:1px solid #dfe4ea;border-radius:13px;overflow:hidden;min-height:330px}.fb-portal-head{display:flex;align-items:center;gap:8px;background:var(--fm-surface,#fff);border-bottom:1px solid var(--fm-border,#e4e7ec);padding:12px}.fb-portal-head img{max-width:72px;max-height:22px}.fb-portal-head b{font-size:10px;color:var(--fm-text,#101828)}
      .fb-portal-content{padding:14px 10px;display:grid;gap:10px}.fb-portal-project{margin:0;color:var(--fm-text,#101828);font-size:12px;font-weight:900}
      .fb-portal-card{display:flex;flex-direction:column;align-items:flex-start;gap:8px;border:1px solid rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.22);border-radius:12px;background:linear-gradient(120deg,rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.07),rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.02));padding:12px}
      .fb-portal-stars{color:#f6b83c;font-size:12px;letter-spacing:1.5px}.fb-portal-copy b{display:block;font-size:10.5px;color:var(--fm-text,#101828)}.fb-portal-copy span{display:block;margin-top:3px;font-size:9px;color:var(--fm-text-3,#667085);font-weight:600;line-height:1.45}
      .fb-portal-btn{align-self:stretch;border:0;font-family:inherit;cursor:pointer;border-radius:9px;background:var(--fb-pv-brand,var(--primary,#d93025));color:var(--fb-pv-on-brand,#fff);padding:9px;font-size:9.5px;font-weight:800;box-shadow:0 6px 14px rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.22)}
      .fb-portal-steps{background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;padding:10px;display:grid;gap:8px}.fb-portal-steps-head{display:flex;justify-content:space-between;align-items:baseline}.fb-portal-steps-head b{font-size:10.5px;color:var(--fm-text,#101828)}.fb-portal-steps-head span{font-size:9px;color:var(--fm-text-3,#667085);font-weight:700}
      .fb-portal-step{appearance:none;display:grid;grid-template-columns:16px minmax(0,1fr);gap:8px;align-items:flex-start;text-align:left;border:1px solid rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.42);box-shadow:0 0 0 3px rgba(var(--fb-pv-brand-rgb,var(--primary-rgb,217,48,37)),.1);border-radius:8px;background:var(--fm-surface,#fff);padding:9px;font-family:inherit;cursor:pointer}
      .fb-portal-step i{width:14px;height:14px;margin-top:1px;border-radius:50%;border:2px solid var(--fb-pv-brand,var(--primary,#d93025));box-sizing:border-box}.fb-portal-step b{display:block;font-size:9.5px;color:var(--fm-text,#101828)}.fb-portal-step small{display:block;margin-top:2px;font-size:8.5px;color:var(--fm-text-3,#667085);line-height:1.4}
      /* Save bar */
      .fb-savebar{position:sticky;bottom:10px;grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:13px;background:var(--fm-surface,#fff);box-shadow:0 12px 30px rgba(16,24,40,.14);padding:11px 14px;opacity:0;pointer-events:none;transform:translateY(6px);transition:opacity .16s ease,transform .16s ease;z-index:5}
      .fb-savebar.show{opacity:1;pointer-events:auto;transform:none}
      .fb-savebar span{color:var(--fm-text-2,#475467);font-size:11.5px;font-weight:800}
      .fb-savebar .actions{display:flex;gap:8px}
      .fb-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);padding:0 14px;color:var(--fm-text-2,#344054);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
      .fb-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fb-btn.primary:hover{filter:brightness(1.06)}
      .fb-btn.primary:disabled{border-color:var(--fm-border,#e4e7ec);background:var(--fm-surface-3,#e4e7ec);color:var(--fm-text-3,#98a2b3);cursor:default;filter:none}
      .fb-btn:not(.primary):hover{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text,#101828)}
      /* Too little room for the preview beside the settings: it goes under them, at a phone's size. */
      @container fbroot (max-width:539px){.fb-layout{grid-template-columns:minmax(0,1fr)}.fb-preview{position:static;height:min(600px,calc(100vh - 140px));max-width:340px;margin:0 auto;width:100%}.fb-phone{border-width:6px;border-radius:28px}}
      /* (i) tips (hint): explanations live here, not in paragraphs (FM-548) */
      .fb-tip-host{position:relative}
      .fb-root .fb-hint{appearance:none;display:inline-grid;place-items:center;flex:none;width:26px;height:26px;margin:-6px 0;padding:0;border:0;border-radius:99px;background:none;color:var(--fm-text-3,#98a2b3);font:inherit;font-size:13px;cursor:help;vertical-align:middle}
      .fb-root .fb-hint i{color:inherit;font-size:inherit}
      .fb-root .fb-hint:hover,.fb-root .fb-hint[aria-expanded="true"]{color:var(--fm-text-2,#475467)}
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
        .fb-card{padding:14px;border-radius:12px}
        .fb-card-head{flex-wrap:wrap}
        .fb-segmented>button{padding:0 10px}
        .fb-dest-fields{grid-template-columns:1fr}
        .fb-mode{display:flex}.fb-mode>button{flex:1 1 0;padding:0 6px;white-space:normal}
        .fb-threshold{gap:6px 10px}
      }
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
      timingRules:null,      // each timing's automation rule and the company's kinds of work (the settings API's timing_rules)
      ruleDetails:false,     // the chosen timing's More details open
      typeRule:false,        // type the chosen timing's words in (it was just picked)
      saving:false
    };
    const headerHost = options.headerHost || null;
    let deliveryTimingInsight = null;
    let destroyed = false;
    controllers.set(host, {
      destroy(){
        destroyed = true;
        written?.editor?.destroy();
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
        const timing = text(object(state.settings.delivery).trigger);
        const timingRule = timing === 'schedule' ? 'feedback_scheduled_requests' : text(object(object(object(state.timingRules).timings)[timing]).rule_id);
        return { subtab:state.tab, timing, ...(timingRule ? { timing_automation_rule:timingRule, timing_rule_applies_to:text(object(object(object(state.timingRules).timings)[timing]).applies_to, 'all') } : {}),
          channels:['sms','email','portal'].filter(on).join(','),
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
        state.timingRules = object(settingsResult?.timing_rules);
        state.revision = Number(settingsResult?.revision || 0);
        state.saved = JSON.stringify(state.settings);
        if (!state.previewChosen) state.previewTab = channelOrder()[0];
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
    // The order channels are offered in (the message tabs and the preview switch): on first, then off but available, then
    // ones the organization does not have. Read from the saved settings, so switching one on or off does not reorder the
    // tabs under the person's pointer; the order follows once saved.
    function channelOrder(){
      let saved = {};
      try { saved = object(object(JSON.parse(state.saved || '{}')).channels); } catch (_) { saved = {}; }
      const rank = (key) => !channelAvailable(key) ? 2 : (key === 'portal' ? saved[key] === true : saved[key] !== false) ? 0 : 1;
      return CHANNELS.map((key, index) => ({ key, index })).sort((a, b) => rank(a.key) - rank(b.key) || a.index - b.index).map((entry) => entry.key);
    }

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

    const SAMPLE_PROJECT = 'the roof replacement';
    function mergeSample(template){
      const theme = brandTheme();
      const name = text(sampleOf().name);
      return String(template ?? '')
        .replace(/\{\{\s*customer_first_name\s*\}\}/g, () => name.split(/\s+/)[0])
        .replace(/\{\{\s*customer_name\s*\}\}/g, () => name)
        .replace(/\{\{\s*company_name\s*\}\}/g, theme.name)
        .replace(/\{\{\s*project_title\s*\}\}/g, SAMPLE_PROJECT)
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
      if (written) written.back = written.editor?.hold() || null;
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
        ${String(channelMessagesCard())}
      `;
    }

    function workflowView(scale){
      return `
        ${String(surveyCard())}
        ${String(reviewCard(scale))}
      `;
    }

    // When a request goes out is an organization automation rule (feedback/setup.ts): each preset is a default rule,
    // and choosing one switches it on when saved. The chosen preset says in plain words what its rule does (typed in
    // when picked: written here from the rule, not by a model), More details lists its parts, and Edit hands it to the
    // in-page assistant, which is how a rule is changed (which kinds of work it runs for, when it runs).
    const TIMING_PRESETS = () => [
      { key:'manual', icon:'fas fa-hand-pointer', label:t('m_5832abd7cf0637', 'Manually only') },
      { key:'project_completed', icon:'fas fa-flag-checkered', label:t('m_db872e4acca3f4', 'When work is completed') },
      { key:'final_payment', icon:'fas fa-circle-dollar-to-slot', label:t('m_db9237afcc561c', 'After final payment') }
    ];
    // Timings no longer offered, shown only while they are the organization's (a crew closeout rule, a schedule, a
    // scope's own automation), so a company on one still sees what it has.
    const TIMING_KEPT = () => ({
      crew_completed:{ key:'crew_completed', icon:'fas fa-clipboard-check', label:t('m_7e8f49260656d9', 'After crew closeout') },
      schedule:{ key:'schedule', icon:'fas fa-calendar-days', label:t('feedback_timing_schedule', 'On a schedule') },
      workflow:{ key:'workflow', icon:'fas fa-route', label:t('feedback_timing_workflow', "When a project's workflow asks") }
    });
    const timingRules = () => object(state.timingRules);
    const ruleOf = (key) => object(object(timingRules().timings)[key]);
    function listWords(items, max = 5){
      const names = items.filter(Boolean);
      const shown = names.length > max ? [...names.slice(0, max - 1), t('feedback_rule_more', '{n} more').replace('{n}', String(names.length - (max - 1)))] : names;
      try { return new Intl.ListFormat(globalThis.PlatformLanguage?.locale?.() || undefined, { style:'long', type:'conjunction' }).format(shown); }
      catch { return shown.join(', '); }
    }
    // The kinds of work a rule runs for: every project (naming the company's kinds of work), or the ones it is limited to.
    function ruleScope(key){
      const kinds = object(timingRules().kinds_of_work);
      const templates = array(kinds.templates).map(object), categories = array(kinds.categories).map(object);
      const limit = object(ruleOf(key).limit);
      const named = [
        ...array(limit.category_ids).map((id) => text(categories.find((entry) => entry.id === id)?.label, id)),
        ...array(limit.template_ids).map((id) => text(templates.find((entry) => entry.id === id)?.name, id))
      ];
      if (named.length) return { all:false, words:t('feedback_rule_runs_for_some', 'Runs only for {kinds} projects.').replace('{kinds}', listWords(named)), list:listWords(named, 12) };
      const every = templates.map((entry) => text(entry.name));
      return { all:true, words:every.length ? t('feedback_rule_runs_for_every_kinds', 'Runs for every project: {kinds}.').replace('{kinds}', listWords(every)) : t('feedback_rule_runs_for_every', 'Runs for every project.'),
        list:every.length ? t('feedback_rule_every_kinds', 'Every project ({kinds})').replace('{kinds}', listWords(every, 12)) : t('feedback_rule_every', 'Every project') };
    }
    // What the chosen timing's rule does, in plain words (deterministic, from the rule as stored).
    function ruleWords(key){
      if (key === 'manual') return t('feedback_rule_manual', "Nothing goes out by itself. Someone sends the request from a project's Overview with Ask for a review.");
      if (key === 'workflow') return t('feedback_rule_workflow', "No company-wide automation: a request goes out when a project's own workflow asks for one.");
      if (key === 'schedule') {
        const words = text(object(timingRules().schedule).description);
        return words ? t('feedback_rule_schedule', 'Asks on a schedule: {when}.').replace('{when}', words.replace(/\.$/, '')) : t('feedback_rule_schedule_plain', 'Asks on a schedule the assistant set up.');
      }
      const event = key === 'project_completed'
        ? t('feedback_rule_completed', "Sends one feedback request when a project's work is completed: every stage of its scope is done.")
        : key === 'final_payment'
          ? t('feedback_rule_final_payment', "Sends one feedback request when a project's final payment comes in.")
          : t('feedback_rule_crew', 'Sends one feedback request when the crew completes its closeout checklist.');
      return `${event} ${ruleScope(key).words}`;
    }
    function ruleDetails(key){
      const rule = ruleOf(key);
      const on = CHANNELS.filter(channelOn).map(channelLabel);
      const row = (label, value, mono) => `<div><dt>${esc(label)}</dt><dd${mono ? ' class="mono"' : ''}>${esc(value)}</dd></div>`;
      const trigger = key === 'project_completed' ? t('feedback_rule_trigger_completed', 'A scope finishes (every stage done)')
        : key === 'final_payment' ? t('feedback_rule_trigger_payment', 'A payment is received')
        : t('feedback_rule_trigger_crew', 'A closeout checklist is completed');
      return `<dl class="fb-rule-details">
        ${row(t('feedback_rule_detail_trigger', 'Trigger'), trigger)}
        ${row(t('feedback_rule_detail_condition', 'Condition'), key === 'final_payment' ? t('feedback_rule_condition_final', 'It is the final payment') : t('feedback_rule_condition_none', 'None'))}
        ${row(t('feedback_rule_detail_projects', 'Projects'), ruleScope(key).list)}
        ${row(t('feedback_rule_detail_channels', 'Sends by'), on.length ? listWords(on) : t('feedback_rule_no_channels', 'No channel is on'))}
        ${row(t('feedback_rule_detail_once', 'Repeats'), t('feedback_rule_once', 'Never: one request per project'))}
        ${rule.rule_id ? row(t('feedback_rule_detail_rule', 'Automation rule'), rule.rule_id, true) : ''}
      </dl>`;
    }
    const ruleIdOf = (key) => key === 'schedule' ? 'feedback_scheduled_requests' : text(ruleOf(key).rule_id);

    function deliveryTimingCard(){
      const selected = text(delivery().trigger, 'workflow');
      const presets = TIMING_PRESETS();
      const kept = TIMING_KEPT()[selected];
      const options = kept ? [...presets, kept] : presets;
      const words = ruleWords(selected);
      const automatic = !!ruleIdOf(selected);
      const option = (entry) => {
        const on = entry.key === selected;
        return `<div class="fb-rule ${on ? 'on' : ''}">
          <button type="button" class="fb-rule-pick" data-fb-trigger="${esc(entry.key)}" role="radio" aria-checked="${on}"><span class="fb-rule-dot" aria-hidden="true"></span><i class="${esc(entry.icon)}" aria-hidden="true"></i><b>${esc(entry.label)}</b></button>
          ${on ? `<div class="fb-rule-body">
            <p class="fb-rule-text"><span class="fb-sr">${esc(words)}</span><span data-fb-rule-text aria-hidden="true">${esc(words)}</span></p>
            ${automatic ? `<div class="fb-rule-actions">
              <button type="button" class="fb-rule-more" data-fb-rule-more aria-expanded="${!!state.ruleDetails}"><i class="fas fa-chevron-${state.ruleDetails ? 'up' : 'down'}" aria-hidden="true"></i>${esc(state.ruleDetails ? t('feedback_rule_less', 'Fewer details') : t('feedback_rule_more_details', 'More details'))}</button>
              <button type="button" class="fb-btn fb-rule-edit" data-fb-rule-edit="${esc(entry.key)}"><i class="fas fa-pen" aria-hidden="true"></i>${esc(t('feedback_rule_edit', 'Edit'))}</button>
            </div>
            ${state.ruleDetails && entry.key !== 'schedule' ? ruleDetails(entry.key) : ''}` : ''}
          </div>` : ''}
        </div>`;
      };
      return `<div class="fb-card wide">
        <div class="fb-card-head fb-tip-host"><strong><i class="fas fa-clock"></i>${th('m_4dcdaed478d0bf', ' When should this be sent?')}</strong><span data-feedback-timing-insight></span></div>
        <div class="fb-rule-list" role="radiogroup">${options.map(option).join('')}</div>
      </div>`;
    }

    // Opens the in-page assistant (the portal's own dock or tray, as its button does) with the rule named in the
    // message box, for the person to say what to change; the page context names the rule too.
    function editRule(key){
      const assistant = root.PlatformAssistant;
      if (!assistant?.open) { toast(t('feedback_rule_no_agent', 'The assistant is not available'), t('feedback_rule_no_agent_detail', 'Open it from the top bar to change this automation.'), false); return; }
      const label = text((TIMING_PRESETS().find((entry) => entry.key === key) || TIMING_KEPT()[key] || {}).label, key);
      assistant.open();
      assistant.setDraft?.(t('feedback_rule_edit_draft', 'I want to make some small changes to this automation: "{name}" (automation rule {id}). ')
        .replace('{name}', label).replace('{id}', ruleIdOf(key)));
    }

    // Types the chosen preset's words in, once, when it was just picked. Screen readers get the whole sentence at once.
    let typing = 0;
    function typeRuleText(){
      const target = rootEl.querySelector('[data-fb-rule-text]');
      const token = ++typing;
      if (!target || !state.typeRule) return;
      state.typeRule = false;
      if (root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
      const full = target.textContent;
      const started = performance.now(), duration = Math.min(1100, Math.max(350, full.length * 9));
      target.textContent = '';
      target.classList.add('typing');
      const step = (now) => {
        if (token !== typing || destroyed || !target.isConnected) return;
        const shown = Math.min(full.length, Math.ceil(full.length * (now - started) / duration));
        target.textContent = full.slice(0, shown);
        if (shown < full.length) requestAnimationFrame(step); else target.classList.remove('typing');
      };
      requestAnimationFrame(step);
    }

    // What each message says, one channel at a time: Text, Email and Portal as the platform segmented control, each
    // with its own on/off and, while on, its message. A channel the organization does not have (comms.sms, comms.email,
    // platform.customer_portal; the settings API's available_channels) stays as a tab, locked, saying why; the server
    // refuses switching it on. The tab is the channel the shared preview shows.
    function channelMessagesCard(){
      const messageState = messages();
      const unavailable = {
        sms:t('feedback_channel_sms_unavailable', 'Text messages are off for your company.'),
        email:t('feedback_channel_email_unavailable', 'Email is off for your company.'),
        portal:t('feedback_channel_portal_unavailable', 'The customer portal is off for your company.')
      };
      const icons = { sms:'fa-message', email:'fa-envelope', portal:'fa-window-maximize' };
      const active = CHANNELS.includes(state.previewTab) ? state.previewTab : channelOrder()[0];
      const tab = (key) => {
        const locked = !channelAvailable(key), on = channelOn(key);
        return `<button type="button" data-fb-message-tab="${key}" aria-pressed="${key === active}" class="${locked ? 'locked' : on ? 'is-on' : 'is-off'}"${locked ? ` data-fm-tooltip="${esc(unavailable[key])}" title="${esc(unavailable[key])}"` : ''}><i class="fas ${locked ? 'fa-lock' : icons[key]}" aria-hidden="true"></i><span>${esc(channelLabel(key))}</span>${locked ? '' : `<span class="fb-tab-dot" aria-label="${esc(on ? t('feedback_channel_on', 'On') : t('feedback_channel_off', 'Off'))}"></span>`}</button>`;
      };
      const sendBy = { sms:t('feedback_send_by_text', 'Send it by text'), email:t('feedback_send_by_email', 'Send it by email'), portal:t('feedback_send_by_portal', 'Show it in the customer portal') };
      let body = '';
      if (!channelAvailable(active)) {
        body = `<div class="fb-channel-locked"><i class="fas fa-lock" aria-hidden="true"></i><span>${esc(unavailable[active])}</span></div>`;
      } else {
        const on = channelOn(active);
        const toggle = segmented('data-fb-channel-set', on ? 'on' : 'off', [{ id:'off', label:t('feedback_channel_off', 'Off') }, { id:'on', label:t('feedback_channel_on', 'On') }], 'fb-onoff');
        body = `<div class="fb-channel-row"><b>${esc(sendBy[active])}</b>${toggle}</div>${on ? '<div data-fb-message></div>' : ''}`;
      }
      return `<div class="fb-card wide fb-messages">
        <div class="fb-card-head"><strong><i class="fas fa-message"></i>${esc(t('feedback_messages_question', 'What should each message say?'))}</strong></div>
        <div class="fb-segmented fill fb-message-tabs" role="group">${channelOrder().map(tab).join('')}</div>
        ${body}
      </div>`;
    }

    // The message being written (libraries/message-editor). It is kept while the settings are drawn again, as every save
    // does, so the person writes on. The stored words are in its inputs, exactly, and change only when the person does.
    const MESSAGE_FIELDS = {
      sms: { body:['sms_text', 'sms'] },
      email: { subject:['email_subject', 'email_subject'], body:['email_body', 'email_body'] },
      portal: { title:['portal_title', 'portal_title', 'How did we do?'], body:['portal_body', 'portal_body', 'Tell us how everything went — it only takes a few seconds.'], button:['portal_cta', 'portal_cta', 'Leave feedback'] }
    };
    let written = null, sampled = null;
    const sampleOf = () => sampled || { id:'', name:'Sarah Mitchell', email:'sarah@example.com', phone:'(555) 010-0142' };
    function putMessage(){
      const slot = rootEl.querySelector('[data-fb-message]');
      if (!slot) return;
      const channel = state.previewTab, fields = MESSAGE_FIELDS[channel], stored = (key, fallback) => { const words = String(messages()[key] ?? ''); return fallback && !words.trim() ? fallback : words; };
      if (written?.channel === channel && written.of === state.messageTurn) { slot.replaceWith(written.el); written.back?.(); written.back = null; return; }
      written?.editor?.destroy();
      const mine = { channel, of:state.messageTurn, el:document.createElement('div'), editor:null, back:null }, host = document.createElement('div'), inputs = {};
      written = mine;
      mine.el.className = 'fb-message';
      for (const [name, [key, id, fallback]] of Object.entries(fields)) {
        const input = inputs[name] = document.createElement('input');
        input.type = 'hidden'; input.dataset.fbInput = id; input.value = stored(key, fallback);
        input.addEventListener('input', () => { setDeep('messages', key, input.value); showPreview({ step:'message' }); });
        mine.el.append(input);
      }
      host.dataset.settingsAutosave = 'off';
      mine.el.append(host); slot.replaceWith(mine.el);
      Promise.resolve(root.FirstMateMessageEditor || root.FirstMateEmbeddableApps?.need('FirstMateMessageEditor')).then((library) => {
        if (written !== mine || destroyed) return;
        mine.editor = library.mount(host, {
          key:'feedback_request', channels:[channel], fields:inputs, look:brandTheme(), label:t('feedback_request', 'Feedback request'), sample:sampleOf(), onSample:(who) => { sampled = who; renderPreview(); },
          variables:['customer_first_name', 'customer_name', 'company_name', { key:'project_title', sample:SAMPLE_PROJECT }, { key:'link', sample:previewPublicLink }]
        });
        renderPreview();
      }).catch(() => toast(t('feedback_message_failed', 'The message could not be opened. Try again.'), '', false));
    }

    function bindDelivery(){
      putMessage();
      rootEl.querySelectorAll('[data-fb-message-tab]').forEach((button) => button.addEventListener('click', () => {
        state.previewTab = button.dataset.fbMessageTab; state.previewChosen = true;
        state.previewStep = 'message';
        render();
      }));
      rootEl.querySelectorAll('[data-fb-channel-set]').forEach((button) => button.addEventListener('click', () => {
        const key = state.previewTab;
        if (!channelAvailable(key) || channelOn(key) === (button.dataset.fbChannelSet === 'on')) return;
        setDeep('channels', key, button.dataset.fbChannelSet === 'on');
        render();
      }));
      rootEl.querySelectorAll('[data-fb-trigger]').forEach((button) => button.addEventListener('click', () => {
        if (text(delivery().trigger, 'workflow') === button.dataset.fbTrigger) return;
        setDeep('delivery', 'trigger', button.dataset.fbTrigger);
        state.typeRule = true;
        render();
      }));
      rootEl.querySelector('[data-fb-rule-more]')?.addEventListener('click', () => { state.ruleDetails = !state.ruleDetails; render(); });
      rootEl.querySelector('[data-fb-rule-edit]')?.addEventListener('click', (event) => editRule(event.currentTarget.dataset.fbRuleEdit));
      typeRuleText();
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
          ${destinations.map((destination, index) => destRow(object(destination), index)).join('')}
          <div class="fb-no-review-link" data-fb-no-review-link role="status"${reviewLinked() ? ' hidden' : ''}><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${th('feedback_wf_no_review_link', 'No review link yet, so customers won’t be asked for a review.')}</span></div>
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
    // A review is asked for only with a link to send them to (service.ts reviewOutcome); without one the customer is
    // thanked instead, and the Workflow says so in red.
    const reviewLinked = () => array(review().destinations).map(object).some((destination) => destination.enabled !== false && text(destination.url));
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
      if (CHANNELS.includes(channel)) { state.previewTab = channel; state.previewChosen = true; }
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
      if (!CHANNELS.includes(state.previewTab)) state.previewTab = channelOrder()[0];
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
          <button type="button" class="fb-pv-open fb-email-body" data-fb-pv-open>${root.FirstMateMessageEditor ? root.FirstMateMessageEditor.bodyHtml(mergeSample(messages().email_body), theme).replace(/ href="[^"]*"/g, '') : previewMessageHtml(text(messages().email_body), 'fb-email-link')}</button>
        </div>`;
        // The customer portal as the customer sees it on a phone (customer_portal.js feedbackCard and Next Steps): the
        // project, the request as a Next Steps item, and the feedback card below it on the summary. Either one opens
        // the rating page in a window over the portal; here it steps to the rating page.
        else if (state.previewTab === 'portal') screen = `<div class="fb-portal-shell">
          <div class="fb-portal-head">${theme.logo ? `<img src="${esc(theme.logo)}" alt="">` : ''}<b>${esc(theme.name)}</b></div>
          <div class="fb-portal-content">
            <p class="fb-portal-project">${th('feedback_pv_portal_project', 'Roof replacement')}</p>
            <div class="fb-portal-steps">
              <div class="fb-portal-steps-head"><b>${th('feedback_pv_portal_next_steps', 'Next Steps')}</b><span>0/1</span></div>
              <button type="button" class="fb-portal-step" data-fb-pv-open><i aria-hidden="true"></i><span><b>${th('feedback_pv_portal_step', 'Tell us how we did')}</b><small>${th('feedback_pv_portal_step_detail', 'Rate your project. It takes a few seconds.')}</small></span></button>
            </div>
            <div class="fb-portal-card">
              <div class="fb-portal-stars" aria-hidden="true">★★★★★</div>
              <div class="fb-portal-copy"><b>${esc(mergeSample(text(messages().portal_title, 'How did we do?')))}</b><span>${esc(mergeSample(text(messages().portal_body, 'Tell us how everything went — it only takes a few seconds.')))}</span></div>
              <button type="button" class="fb-portal-btn" data-fb-pv-open>${esc(text(messages().portal_cta, 'Leave feedback'))}</button>
            </div>
          </div>
        </div>`;
        else screen = `<div class="fb-sms-thread">
          <div class="fb-sms-from">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_12629ab4bb91ce",`${v0} &middot; TEXT MESSAGE`,{v0}) ?? `${v0} &middot; TEXT MESSAGE`)(esc(theme.name.toUpperCase()))}</div>
          <button type="button" class="fb-pv-open fb-sms-bubble" data-fb-pv-open>${text(messages().sms_text) ? previewMessageHtml(text(messages().sms_text), 'fb-sms-link') : esc(t('text_none', 'No text is written yet, so none is sent.'))}</button>
          ${text(messages().sms_text) ? `<div class="fb-sms-time">${(globalThis.PlatformLanguage?.htmlText("settings","m_08395ff7aa8e3a","Delivered") ?? "Delivered")}</div>` : ''}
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
        screen = `${brand}<div class="fb-pv-card">
          <div class="fb-pv-check"><i class="fas fa-check"></i></div>
          <h4>${esc(globalThis.PlatformLanguage?.text("settings","m_1d9048d24b091e","Thank you!") ?? "Thank you!")}</h4>
          <div class="fb-pv-stars small" aria-label="${rating}/${scale}">${starRow(scale, rating, 'fb-pv-star', 'data-fb-pv-star')}</div>
          <p class="fb-pv-sub">${esc(message)}</p>
          ${buttons}
        </div>`;
      }

      // The frame is drawn once; later calls swap the screen, the switch and the steps in place, so a step change can
      // slide and typing never flickers.
      if (!wrap.querySelector('[data-fb-pv-stage]')) {
        wrap.innerHTML = `
          ${segmented('data-fb-pv-tab', state.previewTab, channelOrder().map((key) => ({ id:key, label:channelLabel(key) })), 'fill fb-pv-channels')}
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
      if (rgb) {
        const lum = rgb.split(',').map((part) => Number(part) / 255).map((c) => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
        phone.style.setProperty('--fb-pv-on-brand', 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2] > 0.40 ? '#111111' : '#ffffff');
      }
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
          state.previewTab = target.dataset.fbPvTab; state.previewChosen = true;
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
        if (leavingEditor && isDirty()) { state.settings = JSON.parse(state.saved); state.messageTurn = {}; }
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

      if (state.tab === 'delivery') bindDelivery();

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
        rootEl.querySelector('[data-fb-no-review-link]')?.toggleAttribute('hidden', reviewLinked());
        showPreview({ step:'review' });
      }));
      bindDestField('data-fb-dest-label', 'label');
      bindDestField('data-fb-dest-url', 'url');

      rootEl.querySelector('[data-fb-save]')?.addEventListener('click', save);
      rootEl.querySelector('[data-fb-discard]')?.addEventListener('click', () => {
        state.settings = JSON.parse(state.saved);
        state.messageTurn = {};
        state.previewRating = 0;
        state.previewStep = state.tab === 'workflow' ? 'rating' : 'message';
        render();
      });
    }

    async function save(){
      if (state.saving || !isDirty()) return;
      state.saving = true;
      const sent = JSON.stringify(state.settings);
      const button = rootEl.querySelector('[data-fb-save]');
      if (button) { button.disabled = true; button.textContent = (globalThis.PlatformLanguage?.text("settings","m_ea600c018fb36c","Saving…") ?? "Saving…"); }
      try {
        const result = await api(settingsPath, { method:'PUT', body:{ ...state.settings, expected_revision: state.revision || undefined } });
        // What the person changed while it was saving stays, and is saved next.
        const since = JSON.stringify(state.settings) === sent ? null : state.settings;
        state.settings = object(result?.settings);
        if (result?.available_channels) state.available = { sms:true, email:true, portal:true, ...object(result.available_channels) };
        if (result?.timing_rules) state.timingRules = object(result.timing_rules);
        state.revision = Number(result?.revision || 0);
        state.saved = JSON.stringify(state.settings);
        if (since) { state.settings = since; setTimeout(save); }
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

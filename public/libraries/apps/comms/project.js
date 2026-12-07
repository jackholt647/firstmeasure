/* public/libraries/apps/comms/project.js
 * Project Comms tab — the per-project communications hub. Sub-tabs (Overview,
 * Email, Texts, Portal Chat) are a data-driven registry so future channels
 * (e.g. appointment recordings) are one entry + one renderer. Includes
 * cross-channel search, the comms AI panel, AI draft review, test-mode
 * badges/simulation, and a left-column takeover with per-project comms
 * controls.
 */
(function(){
  'use strict';

  const rootWindow = window;
  const Portal = rootWindow.Portal = rootWindow.Portal || {};
  const runtime = rootWindow.FirstMateEmbeddableApps;
  const util = Portal.util || {};

  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const timeLabel = (iso) => {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const today = new Date();
    const time = date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
    if (date.toDateString() === today.toDateString()) return time;
    return `${date.toLocaleDateString([], { month:'short', day:'numeric' })} ${time}`;
  };
  /** An (i) whose tip shows on hover on a desktop and opens and closes with a tap (bindHintTips). */
  const hintTip = (tip) => clean(tip) ? `<button type="button" class="fmco-hint-btn" data-co-tip aria-expanded="false" aria-label="${esc(tip)}"><i class="fa-solid fa-circle-info" aria-hidden="true"></i><span class="fmco-hint-tip" role="tooltip">${esc(tip)}</span></button>` : '';
  const boundTipDocs = new WeakSet();
  function bindHintTips(scope){
    const closeTips = (except) => scope.ownerDocument.querySelectorAll('[data-co-tip][aria-expanded="true"]').forEach((tip) => { if (tip !== except) tip.setAttribute('aria-expanded', 'false'); });
    scope.querySelectorAll('[data-co-tip]').forEach((tip) => tip.addEventListener('click', (event) => {
      event.preventDefault();
      closeTips(tip);
      tip.setAttribute('aria-expanded', String(tip.getAttribute('aria-expanded') !== 'true'));
    }));
    const doc = scope.ownerDocument;
    if (boundTipDocs.has(doc)) return;
    boundTipDocs.add(doc);
    doc.addEventListener('pointerdown', (event) => { if (!event.target.closest?.('[data-co-tip]')) closeTips(); }, true);
  }

  function can(key){
    const fn = Portal.can;
    if (typeof fn !== 'function') return true;
    try { return fn(key) !== false; } catch (_) { return true; }
  }

  // ── Channel sub-tab registry ─────────────────────────────────────────────
  // Adding a channel later (recordings, mail, …) = add an entry here with a
  // loader + renderer; routing, tab chrome, and gating come for free.
  const CHANNEL_TABS = [
    { id:'overview', label:(globalThis.PlatformLanguage?.text("comms","m_b69161f38dacdf","Overview") ?? "Overview"), icon:'fa-table-columns', capability:'apps.comms' },
    { id:'email', label:(globalThis.PlatformLanguage?.text("comms","m_5d2b9327181e33","Email") ?? "Email"), icon:'fa-envelope', capability:'comms.email' },
    { id:'sms', label:(globalThis.PlatformLanguage?.text("comms","m_502193b4922098","Texts") ?? "Texts"), icon:'fa-comment-sms', capability:'comms.sms' },
    { id:'chat', label:(globalThis.PlatformLanguage?.text("comms","m_a75cb043a6d759","Portal Chat") ?? "Portal Chat"), icon:'fa-message', capability:'comms.portal_chat' },
    { id:'calls', label:(globalThis.PlatformLanguage?.text("comms","m_e830f5588df87c","Calls") ?? "Calls"), icon:'fa-phone', capability:'apps.comms' }
  ];

  const CHANNEL_ICONS = { email:'fa-envelope', sms:'fa-comment-sms', webchat:'fa-message', call:'fa-phone' };

  const state = {
    context:null, host:null, project:null,
    panelRoot:null, sidebarRoot:null,
    mounted:false, active:false,
    view:'overview',
    callsHandle:null,
    loading:false, error:'',
    overview:null,
    emailThreads:[], emailThread:null, emailComposeOpen:false, emailOpenMessages:new Set(), typeHidden:{}, contactTypes:{ key:'', kinds:null, records:new Map() },
    emailDraft:{ to:'', cc:'', bcc:'', subject:'', body:'', files:[] },
    emailReply:{ threadId:'', body:'', files:[] },
    sms:null, activeSmsId:'', smsComposeOpen:false, smsDraft:{ to:'', body:'', files:[] }, smsReply:{ threadId:'', body:'', files:[] },
    phone:null,
    chatConversations:[], activeChatId:'', chatPicking:false,
    chatVoice:{ mode:'attachment', max_seconds:120 },
    search:{ open:false, query:'', results:[], busy:false },
    // Content signatures for the incremental poll (syncView): a poll tick
    // only touches the DOM when the corresponding signature changed, and
    // then only the list / message containers — never composers.
    sync:{ overview:'', emailList:'', emailMsgs:'', sms:'', chatList:'', chatMsgs:'' },
    settings:{ overrides:null, saving:false, loaded:false },
    voiceSettings:{ sms:'attachment', email:'dictation' },
    pendingVoice:{ chat:null },
    inboxAddress:'',
    sending:false,
    // GP-12: what was sent shows at once. `pending` holds outbound messages the server has not answered for yet
    // (status sending, or failed with Try again); `shown` remembers which messages each open thread has drawn, so only
    // new ones animate in; `drawn` is what the content and thread panes last showed, so only a real change animates.
    pending:[],
    shown:new Map(),
    drawn:{ content:'', thread:{} },
    emailCache:new Map(),
    emailOpenSeq:0,
    simulateBusy:false,
    pollTimer:0
  };

  function orgId(){
    return clean(state.context?.orgId || rootWindow.__APP?.userOrgId || rootWindow.__APP?.orgId || '');
  }

  // The project the tab was mounted for. A new project is a draft with no id
  // until its first save, so the host's live project wins (GP-193).
  function mountedProjectId(){
    return clean(state.project?.id || state.context?.projectId || state.context?.entityId || '');
  }

  function projectId(){
    let live = '';
    try { live = clean(state.host?.getProject?.()?.id); } catch (_) {}
    return live || mountedProjectId();
  }

  function api2(){ return rootWindow.CommsAPI; }

  function overviewContacts(){
    return Array.isArray(state.overview?.contacts) ? state.overview.contacts : [];
  }

  function primaryContact(){
    return overviewContacts().find((contact) => contact.primary === true) || overviewContacts()[0] || object(state.overview?.contact);
  }

  function splitRecipients(value){
    return clean(value).split(/[,\n;]/).map(clean).filter(Boolean);
  }

  function addRecipient(value, address){
    const current = splitRecipients(value);
    if (address && !current.some((item) => item.toLowerCase() === address.toLowerCase())) current.push(address);
    return current.join(', ');
  }

  function recipientNames(participants){
    const values = (Array.isArray(participants) ? participants : [])
      .filter((participant) => clean(participant.type) !== 'internal' && clean(participant.address))
      .map((participant) => clean(participant.name) || clean(participant.address));
    return values.join(', ') || 'No recipients';
  }

  function setOverview(result){
    if (!result) return;
    state.overview = object(result.overview);
    state.inboxAddress = clean(state.overview.org_inbox_address);
  }

  function beginEmailDraft(){
    const contact = primaryContact();
    state.emailDraft = { to:clean(contact.email), cc:'', bcc:'', subject:'', body:'', files:[] };
    state.emailComposeOpen = true;
    state.emailThread = null;
  }

  function beginSmsDraft(){
    const contact = primaryContact();
    state.smsDraft = { to:clean(contact.phone), body:'', files:[] };
    state.smsComposeOpen = true;
    state.activeSmsId = '';
  }

  // ── Styles ───────────────────────────────────────────────────────────────

  function css(){
    const text = `
      .fmco-shell{height:100%;min-height:0;display:flex;flex-direction:column;background:#f7f8fa;color:#101828}
      /* Before mount the window shows only its own "Loading…" status (GP-8). */
      .fmco-shell[data-co-pending]{display:none}
      .fmco-head{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid #e4e7ec;background:#fff;flex:0 0 auto;flex-wrap:wrap}
      .fmco-tabs{display:flex;gap:4px;flex:0 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none}
      .fmco-tabs::-webkit-scrollbar{display:none}
      .fmco-tab{flex:none;white-space:nowrap;border:1px solid transparent;background:transparent;border-radius:8px;padding:6px 12px;font:inherit;font-size:12.5px;font-weight:800;color:#667085;cursor:pointer;display:inline-flex;align-items:center;gap:7px}
      .fmco-tab:hover{background:#f2f4f7}
      .fmco-tab.active,.fmco-tab.active:hover{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fmco-head-spacer{flex:1}
      .fmco-search{display:flex;align-items:center;gap:6px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:0 10px;min-width:210px}
      .fmco-search:focus-within{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.12)}
      .fmco-search i{color:#98a2b3;font-size:12px}
      .fmco-search input{border:0;outline:none;font:inherit;font-size:12.5px;padding:7px 0;background:transparent;flex:1;min-width:0}
      .fmco-head>.fmco-search,.fmco-head>[data-co-settings]{box-sizing:border-box;height:34px}
      .fmco-head>[data-co-settings]{width:34px;padding:0;justify-content:center;border-radius:9px}
      .fmco-head-icon,.fmco-phone-only{display:none}
      /* GP-234: one Send button starts a new email, text or call from any view. */
      .fmco-send{position:relative;flex:none}.fmco-send[hidden]{display:none}
      .fmco-head>.fmco-send>.fmco-btn{box-sizing:border-box;height:34px;border-radius:9px}
      .fmco-send-caret{font-size:9px;opacity:.8;margin-left:1px}
      .fmco-send-menu{position:absolute;top:calc(100% + 6px);right:0;z-index:30;min-width:170px;background:#fff;border:1px solid #e4e7ec;border-radius:10px;box-shadow:0 12px 28px rgba(16,24,40,.16);padding:5px;display:grid;gap:2px}
      .fmco-send-menu[hidden]{display:none}
      .fmco-send-item{border:0;background:transparent;border-radius:7px;padding:8px 10px;font:inherit;font-size:12.5px;font-weight:800;color:#344054;cursor:pointer;display:flex;align-items:center;gap:9px;text-align:left;white-space:nowrap}
      .fmco-send-item i{width:16px;text-align:center;color:#667085}
      .fmco-send-item:hover,.fmco-send-item:focus-visible{background:#f2f4f7;outline:none}
      .fmco-body{flex:1;min-height:0;display:flex}
      .fmco-content{flex:1;min-width:0;min-height:0;overflow-y:auto;padding:16px}
      /* FM-594: the project's Calls (comms/workspace.js) sit on the tab like every other channel: no second background or padding. */
      .fmco-content:has(>.fmcm){padding:0}.fmco-content>.fmcm{background:transparent;min-height:0}.fmco-content>.fmcm>.fmcm-view{padding:16px}
      .fmco-ai-chip{display:inline-flex;align-items:center;gap:4px;font-size:9.5px;font-weight:900;letter-spacing:.05em;color:#6d28d9;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:999px;padding:1px 7px;text-transform:uppercase;vertical-align:1px}
      .fmco-auto-chip{display:inline-flex;align-items:center;gap:4px;font-size:9.5px;font-weight:900;letter-spacing:.05em;color:#0369a1;background:#e0f2fe;border:1px solid #bae6fd;border-radius:999px;padding:1px 7px;text-transform:uppercase;vertical-align:1px}
      .fmco-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
      .fmco-card{background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:14px 16px;display:grid;gap:6px;align-content:start}
      .fmco-setup-card{border-style:dashed;background:#fcfcfd;align-content:start}.fmco-setup-card .fmco-btn{justify-self:start;margin-top:4px}.fmco-setup-card [data-co-setup-note]:empty{display:none}.fmco-setup-card .fmco-card-sub{white-space:normal;overflow:visible;text-overflow:clip}
      .fmco-composer[hidden]{display:none!important}
      .fmco-card-top{display:flex;align-items:center;justify-content:space-between}
      .fmco-card-title{font-size:10.5px;font-weight:900;text-transform:uppercase;letter-spacing:.05em;color:#98a2b3;display:flex;align-items:center;gap:7px}
      .fmco-card-title i{color:#667085}
      .fmco-card-count{font-size:22px;font-weight:900;color:#101828}
      .fmco-card-sub{font-size:11.5px;color:#667085;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-card-open{border:0;background:transparent;color:#667085;font-size:12px;cursor:pointer;padding:4px}
      .fmco-card-open:hover{color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-card-unready{border-style:dashed;background:#fcfcfd}
      .fmco-card-state{display:flex;align-items:flex-start;gap:7px;font-size:13px;line-height:1.35;font-weight:700;color:#101828}.fmco-card-state>i{color:#667085;margin-top:2px}
      .fmco-card-state[data-co-card-setup=pending]>i{color:#dc6803}.fmco-card-state[data-co-card-setup=attention]>i{color:#d92d20}
      .fmco-card-setup-btn{justify-self:start;margin-top:4px}.fmco-card-note{font-size:11.5px;color:#667085}.fmco-card-note:empty{display:none}
      .fmco-section-title{font-size:10.5px;font-weight:900;text-transform:uppercase;letter-spacing:.05em;color:#98a2b3;margin:0 0 8px}
      .fmco-feed{display:grid;gap:6px}
      .fmco-feed-row{display:grid;grid-template-columns:30px minmax(0,1fr) auto;gap:10px;align-items:center;background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:9px 12px;cursor:pointer}
      .fmco-feed-row:hover{border-color:#c7ced9}
      .fmco-feed-ico{width:30px;height:30px;border-radius:8px;background:#f2f4f7;display:flex;align-items:center;justify-content:center;color:#475467;font-size:12.5px}
      .fmco-feed-ico.inbound{background:rgba(var(--primary-rgb,217 48 37),.08);color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-feed-main{min-width:0;display:grid;gap:2px}
      .fmco-feed-line1{display:flex;align-items:center;gap:7px;min-width:0}
      .fmco-feed-who{font-size:12.5px;font-weight:900;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmco-feed-preview{font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-feed-time{font-size:11px;color:#98a2b3;font-weight:700;white-space:nowrap}
      .fmco-empty{padding:36px 16px;text-align:center;color:#98a2b3}
      .fmco-empty i{font-size:34px;opacity:.45;margin-bottom:10px;display:block}
      .fmco-empty p{margin:0;font-size:13px;font-weight:700}
      .fmco-error{background:#fef3f2;border:1px solid #fecdca;color:#b42318;border-radius:10px;padding:10px 14px;font-size:12.5px;font-weight:700;margin-bottom:12px}
      .fmco-draft-card{background:#f5f3ff;border:1px solid #ddd6fe;border-radius:12px;padding:12px 14px;margin-bottom:8px;display:grid;gap:8px}
      .fmco-draft-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .fmco-draft-label{font-size:10.5px;font-weight:900;text-transform:uppercase;letter-spacing:.05em;color:#6d28d9;display:flex;align-items:center;gap:7px}
      .fmco-draft-text{font-size:12.5px;color:#344054;line-height:1.5;white-space:pre-wrap}
      .fmco-draft-actions{display:flex;gap:6px;justify-content:flex-end}
      .fmco-btn{border:1px solid #d8dee8;background:#fff;border-radius:8px;cursor:pointer;font:inherit;font-size:12px;font-weight:800;padding:6px 12px;color:#344054;display:inline-flex;align-items:center;gap:6px}
      .fmco-btn:hover{background:#f8fafc}
      .fmco-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fmco-btn.primary:hover{background:var(--primary,#d93025);filter:brightness(.94)}
      .fmco-btn:disabled{opacity:.5;cursor:default}
      .fmco-split{display:grid;grid-template-columns:300px minmax(0,1fr);gap:14px;height:100%;min-height:0}
      .fmco-list-col{display:flex;flex-direction:column;gap:6px;min-height:0;overflow-y:auto}
      .fmco-list-col>.fmco-empty{margin:auto}
      .fmco-thread-row{width:100%;text-align:left;background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:10px 12px;cursor:pointer;font:inherit;display:grid;gap:3px}
      .fmco-thread-row:hover{border-color:#c7ced9}
      .fmco-thread-row.active{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217 48 37),.04)}
      .fmco-thread-subject{font-size:12.5px;font-weight:900;color:#101828;display:flex;align-items:center;gap:7px;min-width:0}
      .fmco-thread-subject span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-thread-meta{font-size:11px;color:#98a2b3;font-weight:700;display:flex;justify-content:space-between;gap:8px}
      .fmco-thread-view{background:#fff;border:1px solid #e4e7ec;border-radius:12px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
      .fmco-thread-head{padding:11px 16px;border-bottom:1px solid #eef1f4;display:flex;align-items:center;justify-content:space-between;gap:10px;flex:0 0 auto}
      .fmco-thread-title{font-size:13.5px;font-weight:900;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-msgs{flex:1;min-height:0;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:6px}
      .fmco-msg{max-width:76%;border-radius:13px;padding:10px 13px;font-size:13px;line-height:1.5;white-space:pre-wrap;word-wrap:break-word}
      .fmco-msg.inbound{align-self:flex-start;background:#f2f4f7;border-bottom-left-radius:5px}
      .fmco-msg.outbound{align-self:flex-end;background:var(--primary,#d93025);color:var(--on-primary,#fff);border-bottom-right-radius:5px}
      .fmco-msg.outbound.ai{background:#6d28d9}
      .fmco-msg-subject{font-weight:900;margin-bottom:4px}
      .fmco-msg-meta{font-size:10.5px;color:#98a2b3;font-weight:700;margin:1px 4px 6px;display:flex;align-items:center;gap:6px}
      .fmco-msg-meta.inbound{align-self:flex-start}
      .fmco-msg-meta.outbound{align-self:flex-end}
      .fmco-page-context{align-self:flex-start;width:min(360px,88%);margin-bottom:7px;border:1px solid #d8dee8;border-radius:11px;background:#fff;overflow:hidden;box-shadow:0 3px 10px rgba(16,24,40,.05)}
      .fmco-page-context-head{padding:8px 10px;background:#f8fafc;border-bottom:1px solid #e4e7ec;display:flex;align-items:center;gap:8px}.fmco-page-context-head i{color:#667085}.fmco-page-context-head span{display:grid;min-width:0}.fmco-page-context-head small{font-size:9px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;color:#98a2b3}.fmco-page-context-head strong{font-size:12px;color:#344054;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-page-shot{display:block;background:#eef1f5;border-bottom:1px solid #e4e7ec}.fmco-page-shot img{display:block;width:100%;max-height:230px;object-fit:cover;object-position:top left}.fmco-page-shot:hover img{filter:brightness(.98)}
      .fmco-page-preview{padding:9px 10px;display:grid;gap:4px;background:linear-gradient(145deg,#fff,#f8fafc)}.fmco-page-line{font-size:10.5px;line-height:1.3;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fmco-page-line:before{content:' ';display:inline-block;width:4px;height:4px;border-radius:50%;background:#c7ced9;margin:0 6px 2px 0}.fmco-page-line.title{font-size:11px;font-weight:800;color:#475467}.fmco-page-line.title:before{display:none}.fmco-page-line.placeholder{height:6px;border-radius:999px;background:#dfe4eb;width:82%}.fmco-page-line.placeholder:before{display:none}
      .fmco-composer{border-top:1px solid #eef1f4;padding:10px 14px;display:grid;gap:8px;flex:0 0 auto;background:#fff}
      .fmco-recipient-box{border:1px solid #d0d5dd;border-radius:10px;background:#fff;overflow:hidden}
      .fmco-recipient-row{display:grid;grid-template-columns:42px minmax(0,1fr);align-items:center;border-bottom:1px solid #eef1f4}
      .fmco-recipient-row:last-child{border-bottom:0}
      .fmco-recipient-row.has-tip{grid-template-columns:42px minmax(0,1fr) auto}
      .fmco-recipient-label{padding-left:12px;font-size:11px;font-weight:900;color:#667085}
      .fmco-recipient-input{border:0;outline:0;padding:9px 10px 9px 0;font:inherit;font-size:13px;min-width:0;width:100%}
      .fmco-contact-options{display:flex;gap:6px;flex-wrap:wrap}
      .fmco-contact-chip{border:1px solid #d8dee8;background:#f8fafc;border-radius:999px;padding:4px 9px;font:inherit;font-size:10.5px;font-weight:800;color:#475467;cursor:pointer}
      .fmco-contact-chip:hover{border-color:#98a2b3;background:#fff}
      .fmco-contact-chip:disabled{opacity:.48;cursor:not-allowed;text-decoration:line-through}
      .fmco-recipient-summary{font-size:11px;color:#667085;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-input,.fmco-textarea{box-sizing:border-box;border:1px solid #d0d5dd;border-radius:9px;padding:8px 12px;font:inherit;font-size:13px;outline:none;width:100%}
      .fmco-input:focus,.fmco-textarea:focus{border-color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-textarea{resize:vertical;min-height:64px;max-height:220px}
      .fmco-composer-row{display:flex;justify-content:space-between;align-items:center;gap:8px}
      .fmco-composer-hint{font-size:11px;color:#98a2b3;font-weight:700}
      /* An (i) on a field: hover shows its tip on a desktop, a tap opens and closes it (aria-expanded).
         The tip hangs under the field from .fmco-tip-host, outside the recipient box's overflow. */
      .fmco-tip-host{position:relative}
      .fmco-hint-btn{display:inline-grid;place-items:center;width:32px;height:32px;margin-right:4px;padding:0;border:0;border-radius:99px;background:none;color:#98a2b3;font:inherit;font-size:14px;cursor:help}
      .fmco-hint-btn:hover,.fmco-hint-btn[aria-expanded="true"]{color:#475467}
      .fmco-hint-btn:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:-2px}
      .fmco-hint-tip{display:none;position:absolute;right:0;top:calc(100% + 6px);z-index:20;width:max-content;max-width:min(320px,100%);box-sizing:border-box;padding:8px 10px;border-radius:9px;background:#344054;color:#fff;font-size:12.5px;font-weight:400;line-height:1.45;text-align:left;white-space:normal;cursor:auto;box-shadow:0 8px 24px rgba(16,24,40,.18)}
      .fmco-hint-btn[aria-expanded="true"] .fmco-hint-tip,.fmco-hint-btn:focus-visible .fmco-hint-tip{display:block}
      @media (hover:hover){.fmco-hint-btn:hover .fmco-hint-tip{display:block}}
      .fmco-thread-sub{font-size:11px;color:#98a2b3;font-weight:700;margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      /* FM-587: email and texts use the notes rich editor (channels-ui) in one box with its format bar, files and actions. */
      .fmco-rich-box{border:1px solid #d0d5dd;border-radius:10px;padding:8px 10px;background:#fff;min-width:0;display:grid;gap:6px}
      .fmco-rich-box{position:relative}
      .fmco-emoji-pop{position:absolute;left:0;right:0;bottom:calc(100% + 6px);z-index:40;background:#fff;border:1px solid #e4e7ec;border-radius:10px;box-shadow:0 8px 24px rgba(16,24,40,.12);max-height:320px;overflow:auto}.fmco-emoji-pop[hidden]{display:none}.fmco-emoji-pop.below{top:calc(100% + 6px);bottom:auto}
      .fmco-rich-file>img{width:22px;height:22px;object-fit:cover;border-radius:4px;flex:none}
      .fmco-msg-image{display:block;margin-top:6px}.fmco-msg-image img{display:block;max-width:220px;max-height:220px;border-radius:9px}
      .fmco-rich-box:focus-within{border-color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-rich-box .fm-ch-formatbar{gap:2px;margin:0;padding-bottom:6px;flex-wrap:wrap}
      .fmco-rich-box .fm-ch-formatbar button{border:0;background:transparent;min-width:28px;height:28px;padding:4px!important;cursor:pointer}
      .fmco-rich-box .fm-ch-rich-editor,.fmco-rich-plain{box-sizing:border-box;display:block;width:100%;min-height:150px;max-height:360px;overflow:auto;border:0;outline:none;resize:none;padding:6px 2px;font:inherit;font-size:13px;line-height:1.5;background:transparent;color:#101828;white-space:pre-wrap;overflow-wrap:anywhere}
      .fmco-rich-box:not([data-co-composer="compose"]) .fm-ch-rich-editor,.fmco-rich-box:not([data-co-composer="compose"]) .fmco-rich-plain{min-height:64px;max-height:220px}
      .fmco-rich-box .fm-ch-rich-editor:empty:before{content:attr(data-placeholder);color:#98a2b3;pointer-events:none}
      .fmco-rich-box .fm-ch-rich-editor p{margin:0}
      .fmco-rich-files{display:flex;flex-wrap:wrap;gap:6px}.fmco-rich-files:empty{display:none}
      .fmco-rich-file{display:inline-flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;border:1px solid #e4e7ec;background:#f8fafc;border-radius:8px;padding:3px 3px 3px 9px;font-size:12px;color:#344054}
      .fmco-rich-file>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:700}
      .fmco-rich-file>small{color:#98a2b3;font-size:11px;white-space:nowrap}
      .fmco-rich-file.failed{border-color:#fecdca;background:#fef3f2;color:#b42318}.fmco-rich-file.failed>small{color:#b42318;white-space:normal}
      .fmco-rich-file>button{display:grid;place-items:center;flex:none;width:22px;height:22px;padding:0;border:0;border-radius:5px;background:transparent;color:#667085;cursor:pointer}.fmco-rich-file>button:hover{background:#eaecf0}
      .fmco-rich-actions{display:flex;align-items:center;gap:4px}
      .fmco-rich-actions>.fmco-rich-send{margin-left:auto}
      .fmco-icon-btn{display:grid;place-items:center;flex:none;width:30px;height:30px;padding:0;border:0;border-radius:6px;background:transparent;color:#667085;font-size:14px;cursor:pointer}
      .fmco-icon-btn:hover{background:#f2f4f7;color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-icon-btn.voice-active{background:#fef3f2;color:#d92d20}
      .fmco-icon-btn:disabled{opacity:.45;cursor:default}
      .fmco-msg-rich{white-space:normal}.fmco-msg-rich table{border-collapse:collapse;margin:4px 0}.fmco-msg-rich th,.fmco-msg-rich td{border:1px solid color-mix(in srgb,currentColor 40%,transparent);padding:3px 7px;text-align:left;vertical-align:top}.fmco-msg-rich ul,.fmco-msg-rich ol{margin:4px 0;padding-left:20px}.fmco-msg-rich blockquote{margin:4px 0;padding-left:10px;border-left:3px solid color-mix(in srgb,currentColor 45%,transparent)}.fmco-msg-rich pre{margin:4px 0;white-space:pre-wrap}.fmco-msg-rich a{color:inherit}
      .fmco-msg-files{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;white-space:normal}
      .fmco-msg-file{display:inline-flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;padding:4px 9px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 35%,transparent);color:inherit;font-size:11.5px;font-weight:700;text-decoration:none}
      .fmco-msg-file>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      a.fmco-msg-file:hover{text-decoration:underline}
      .fmco-voice{height:38px;display:inline-flex;align-items:center;gap:5px}.fmco-voice small{font-size:9px}.fmco-voice-mount:empty{display:none}.fmco-msg-audio{margin-top:6px;min-width:220px}
      .fmco-result-snippet{font-size:11.5px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-result-snippet b{color:#101828}
      .fmco-left{display:grid;gap:12px;padding:2px 0 14px}
      .fmco-left-card{background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:12px 14px;display:grid;gap:9px}
      .fmco-left-title{font-size:10.5px;font-weight:900;text-transform:uppercase;letter-spacing:.05em;color:#98a2b3;display:flex;align-items:center;gap:7px}
      .fmco-left-row{display:flex;align-items:center;gap:8px;font-size:12px;color:#344054;min-width:0}
      .fmco-left-row i{width:15px;color:#98a2b3;text-align:center;flex:0 0 auto;font-size:11.5px}
      .fmco-left-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-left-stat{display:flex;justify-content:space-between;font-size:12px;color:#344054;font-weight:700}
      .fmco-left-stat b{color:#101828;font-weight:900}
      .fmco-role-chips{display:flex;gap:5px;flex-wrap:wrap}
      .fmco-role-chip{border:1px solid #d8dee8;background:#fff;border-radius:999px;padding:4px 11px;font:inherit;font-size:11px;font-weight:800;color:#475467;cursor:pointer}
      .fmco-role-chip.on{background:rgba(var(--primary-rgb,217 48 37),.08);border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-left textarea{border:1px solid #d0d5dd;border-radius:9px;padding:7px 10px;font:inherit;font-size:12px;min-height:58px;resize:vertical;outline:none;width:100%}
      .fmco-left select{border:1px solid #d0d5dd;border-radius:8px;padding:6px 9px;font:inherit;font-size:12px;outline:none;background:#fff;width:100%}
      .fmco-left-hint{font-size:10.5px;color:#98a2b3;font-weight:700;line-height:1.4}
      .fmco-left-save{justify-self:end}
      /* FM-591: email reads like email (Gmail), not like the SMS rows and bubbles Texts keep. */
      .fmco-split.fmco-mail{position:relative}
      .fmco-sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
      /* GP-10: no gutter kept for the unread dot; it sits before the name, so read rows line up with the New email button. */
      .fmco-mail-row{position:relative;gap:4px;padding:11px 14px 10px;border-radius:10px}
      .fmco-mail-row.unread .fmco-mail-who:before{content:'';flex:none;align-self:center;width:7px;height:7px;border-radius:50%;background:var(--primary,#d93025)}
      .fmco-mail-top{display:flex;align-items:baseline;gap:10px;min-width:0}
      .fmco-mail-who{flex:1 1 auto;min-width:0;display:flex;align-items:baseline;gap:6px;font-size:13px;font-weight:600;color:#344054}
      .fmco-mail-who>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-mail-count{flex:none;font-size:11px;font-weight:700;color:#98a2b3}
      .fmco-mail-addr{flex:0 1 auto;max-width:55%;font-size:11.5px;font-weight:600;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}
      .fmco-mail-snippet{font-size:12px;line-height:1.45;color:#667085;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
      .fmco-mail-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;color:#98a2b3}
      .fmco-mail-foot i{font-size:11px}
      .fmco-mail-row.unread .fmco-mail-who{font-weight:900;color:#101828}.fmco-mail-row.unread .fmco-mail-addr{color:#344054}
      .fmco-mail-row.unread .fmco-mail-snippet{color:#344054}
      .fmco-mail-row.unread .fmco-mail-foot time{color:var(--primary-readable,var(--primary,#d93025));font-weight:800}
      /* GP-231: New email with the who filter beside it; supplier threads (material orders) are marked as the supplier's.
         GP-233: the filter is the contact-type filter (contacts/contact-types.js), beside New email and New text, and in Calls. */
      .fmco-mail-tools{flex:none;display:flex;gap:6px;align-items:stretch}
      .fmco-mail-tools>[data-co-compose],.fmco-mail-tools>[data-co-sms-compose]{flex:1 1 auto;min-width:0}
      .fmco-mail-tools>.fm-ctf-button{flex:none;max-width:46%}
      .fmco-call-filters .fm-ctf-button{min-height:32px}
      .fmco-who-tag{flex:none;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;border-radius:999px;border:1px solid #f2ca72;background:#fff7e0;color:#7a4b00;font-size:10px;font-weight:800;letter-spacing:.02em;white-space:nowrap}
      .fmco-who-tag i{font-size:9px}
      .fmco-mail-foot-left{display:inline-flex;align-items:center;gap:6px;min-width:0}
      .fmco-mail-row.supplier,.fmco-mail-row.supplier.active{border-left:3px solid #f0b429}
      .fmco-mail-head .fmco-who-tag{margin-left:8px;vertical-align:2px}
      .fmco-mail-peek{position:absolute;z-index:25;width:min(480px,calc(100% - 320px));min-width:300px;max-height:min(420px,calc(100% - 8px));box-sizing:border-box;overflow:hidden;display:flex;flex-direction:column;background:#fff;border:1px solid #d0d5dd;border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);pointer-events:none}
      .fmco-mail-peek[hidden]{display:none}
      .fmco-mail-peek .fmco-mail-card{border:0;box-shadow:none;border-radius:0;flex:1;min-height:0;overflow:hidden}
      .fmco-mail-peek .fmco-mail-body{-webkit-mask-image:linear-gradient(#000 calc(100% - 36px),transparent);mask-image:linear-gradient(#000 calc(100% - 36px),transparent);max-height:300px;overflow:hidden}
      .fmco-mail-peek-subject{padding:12px 16px 0;font-size:14px;font-weight:900;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-mail-head{padding:14px 18px 12px}
      .fmco-mail-head .fmco-thread-title{font-size:17px;font-weight:800;white-space:normal;overflow-wrap:anywhere;line-height:1.3}
      .fmco-mail-msgs{position:relative;gap:8px;background:#fff;padding:12px 16px 16px}
      .fmco-mail-card{flex:none;border:1px solid #e4e7ec;border-radius:12px;background:#fff;min-width:0}
      .fmco-mail-card.collapsed{background:#f9fafb}
      .fmco-mail-card-head{display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:10px;align-items:start;padding:12px 14px;cursor:pointer;border-radius:12px}
      .fmco-mail-card-head:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:-2px}
      .fmco-mail-card.collapsed .fmco-mail-card-head{padding:9px 14px;align-items:center}
      .fmco-mail-avatar{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;font-size:14px;font-weight:800;color:#fff;background:var(--fmco-avatar,#667085)}
      .fmco-mail-card.collapsed .fmco-mail-avatar{width:30px;height:30px;font-size:12px;margin:0 3px}
      .fmco-mail-from{min-width:0;display:grid;gap:2px}
      .fmco-mail-from-line{display:flex;align-items:baseline;gap:6px;min-width:0;flex-wrap:wrap}
      .fmco-mail-from-line strong{font-size:13px;font-weight:800;color:#101828}
      .fmco-mail-from-line small{font-size:11.5px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .fmco-mail-to,.fmco-mail-card-snippet{font-size:11.5px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmco-mail-card.collapsed .fmco-mail-to,.fmco-mail-card:not(.collapsed) .fmco-mail-card-snippet,.fmco-mail-card.collapsed .fmco-mail-from-line small,.fmco-mail-card.collapsed .fmco-mail-body{display:none}
      .fmco-mail-card-head time{font-size:11.5px;color:#667085;font-weight:600;white-space:nowrap}
      .fmco-mail-body{padding:0 18px 16px 60px;font-size:13.5px;line-height:1.55;color:#202124;white-space:pre-wrap;overflow-wrap:anywhere;min-width:0}
      .fmco-mail-body .fmco-msg-rich{white-space:normal}
      .fmco-mail-body .fmco-msg-file{border-color:#d0d5dd;color:#344054;background:#f8fafc}
      .fmco-mail-msg-subject{font-weight:800;margin-bottom:6px;white-space:normal}
      .fmco-mail-quoted{margin-top:6px}
      .fmco-mail-quoted>summary{display:inline-block;list-style:none;padding:0 7px;border-radius:6px;background:#eef1f4;color:#475467;font-size:12px;line-height:16px;letter-spacing:1px;cursor:pointer}
      .fmco-mail-quoted>summary::-webkit-details-marker{display:none}
      .fmco-mail-quoted>div{margin-top:6px;padding-left:10px;border-left:2px solid #d0d5dd;color:#667085}
      /* GP-11: a project's Calls (comms/workspace.js projectCalls) in the same split as Email and Texts: the calls on
         the left, the selected call's details, outcome, recording and transcript on the right. */
      .fmco-content>.fmcm>.fmcm-view:has(>.fmco-split){overflow:hidden}
      /* communications.css styles every .fmcm button and select; inside the split they look like Email's and Texts'. */
      .fmcm .fmco-split .fmco-btn{min-height:0;gap:6px;padding:6px 12px;border-color:#d8dee8;font-size:12px;font-weight:800;color:#344054}
      .fmcm .fmco-split .fmco-btn:hover{background:#f8fafc;border-color:#d8dee8}
      .fmcm .fmco-split .fmco-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fmcm .fmco-split .fmco-btn.primary:hover{filter:brightness(.94)}
      .fmcm .fmco-split .fmco-call-row{display:grid;justify-content:stretch;align-items:start;gap:3px;min-height:0;padding:10px 12px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;font-weight:inherit;white-space:normal}
      .fmcm .fmco-split .fmco-call-row:hover{background:#fff;border-color:#c7ced9}
      .fmcm .fmco-split .fmco-call-row.active{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217 48 37),.04)}
      .fmco-call-filters{display:flex;gap:6px}
      .fmcm .fmco-call-filters select{flex:1 1 0;min-width:0;height:32px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;font:inherit;font-size:12px;font-weight:700;color:#344054;padding:0 8px;text-overflow:ellipsis}
      .fmco-call-ico{flex:none;color:#667085;font-size:11.5px}.fmco-call-ico.missed{color:#b42318}
      .fmco-call-flag{justify-self:start;font-size:10.5px;font-weight:800;color:#b54708;background:#fffaeb;border:1px solid #fedf89;border-radius:999px;padding:1px 8px}
      .fmco-call-actions{display:flex;gap:6px;flex:none}
      .fmco-call-body{flex:1;min-height:0;overflow-y:auto;padding:16px;display:grid;gap:18px;align-content:start}
      .fmco-call-body section{display:grid;gap:8px;min-width:0}.fmco-call-body .fmco-section-title{margin:0}
      .fmco-call-facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:0}
      .fmco-call-facts>div{min-width:0;background:#f8fafc;border:1px solid #eef1f4;border-radius:10px;padding:8px 12px}
      .fmco-call-facts dt{font-size:10.5px;font-weight:800;color:#98a2b3;text-transform:uppercase;letter-spacing:.04em}
      .fmco-call-facts dd{margin:2px 0 0;font-size:13px;font-weight:700;color:#101828;overflow-wrap:anywhere}
      .fmco-call-needs{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:#fffaeb;border:1px solid #fedf89;color:#93370d;border-radius:10px;padding:8px 12px;font-size:12.5px;font-weight:700}
      .fmco-call-text{margin:0;font-size:13px;line-height:1.5;color:#344054;white-space:pre-wrap;overflow-wrap:anywhere}
      .fmco-call-note{margin:0;font-size:12.5px;color:#667085}
      .fmco-call-media{display:grid;gap:4px}.fmco-call-media audio{width:100%}.fmco-call-media small{font-size:11px;font-weight:700;color:#98a2b3}
      .fmco-call-transcript{max-height:420px;overflow-y:auto;background:#f8fafc;border:1px solid #eef1f4;border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.6;color:#344054;white-space:pre-wrap;overflow-wrap:anywhere}
      /* GP-12: every click answers at once. Pressed controls give, a sent message joins its thread straight away
         (sending, then sent or "Not sent" with Try again), and threads, lists and views move in instead of snapping. */
      @keyframes fmco-msg-in{from{opacity:0;transform:translateY(12px) scale(.94)}to{opacity:1;transform:none}}
      @keyframes fmco-fade-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
      @keyframes fmco-fade{from{opacity:0}to{opacity:1}}
      @keyframes fmco-slide-in{from{opacity:.4;transform:translateX(36px)}to{opacity:1;transform:none}}
      @keyframes fmco-slide-back{from{opacity:.4;transform:translateX(-36px)}to{opacity:1;transform:none}}
      @keyframes fmco-row-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
      @keyframes fmco-sending{0%,100%{opacity:.45}50%{opacity:1}}
      @keyframes fmco-shake{0%,100%{transform:none}20%{transform:translateX(-5px)}40%{transform:translateX(5px)}60%{transform:translateX(-3px)}80%{transform:translateX(3px)}}
      @keyframes fmco-fly{0%{transform:none;opacity:1}45%{transform:translate(14px,-12px) rotate(8deg);opacity:0}46%{transform:translate(-10px,8px);opacity:0}100%{transform:none;opacity:1}}
      @keyframes fmco-shimmer{from{background-position:120% 0}to{background-position:-20% 0}}
      .fmco-tab,.fmco-btn,.fmco-icon-btn,.fmco-contact-chip,.fmco-card-open{transition:background-color .16s ease,border-color .16s ease,color .16s ease,box-shadow .16s ease,transform .12s ease,filter .16s ease,opacity .16s ease}
      .fmco-thread-row,.fmco-feed-row{transition:background-color .18s ease,border-color .18s ease,box-shadow .18s ease,transform .12s ease}
      .fmco-tab:active,.fmco-btn:active:not(:disabled),.fmco-icon-btn:active:not(:disabled),.fmco-contact-chip:active:not(:disabled){transform:scale(.95)}
      .fmco-thread-row:active,.fmco-feed-row:active{transform:scale(.985)}
      .fmco-thread-row:hover{box-shadow:0 2px 8px rgba(16,24,40,.06)}
      .fmco-thread-row.active{box-shadow:0 0 0 3px rgba(var(--primary-rgb,217 48 37),.10)}
      .fmco-thread-row.pending{border-style:dashed}
      .fmco-thread-row.fmco-new{animation:fmco-row-in .28s cubic-bezier(.2,.8,.2,1) both}
      .fmco-row-state{display:inline-flex;align-items:center;gap:5px;color:var(--primary-readable,var(--primary,#d93025));font-weight:800}
      .fmco-row-state.failed{color:#b42318}
      .fmco-content.fmco-view-in>*{animation:fmco-fade-up .26s cubic-bezier(.2,.8,.2,1) both}
      .fmco-content>.fmco-empty{animation:fmco-fade .3s ease .12s both}
      .fmco-thread-view.fmco-enter>*{animation:fmco-fade-up .28s cubic-bezier(.2,.8,.2,1) both}
      .fmco-thread-view.fmco-enter>.fmco-composer{animation-delay:.05s}
      .fmco-msgs.fmco-fill>*,.fmco-thread-view.fmco-fill>:not(.fmco-thread-head){animation:fmco-fade .3s ease both}
      .fmco-msg.fmco-new,.fmco-msg-meta.fmco-new{animation:fmco-msg-in .34s cubic-bezier(.2,.8,.2,1) both}
      .fmco-msg.outbound.fmco-new{transform-origin:100% 100%}.fmco-msg.inbound.fmco-new{transform-origin:0 100%}
      .fmco-msg{transition:opacity .25s ease,background-color .25s ease,color .25s ease,box-shadow .25s ease}
      .fmco-msg.pending{opacity:.78}
      .fmco-msg.failed{background:#fef3f2;color:#b42318;border:1px solid #fecdca;animation:fmco-shake .4s ease both}
      .fmco-send-state{display:inline-flex;align-items:center;gap:5px;font-weight:800;color:var(--primary-readable,var(--primary,#d93025))}
      .fmco-send-state.sending{animation:fmco-sending 1.2s ease-in-out infinite}
      .fmco-send-state.failed{color:#b42318;animation:none}
      .fmco-send-state button{border:0;background:none;padding:0 2px;font:inherit;font-weight:900;color:inherit;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
      .fmco-send-state button.quiet{color:#667085;text-decoration:none;font-weight:700}
      .fmco-send-state button:hover{filter:brightness(.85)}
      .fmco-mail-card.fmco-new{animation:fmco-msg-in .34s cubic-bezier(.2,.8,.2,1) both;transform-origin:50% 100%}
      .fmco-mail-card.pending{border-style:dashed}
      .fmco-mail-card-head .fmco-send-state{font-size:11.5px;white-space:nowrap;justify-self:end}
      .fmco-mail-card.failed{border-color:#fecdca;background:#fffbfa;animation:fmco-shake .4s ease both}
      .fmco-mail-card.pending .fmco-mail-avatar{animation:fmco-sending 1.2s ease-in-out infinite}
      .fmco-skeleton{border:1px solid #eef1f4;border-radius:12px;padding:14px;display:grid;grid-template-columns:36px minmax(0,1fr);gap:8px 10px}
      .fmco-skeleton i,.fmco-skeleton b{display:block;border-radius:6px;background:linear-gradient(90deg,#f2f4f7 30%,#e4e7ec 50%,#f2f4f7 70%) 0 0/300% 100%;animation:fmco-shimmer 1.3s linear infinite}
      .fmco-skeleton i{width:36px;height:36px;border-radius:50%;grid-row:span 3}.fmco-skeleton b{height:10px}.fmco-skeleton b:nth-of-type(1){width:42%}.fmco-skeleton b:nth-of-type(2){width:88%}.fmco-skeleton b:nth-of-type(3){width:64%}
      .fmco-rich-send.is-sending i{animation:fmco-fly .55s cubic-bezier(.4,0,.2,1)}
      @media (prefers-reduced-motion:reduce){
        .fmco-shell *:not(.fa-spin),.fmco-shell *::before,.fmco-shell *::after{animation-duration:.01ms!important;animation-iteration-count:1!important;animation-delay:0s!important;transition-duration:.01ms!important}
        .fmco-tab:active,.fmco-btn:active:not(:disabled),.fmco-icon-btn:active:not(:disabled),.fmco-contact-chip:active:not(:disabled),.fmco-thread-row:active,.fmco-feed-row:active{transform:none}
      }
      @media(max-width:900px){.fmco-split{grid-template-columns:1fr}.fmco-split .fmco-thread-view{display:none}.fmco-split.thread-mode .fmco-thread-view{display:flex}.fmco-split.thread-mode .fmco-list-col{display:none}
        .fmco-split.thread-mode .fmco-thread-view.fmco-enter{animation:fmco-slide-in .3s cubic-bezier(.2,.8,.2,1) both}.fmco-split.thread-mode .fmco-thread-view.fmco-enter>*{animation:none}
        .fmco-list-col.fmco-back{animation:fmco-slide-back .28s cubic-bezier(.2,.8,.2,1) both}}
      /* Phone (the platform's 760px window breakpoint), like Photos and Docs:
         one header row (the tab icon, a flexible search and settings as an
         icon), the channels as a strip that scrolls sideways, and an open
         thread takes the whole tab. */
      @media(max-width:760px){
        .fmco-head{gap:8px;padding:10px 12px 0;flex-wrap:wrap}
        .fmco-head-icon{display:inline-flex;align-items:center;justify-content:center;flex:0 0 32px;height:32px;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:14px}
        .fmco-head-spacer{display:none}
        .fmco-search{order:1;flex:1 1 auto;min-width:0;height:36px;border-radius:10px}
        .fmco-search input{font-size:13px;padding:0}
        .fmco-head>[data-co-settings]{order:2;flex:none;width:36px;height:36px;padding:0;justify-content:center;border-radius:10px}
        .fmco-send{order:2}.fmco-head>.fmco-send>.fmco-btn{width:36px;height:36px;padding:0;justify-content:center;border-radius:10px}.fmco-send>.fmco-btn>span,.fmco-send-caret{display:none}
        .fmco-send-item{padding:11px 12px;font-size:14px}
        .fmco-tabs{order:3;flex:1 1 100%;gap:6px;margin:0 -12px;padding:2px 12px 10px;scroll-padding:0 12px}
        .fmco-tab{height:34px;padding:0 13px;border-color:#e4e7ec;background:#fff;border-radius:999px;font-size:12.5px}
        .fmco-tab.active{border-color:var(--primary,#d93025)}
        .fmco-phone-only{display:inline-flex}
        .fmco-content{padding:12px}
        .fmco-content:has(>.fmco-split.thread-mode),.fmco-content:has(>.fmcm){padding:0}.fmco-content>.fmcm>.fmcm-view{padding:12px}
        .fmco-cards{grid-template-columns:repeat(var(--fmco-channels,2),minmax(0,1fr));gap:8px;margin-bottom:14px}
        .fmco-card{position:relative;padding:11px 12px;gap:3px;min-width:0;grid-template-columns:minmax(0,1fr);align-content:space-between}
        .fmco-card-top{gap:4px}
        .fmco-card-title{min-width:0}
        .fmco-card-title>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .fmco-cards[data-co-channels="4"] .fmco-card{padding:11px 10px}
        .fmco-cards[data-co-channels="4"] .fmco-card-title>span{white-space:normal;line-height:1.25}
        .fmco-cards[data-co-channels="4"] .fmco-card-title>i,.fmco-cards[data-co-channels="4"] .fmco-card-open>i{display:none}
        .fmco-setup-card{grid-column:1/-1}
        .fmco-card-open::after{content:'';position:absolute;inset:0;border-radius:12px}
        .fmco-card-count{font-size:20px}
        .fmco-card-sub{font-size:11px}
        .fmco-card:not(.fmco-setup-card) .fmco-card-sub{display:none}
        .fmco-card-state{font-size:11.5px;gap:5px}.fmco-cards[data-co-channels="4"] .fmco-card-state>i{display:none}
        .fmco-card-setup-btn{position:relative;z-index:1;justify-self:stretch;justify-content:center;white-space:normal;text-align:center;line-height:1.2;padding:6px 8px;font-size:11.5px}
        .fmco-feed-row{grid-template-columns:32px minmax(0,1fr) auto;padding:10px 12px}
        .fmco-feed-ico{width:32px;height:32px;border-radius:9px}
        .fmco-draft-actions .fmco-btn{min-height:36px}
        .fmco-list-col{gap:8px}
        .fmco-list-col>.fmco-btn.primary{min-height:40px;border-radius:10px;font-size:13px}
        .fmco-thread-row{padding:12px;border-radius:12px}
        .fmco-mail-row{padding:12px 12px 11px}
        .fmco-mail-msgs{padding:10px}
        .fmco-mail-card-head{padding:11px 12px}
        .fmco-mail-body{padding:0 14px 14px;font-size:14px}
        .fmco-split.thread-mode .fmco-thread-view{border:0;border-radius:0}
        .fmco-thread-head{padding:10px 12px}
        .fmco-thread-head .fmco-btn{flex:none;width:36px;height:36px;padding:0;justify-content:center;border-radius:10px}
        .fmco-msgs{padding:12px}
        .fmco-msg{max-width:86%}
        .fmco-composer{padding:10px 12px calc(10px + var(--fm-safe-bottom,env(safe-area-inset-bottom,0px)))}
        .fmco-composer-row{flex-wrap:wrap;justify-content:flex-end}
        .fmco-composer-row>.fmco-composer-hint{order:9;flex:1 1 100%;min-width:0;overflow-wrap:anywhere}
        .fmco-composer .fmco-btn{min-height:38px}
        .fmco-input,.fmco-textarea,.fmco-recipient-input{font-size:16px}
        .fmco-rich-box .fm-ch-rich-editor,.fmco-rich-plain{font-size:16px}
        .fmco-icon-btn{width:38px;height:38px;font-size:16px}
        .fmco-recipient-row{grid-template-columns:50px minmax(0,1fr)}
        .fmco-recipient-row.has-tip{grid-template-columns:50px minmax(0,1fr) auto}
        .fmco-hint-btn{width:40px;height:40px;margin-right:0;font-size:16px}
        .fmco-content>.fmcm>.fmcm-view:has(>.fmco-split.thread-mode){padding:0}
        .fmcm .fmco-call-filters select{height:38px;border-radius:10px;font-size:16px}
        .fmcm .fmco-split .fmco-list-col>.fmco-btn.primary{min-height:40px;border-radius:10px;font-size:13px}
        .fmcm .fmco-split .fmco-call-row{padding:12px;border-radius:12px}
        .fmcm .fmco-split .fmco-thread-head .fmco-btn{width:36px;height:36px;padding:0;border-radius:10px}
        .fmco-call-actions .fmco-btn>span{display:none}
        .fmco-call-body{padding:12px}
      }
    `;
    util.injectCSS ? util.injectCSS('project_comms', text) : document.head.appendChild(Object.assign(document.createElement('style'), { textContent:text }));
  }

  // ── Shell ────────────────────────────────────────────────────────────────

  // The project window draws this, with its own "Loading…" status, before the app mounts: the tab's styles go in
  // first and the shell stays hidden until mount() takes it, so nothing paints unstyled (GP-8, as FM-564).
  function panelHtml(){
    css();
    return `
      <div class="fmco-shell" data-comms-root data-co-pending style="position:relative">
        <div class="fmco-head">
          <span class="fmco-head-icon" aria-hidden="true"><i class="fa-solid fa-comments"></i></span>
          <div class="fmco-tabs" data-co-tabs></div>
          <div class="fmco-head-spacer"></div>
          <div class="fmco-send" data-co-send hidden>
            <button type="button" class="fmco-btn primary" data-co-send-toggle aria-haspopup="menu" aria-expanded="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_c23a056552a09f","Send") ?? "Send")}"><i class="fa-solid fa-paper-plane" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("comms","m_c23a056552a09f","Send") ?? "Send")}</span><i class="fa-solid fa-chevron-down fmco-send-caret" aria-hidden="true"></i></button>
            <div class="fmco-send-menu" role="menu" data-co-send-menu hidden></div>
          </div>
          <label class="fmco-search"><i class="fa-solid fa-magnifying-glass"></i><input type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_ba670f4714e86b","Search all communications…") ?? "Search all communications…")}" data-co-search></label>
          <button type="button" class="fmco-btn" data-co-settings aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_c4955421e825c8","Project communication settings") ?? "Project communication settings")}"><i class="fa-solid fa-gear"></i></button>
        </div>
        <div class="fmco-body">
          <div class="fmco-content" data-co-content></div>
        </div>
      </div>
    `;
  }

  // GP-623: the shared settings window every app's gear opens (AppChrome.settingsModal), sized by its content;
  // renderLeft draws the project's settings into it and closing it leaves the tab as it was.
  function openCommsSettings(){
    if(state.settingsDrawer||typeof window.AppChrome?.settingsModal!=='function')return;
    const modal=window.AppChrome.settingsModal({id:'project-comms-settings',size:'small',
      title:(globalThis.PlatformLanguage?.text("comms","m_c4955421e825c8","Project communication settings") ?? "Project communication settings"),
      render:(body)=>{body.innerHTML='<div data-project-comms-settings></div>';},
      onClose:()=>{if(state.settingsDrawer===modal)state.settingsDrawer=null;}});
    state.settingsDrawer=modal;
    renderLeft({force:true});
  }

  // ---- The Comms header as a slot (docs/architecture/slots.md; point P42 of the shell inventory) ---------------------
  // `project.comms.header` is the whole head row, because its styles address its children directly (.fmco-head>…):
  // the icon, the channel tabs (filled by renderTabs), the spacer, the Send menu, the search and the gear, adopted from
  // panelHtml() as they are. The tabs, Send and the search stay the app's (adopted controls it keeps filling and
  // binding); the gear is a slot button; an organization's items go before it. Same markup and pixels as before.
  const COMMS_SLOT = 'project.comms.header';
  const COMMS_PARTS = [['.fmco-head-icon', 'icon'], ['[data-co-tabs]', 'channels'], ['.fmco-head-spacer', 'spacer'], ['[data-co-send]', 'send'], ['.fmco-search', 'search'], ['[data-co-settings]', 'settings']];
  function mountCommsSlot(){
    const slots = window.AppSlots;
    const head = state.panelRoot?.querySelector?.('[data-comms-root] > .fmco-head');
    if (!head || head.tagName === 'APP-SLOT' || !slots?.has?.(COMMS_SLOT)) return;
    if (!mountCommsSlot.registered) {
      mountCommsSlot.registered = true;
      slots.handler('comms.settings', { ...slots.legacy(COMMS_SLOT, 'settings'), run: () => openCommsSettings() });
    }
    slots.adopt(head, COMMS_SLOT, { part: (element) => COMMS_PARTS.find(([selector]) => element.matches(selector))?.[1] || '', context: { project: { id: mountedProjectId() || '' } } });
  }

  function visibleTabs(){
    return CHANNEL_TABS.filter((tab) => !tab.capability || can(tab.capability));
  }

  function renderTabs(){
    const host = state.panelRoot?.querySelector('[data-co-tabs]');
    if (!host) return;
    host.innerHTML = visibleTabs().map((tab) => `
      <button type="button" class="fmco-tab${state.view === tab.id ? ' active' : ''}" data-co-tab="${tab.id}">
        <i class="fa-solid ${tab.icon}"></i>${esc(tab.label)}
      </button>
    `).join('');
    host.querySelectorAll('[data-co-tab]').forEach((button) => {
      button.addEventListener('click', () => setView(button.dataset.coTab, { pushRoute:true }));
    });
    renderSend();
  }

  // GP-234: Send offers the channels this person has and opens each one's own new-message flow: the New email draft,
  // the New text composer, or the project's call tray (comms/workspace.js "new-call").
  function sendOptions(){
    const tabs = new Set(visibleTabs().map((tab) => tab.id));
    return [
      { id:'email', icon:'fa-envelope', label:(globalThis.PlatformLanguage?.text("comms","m_5d2b9327181e33","Email") ?? "Email") },
      { id:'sms', icon:'fa-comment-sms', label:(globalThis.PlatformLanguage?.text("comms","m_124287f184b88b","Text") ?? "Text") },
      { id:'calls', icon:'fa-phone', label:(globalThis.PlatformLanguage?.text("comms","m_8d4eaa0da004be","Call") ?? "Call") }
    ].filter((option) => tabs.has(option.id));
  }

  function renderSend(){
    const wrap = state.panelRoot?.querySelector('[data-co-send]');
    const menu = wrap?.querySelector('[data-co-send-menu]');
    if (!menu) return;
    const options = sendOptions();
    wrap.hidden = !options.length;
    const signature = options.map((option) => option.id).join(',');
    if (menu.dataset.options === signature) return;
    menu.dataset.options = signature;
    menu.innerHTML = options.map((option) => `<button type="button" class="fmco-send-item" role="menuitem" data-co-send-channel="${option.id}"><i class="fa-solid ${option.icon}" aria-hidden="true"></i>${esc(option.label)}</button>`).join('');
  }

  function closeSendMenu(){
    const wrap = state.panelRoot?.querySelector('[data-co-send]');
    wrap?.querySelector('[data-co-send-menu]')?.setAttribute('hidden', '');
    wrap?.querySelector('[data-co-send-toggle]')?.setAttribute('aria-expanded', 'false');
    state.sendMenuOff?.();
    state.sendMenuOff = null;
  }

  function openSendMenu(){
    const wrap = state.panelRoot?.querySelector('[data-co-send]');
    const menu = wrap?.querySelector('[data-co-send-menu]');
    if (!menu) return;
    renderSend();
    menu.hidden = false;
    wrap.querySelector('[data-co-send-toggle]')?.setAttribute('aria-expanded', 'true');
    menu.querySelector('[data-co-send-channel]')?.focus({ preventScroll:true });
    // Escape closes the menu, not the project window: caught in the window's capture phase.
    const win = wrap.ownerDocument.defaultView || window;
    const onKey = (event) => { if (event.key !== 'Escape') return; event.preventDefault(); event.stopPropagation(); closeSendMenu(); wrap.querySelector('[data-co-send-toggle]')?.focus(); };
    const onDown = (event) => { if (!wrap.contains(event.target)) closeSendMenu(); };
    win.addEventListener('keydown', onKey, true);
    wrap.ownerDocument.addEventListener('pointerdown', onDown, true);
    state.sendMenuOff = () => { win.removeEventListener('keydown', onKey, true); wrap.ownerDocument.removeEventListener('pointerdown', onDown, true); };
  }

  function bindSend(){
    const wrap = state.panelRoot?.querySelector('[data-co-send]');
    if (!wrap || wrap.dataset.bound) return;
    wrap.dataset.bound = '1';
    wrap.querySelector('[data-co-send-toggle]')?.addEventListener('click', () => {
      if (wrap.querySelector('[data-co-send-menu]')?.hidden) openSendMenu(); else closeSendMenu();
    });
    wrap.querySelector('[data-co-send-menu]')?.addEventListener('click', (event) => {
      const item = event.target.closest('[data-co-send-channel]');
      if (!item) return;
      closeSendMenu();
      startNew(item.dataset.coSendChannel);
    });
  }

  function startNew(channel){
    if (!sendOptions().some((option) => option.id === channel)) return;
    if (channel === 'email') beginEmailDraft();
    if (channel === 'sms') beginSmsDraft();
    setView(channel, { pushRoute:true, started:channel });
  }

  // After a Send pick has loaded its view: a draft begun before the project's contacts were known gets the
  // primary contact, unless something was typed; a call opens the dialer once calls are known to be ready.
  async function finishNew(channel){
    if (state.view !== channel || !state.mounted) return;
    if (channel === 'email' && state.emailComposeOpen) {
      const draft = state.emailDraft;
      if (!draft.to && !draft.cc && !draft.bcc && !draft.subject && !draft.body && !draft.files.length && clean(primaryContact().email)) { beginEmailDraft(); render(); }
    } else if (channel === 'sms' && state.smsComposeOpen) {
      const draft = state.smsDraft;
      if (!draft.to && !draft.body && !draft.files.length && clean(primaryContact().phone)) { beginSmsDraft(); render(); }
    } else if (channel === 'calls') {
      if (!projectId() || !Portal.ProjectCallTray?.open) return;
      await loadPhoneStatus();
      if (state.view !== 'calls' || phoneChannel('calls') !== 'ready') return;
      await Portal.ProjectCallTray.open({ project_id:projectId() });
    }
  }

  function setView(view, options = {}){
    if(state.callsHandle){state.callsHandle.destroy();state.callsHandle=null;contentRoot()?.replaceChildren();}
    const allowed = visibleTabs().some((tab) => tab.id === view);
    state.view = allowed ? view : 'overview';
    const wasCalls = state.search.calls;
    state.search.open = false;
    state.search.calls = state.view === 'calls';
    syncSearchBox(wasCalls !== state.search.calls);
    if (options.pushRoute) Portal.navigation?.push?.({ commsView: state.view });
    renderTabs();
    const loading = loadView().catch(() => null);
    render();
    if (options.started) loading.then(() => finishNew(options.started)).catch(() => null);
  }

  // ── Data loading ─────────────────────────────────────────────────────────

  async function loadView(){
    if (!state.mounted) return;
    // A draft project (not saved yet) has nothing to load: draw its empty views
    // instead of leaving the panel blank (GP-193). Its first save is picked up by the poll.
    state.loadedFor = projectId();
    if (!api2() || !orgId() || !projectId()) { state.loading = false; render(); return; }
    state.loading = true;
    state.error = '';
    render();
    try {
      if (state.view === 'overview') {
        // GP-201: the Texts and Calls cards say where phone setup stands, as the tabs do.
        const [result] = await Promise.all([api2().overview(orgId(), projectId()), can('comms.sms') ? loadPhoneStatus() : null]);
        setOverview(result);
      } else if (state.view === 'email') {
        const [result, overviewResult] = await Promise.all([
          api2().email.threads(orgId(), projectId()),
          state.overview ? Promise.resolve(null) : api2().overview(orgId(), projectId())
        ]);
        setOverview(overviewResult);
        state.emailThreads = Array.isArray(result.threads) ? result.threads : [];
        // A new email still sending keeps its conversation open (GP-12).
        if (state.emailThread && !state.emailThread.provisional) {
          const stillThere = state.emailThreads.some((thread) => thread.id === state.emailThread.id);
          if (stillThere) await openEmailThread(state.emailThread.id, { silent:true });
          else state.emailThread = null;
        }
      } else if (state.view === 'sms') {
        const [result, overviewResult] = await Promise.all([
          api2().sms.conversation(orgId(), projectId(), smsRequestId()),
          state.overview ? Promise.resolve(null) : api2().overview(orgId(), projectId()),
          loadPhoneStatus()
        ]);
        setOverview(overviewResult);
        state.sms = result;
        const conversations = Array.isArray(result.conversations) ? result.conversations : [];
        if (!state.smsComposeOpen && !state.activeSmsId && conversations.length) {
          state.activeSmsId = clean(object(result.conversation).id || conversations[0].id);
        }
      } else if (state.view === 'chat') {
        const result = await api2().chat.conversations(orgId(), projectId());
        state.chatConversations = Array.isArray(result.conversations) ? result.conversations : [];
        state.chatVoice = { ...state.chatVoice, ...object(result.voice) };
        if (!state.activeChatId && !state.chatPicking && state.chatConversations.length) state.activeChatId = clean(state.chatConversations[0].id);
      }
    } catch (error) {
      state.error = error?.message || 'Could not load communications.';
    }
    state.loading = false;
    render();
    // Channel stats + inbox address in the left column come from overview
    // data; refresh it once data lands (also heals a mount-order race where
    // the left region renders after us).
    if (state.active) renderLeft();
  }

  // ── Incremental poll sync ────────────────────────────────────────────────
  // The poll must PULL changes, not refresh the view: it fetches the same
  // data, compares content signatures, and patches only the list / message
  // containers that actually changed. Composers are never rebuilt, so drafts
  // and focus survive every tick and nothing flickers.

  function signatureOf(value){
    try { return JSON.stringify(value ?? null); } catch (_) { return String(Date.now()); }
  }

  // GP-401: a container is patched, not replaced (PlatformUI.patchChildren, docs/architecture/incremental-refresh.md):
  // threads, messages, drafts and feed rows are matched by their ids, unchanged nodes stay as they are (focus, scroll,
  // a playing audio note), and only nodes that are new or were swapped are bound. On a page without the helper the
  // container is replaced and bound as before.
  const patchKey = (node) => node.dataset?.coThread || node.dataset?.coSmsThread || node.dataset?.coChat || node.dataset?.coMailMsg
    || node.dataset?.coPending || node.dataset?.coFeed || node.dataset?.draftId || null;
  const patchHelper = () => window.PlatformUI?.patchChildren || rootWindow.PlatformUI?.patchChildren || null;
  // The binders look for controls inside the root they are given; a node just added is its own control too.
  const bindingRoot = (node) => ({ querySelectorAll:(selector) => [...(node.matches?.(selector) ? [node] : []), ...node.querySelectorAll(selector)], querySelector:(selector) => node.matches?.(selector) ? node : node.querySelector(selector) });
  function patchInto(target, html, bind){
    const patch = patchHelper();
    if (!patch) { target.innerHTML = html; bind?.(target); return; }
    patch(target, html, { key:patchKey, added:(node) => { if (bind && node.nodeType === 1) bind(bindingRoot(node)); } });
    // A new message's audio note gets its player; players already drawn are kept (audio-notes.js, data-patch-opaque).
    rootWindow.FirstMateAudioNotes?.hydrate?.(target);
  }

  function patchContainer(selector, html, options = {}){
    const root = contentRoot();
    const container = root?.querySelector(selector);
    if (!container) return false;
    // Without the helper the container is rebuilt: never while the person is using it.
    if (!patchHelper() && container.contains(document.activeElement)) return false;
    const nearBottom = options.keepScroll
      ? (container.scrollHeight - container.scrollTop - container.clientHeight) < 80
      : false;
    patchInto(container, html, options.bind);
    if (options.keepScroll && nearBottom) container.scrollTop = container.scrollHeight;
    return true;
  }

  async function syncView(){
    if (!state.mounted || !api2() || !orgId() || !projectId()) return;
    if (state.search.open || state.sending || state.loading) return;
    try {
      if (state.view === 'overview') {
        const result = await api2().overview(orgId(), projectId());
        if(state.view!=='overview')return;
        state.overview = object(result.overview);
        state.inboxAddress = clean(state.overview.org_inbox_address);
        // GP-401: what the overview draws is its signature (read times and ordering noise in the raw answer are not a
        // change); a change patches the cards, drafts and feed rows that differ.
        const root = contentRoot();
        const html = root ? overviewHtml() : '';
        if (root && html !== state.sync.overview && (patchHelper() || !root.contains(document.activeElement))) {
          state.sync.overview = html;
          patchInto(root, html, bindOverview);
        }
      } else if (state.view === 'email') {
        const result = await api2().email.threads(orgId(), projectId());
        const threads = Array.isArray(result.threads) ? result.threads : [];
        const listSignature = signatureOf(threads.map((thread) => [thread.id, thread.message_count, thread.last_message_at, thread.unread_count, thread.snippet, thread.audience]));
        if (listSignature !== state.sync.emailList) {
          state.sync.emailList = listSignature;
          state.emailThreads = threads;
          patchContainer('[data-co-list]', emailListHtml(), { bind: bindEmailList });
        }
        if (state.emailThread) {
          const stillThere = threads.some((thread) => thread.id === state.emailThread.id);
          if (stillThere) {
            markEmailRead(clean(state.emailThread.id));
            const detail = await api2().email.thread(orgId(), projectId(), clean(state.emailThread.id)).catch(() => null);
            const thread = detail ? detail.thread : null;
            const msgsSignature = signatureOf((Array.isArray(thread?.messages) ? thread.messages : []).map((message) => message.id));
            if (thread && msgsSignature !== state.sync.emailMsgs) {
              state.sync.emailMsgs = msgsSignature;
              state.emailThread = thread;
              patchContainer('[data-co-scroll]', emailMsgsHtml(thread), { keepScroll:true });
            }
          }
        }
      } else if (state.view === 'sms') {
        const result = await api2().sms.conversation(orgId(), projectId(), smsRequestId());
        const conversations = Array.isArray(object(result).conversations) ? object(result).conversations : [];
        const signature = signatureOf(conversations.map((conversation) => [
          conversation.id,
          conversation.message_count,
          conversation.last_message_at
        ]));
        if (signature !== state.sync.sms) {
          state.sync.sms = signature;
          state.sms = result;
          patchContainer('[data-co-list]', smsListHtml(), { bind: bindSmsList });
          const active = activeSmsConversation();
          if (active) patchContainer('[data-co-scroll]', smsMsgsHtml(active), { keepScroll:true });
        }
      } else if (state.view === 'chat') {
        const result = await api2().chat.conversations(orgId(), projectId());
        state.chatVoice = { ...state.chatVoice, ...object(result.voice) };
        const conversations = Array.isArray(result.conversations) ? result.conversations : [];
        const listSignature = signatureOf(conversations.map((conversation) => [conversation.id, conversation.last_message_at]));
        if (listSignature !== state.sync.chatList) {
          state.sync.chatList = listSignature;
          state.chatConversations = conversations;
          if (!state.activeChatId && !state.chatPicking && conversations.length) state.activeChatId = clean(conversations[0].id);
          patchContainer('[data-co-list]', chatListHtml(), { bind: bindChatList });
          const active = chatActiveConversation();
          const msgsSignature = signatureOf((Array.isArray(active?.messages) ? active.messages : []).map((message) => message.id));
          if (msgsSignature !== state.sync.chatMsgs) {
            state.sync.chatMsgs = msgsSignature;
            patchContainer('[data-co-scroll]', chatMsgsHtml(active), { keepScroll:true });
          }
        }
      }
    } catch (_) {
      // Poll blips are silent — the next tick retries; interactive loads
      // still surface errors through loadView().
    }
    // The left column stats update in place (renderLeft has its own guards).
    if (state.active) renderLeft();
  }

  async function openEmailThread(conversationId, options = {}){
    const id = clean(conversationId);
    const ticket = ++state.emailOpenSeq;
    // GP-12: the thread opens on the click, from what was last read of it or else its header over a placeholder,
    // and fills in when it has loaded (a thread can take seconds).
    if (!options.silent && clean(state.emailThread?.id) !== id) {
      const item = state.emailThreads.find((thread) => clean(thread.id) === id);
      const cached = state.emailCache.get(id);
      if (cached || item) {
        state.emailOpenMessages = new Set();
        state.emailThread = cached || { id, subject:item.subject, participants:item.participants, messages:[], loading:true };
        state.emailComposeOpen = false;
        markEmailRead(id);
        render();
      }
    }
    const wasLoading = !!state.emailThread?.loading;
    try {
      const result = await api2().email.thread(orgId(), projectId(), id);
      if (ticket !== state.emailOpenSeq) return;
      if (clean(state.emailThread?.id) !== id) state.emailOpenMessages = new Set();
      const shown = clean(state.emailThread?.id) === id && !!contentRoot()?.querySelector('.fmco-mail-msgs');
      state.emailThread = result.thread;
      state.emailCache.set(id, result.thread);
      state.emailComposeOpen = false;
      markEmailRead(id);
      // Already on screen: fill the messages in place, so the reply box keeps what is being typed.
      if (!options.silent && shown && state.view === 'email' && !state.search.open) { paintEmailHead(); paintThread({ fill:wasLoading, toEnd:true }); return; }
    } catch (error) {
      if (ticket !== state.emailOpenSeq) return;
      if (state.emailThread?.loading) state.emailThread = null;
      state.error = error?.message || 'Could not load this thread.';
    }
    if (!options.silent) render();
  }

  /** FM-591: opening a thread is reading it, for this person (the comms read marker the inbox and phone tray use). */
  function markEmailRead(conversationId){
    const item = state.emailThreads.find((thread) => clean(thread.id) === clean(conversationId));
    if (!item || !Number(item.unread_count || 0) || typeof api2()?.customer !== 'function') return;
    item.unread_count = 0;
    state.sync.emailList = '';
    contentRoot()?.querySelector(`[data-co-thread="${CSS.escape(clean(conversationId))}"]`)?.classList.remove('unread');
    api2().customer(orgId(), 'conversation-workflow', { kind:'conversation', source_id:clean(conversationId), revision:0, action:'read' }).catch(() => null);
  }

  // ── Rendering ────────────────────────────────────────────────────────────

  function badges(message){
    const parts = [];
    if (message.source_kind === 'ai') parts.push(`<span class="fmco-ai-chip"><i class="fa-solid fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_6bb9dc0a65d709","AI") ?? "AI")}</span>`);
    else if (message.source_kind === 'automation') parts.push(`<span class="fmco-auto-chip"><i class="fa-solid fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_ab5038eb19bf34","Auto") ?? "Auto")}</span>`);
    return parts.join('');
  }

  function messageWho(message){
    const sender = object(message.sender);
    if (message.direction === 'inbound') return clean(sender.name) || clean(sender.address) || 'Customer';
    if (message.source_kind === 'ai') return 'AI agent';
    if (message.source_kind === 'automation') return 'Automation';
    return clean(sender.name) || 'Team';
  }

  function messagePreview(message){
    const subject = clean(message.subject);
    const text = clean(message.text).replace(/\s+/g, ' ');
    return subject ? (text ? `${subject} — ${text}` : subject) : text;
  }

  function contentRoot(){ return state.panelRoot?.querySelector('[data-co-content]'); }

  function render(){
    if (!state.mounted) return;
    renderTabs();
    const root = contentRoot();
    if (!root) return;
    // Texts' setup panel and Calls are drawn with communications.css: keep the loading state until it has loaded (GP-8).
    const ui = Portal.CommunicationsUI;
    if (ui?.cssLoaded && !ui.cssLoaded()) {
      if (!root.querySelector(':scope > .fmco-empty[data-co-css-wait]')) root.innerHTML = loadingHtml().replace('class="fmco-empty"', 'class="fmco-empty" data-co-css-wait');
      if (!state.cssWait) state.cssWait = ui.cssReady.then(() => { state.cssWait = null; render(); });
      return;
    }
    // A redraw rebuilds the composer: whoever was typing keeps typing.
    const typing = root.contains(document.activeElement) ? clean(document.activeElement?.dataset?.coComposerInput) : '';
    if (state.search.open) renderSearch(root);
    else if (state.view === 'overview') renderOverview(root);
    else if (state.view === 'email') renderEmail(root);
    else if (state.view === 'sms') renderSms(root);
    else if (state.view === 'chat') renderChat(root);
    else if (state.view === 'calls' && !projectId()) root.innerHTML = draftCallsHtml();
    else if (state.view === 'calls' && !state.callsHandle) state.callsHandle=Portal.CommunicationsWorkspace.mount(root,{projectId:projectId(),contactTypes:callTypes()});
    if (typing) focusEnd(root.querySelector(`[data-co-composer-input="${CSS.escape(typing)}"]`));
    // GP-12: a new view, or a view whose data has just replaced its loading state, moves in rather than snapping.
    const drawn = state.search.open ? 'search' : `${state.view}:${root.querySelector(':scope > .fmco-empty .fa-spin') ? 'loading' : 'ready'}`;
    if (drawn !== state.drawn.content) {
      state.drawn.content = drawn;
      if (!drawn.endsWith(':loading')) {
        root.querySelectorAll('.fmco-enter,.fmco-back').forEach((node) => node.classList.remove('fmco-enter', 'fmco-back'));
        replay(root, 'fmco-view-in');
      }
    }
  }

  // ── Instant feedback (GP-12) ───────────────────────────────────────────────
  // Nothing waits for the server to answer a click. A sent message is drawn into its thread at once as "Sending…"
  // (a new text or email opens its conversation straight away), then becomes the server's message in place, or says
  // "Not sent" with Try again. Threads are patched in place, so only what is new animates and composers keep focus.

  const tempKey = () => `pending:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const isPending = (id) => clean(id).startsWith('pending:');
  const reducedMotion = () => !!rootWindow.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const words = {
    sending:() => (globalThis.PlatformLanguage?.text("comms","m_01589413ee03d7","Sending…") ?? "Sending…"),
    notSent:() => (globalThis.PlatformLanguage?.text("comms","m_9fcfa20f91b853","Not sent") ?? "Not sent"),
    tryAgain:() => (globalThis.PlatformLanguage?.text("comms","m_ef39ad5e614a24","Try again") ?? "Try again"),
    remove:() => (globalThis.PlatformLanguage?.text("comms","m_f643f568915438","Remove") ?? "Remove"),
    opening:() => (globalThis.PlatformLanguage?.text("comms","m_1afd0f9e7ff728","Opening conversation…") ?? "Opening conversation…")
  };

  /** Restart a one-shot CSS animation class on an element that stays in the page. */
  function replay(node, className){
    if (!node) return;
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
    clearTimeout(node.__fmcoReplay);
    node.__fmcoReplay = setTimeout(() => node.classList.remove(className), 600);
  }

  function focusEnd(editor){
    if (!editor) return;
    editor.focus({ preventScroll:true });
    try {
      if (editor.isContentEditable) {
        const range = editor.ownerDocument.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        const selection = editor.ownerDocument.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } else if (typeof editor.setSelectionRange === 'function') editor.setSelectionRange(editor.value.length, editor.value.length);
    } catch (_) {}
  }

  /** The ids among `ids` a thread (or list) has not drawn before. Its first draw enters as a whole, so none are new. */
  function markNew(scope, ids){
    const key = clean(scope);
    const seen = state.shown.get(key);
    if (!seen) { state.shown.set(key, new Set(ids)); return new Set(); }
    const fresh = new Set(ids.filter((id) => id && !seen.has(id)));
    fresh.forEach((id) => seen.add(id));
    return fresh;
  }
  function markShown(scope, id){
    if (!clean(id)) return;
    const key = clean(scope);
    if (!state.shown.has(key)) state.shown.set(key, new Set());
    state.shown.get(key).add(clean(id));
  }

  /** The open thread pane changed (another thread, a new message, back to the list): move it in. */
  function threadEnter(root, view, key){
    const before = state.drawn.thread[view];
    state.drawn.thread[view] = key;
    if (before === undefined || before === key) return;
    const split = root.querySelector('.fmco-split');
    if (key) split?.querySelector('.fmco-thread-view')?.classList.add('fmco-enter');
    else split?.querySelector('.fmco-list-col')?.classList.add('fmco-back');
  }

  function pendingIn(channel, thread){
    return state.pending.filter((item) => item.channel === channel && item.thread === clean(thread));
  }

  /** The name the team's messages go out under in this thread, so a sending message already reads as it will. */
  function outboundName(messages){
    const last = [...(Array.isArray(messages) ? messages : [])].reverse().find((message) => message.direction !== 'inbound' && !['ai', 'automation'].includes(message.source_kind));
    return last ? messageWho(last) : 'Team';
  }

  function sendStateHtml(item){
    if (item.status === 'failed') {
      return `<span class="fmco-send-state failed" role="alert" title="${esc(item.error)}"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>${esc(words.notSent())}<button type="button" data-co-retry="${esc(item.key)}">${esc(words.tryAgain())}</button><button type="button" class="quiet" data-co-discard="${esc(item.key)}">${esc(words.remove())}</button></span>`;
    }
    return `<span class="fmco-send-state sending" role="status"><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>${esc(words.sending())}</span>`;
  }

  /** A text or portal chat message that is on its way, as the bubble it will be. */
  function pendingBubbleHtml(item, fresh){
    const enter = fresh ? ' fmco-new' : '';
    const failed = item.status === 'failed';
    return `
      <div class="fmco-msg-meta outbound${enter}">${esc(item.who)} · ${sendStateHtml(item)}</div>
      <div class="fmco-msg outbound pending${failed ? ' failed' : ''}${enter}" data-co-pending="${esc(item.key)}"${failed ? ` title="${esc(item.error)}"` : ''}>${esc(item.text)}${item.preview ? `<span class="fmco-msg-image"><img src="${esc(item.preview)}" alt=""></span>` : ''}${item.audio ? `${item.text ? '<br>' : ''}<i class="fa-solid fa-microphone" aria-hidden="true"></i> ${esc(globalThis.PlatformLanguage?.text("comms","m_52eac0531af849","Audio note") ?? "Audio note")}` : ''}</div>`;
  }

  /** An email that is on its way, as the card it will be. */
  function pendingEmailCardHtml(item, fresh){
    const message = {
      id:item.key, direction:'outbound', sender:{ name:item.who }, recipients:item.recipients, subject:item.subject, text:item.text,
      metadata:{ email_format:'markdown', email_attachments:item.files.map((file) => ({ file_name:file.name })) }, created_at:item.created_at
    };
    return emailCardHtml(message, { open:true, extraClass:` pending${item.status === 'failed' ? ' failed' : ''}${fresh ? ' fmco-new' : ''}`, stateHtml:sendStateHtml(item) });
  }

  /** A list row for a conversation that exists only once its first message is sent. */
  function pendingRowHtml(item, active, fresh, mail){
    const names = mail ? emailPeople(item.recipients) : recipientNames(item.participants);
    const state_ = `<span class="fmco-row-state${item.status === 'failed' ? ' failed' : ''}">${item.status === 'failed' ? `<i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>${esc(words.notSent())}` : `<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>${esc(words.sending())}`}</span>`;
    const classes = `fmco-thread-row${mail ? ' fmco-mail-row' : ''} pending${active ? ' active' : ''}${fresh ? ' fmco-new' : ''}`;
    if (mail) return `<button type="button" class="${classes}" data-co-thread="${esc(item.key)}"><span class="fmco-mail-top"><span class="fmco-mail-who"><span>${esc(names)}</span></span></span><span class="fmco-mail-snippet">${esc(clean(item.subject))}${item.text ? ` — ${esc(emailLine(item.text).slice(0, 160))}` : ''}</span><span class="fmco-mail-foot">${state_}<time>${esc(timeLabel(item.created_at))}</time></span></button>`;
    return `<button type="button" class="${classes}" data-co-sms-thread="${esc(item.key)}"><span class="fmco-thread-subject"><span>${esc(names)}</span></span><span class="fmco-thread-meta">${state_}<span>${esc(timeLabel(item.created_at))}</span></span></button>`;
  }

  /** Redraw the open thread's messages in place (composers untouched), keeping the newest in view. */
  function paintThread(options = {}){
    const root = contentRoot();
    const scroll = root?.querySelector('[data-co-scroll]');
    if (!scroll || state.search.open) return false;
    const html = state.view === 'sms' ? smsMsgsHtml(activeSmsConversation())
      : state.view === 'email' ? (state.emailThread ? emailMsgsHtml(state.emailThread) : null)
        : state.view === 'chat' ? chatMsgsHtml(chatActiveConversation()) : null;
    if (html == null) return false;
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
    scroll.innerHTML = html;
    if (options.fill) replay(scroll, 'fmco-fill');
    rootWindow.FirstMateAudioNotes?.hydrate?.(scroll);
    if (state.view === 'email') { if (options.toEnd || nearBottom) scrollToNewestEmail(root); }
    else if (options.toEnd || nearBottom) {
      if (options.smooth && !reducedMotion() && typeof scroll.scrollTo === 'function') scroll.scrollTo({ top:scroll.scrollHeight, behavior:'smooth' });
      else scrollBottom(root);
    }
    Object.keys(COMPOSERS).forEach(syncComposerSend);
    return true;
  }

  /** Redraw the conversation list in place, keeping where it was scrolled. */
  function paintList(){
    const list = contentRoot()?.querySelector('[data-co-list]');
    const html = state.search.open ? null : state.view === 'sms' ? smsListHtml() : state.view === 'email' ? emailListHtml() : state.view === 'chat' ? chatListHtml() : null;
    if (!list || html == null) return;
    const top = list.scrollTop;
    list.innerHTML = html;
    (state.view === 'sms' ? bindSmsList : state.view === 'email' ? bindEmailList : bindChatList)(list);
    list.scrollTop = top;
  }

  function paintEmailHead(){
    const head = contentRoot()?.querySelector('.fmco-mail-head');
    if (!head || !state.emailThread) return;
    head.outerHTML = emailHeadHtml(state.emailThread);
    bindThreadClose(contentRoot());
  }

  /** Send (or send again) a message drawn as pending; reconcile it with the server's, or mark it "Not sent". */
  async function deliver(item){
    if (state.sending) return;
    item.status = 'sending';
    item.error = '';
    state.sending = true;
    Object.keys(COMPOSERS).forEach(syncComposerSend);
    let sent;
    try {
      sent = await item.request();
    } catch (error) {
      state.sending = false;
      if (item.project !== projectId()) return;
      item.status = 'failed';
      item.error = error?.message || (item.channel === 'sms' ? 'Could not send the text.' : item.channel === 'chat' ? 'Could not send the chat reply.' : 'Could not send the email.');
      redrawPending(item);
      return;
    }
    state.sending = false;
    if (item.project !== projectId()) return;
    const message = object(sent?.message);
    adopt(item, clean(message.conversation_id) || (isPending(item.thread) ? '' : item.thread), message);
    // Then the usual incremental pull brings the thread and list up to date (same ids, so nothing enters again).
    if (item.channel === 'sms') state.sync.sms = '';
    else if (item.channel === 'email') { state.sync.emailList = ''; state.sync.emailMsgs = ''; }
    else state.sync.chatList = state.sync.chatMsgs = '';
    syncView().catch(() => null).finally(() => item.files.forEach((file) => { if (file.url?.startsWith('blob:')) URL.revokeObjectURL(file.url); if (file.preview) URL.revokeObjectURL(file.preview); }));
  }

  function redrawPending(item){
    Object.keys(COMPOSERS).forEach(syncComposerSend);
    if (state.view !== item.channel || state.search.open) return;
    if (isPending(item.thread)) paintList();
    paintThread({ toEnd:true });
  }

  /** The send answered with the stored message (a raw record): as the view the thread draws. */
  function sentView(item, conversationId, message){
    const parse = (value) => { if (typeof value !== 'string') return object(value); try { return object(JSON.parse(value)); } catch (_) { return {}; } };
    let metadata = parse(message.metadata ?? message.metadata_json);
    if (item.channel === 'email') metadata = { email_format:'markdown', email_attachments:item.files.map((file) => ({ file_name:file.name, media_id:file.media_id })), ...metadata };
    const recipients = message.recipients ?? message.recipients_json;
    return {
      id:clean(message.id) || item.key, conversation_id:conversationId, channel:item.channel === 'chat' ? 'webchat' : item.channel, direction:'outbound',
      subject:clean(message.subject) || item.subject || '', text:clean(message.text ?? message.text_body) || item.text,
      sender:parse(message.sender ?? message.sender_json), recipients:Array.isArray(recipients) ? recipients : item.recipients || [],
      metadata, created_at:clean(message.created_at) || new Date().toISOString()
    };
  }

  /** The message is sent: it takes the sending one's place at once (a new conversation becomes the real one). */
  function adopt(item, conversationId, message){
    if (!conversationId && isPending(item.thread)) {
      // No conversation came back to open: show the channel as the server has it.
      state.pending = state.pending.filter((entry) => entry !== item);
      if (state.activeSmsId === item.key) state.activeSmsId = '';
      if (clean(state.emailThread?.id) === item.key) state.emailThread = null;
      loadView().catch(() => null);
      return;
    }
    const view = sentView(item, conversationId, message);
    const add = (holder) => {
      const messages = Array.isArray(holder.messages) ? holder.messages : [];
      if (!messages.some((entry) => clean(entry.id) === view.id)) Object.assign(holder, { messages:[...messages, view], message_count:Number(holder.message_count || messages.length) + 1, last_message_at:view.created_at, last_message:view });
    };
    state.pending = state.pending.filter((entry) => entry !== item);
    markShown(conversationId, view.id);
    markShown(`list:${item.channel}`, conversationId);
    if (item.channel === 'sms' && conversationId) {
      const result = object(state.sms);
      const list = Array.isArray(result.conversations) ? result.conversations : [];
      let conversation = list.find((entry) => clean(entry.id) === conversationId);
      if (!conversation) state.sms = { ...result, conversations:[conversation = { id:conversationId, participants:item.participants, messages:[], message_count:0 }, ...list] };
      add(conversation);
      if (state.activeSmsId === item.key) {
        state.activeSmsId = conversationId;
        if (state.smsReply.threadId === item.key) state.smsReply.threadId = conversationId;
        state.drawn.thread.sms = conversationId;
        // The conversation it became is already on screen: none of its messages enter again.
        conversation.messages.forEach((entry) => markShown(conversationId, entry.id));
        if (state.view === 'sms') { render(); return; }
      }
    } else if (item.channel === 'email' && conversationId) {
      const listed = state.emailThreads.find((entry) => clean(entry.id) === conversationId);
      if (listed) Object.assign(listed, { message_count:Number(listed.message_count || 0) + 1, last_message_at:view.created_at, snippet:emailLine(view.text).slice(0, 200), last_message:view });
      else state.emailThreads = [{ id:conversationId, subject:item.subject, participants:item.recipients, message_count:1, last_message_at:view.created_at, snippet:emailLine(view.text).slice(0, 200), last_message:view }, ...state.emailThreads];
      if (clean(state.emailThread?.id) === item.key) {
        state.emailThread = { id:conversationId, subject:item.subject, participants:item.recipients, messages:[view] };
        if (state.emailReply.threadId === item.key) state.emailReply.threadId = conversationId;
        state.drawn.thread.email = conversationId;
        if (state.view === 'email') { render(); return; }
      } else if (clean(state.emailThread?.id) === conversationId) add(state.emailThread);
      state.emailCache.delete(conversationId);
    } else if (item.channel === 'chat') {
      const conversation = state.chatConversations.find((entry) => clean(entry.id) === conversationId);
      if (conversation) add(conversation);
    }
    if (state.view === item.channel && !state.search.open) { paintList(); paintThread({ toEnd:true }); }
    if (state.active) renderLeft();
  }

  function retryPending(key){
    const item = state.pending.find((entry) => entry.key === key);
    if (!item || item.status !== 'failed' || state.sending) return;
    redrawPending(Object.assign(item, { status:'sending', error:'' }));
    void deliver(item);
  }

  /** Remove a message that was not sent. Its words go back where they were typed, so nothing is lost. */
  function discardPending(key){
    const item = state.pending.find((entry) => entry.key === key);
    if (!item || item.status !== 'failed') return;
    state.pending = state.pending.filter((entry) => entry !== item);
    if (item.kind === 'sms-compose' || item.kind === 'compose') {
      if (item.kind === 'sms-compose') { state.smsDraft = item.draft; state.smsComposeOpen = true; if (state.activeSmsId === item.key) state.activeSmsId = ''; }
      else { state.emailDraft = item.draft; state.emailComposeOpen = true; if (clean(state.emailThread?.id) === item.key) state.emailThread = null; }
      render();
      return;
    }
    if (item.kind === 'chat') {
      const input = contentRoot()?.querySelector('[data-co-chat-input]');
      if (input && !clean(input.value)) input.value = item.text;
    } else {
      const draft = draftFor(item.kind);
      if (!clean(draft.body) && !draft.files.length) {
        Object.assign(draft, { body:item.draft.body, files:item.draft.files });
        const editor = composerBox(item.kind)?.querySelector('[data-co-composer-input]');
        if (editor) editor.value = draft.body;
        paintComposerFiles(item.kind);
      }
    }
    redrawPending(item);
  }

  function bindPendingActions(root){
    if (!root || root.dataset.coPendingBound) return;
    root.dataset.coPendingBound = '1';
    root.addEventListener('click', (event) => {
      const retry = event.target.closest?.('[data-co-retry]');
      if (retry) { event.preventDefault(); retryPending(retry.dataset.coRetry); return; }
      const discard = event.target.closest?.('[data-co-discard]');
      if (discard) { event.preventDefault(); discardPending(discard.dataset.coDiscard); }
    });
  }

  /** A button that starts something slow says so at once. */
  function busy(button){
    if (!button) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    const icon = button.querySelector('i.fa-solid');
    if (icon) icon.className = 'fa-solid fa-circle-notch fa-spin';
    else button.insertAdjacentHTML('afterbegin', '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>');
  }

  // Calls on a project that is not saved yet: the project's own (empty) list, never the
  // whole company's call workspace, which is what the workspace draws without a project (GP-193).
  function draftCallsHtml(){
    return `<div class="fmco-empty" data-co-calls-draft><i class="fa-solid fa-phone"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_1023d81a403007","No calls yet.") ?? "No calls yet.")}</p></div>`;
  }

  function loadingHtml(){
    return `<div class="fmco-empty"><i class="fa-solid fa-circle-notch fa-spin"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_d2da77452877dd","Loading…") ?? "Loading…")}</p></div>`;
  }

  function errorHtml(){
    return state.error ? `<div class="fmco-error">${esc(state.error)}</div>` : '';
  }

  // Overview -----------------------------------------------------------------

  // FM-491: a channel that is not on yet (Texts, Email) is offered here; its button opens the Communications setup
  // (guided experience comms.setup) on that channel's page. Whether the person may set it up is the setup's own check.
  function setupCards(){
    if (typeof (rootWindow.FirstMateGuides || rootWindow.top?.FirstMateGuides)?.play !== 'function') return '';
    const cards = [
      !can('comms.sms') && { id:'phone', icon:'fa-comment-sms', label:'Texts and calls', body:'Text and call customers from their project.' },
      !can('comms.email') && { id:'email', icon:'fa-envelope', label:'Email', body:'Email customers from their project.' }
    ].filter(Boolean);
    return cards.map((card) => `
      <div class="fmco-card fmco-setup-card" data-co-setup-card="${card.id}">
        <span class="fmco-card-title"><i class="fa-solid ${card.icon}"></i>${esc(card.label)}</span>
        <div class="fmco-card-sub">${esc(card.body)}</div>
        <button type="button" class="fmco-btn primary" data-co-setup="${card.id}">${card.id === 'email' ? 'Set up email' : 'Set up texts and calls'}</button>
        <div class="fmco-card-sub" data-co-setup-note role="status"></div>
      </div>`).join('');
  }

  async function setUpChannel(channel, button){
    const guides = rootWindow.FirstMateGuides;
    if (!guides?.play) return;
    button.disabled = true;
    const windows = [rootWindow];
    try { if (rootWindow.top !== rootWindow && rootWindow.top.location.origin === rootWindow.location.origin) windows.push(rootWindow.top); } catch (_) {}
    windows.forEach((win) => { win.__fmCommsSetupStart = channel; });
    try {
      const outcome = await guides.play('comms.setup', { replay:true });
      if (outcome?.status === 'unavailable') {
        const note = button.parentElement?.querySelector('[data-co-setup-note]');
        if (note) note.textContent = 'Ask someone who manages company settings to set this up.';
      }
    } catch (_) {
      /* the setup reports its own errors */
    } finally {
      windows.forEach((win) => { win.__fmCommsSetupStart = ''; });
      if (button.isConnected) button.disabled = false;
    }
    // FM-588, GP-201: Texts and the Overview show where setup stands now.
    if (channel === 'phone' && state.mounted && ['sms', 'overview'].includes(state.view)) loadView().catch(() => null);
  }

  // GP-201: a Texts or Calls card whose channel is not ready says so (the same copy as the tab's setup panel) and offers
  // Continue setup, so nobody has to open the tab to find out. With comms.sms off the 'Texts and calls' setup card does.
  function overviewSetupHtml(card){
    const channel = card.id === 'sms' ? 'texts' : card.id === 'call' ? 'calls' : '';
    if (!channel || !can('comms.sms')) return '';
    const status = phoneChannel(channel);
    if (status === 'ready') return '';
    const texts = channel === 'texts';
    const copy = status === 'pending'
      ? { icon:'fa-hourglass-half', title: texts ? `${(globalThis.PlatformLanguage?.htmlText("comms","m_2285049db07c36","Texts are pending approval") ?? "Texts are pending approval")}` : `${(globalThis.PlatformLanguage?.htmlText("comms","m_748e352ef077a9","Calls are pending approval") ?? "Calls are pending approval")}` }
      : status === 'attention'
        ? { icon:'fa-triangle-exclamation', title: texts ? `${(globalThis.PlatformLanguage?.htmlText("comms","m_856e6f0aa78a99","Texting registration needs changes") ?? "Texting registration needs changes")}` : `${(globalThis.PlatformLanguage?.htmlText("comms","m_c86359d50b2274","Phone registration needs changes") ?? "Phone registration needs changes")}` }
        : { icon:'fa-circle-info', title: texts ? `${(globalThis.PlatformLanguage?.htmlText("comms","m_976928725a48f4","Texts are not set up yet") ?? "Texts are not set up yet")}` : `${(globalThis.PlatformLanguage?.htmlText("comms","m_cf18ee3aa79b4e","Calls are not set up yet") ?? "Calls are not set up yet")}` };
    const setUp = status !== 'pending' && typeof rootWindow.FirstMateGuides?.play === 'function';
    return `
      <div class="fmco-card-state" data-co-card-setup="${esc(status)}"><i class="fa-solid ${copy.icon}"></i><span>${copy.title}</span></div>
      ${String(setUp ? `<button type="button" class="fmco-btn primary fmco-card-setup-btn" data-co-setup="phone">${(globalThis.PlatformLanguage?.htmlText("comms","m_00f67583b123a0","Continue setup") ?? "Continue setup")}</button><div class="fmco-card-note" data-co-setup-note role="status"></div>` : '')}`;
  }

  function renderOverview(root){
    if (state.loading && !state.overview) { root.innerHTML = loadingHtml(); return; }
    root.innerHTML = state.sync.overview = overviewHtml();
    bindOverview(root);
  }

  function overviewHtml(){
    const overview = object(state.overview);
    const channels = object(overview.channels);
    const cards = [
      { id:'email', label:(globalThis.PlatformLanguage?.text("comms","m_5d2b9327181e33","Email") ?? "Email"), icon:'fa-envelope' },
      { id:'sms', label:(globalThis.PlatformLanguage?.text("comms","m_502193b4922098","Texts") ?? "Texts"), icon:'fa-comment-sms' },
      { id:'webchat', label:(globalThis.PlatformLanguage?.text("comms","m_a75cb043a6d759","Portal Chat") ?? "Portal Chat"), icon:'fa-message', tab:'chat' },
      { id:'call', label:(globalThis.PlatformLanguage?.text("comms","m_e830f5588df87c","Calls") ?? "Calls"), icon:'fa-phone', tab:'calls' }
    ].filter((card) => visibleTabs().some((tab) => tab.id === (card.tab || card.id)));
    const drafts = Array.isArray(overview.pending_ai_drafts) ? overview.pending_ai_drafts : [];
    const recent = Array.isArray(overview.recent) ? overview.recent : [];
    return `
      ${String(errorHtml())}
      <div class="fmco-cards" data-co-channels="${cards.length}" style="--fmco-channels:${Math.max(1, cards.length)}">
        ${String(cards.map((card) => {
          const bucket = object(channels[card.id]);
          const last = object(bucket.last_message);
          const setup = overviewSetupHtml(card);
          return `
            <div class="fmco-card${setup ? ' fmco-card-unready' : ''}">
              <div class="fmco-card-top">
                <span class="fmco-card-title"><i class="fa-solid ${card.icon}"></i><span>${esc(card.label)}</span></span>
                <button type="button" class="fmco-card-open" data-co-open="${card.tab || card.id}" title="${(globalThis.PlatformLanguage?.htmlText("comms","m_c25cc66b28cc9d","Open") ?? "Open")}"><i class="fa-solid fa-arrow-right"></i></button>
              </div>
              ${String(setup && !bucket.total ? '' : `<div class="fmco-card-count">${Number(bucket.total || 0)}</div>`)}
              ${bucket.total ? `<div class="fmco-card-sub">${Number(bucket.inbound || 0)} received · last ${esc(timeLabel(last.created_at) || '—')}</div>` : ''}
              ${String(setup)}
            </div>
          `;
        }).join(''))}
        ${String(setupCards())}
      </div>
      ${String(drafts.length ? `
        <p class="fmco-section-title">${(globalThis.PlatformLanguage?.htmlText("comms","m_d9605e0a2440b7","AI drafts waiting for review") ?? "AI drafts waiting for review")}</p>
        ${drafts.map((draft) => `
          <div class="fmco-draft-card" data-draft-id="${esc(clean(draft.id))}">
            <div class="fmco-draft-head">
              <span class="fmco-draft-label"><i class="fa-solid fa-wand-magic-sparkles"></i>${((v1) => globalThis.PlatformLanguage?.htmlText("comms","m_2c58f3119aa8a0",`Drafted ${v1} reply`,{v1}) ?? `Drafted ${v1} reply`)(esc(clean(draft.channel) === 'sms' ? 'text' : 'email'))}</span>
              <span class="fmco-feed-time">${esc(timeLabel(draft.created_at))}</span>
            </div>
            <div class="fmco-draft-text">${esc(clean(object(draft.content).text))}</div>
            <div class="fmco-draft-actions">
              <button type="button" class="fmco-btn" data-co-draft-dismiss="${esc(clean(draft.id))}">${(globalThis.PlatformLanguage?.htmlText("comms","m_54fe29d1908de6","Dismiss") ?? "Dismiss")}</button>
              <button type="button" class="fmco-btn primary" data-co-draft-send="${esc(clean(draft.id))}"><i class="fa-solid fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_c23a056552a09f","Send") ?? "Send")}</button>
            </div>
          </div>
        `).join('')}
      ` : '')}
      <p class="fmco-section-title">${(globalThis.PlatformLanguage?.htmlText("comms","m_de75c1482eb43a","Recent activity") ?? "Recent activity")}</p>
      ${String(recent.length ? `<div class="fmco-feed">${recent.map((message) => `
        <div class="fmco-feed-row" data-co-jump="${esc(clean(message.channel))}" data-co-feed="${esc(clean(message.id))}">
          <div class="fmco-feed-ico ${message.direction === 'inbound' ? 'inbound' : ''}">
            <i class="fa-solid ${CHANNEL_ICONS[message.channel] || 'fa-envelope'}"></i>
          </div>
          <div class="fmco-feed-main">
            <div class="fmco-feed-line1">
              <span class="fmco-feed-who">${esc(messageWho(message))}</span>
              ${message.direction === 'inbound' ? '<i class="fa-solid fa-arrow-down" style="font-size:9px;color:#12b76a"></i>' : '<i class="fa-solid fa-arrow-up" style="font-size:9px;color:#98a2b3"></i>'}
              ${badges(message)}
            </div>
            <div class="fmco-feed-preview">${esc(messagePreview(message))}</div>
          </div>
          <span class="fmco-feed-time">${esc(timeLabel(message.created_at))}</span>
        </div>
      `).join('')}</div>` : `
        <div class="fmco-empty"><i class="fa-solid fa-comments"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_5efa8e436e84a7","No communications on this project yet.") ?? "No communications on this project yet.")}</p></div>
      `)}
    `;
  }

  function bindOverview(root){
    root.querySelectorAll('[data-co-open]').forEach((button) => {
      button.addEventListener('click', () => setView(button.dataset.coOpen, { pushRoute:true }));
    });
    root.querySelectorAll('[data-co-setup]').forEach((button) => {
      button.addEventListener('click', () => { void setUpChannel(button.dataset.coSetup, button); });
    });
    root.querySelectorAll('[data-co-jump]').forEach((row) => {
      row.addEventListener('click', () => {
        const channel = row.dataset.coJump;
        setView(channel === 'webchat' ? 'chat' : channel === 'call' ? 'calls' : channel, { pushRoute:true });
      });
    });
    root.querySelectorAll('[data-co-draft-send]').forEach((button) => {
      button.addEventListener('click', async () => {
        busy(button);
        button.closest('.fmco-draft-card')?.querySelectorAll('button').forEach((other) => { other.disabled = true; });
        try {
          await api2().autoReplies.send(orgId(), projectId(), button.dataset.coDraftSend);
          await loadView();
        } catch (error) { state.error = error?.message || 'Could not send the draft.'; render(); }
      });
    });
    root.querySelectorAll('[data-co-draft-dismiss]').forEach((button) => {
      button.addEventListener('click', async () => {
        busy(button);
        button.closest('.fmco-draft-card')?.querySelectorAll('button').forEach((other) => { other.disabled = true; });
        try {
          await api2().autoReplies.dismiss(orgId(), projectId(), button.dataset.coDraftDismiss);
          await loadView();
        } catch (error) { state.error = error?.message || 'Could not dismiss the draft.'; render(); }
      });
    });
  }

  // Email ---------------------------------------------------------------------

  function emailListHtml(){
    const thread = state.emailThread;
    const starting = state.pending.filter((item) => item.channel === 'email' && isPending(item.thread));
    const fresh = markNew('list:email', [...starting.map((item) => item.key), ...state.emailThreads.map((item) => clean(item.id))]);
    const threads = typedItems('email', state.emailThreads);
    const filter = typeFilterHtml('email', state.emailThreads);
    const empty = threads.length === state.emailThreads.length ? (globalThis.PlatformLanguage?.htmlText("comms","m_4aeca6bca783d6","No email threads yet.") ?? "No email threads yet.") : (globalThis.PlatformLanguage?.htmlText("comms","contacts_type_no_email","No emails with the contacts shown.") ?? "No emails with the contacts shown.");
    return `
      <div class="fmco-mail-tools"><button type="button" class="fmco-btn primary" data-co-compose style="justify-content:center"><i class="fa-solid fa-pen"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_71e31660564d5a","New email") ?? "New email")}</button>${filter}</div>
      ${String(starting.map((item) => pendingRowHtml(item, clean(thread?.id) === item.key, fresh.has(item.key), true)).join(''))}
      ${String(threads.length || starting.length ? threads.map((item) => {
        const count = Number(item.message_count || 0);
        const unread = Number(item.unread_count || 0) > 0;
        const people = emailPeopleList(item.participants);
        const addresses = people.map((person) => person.address).join(', ');
        const supplier = itemTypes('email', item).includes('supplier');
        return `
        <button type="button" class="fmco-thread-row fmco-mail-row${unread ? ' unread' : ''}${supplier ? ' supplier' : ''}${thread && thread.id === item.id ? ' active' : ''}${fresh.has(clean(item.id)) ? ' fmco-new' : ''}" data-co-thread="${esc(clean(item.id))}">
          <span class="fmco-mail-top">
            <span class="fmco-mail-who"><span>${esc(emailPeople(item.participants))}</span>${count > 1 ? `<span class="fmco-mail-count">${count}</span>` : ''}</span>
            ${people.some((person) => person.name) ? `<span class="fmco-mail-addr" title="${esc(addresses)}">${esc(addresses)}</span>` : ''}
          </span>
          <span class="fmco-mail-snippet">${esc(clean(item.snippet) || emailLine(object(item.last_message).text).slice(0, 200) || (globalThis.PlatformLanguage?.text("comms","m_1fd5d8b93e36dd","No message text") ?? "No message text"))}</span>
          <span class="fmco-mail-foot"><span class="fmco-mail-foot-left">${supplier ? supplierTagHtml() : ''}${item.has_attachments ? `<i class="fa-solid fa-paperclip" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_0b5cae7c72c6a9","Has attachments") ?? "Has attachments")}"></i>` : ''}${unread ? `<span class="fmco-sr-only">${(globalThis.PlatformLanguage?.htmlText("comms","m_e6bd48170f22a4","Unread") ?? "Unread")}</span>` : ''}</span><time datetime="${esc(clean(item.last_message_at))}">${esc(timeLabel(item.last_message_at))}</time></span>
        </button>
      `;
      }).join('') : `<div class="fmco-empty"><i class="fa-solid fa-envelope-open"></i><p>${empty}</p></div>`)}
    `;
  }

  // GP-233: who an email, text or call is with, by contact type (contacts/contact-types.js, docs/architecture/contacts.md
  // "Contact types"): a supplier by the organization's supplier list, or the server's word (GP-231: a material order's
  // thread is the supplier's); one of the project's contacts by their tags and this project (lead or customer); anyone
  // else is Other. The filter beside New email, New text and in Calls lists each type with how many there are.
  const ContactTypes = () => window.FirstMateContactTypes || null;
  const TYPE_LISTS = { email:'comms-email', sms:'comms-texts', calls:'comms-calls' };
  function typeHidden(list){
    return state.typeHidden[list] ||= ContactTypes()?.readHidden(TYPE_LISTS[list]) || new Set();
  }
  /** The organization's supplier list and contact tags, and this project's contacts' records, once per project. */
  function ensureContactTypes(){
    const types = ContactTypes(), org = orgId();
    if (!types || !org) return;
    const ids = overviewContacts().map((contact) => clean(contact.id)).filter(Boolean);
    const key = `${org}:${projectId()}:${ids.join(',')}`;
    if (state.contactTypes.key === key) return;
    const loading = state.contactTypes = { key, kinds:null, records:new Map(), suppliers:null };
    const get = window.PlatformAPI?.contacts?.get;
    Promise.all([types.load(org), ...ids.map((id) => get ? Promise.resolve(get(org, id)).then((result) => result?.contact || result).catch(() => null) : null)]).then(([kinds, ...records]) => {
      if (state.contactTypes !== loading) return;
      loading.kinds = kinds;
      loading.suppliers = types.supplierIndex(kinds?.suppliers || []);
      records.forEach((record) => { if (record?.id) loading.records.set(clean(record.id), record); });
      redrawTypedLists();
    }).catch(() => {});
  }
  function redrawTypedLists(){
    const list = contentRoot()?.querySelector('[data-co-list]');
    if (state.view === 'email' && list) { list.innerHTML = emailListHtml(); bindEmailList(list); }
    else if (state.view === 'sms' && list) { list.innerHTML = smsListHtml(); bindSmsList(list); }
    else if (state.view === 'calls') state.callsHandle?.redraw?.();
  }
  /** Who an item is with: [{ address, contactId }], without us. */
  function itemPeople(list, item){
    if (list === 'calls') return [{ address:clean(item?.customer_number), contactId:clean(item?.contact_id) }];
    const inbox = clean(state.inboxAddress).toLowerCase();
    return (Array.isArray(item?.participants) ? item.participants : [])
      .filter((participant) => !['internal', 'bcc'].includes(clean(participant.type)) && clean(participant.address) && clean(participant.address).toLowerCase() !== inbox)
      .map((participant) => ({ address:clean(participant.address), contactId:clean(participant.contact_id) }));
  }
  function itemTypes(list, item){
    const types = ContactTypes();
    if (!types) return clean(item?.audience) === 'supplier' ? ['supplier'] : [];
    const facts = types.projectFacts(state.project || {}), suppliers = state.contactTypes.suppliers, found = new Set();
    if (clean(item?.audience) === 'supplier') found.add('supplier');
    for (const person of itemPeople(list, item)) {
      if (suppliers?.of(person.address)) found.add('supplier');
      const key = types.addressKey(person.address);
      const contact = overviewContacts().find((entry) => (person.contactId && clean(entry.id) === person.contactId) || (key && [entry.email, entry.phone].some((value) => types.addressKey(value) === key)));
      if (contact) types.ofContact(state.contactTypes.records.get(clean(contact.id)) || contact, { projects:[facts], suppliers }).forEach((type) => found.add(type));
    }
    if (!found.size && clean(item?.audience) === 'customer') types.ofContact({}, { projects:[facts] }).forEach((type) => found.add(type));
    if (found.size > 1) found.delete('other');
    return found.size ? [...found] : ['other'];
  }
  function typedItems(list, items){
    const types = ContactTypes(), hidden = typeHidden(list);
    return !types || !hidden.size ? items : items.filter((item) => types.shown(itemTypes(list, item), hidden));
  }
  function typeOptions(list, items){
    const types = ContactTypes();
    const titles = { email:['contacts_type_filter_email', 'Show emails with'], sms:['contacts_type_filter_texts', 'Show texts with'], calls:['contacts_type_filter_calls', 'Show calls with'] };
    return { list:TYPE_LISTS[list], types:types.catalog(state.contactTypes.kinds?.tags || []), counts:types.counts(items, (item) => itemTypes(list, item)), hidden:typeHidden(list),
      title:globalThis.PlatformLanguage?.text("comms", titles[list][0], titles[list][1]) ?? titles[list][1] };
  }
  // The project's Calls list is drawn by comms/workspace.js; it asks these for the filter's button, what shows and opening it.
  function callTypes(){
    if (!ContactTypes()) return null;
    return {
      buttonHtml:(calls) => typeFilterHtml('calls', calls),
      shown:(call) => !typeHidden('calls').size || ContactTypes().shown(itemTypes('calls', call), typeHidden('calls')),
      open:(button, calls, redraw) => openTypeFilter(button, 'calls', calls, redraw)
    };
  }
  function typeFilterHtml(list, items){
    if (!ContactTypes()) return '';
    ensureContactTypes();
    return ContactTypes().buttonHtml({ ...typeOptions(list, items), className:'fmco-type-filter' });
  }
  /** Opens the filter for a list; `items` reads the list's items now, `redraw` draws the list again after a change. */
  function openTypeFilter(button, list, items, redraw){
    ContactTypes()?.open(button, { ...typeOptions(list, items()), onChange:(hidden) => {
      ContactTypes().saveHidden(TYPE_LISTS[list], hidden);
      redraw();
      ContactTypes().refresh(contentRoot(), typeOptions(list, items()));
    } });
  }
  function supplierTagHtml(){
    return '<span class="fmco-who-tag" title="An email with a supplier, not the customer"><i class="fa-solid fa-store" aria-hidden="true"></i>Supplier</span>';
  }

  /** The project contact's name for an email address, when one of the project's contacts has it. */
  function contactNameFor(address){
    const key = clean(address).toLowerCase();
    return key ? clean(overviewContacts().find((contact) => clean(contact.email).toLowerCase() === key)?.name) : '';
  }

  /** Who an email thread is with, as { name, address }: the participant's name, else the project contact's. */
  function emailPeopleList(participants){
    const seen = new Set();
    const people = (Array.isArray(participants) ? participants : [])
      .filter((participant) => !['internal', 'bcc'].includes(clean(participant.type)) && clean(participant.address) && clean(participant.address).toLowerCase() !== state.inboxAddress.toLowerCase())
      .map((participant) => ({ name:clean(participant.name) || contactNameFor(participant.address), address:clean(participant.address) }))
      .filter((person) => !seen.has(person.address.toLowerCase()) && seen.add(person.address.toLowerCase()));
    // One recipient whose address is on no contact, in a project whose primary contact has no email on file: that is
    // the contact it was written to (the address was typed into New email), so the tile says their name.
    const primary = primaryContact();
    if (people.length === 1 && !people[0].name && !clean(primary.email) && clean(primary.name)) people[0].name = clean(primary.name);
    return people;
  }

  /** Names first (FM-591): the tile puts the name top left and the address top right. */
  function emailPeople(participants){
    return emailPeopleList(participants).map((person) => person.name || person.address).join(', ') || 'No recipients';
  }

  function contactChipsHtml(channel, target){
    const key = channel === 'email' ? 'email' : 'phone';
    const contacts = overviewContacts();
    if (!contacts.length) return '';
    return `<div class="fmco-contact-options">${contacts.map((contact) => {
      const address = clean(contact[key]);
      const label = clean(contact.name) || address || 'Unnamed contact';
      return `<button type="button" class="fmco-contact-chip" data-co-add-${channel}="${esc(address)}" data-co-target="${target}" ${address ? '' : 'disabled'} title="${address ? esc(address) : `No ${key} on file`}">${esc(label)}${contact.primary ? ' · Primary' : ''}</button>`;
    }).join('')}</div>`;
  }

  function emailRecipientFieldsHtml(){
    return `
      <div class="fmco-tip-host"><div class="fmco-recipient-box" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_911db27369deff","Email recipients") ?? "Email recipients")}">
        <div class="fmco-recipient-row has-tip"><label class="fmco-recipient-label" for="fmcoEmailTo">${(globalThis.PlatformLanguage?.htmlText("comms","m_af8bc9e774b68c","To") ?? "To")}</label><input id="fmcoEmailTo" class="fmco-recipient-input" type="text" value="${String(esc(state.emailDraft.to))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_0864076e5066f2","name@example.com") ?? "name@example.com")}" data-co-email-to>${String(hintTip((globalThis.PlatformLanguage?.text("comms","m_275d433a1ef093","Separate multiple addresses with commas") ?? "Separate multiple addresses with commas")))}</div>
        <label class="fmco-recipient-row"><span class="fmco-recipient-label">${(globalThis.PlatformLanguage?.htmlText("comms","m_75c322757c6a34","CC") ?? "CC")}</span><input class="fmco-recipient-input" type="text" value="${String(esc(state.emailDraft.cc))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_c3c1a5d95882ad","Add CC recipients") ?? "Add CC recipients")}" data-co-email-cc></label>
        <label class="fmco-recipient-row"><span class="fmco-recipient-label">${(globalThis.PlatformLanguage?.htmlText("comms","m_6ad86ac94efad5","BCC") ?? "BCC")}</span><input class="fmco-recipient-input" type="text" value="${String(esc(state.emailDraft.bcc))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_529af833bc1e63","Add BCC recipients") ?? "Add BCC recipients")}" data-co-email-bcc></label>
      </div></div>
      ${String(contactChipsHtml('email', 'to'))}
    `;
  }

  function bindEmailList(scope){
    scope.querySelector('[data-co-compose]')?.addEventListener('click', () => { beginEmailDraft(); render(); });
    scope.querySelector('[data-contact-type-filter]')?.addEventListener('click', (event) => {
      // The list is redrawn here (patchContainer would refuse while the menu has the focus).
      const list = event.currentTarget.closest('[data-co-list]');
      openTypeFilter(event.currentTarget, 'email', () => state.emailThreads, () => { if (list?.isConnected) { list.innerHTML = emailListHtml(); bindEmailList(list); } });
    });
    // A refresh that redrew the list while its filter is open keeps the menu on the new button.
    if (ContactTypes() && scope.querySelector('[data-contact-type-filter]')) ContactTypes().refresh(scope, typeOptions('email', state.emailThreads));
    scope.querySelectorAll('[data-co-thread]').forEach((button) => {
      button.addEventListener('click', () => {
        hideEmailPeek();
        if (isPending(button.dataset.coThread)) { openPendingEmail(button.dataset.coThread); return; }
        scope.querySelectorAll('.fmco-thread-row.active').forEach((row) => row.classList.remove('active'));
        button.classList.add('active');
        openEmailThread(button.dataset.coThread);
      });
      button.addEventListener('mouseenter', () => scheduleEmailPeek(button));
      button.addEventListener('mouseleave', hideEmailPeek);
    });
    if (scope.dataset && !scope.dataset.coPeekBound) { scope.dataset.coPeekBound = '1'; scope.addEventListener('scroll', hideEmailPeek, { passive:true }); }
  }

  // FM-591: resting the pointer on a thread shows its newest email in full beside the list (desktop only).
  let peekTimer = 0;
  function scheduleEmailPeek(button){
    clearTimeout(peekTimer);
    if (!rootWindow.matchMedia?.('(hover:hover) and (pointer:fine)').matches) return;
    peekTimer = setTimeout(() => showEmailPeek(button), 450);
  }
  function hideEmailPeek(){
    clearTimeout(peekTimer);
    const peek = contentRoot()?.querySelector('[data-co-mail-peek]');
    if (peek) peek.hidden = true;
  }
  function showEmailPeek(button){
    const split = button.closest('.fmco-split');
    const peek = split?.querySelector('[data-co-mail-peek]');
    const item = state.emailThreads.find((thread) => clean(thread.id) === clean(button.dataset.coThread));
    const message = object(item?.last_message);
    // Only beside a visible thread pane (not when the list is the whole width), and never for the open thread.
    if (!peek || !item || !message.id || !button.isConnected || clean(state.emailThread?.id) === clean(item.id)) return;
    if (split.querySelector('.fmco-thread-view')?.offsetParent === null) return;
    peek.innerHTML = `<div class="fmco-mail-peek-subject">${esc(clean(item.subject) || '(no subject)')}</div>${emailCardHtml(message, { open:true, threadSubject:item.subject })}`;
    peek.hidden = false;
    const box = split.getBoundingClientRect(), row = button.getBoundingClientRect();
    peek.style.left = `${Math.round(row.right - box.left + 10)}px`;
    peek.style.top = `${Math.round(Math.max(0, Math.min(row.top - box.top, box.height - peek.offsetHeight)))}px`;
  }

  function audioHtml(message){
    const note = message?.metadata?.audio_note;
    if (!note?.public_url || !rootWindow.FirstMateAudioNotes) return '';
    return `<div class="fmco-msg-audio">${rootWindow.FirstMateAudioNotes.playerHtml({ url:note.public_url, duration:note.duration_seconds, peaks:note.peaks })}</div>`;
  }

  function pageContextHtml(message){
    const page = object(object(message).metadata).page_context;
    if (!page || clean(message.direction) !== 'inbound') return '';
    const title = clean(page.tab_label || page.title) || 'Website page';
    const lines = (Array.isArray(page.visible_text) ? page.visible_text : []).slice(0, 6);
    const snapshotUrl = clean(object(page.snapshot).public_url);
    return `<div class="fmco-page-context" title="${(globalThis.PlatformLanguage?.htmlText("comms","m_26a1344cd9d9e0","Captured when this message was sent") ?? "Captured when this message was sent")}">
      <div class="fmco-page-context-head"><i class="fa-solid fa-window-maximize"></i><span><small>${(globalThis.PlatformLanguage?.htmlText("comms","m_4d70bd8d225412","Customer was viewing") ?? "Customer was viewing")}</small><strong>${String(esc(title))}</strong></span></div>
      ${String(snapshotUrl ? `<a class="fmco-page-shot" href="${esc(snapshotUrl)}" target="_blank" rel="noopener" title="${(globalThis.PlatformLanguage?.htmlText("comms","m_7dda15c6130ec4","Open the full page snapshot") ?? "Open the full page snapshot")}"><img src="${esc(snapshotUrl)}" alt="${((v2) => globalThis.PlatformLanguage?.htmlText("comms","m_9449db765fed60",`Snapshot of the ${v2} page`,{v2}) ?? `Snapshot of the ${v2} page`)(esc(title))}" loading="lazy"></a>` : '')}
      <div class="fmco-page-preview">${String(lines.length ? lines.map((line, index) => `<div class="fmco-page-line ${index === 0 ? 'title' : ''}" title="${esc(line)}">${esc(line)}</div>`).join('') : '<div class="fmco-page-line placeholder"></div><div class="fmco-page-line placeholder"></div><div class="fmco-page-line placeholder"></div>')}</div>
    </div>`;
  }

  async function recordComposerVoice(root, channel, input){
    const library = rootWindow.FirstMateAudioNotes;
    const mount = root.querySelector(`[data-co-${channel}-voice-mount]`);
    const mode = channel === 'chat' ? clean(state.chatVoice.mode || 'attachment') : clean(state.voiceSettings[channel] || 'dictation');
    if (!library || !mount || !input || mode === 'off') return;
    const button = root.querySelector(`[data-co-${channel}-voice]`);
    if (button) button.disabled = true;
    try {
      const prepared = await library.prepareInline(orgId(), '', {
        mount,
        mode,
        maxSeconds:channel === 'sms' ? 30 : channel === 'chat' ? Number(state.chatVoice.max_seconds || 120) : 120,
        ...(channel === 'sms' && mode === 'attachment' ? { format:'wav', sampleRate:8000 } : {}),
        onRemove:() => { state.pendingVoice[channel] = null; }
      });
      input.value = [clean(input.value), prepared.text].filter(Boolean).join(' ');
      if (prepared.attachment) state.pendingVoice[channel] = prepared;
      input.focus();
    } catch (error) {
      if (!/cancelled/i.test(clean(error?.message))) state.error = error?.message || 'Voice recording failed.';
    } finally {
      if (button) button.disabled = false;
    }
  }

  function restoreComposerVoice(root, channel){
    const prepared = state.pendingVoice[channel];
    const mount = root.querySelector(`[data-co-${channel}-voice-mount]`);
    if (!prepared?.attachment || !mount) return;
    rootWindow.FirstMateAudioNotes?.mountPrepared?.(mount, {
      url:prepared.attachment.public_url,
      duration:prepared.metadata?.duration_seconds,
      peaks:prepared.metadata?.peaks,
      onRemove:() => { state.pendingVoice[channel] = null; }
    });
  }

  // Rich composers (FM-587) --------------------------------------------------
  // Email and texts use the rich editor project notes use (channels-ui composerWidgets) in one box with the same
  // controls: format bar, attach, emoji, dictate, audio and Send. The editor's value is Markdown.
  // Email: the Markdown is the text part and, rendered (renderBody), the HTML part; files are uploaded as the sender's
  // own media in the email_attachment slot and sent by id (v1/comms/email-attachments.ts).
  // Texts: a shorter format bar (lists and links, which read well as plain text), flattened to plain text on send;
  // one image (the phone tray's MMS preparation, slot sms_image) or one audio note.
  // A draft lives in state, so a re-render never loses it.
  const EMAIL_ATTACHMENT_BYTES = 10 * 1024 * 1024;
  const EMAIL_ATTACHMENT_COUNT = 10;
  const SMS_TEXT_LIMIT = 1600;
  const SMS_FORMATS = ['Bulleted list', 'Numbered list', 'Link'];
  const COMPOSERS = {
    compose:{ channel:'email', draft:() => state.emailDraft, send:'data-co-email-send' },
    reply:{ channel:'email', draft:() => state.emailReply, send:'data-co-email-reply-send' },
    'sms-compose':{ channel:'sms', draft:() => state.smsDraft, send:'data-co-sms-send' },
    'sms-reply':{ channel:'sms', draft:() => state.smsReply, send:'data-co-sms-send' }
  };
  const voiceIcon = (mode) => `<span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:18px;height:18px;background:currentColor;mask:url(/libraries/voice-icons/${mode}.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/${mode}.svg) center/contain no-repeat"></span>`;
  const composerWidgets = () => rootWindow.FirstMateChannels?.composerWidgets || null;
  const currentUserId = () => clean(rootWindow.__APP?.userId || Portal.currentUser?.id || '');
  const draftFor = (kind) => COMPOSERS[kind].draft();
  const composerBox = (kind) => contentRoot()?.querySelector(`[data-co-composer="${kind}"]`) || null;
  const fileSize = (bytes) => { const value = Number(bytes) || 0; return value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`; };
  const fileKey = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const withoutTableWidths = (markdown) => String(markdown || '').replace(/^<!--fm-table-widths:[\d.,]+-->$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  // GP-243: a link the draft names in `buttons` (its URLs; composeEmail's `button`) is drawn and sent as a button.
  const EMAIL_BUTTON_STYLE = 'display:inline-block;margin:6px 0;padding:10px 18px;border-radius:6px;background:#155eef;color:#ffffff;font-weight:600;text-decoration:none';
  function styleEmailButtons(root, buttons){
    if (!Array.isArray(buttons) || !buttons.length) return;
    root.querySelectorAll('a[href]').forEach((link) => { if (buttons.includes(link.getAttribute('href'))) link.setAttribute('style', EMAIL_BUTTON_STYLE); });
  }

  /** The email as sent: Markdown without the editor's table-width notes, and the same body as inline-styled HTML. */
  function emailBodies(markdown, buttons){
    const text = withoutTableWidths(markdown);
    const render = composerWidgets()?.renderBody;
    if (!render || !text) return { text, html:'' };
    const box = document.createElement('div');
    box.innerHTML = render({ text:markdown });
    const styles = {
      TABLE:'border-collapse:collapse;margin:8px 0', TH:'border:1px solid #d0d5dd;padding:6px 10px;background:#f8fafc;text-align:left', TD:'border:1px solid #d0d5dd;padding:6px 10px;vertical-align:top',
      BLOCKQUOTE:'margin:8px 0;padding:0 0 0 12px;border-left:3px solid #d0d5dd;color:#475467', PRE:'margin:8px 0;padding:10px 12px;border-radius:6px;background:#f2f4f7;white-space:pre-wrap',
      CODE:'font-family:Menlo,Consolas,monospace;font-size:90%', UL:'margin:6px 0;padding-left:24px', OL:'margin:6px 0;padding-left:24px'
    };
    box.querySelectorAll('*').forEach((node) => {
      [...node.attributes].forEach((attribute) => { if (!['href', 'target', 'rel', 'style'].includes(attribute.name)) node.removeAttribute(attribute.name); });
      if (styles[node.tagName]) node.setAttribute('style', [node.getAttribute('style'), styles[node.tagName]].filter(Boolean).join(';'));
    });
    styleEmailButtons(box, buttons);
    return { text, html:`<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#101828">${box.innerHTML}</div>` };
  }

  /** A text as sent: lists stay as typed ("- ", "1. "), a link becomes "label (url)", and emphasis a pasted or
   *  keyboard-shortcut format left behind is dropped, since a text message shows only plain text. */
  function smsText(markdown){
    return withoutTableWidths(markdown)
      .replace(/\[((?:\\.|[^\]\\\n])+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => { const text = label.replace(/\\([\[\]\\])/g, '$1'); const href = url.replace(/%28/g, '(').replace(/%29/g, ')'); return text === href ? href : `${text} (${href})`; })
      .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/~~([^~\n]+)~~/g, '$1').replace(/(^|[\s(])_([^_\n]+)_/g, '$1$2')
      .replace(/^```.*$/gm, '').replace(/`([^`\n]+)`/g, '$1').replace(/\\\|/g, '|').trim();
  }

  function composerHtml(kind){
    const { channel, send } = COMPOSERS[kind];
    const sms = channel === 'sms';
    const voice = clean(state.voiceSettings[channel]) !== 'off';
    const attachLabel = sms ? (globalThis.PlatformLanguage?.htmlText("comms","m_fda32e5e3fa3a8","Attach an image") ?? "Attach an image") : (globalThis.PlatformLanguage?.htmlText("comms","m_032133d04a761e","Attach files") ?? "Attach files");
    const sendTitle = kind === 'reply' && state.inboxAddress ? String(esc(state.inboxAddress)) : kind === 'sms-reply' ? (globalThis.PlatformLanguage?.htmlText("comms","m_d28416ff3f0c41","Sends to everyone shown above from your business number") ?? "Sends to everyone shown above from your business number") : '';
    return `<div class="fmco-rich-box" data-co-composer="${kind}">
      <div class="fmco-rich-editor" data-co-composer-editor></div>
      <div class="fmco-rich-files" data-co-composer-files></div>
      <div class="fmco-voice-mount" data-co-composer-voice></div>
      <div class="fmco-rich-actions">
        <button type="button" class="fmco-icon-btn" data-co-composer-attach title="${attachLabel}" aria-label="${attachLabel}"><i class="fa-solid ${sms ? 'fa-image' : 'fa-paperclip'}" aria-hidden="true"></i></button><input type="file" ${sms ? 'accept="image/jpeg,image/png,image/gif,image/webp"' : 'multiple'} hidden data-co-composer-file>
        <button type="button" class="fmco-icon-btn" data-co-composer-emoji title="${(globalThis.PlatformLanguage?.htmlText("comms","m_1832447bbc385c","Insert emoji") ?? "Insert emoji")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_1832447bbc385c","Insert emoji") ?? "Insert emoji")}" aria-expanded="false"><i class="fa-solid fa-face-smile" aria-hidden="true"></i></button>
        ${voice ? `<button type="button" class="fmco-icon-btn" data-co-composer-dictate title="${(globalThis.PlatformLanguage?.htmlText("comms","m_86ab4afbbbb82b","Dictate") ?? "Dictate")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_86ab4afbbbb82b","Dictate") ?? "Dictate")}" aria-pressed="false">${voiceIcon('dictation')}</button><button type="button" class="fmco-icon-btn" data-co-composer-audio title="${(globalThis.PlatformLanguage?.htmlText("comms","m_eb0aa857e4778b","Record an audio note") ?? "Record an audio note")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_eb0aa857e4778b","Record an audio note") ?? "Record an audio note")}" aria-pressed="false">${voiceIcon('record')}</button>` : ''}
        <button type="button" class="fmco-btn primary fmco-rich-send" ${send}${sendTitle ? ` title="${sendTitle}"` : ''}><i class="fa-solid fa-paper-plane" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_c23a056552a09f","Send") ?? "Send")}</button>
      </div>
      <div class="fmco-emoji-pop" data-co-composer-emoji-pop hidden></div>
    </div>`;
  }

  function mountComposer(root, kind){
    const box = root.querySelector(`[data-co-composer="${kind}"]`);
    if (!box) return null;
    const { channel } = COMPOSERS[kind];
    const draft = draftFor(kind);
    const widgets = composerWidgets();
    const placeholder = channel === 'sms' ? (globalThis.PlatformLanguage?.text("comms","m_00e2352d42e80c","Write a text message…") ?? "Write a text message…") : kind === 'reply' ? (globalThis.PlatformLanguage?.text("comms","m_cecfa49a90d03c","Write a reply…") ?? "Write a reply…") : (globalThis.PlatformLanguage?.text("comms","m_a2585fc6c21d1a","Write your email…") ?? "Write your email…");
    const editor = widgets?.createEditor ? widgets.createEditor(placeholder) : Object.assign(document.createElement('textarea'), { className:'fmco-rich-plain' });
    editor.setAttribute('aria-label', placeholder);
    editor.placeholder = placeholder;
    editor.dataset.coComposerInput = kind;
    const mount = box.querySelector('[data-co-composer-editor]');
    if (widgets?.formatBar) mount.append(widgets.formatBar(editor, channel === 'sms' ? SMS_FORMATS : undefined));
    mount.append(editor);
    if (draft.body) editor.value = draft.body;
    styleEmailButtons(editor, draft.buttons);
    editor.addEventListener('input', () => { draft.body = editor.value; });
    // A text is plain: the browser's bold, italic and underline shortcuts would show formatting it never sends.
    if (channel === 'sms') editor.addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && !event.altKey && ['b', 'i', 'u'].includes(event.key.toLowerCase())) event.preventDefault(); });
    const picker = box.querySelector('[data-co-composer-file]');
    box.querySelector('[data-co-composer-attach]')?.addEventListener('click', () => picker?.click());
    picker?.addEventListener('change', () => { const files = [...(picker.files || [])]; picker.value = ''; files.forEach((file) => attachComposerFile(kind, file)); });
    bindComposerEmoji(box, editor);
    box.querySelector('[data-co-composer-dictate]')?.addEventListener('click', () => recordComposerNote(kind, 'dictation'));
    box.querySelector('[data-co-composer-audio]')?.addEventListener('click', () => recordComposerNote(kind, 'record'));
    paintComposerFiles(kind);
    return editor;
  }

  function bindComposerEmoji(box, editor){
    const button = box.querySelector('[data-co-composer-emoji]'), pop = box.querySelector('[data-co-composer-emoji-pop]');
    const mountPicker = rootWindow.FirstMateChannels?.mountEmojiPicker;
    if (!button || !pop || !mountPicker) { button?.remove(); return; }
    let picker = null;
    const close = () => { picker?.destroy?.(); picker = null; pop.hidden = true; pop.replaceChildren(); button.setAttribute('aria-expanded', 'false'); };
    button.addEventListener('mousedown', () => editor.saveSelection?.());
    button.addEventListener('click', () => {
      if (!pop.hidden) { close(); return; }
      // Open on the side of the box with more room in the thread panel (a new text's box sits near its top).
      const panel = (box.closest('.fmco-thread-view') || box).getBoundingClientRect(), rect = box.getBoundingClientRect();
      pop.classList.toggle('below', panel.bottom - rect.bottom > rect.top - panel.top);
      pop.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      picker = mountPicker(pop, (emoji) => {
        if (editor.insertText) editor.insertText(emoji); else editor.setRangeText(emoji, editor.selectionStart, editor.selectionEnd, 'end');
        editor.dispatchEvent(new Event('input', { bubbles:true }));
        close();
        editor.focus();
      });
      picker?.focus?.();
    });
    box.ownerDocument.addEventListener('pointerdown', (event) => { if (!pop.hidden && !pop.contains(event.target) && !button.contains(event.target)) close(); }, true);
  }

  function syncComposerSend(kind){
    const box = composerBox(kind);
    if (!box) return;
    const draft = draftFor(kind);
    const sms = COMPOSERS[kind].channel === 'sms';
    const media = draft.files.some((file) => file.status !== 'failed');
    const send = box.querySelector('.fmco-rich-send');
    if (send) send.disabled = state.sending || !!draft.recording || draft.files.some((file) => file.status !== 'ready') || composerWaiting(kind);
    const attach = box.querySelector('[data-co-composer-attach]');
    if (attach) attach.disabled = state.sending || (sms && media);
    for (const [mode, selector] of [['dictation', '[data-co-composer-dictate]'], ['record', '[data-co-composer-audio]']]) {
      const button = box.querySelector(selector);
      if (!button) continue;
      const active = draft.recording === mode;
      button.classList.toggle('voice-active', active);
      button.setAttribute('aria-pressed', String(active));
      button.disabled = state.sending || (!!draft.recording && !active) || (mode === 'record' && !draft.recording && (sms ? media : draft.files.some((file) => file.audio)));
    }
  }

  /** A reply waits while its thread is still opening, or is a new conversation whose first message is still sending. */
  function composerWaiting(kind){
    if (kind === 'reply') return !!(state.emailThread?.loading || state.emailThread?.provisional);
    if (kind === 'sms-reply') return isPending(state.activeSmsId);
    return false;
  }

  function paintComposerFiles(kind){
    const box = composerBox(kind);
    if (!box) return;
    const draft = draftFor(kind);
    const list = box.querySelector('[data-co-composer-files]');
    list.innerHTML = draft.files.filter((file) => !file.audio).map((file) => `<span class="fmco-rich-file${file.status === 'failed' ? ' failed' : ''}" title="${esc(file.error || file.name)}">${file.preview && file.status !== 'failed' ? `<img src="${esc(file.preview)}" alt="">` : `<i class="fa-solid ${file.status === 'uploading' ? 'fa-circle-notch fa-spin' : file.status === 'failed' ? 'fa-triangle-exclamation' : 'fa-paperclip'}" aria-hidden="true"></i>`}<span>${esc(file.name)}</span><small>${file.status === 'uploading' ? (globalThis.PlatformLanguage?.htmlText("comms","m_50479360308f51","Uploading…") ?? "Uploading…") : file.status === 'failed' ? esc(file.error) : fileSize(file.size)}</small><button type="button" data-co-composer-file-remove="${esc(file.key)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_3ea0f07c7208c2","Remove attachment") ?? "Remove attachment")}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`).join('');
    list.querySelectorAll('[data-co-composer-file-remove]').forEach((button) => button.addEventListener('click', () => removeComposerFile(kind, button.dataset.coComposerFileRemove)));
    const audio = draft.files.find((file) => file.audio);
    const voiceMount = box.querySelector('[data-co-composer-voice]');
    if (audio && voiceMount && !voiceMount.firstChild && !draft.recording) {
      rootWindow.FirstMateAudioNotes?.mountPrepared?.(voiceMount, { url:audio.url, duration:audio.duration, peaks:audio.peaks, onRemove:() => removeComposerFile(kind, audio.key) });
    }
    syncComposerSend(kind);
  }

  function removeComposerFile(kind, fileId){
    const draft = draftFor(kind);
    const removed = draft.files.find((file) => file.key === fileId);
    draft.files = draft.files.filter((file) => file.key !== fileId);
    if (removed?.audio) composerBox(kind)?.querySelector('[data-co-composer-voice]')?.replaceChildren();
    if (removed?.preview) URL.revokeObjectURL(removed.preview);
    paintComposerFiles(kind);
  }

  async function uploadComposerFile(file, slot){
    const media = rootWindow.PlatformAPI?.media;
    if (!media?.upload) throw new Error((globalThis.PlatformLanguage?.text("comms","m_7a8f2e380417f3","Could not upload this file.") ?? "Could not upload this file."));
    const result = await media.upload(orgId(), file, { ownerType:'user', ownerId:currentUserId(), slot, scope:'communications' });
    const stored = object(result?.media || result);
    if (!clean(stored.id)) throw new Error((globalThis.PlatformLanguage?.text("comms","m_7a8f2e380417f3","Could not upload this file.") ?? "Could not upload this file."));
    return stored;
  }

  // The phone tray's preparation (comms/phone-tray.js): JPG, PNG, GIF or WebP, made a JPEG under the MMS limit.
  async function prepareTextImage(file){
    const prepare = Portal.PhoneTexting?.prepareImage;
    if (prepare) return prepare(file);
    if (!['image/jpeg', 'image/png', 'image/gif'].includes(file.type) || file.size > 900 * 1024) throw new Error('Attach a JPG, PNG, or GIF image under 900 KB.');
    return file;
  }

  async function attachComposerFile(kind, file){
    const draft = draftFor(kind);
    const sms = COMPOSERS[kind].channel === 'sms';
    const kept = draft.files.filter((item) => item.status !== 'failed');
    const item = { key:fileKey(), name:clean(file.name) || 'Attachment', size:Number(file.size) || 0, status:'uploading', media_id:'', error:'' };
    if (sms && kept.length) Object.assign(item, { status:'failed', error:(globalThis.PlatformLanguage?.text("comms","m_454c8c95547f52","A text can carry one image or one audio note.") ?? "A text can carry one image or one audio note.") });
    else if (kept.length >= EMAIL_ATTACHMENT_COUNT) Object.assign(item, { status:'failed', error:(globalThis.PlatformLanguage?.text("comms","m_17232c58b8f7af","Attach up to 10 files to one email.") ?? "Attach up to 10 files to one email.") });
    else if (!sms && kept.reduce((sum, entry) => sum + entry.size, 0) + item.size > EMAIL_ATTACHMENT_BYTES) Object.assign(item, { status:'failed', error:(globalThis.PlatformLanguage?.text("comms","m_cd26f253a37e4b","Attachments can add up to 10 MB per email.") ?? "Attachments can add up to 10 MB per email.") });
    draft.files.push(item);
    paintComposerFiles(kind);
    if (item.status === 'failed') return;
    try {
      let upload = file;
      if (sms) {
        upload = await prepareTextImage(file);
        Object.assign(item, { image:true, name:clean(upload.name) || item.name, size:Number(upload.size) || item.size, preview:URL.createObjectURL(upload) });
      }
      item.media_id = clean((await uploadComposerFile(upload, sms ? 'sms_image' : 'email_attachment')).id);
      item.status = 'ready';
    } catch (error) { Object.assign(item, { status:'failed', error:error?.message || (globalThis.PlatformLanguage?.text("comms","m_7a8f2e380417f3","Could not upload this file.") ?? "Could not upload this file.") }); }
    paintComposerFiles(kind);
  }

  // Dictation types into the editor. An email's audio note is recorded as a WAV (every mail client plays it) and
  // attached; a text's is the audio note texts have always sent (a short 8 kHz WAV, sent as MMS media).
  async function recordComposerNote(kind, mode){
    const library = rootWindow.FirstMateAudioNotes;
    const draft = draftFor(kind);
    const sms = COMPOSERS[kind].channel === 'sms';
    if (draft.recording) { if (draft.recording === mode) draft.recorder?.stop?.(); return; }
    const mount = composerBox(kind)?.querySelector('[data-co-composer-voice]');
    if (!library?.prepareInline || !mount) return;
    const key = fileKey();
    const name = `${(globalThis.PlatformLanguage?.text("comms","m_52eac0531af849","Audio note") ?? "Audio note")} ${new Date().toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }).replace(/[/:]/g, '-')}.wav`;
    let size = 0, url = '';
    draft.recording = mode;
    syncComposerSend(kind);
    try {
      const prepared = await library.prepareInline(orgId(), '', {
        mount, mode, maxSeconds:sms ? 30 : 120,
        onRecordingState:(control) => { draft.recorder = control; },
        ...(mode === 'record' && sms ? { format:'wav', sampleRate:8000 } : {}),
        ...(mode === 'record' && !sms ? {
          format:'wav', sampleRate:16000,
          upload:async (recorded) => {
            const file = new File([recorded], name, { type:'audio/wav' });
            size = file.size;
            if (draft.files.filter((item) => item.status !== 'failed').reduce((sum, item) => sum + item.size, 0) + size > EMAIL_ATTACHMENT_BYTES) throw new Error((globalThis.PlatformLanguage?.text("comms","m_cd26f253a37e4b","Attachments can add up to 10 MB per email.") ?? "Attachments can add up to 10 MB per email."));
            const stored = await uploadComposerFile(file, 'email_attachment');
            url = URL.createObjectURL(file);
            return { media_id:clean(stored.id), file_name:name, content_type:'audio/wav', url };
          }
        } : {}),
        onRemove:() => removeComposerFile(kind, key)
      });
      if (mode === 'dictation') {
        const editor = composerBox(kind)?.querySelector('[data-co-composer-input]');
        draft.body = [clean(editor ? editor.value : draft.body), clean(prepared.text)].filter(Boolean).join(' ');
        if (editor) { editor.value = draft.body; editor.focus(); }
      } else if (prepared.attachment?.media_id) {
        draft.files.push({ key, audio:true, status:'ready', name, size, media_id:prepared.attachment.media_id, url:url || clean(prepared.attachment.public_url || prepared.attachment.url), duration:prepared.metadata?.duration_seconds, peaks:prepared.metadata?.peaks, note:sms ? { ...prepared.metadata, ...prepared.attachment } : null });
      }
    } catch (error) {
      if (!/cancelled/i.test(clean(error?.message))) { state.error = error?.message || 'Voice recording failed.'; draft.recording = ''; draft.recorder = null; render(); return; }
    }
    draft.recording = '';
    draft.recorder = null;
    syncComposerSend(kind);
  }

  // GP-12: Send answers at once. The message is drawn into its thread as "Sending…" (a new text or email opens its
  // conversation straight away), the composer empties for the next one, and deliver() reconciles it with the server.
  async function sendComposer(kind, conversation){
    const draft = draftFor(kind);
    const box = composerBox(kind);
    if (!box || state.sending || draft.recording || draft.files.some((file) => file.status !== 'ready') || composerWaiting(kind)) return;
    const editor = box.querySelector('[data-co-composer-input]');
    if (editor) draft.body = editor.value;
    const sms = COMPOSERS[kind].channel === 'sms';
    const key = tempKey();
    let request, item;
    if (sms) {
      const text = smsText(draft.body);
      const image = draft.files.find((file) => file.image);
      const audio = draft.files.find((file) => file.audio);
      const to = kind === 'sms-compose' ? splitRecipients(state.smsDraft.to) : [];
      if (kind === 'sms-compose' && !to.length) { contentRoot()?.querySelector('[data-co-sms-to]')?.focus(); return; }
      if (!text && !image && !audio) { editor?.focus(); return; }
      if (text.length > SMS_TEXT_LIMIT) { state.error = (globalThis.PlatformLanguage?.text("comms","m_0af52926f42dbe","Texts can be up to 1600 characters.") ?? "Texts can be up to 1600 characters."); render(); return; }
      const media = { ...(image ? { image:{ media_id:image.media_id } } : {}), ...(audio ? { audio_note:audio.note || { media_id:audio.media_id } } : {}) };
      const body = kind === 'sms-compose' ? { to, text, ...media } : { conversation_id:clean(conversation?.id), text, ...media };
      request = () => api2().sms.send(orgId(), projectId(), body);
      item = { channel:'sms', text, preview:image?.preview || '', audio:!!audio, who:outboundName(conversation?.messages),
        participants:kind === 'sms-compose' ? to.map((address) => ({ address, name:contactNameForPhone(address) })) : conversation?.participants || [] };
    } else {
      const { text, html } = emailBodies(draft.body, draft.buttons);
      const attachments = draft.files.map((file) => ({ media_id:file.media_id }));
      const body = text || (attachments.length ? draft.files.map((file) => file.name).join('\n') : '');
      let payload, recipients;
      if (kind === 'reply') {
        if (!body || !conversation) { editor?.focus(); return; }
        payload = { subject:`Re: ${clean(conversation.subject) || 'your message'}`.replace(/^Re: Re:/i, 'Re:'), conversation_id:clean(conversation.id) };
        recipients = emailPeopleList(conversation.participants).map((person) => ({ ...person, type:'to' }));
      } else {
        const to = splitRecipients(state.emailDraft.to);
        const subject = clean(state.emailDraft.subject);
        const missing = !to.length ? '[data-co-email-to]' : !subject ? '[data-co-email-subject]' : '';
        if (missing || !body) { (missing ? contentRoot()?.querySelector(missing) : editor)?.focus(); return; }
        payload = { to, cc:splitRecipients(state.emailDraft.cc), bcc:splitRecipients(state.emailDraft.bcc), subject };
        recipients = [...payload.to.map((address) => ({ address, type:'to' })), ...payload.cc.map((address) => ({ address, type:'cc' })), ...payload.bcc.map((address) => ({ address, type:'bcc' }))];
      }
      const sendBody = { ...payload, text:body, format:'markdown', ...(html ? { html } : {}), ...(attachments.length ? { attachments } : {}) };
      request = () => api2().email.send(orgId(), projectId(), sendBody);
      item = { channel:'email', text:body, subject:payload.subject, recipients, who:outboundName(conversation?.messages) };
    }
    Object.assign(item, { key, kind, project:projectId(), status:'sending', error:'', request, files:draft.files, created_at:new Date().toISOString(),
      thread:kind === 'reply' || kind === 'sms-reply' ? clean(conversation?.id) : key,
      draft:kind === 'sms-compose' ? { ...state.smsDraft } : kind === 'compose' ? { ...state.emailDraft } : { body:draft.body, files:draft.files } });
    state.pending.push(item);
    state.error = '';
    const button = box.querySelector('.fmco-rich-send');
    if (button && !reducedMotion()) { button.classList.add('is-sending'); setTimeout(() => button.classList.remove('is-sending'), 600); }
    if (kind === 'sms-compose') {
      state.smsDraft = { to:'', body:'', files:[] };
      state.smsComposeOpen = false;
      state.activeSmsId = key;
      state.smsReply = { threadId:key, body:'', files:[] };
      render();
    } else if (kind === 'compose') {
      state.emailDraft = { to:'', cc:'', bcc:'', subject:'', body:'', files:[] };
      state.emailComposeOpen = false;
      state.emailOpenSeq += 1;
      state.emailThread = { id:key, provisional:true, subject:item.subject, participants:item.recipients, messages:[] };
      state.emailReply = { threadId:key, body:'', files:[] };
      render();
    } else {
      // A reply: the composer empties in place (it keeps focus) and the message joins the thread.
      Object.assign(draft, { body:'', files:[] });
      if (editor) editor.value = '';
      box.querySelector('[data-co-composer-voice]')?.replaceChildren();
      paintComposerFiles(kind);
      contentRoot()?.querySelector(':scope > .fmco-error')?.remove();
      paintThread({ toEnd:true, smooth:true });
    }
    await deliver(item);
  }
  function smsImageHtml(message){
    const id = clean(object(object(message?.metadata).sms_image).media_id);
    const url = id && rootWindow.PlatformAPI?.media?.fileUrl ? rootWindow.PlatformAPI.media.fileUrl(orgId(), id, 'original') : '';
    return url ? `<a class="fmco-msg-image" href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt=""></a>` : '';
  }

  function emailAttachmentsHtml(message){
    const metadata = object(message?.metadata);
    const stored = Array.isArray(metadata.email_attachments) ? metadata.email_attachments : Array.isArray(object(metadata.email).attachments) ? object(metadata.email).attachments : [];
    const files = stored.map(object).filter((file) => clean(file.file_name || file.name));
    if (!files.length) return '';
    const fileUrl = (id) => id && rootWindow.PlatformAPI?.media?.fileUrl ? rootWindow.PlatformAPI.media.fileUrl(orgId(), id, 'original') : '';
    return `<div class="fmco-msg-files">${files.map((file) => {
      const url = fileUrl(clean(file.media_id));
      const label = `<i class="fa-solid fa-paperclip" aria-hidden="true"></i><span>${esc(clean(file.file_name || file.name))}</span>`;
      return url ? `<a class="fmco-msg-file" href="${esc(url)}" target="_blank" rel="noopener">${label}</a>` : `<span class="fmco-msg-file">${label}</span>`;
    }).join('')}</div>`;
  }

  /** A body written in the rich editor shows formatted; anything else (inbound mail, older sends) stays plain text. */
  function emailMessageBody(message){
    const render = composerWidgets()?.renderBody;
    if (clean(object(message?.metadata).email_format) === 'markdown' && render) return `<div class="fmco-msg-rich">${render({ text:String(message.text || '') })}</div>`;
    return esc(clean(message.text));
  }

  const AVATAR_COLORS = ['#1a73e8', '#188038', '#e37400', '#9334e6', '#d01884', '#12a4af', '#5f6368', '#b06000'];
  function avatarColor(seed){
    let hash = 0;
    for (const char of clean(seed).toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
  }

  /** An email's text on one line, without Markdown marks (the server's emailSnippet, for a folded card). */
  function emailLine(text){
    return clean(text).replace(/(^|\n)\s*([-*+]|\d+\.|#{1,6}|>)\s+/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_~`|]+/g, '').replace(/\s+/g, ' ').trim();
  }

  /** Recipients of one email as "to a, b · cc c". */
  function emailToLine(message){
    const recipients = (Array.isArray(message.recipients) ? message.recipients : []).map(object).filter((recipient) => clean(recipient.address));
    const names = (type) => recipients.filter((recipient) => (clean(recipient.type) || 'to') === type).map((recipient) => clean(recipient.name) || contactNameFor(recipient.address) || clean(recipient.address)).join(', ');
    const to = names('to'), cc = names('cc');
    return [to && ((v1) => globalThis.PlatformLanguage?.text("comms","m_c648ede769fadb",`to ${v1}`,{v1}) ?? `to ${v1}`)(to), cc && ((v1) => globalThis.PlatformLanguage?.text("comms","m_1b06b5c29a2df5",`cc ${v1}`,{v1}) ?? `cc ${v1}`)(cc)].filter(Boolean).join(' · ');
  }

  /** Plain-text mail keeps the reply history it quotes behind a ••• toggle, as Gmail does. */
  function emailPlainBody(text){
    const lines = clean(text).split(/\r?\n/);
    const at = lines.findIndex((line, index) => index > 0 && (/^\s*>/.test(line) || /^On .{4,200}wrote:\s*$/.test(line.trim())));
    if (at <= 0) return esc(clean(text));
    return `${esc(lines.slice(0, at).join('\n').trimEnd())}<details class="fmco-mail-quoted"><summary aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_270ef93292386e","Show trimmed content") ?? "Show trimmed content")}">•••</summary><div>${esc(lines.slice(at).join('\n'))}</div></details>`;
  }

  function emailCardHtml(message, options = {}){
    const sender = object(message.sender);
    const address = clean(sender.address || sender.email);
    const who = message.direction === 'inbound' && !clean(sender.name) ? contactNameFor(address) || messageWho(message) : messageWho(message);
    const outbound = message.direction !== 'inbound';
    const threadSubject = clean(options.threadSubject ?? state.emailThread?.subject).replace(/^(re|fwd?):\s*/i, '');
    const subject = clean(message.subject).replace(/^(re|fwd?):\s*/i, '');
    const body = clean(object(message.metadata).email_format) === 'markdown' ? emailMessageBody(message) : emailPlainBody(message.text);
    return `<article class="fmco-mail-card${options.open ? '' : ' collapsed'}${outbound ? ' outbound' : ''}${options.extraClass || ''}" data-co-mail-msg="${esc(clean(message.id))}">
      <div class="fmco-mail-card-head"${options.toggle ? ` data-co-mail-toggle role="button" tabindex="0" aria-expanded="${options.open ? 'true' : 'false'}"` : ''}>
        <span class="fmco-mail-avatar" style="--fmco-avatar:${outbound ? 'var(--primary,#d93025)' : avatarColor(address || who)}" aria-hidden="true">${esc((who.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase())}</span>
        <span class="fmco-mail-from">
          <span class="fmco-mail-from-line"><strong>${esc(who)}</strong>${address && address !== who ? `<small>${esc(`<${address}>`)}</small>` : ''}${badges(message)}</span>
          <span class="fmco-mail-to">${esc(emailToLine(message))}</span>
          <span class="fmco-mail-card-snippet">${esc(emailLine(message.text).slice(0, 160))}</span>
        </span>
        ${options.stateHtml || `<time datetime="${esc(clean(message.created_at))}">${esc(timeLabel(message.created_at))}</time>`}
      </div>
      <div class="fmco-mail-body">${subject && threadSubject && subject.toLowerCase() !== threadSubject.toLowerCase() ? `<div class="fmco-mail-msg-subject">${esc(clean(message.subject))}</div>` : ''}${body}${audioHtml(message)}${emailAttachmentsHtml(message)}</div>
    </article>`;
  }

  /** The thread as stacked email cards: the newest open, earlier ones folded to a line until clicked. */
  function emailMsgsHtml(thread){
    if (thread?.loading) return `<span class="fmco-sr-only" role="status">${esc(words.opening())}</span>${'<div class="fmco-skeleton" aria-hidden="true"><i></i><b></b><b></b><b></b></div>'.repeat(2)}`;
    const messages = Array.isArray(thread?.messages) ? thread.messages : [];
    const pending = pendingIn('email', thread?.id);
    const fresh = markNew(thread?.id, [...messages.map((message) => clean(message.id)), ...pending.map((item) => item.key)]);
    return messages.map((message, index) => emailCardHtml(message, {
      toggle:true,
      open:(index === messages.length - 1 && !pending.length) || state.emailOpenMessages.has(clean(message.id)),
      extraClass:fresh.has(clean(message.id)) ? ' fmco-new' : ''
    })).join('') + pending.map((item) => pendingEmailCardHtml(item, fresh.has(item.key))).join('');
  }

  function emailHeadHtml(thread){
    return `<div class="fmco-thread-head fmco-mail-head">
              <div style="min-width:0"><div class="fmco-thread-title">${String(esc(clean(thread.subject) || '(no subject)'))}${itemTypes('email', state.emailThreads.find((item) => clean(item.id) === clean(thread.id)) || thread).includes('supplier') ? supplierTagHtml() : ''}</div><div class="fmco-recipient-summary" title="${String(esc(emailPeopleList(thread.participants).map((person) => person.name ? person.name + ' <' + person.address + '>' : person.address).join(', ')))}">${((v2) => globalThis.PlatformLanguage?.htmlText("comms","m_4a4203a7cc18a9",`With ${v2}`,{v2}) ?? `With ${v2}`)(esc(emailPeople(thread.participants)))}</div></div>
              <button type="button" class="fmco-btn" data-co-thread-close><i class="fa-solid fa-xmark"></i></button>
            </div>`;
  }

  function bindThreadClose(root){
    root?.querySelector('[data-co-thread-close]')?.addEventListener('click', () => { state.emailOpenSeq += 1; state.emailThread = null; state.emailComposeOpen = false; render(); });
  }

  /** A new email that is still sending opens as its own conversation. */
  function openPendingEmail(key){
    const item = state.pending.find((entry) => entry.key === key);
    if (!item) return;
    state.emailOpenSeq += 1;
    state.emailThread = { id:item.key, provisional:true, subject:item.subject, participants:item.recipients, messages:[] };
    state.emailComposeOpen = false;
    render();
  }

  function bindEmailCards(scroll){
    if (!scroll || scroll.dataset.coMailBound) return;
    scroll.dataset.coMailBound = '1';
    const toggle = (head) => {
      const card = head.closest('[data-co-mail-msg]');
      const id = clean(card?.dataset.coMailMsg);
      if (!card || card === scroll.lastElementChild) return;
      const open = card.classList.toggle('collapsed') === false;
      head.setAttribute('aria-expanded', String(open));
      if (open) state.emailOpenMessages.add(id); else state.emailOpenMessages.delete(id);
    };
    scroll.addEventListener('click', (event) => {
      const head = event.target.closest?.('[data-co-mail-toggle]');
      if (head && !event.target.closest('a,button,details,audio')) toggle(head);
    });
    scroll.addEventListener('keydown', (event) => {
      const head = event.target.closest?.('[data-co-mail-toggle]');
      if (head && event.target === head && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(head); }
    });
  }

  /** Show the newest email from its top, as a mail client opens a thread. */
  function scrollToNewestEmail(root){
    const scroll = root.querySelector('[data-co-scroll]');
    const last = scroll?.lastElementChild;
    if (scroll && last) scroll.scrollTop = Math.max(0, last.offsetTop - 12);
  }

  function renderEmail(root){
    if (state.loading && !state.emailThreads.length && !state.emailThread) { root.innerHTML = loadingHtml(); return; }
    const thread = state.emailThread;
    root.innerHTML = `
      ${errorHtml()}
      <div class="fmco-split fmco-mail${thread || state.emailComposeOpen ? ' thread-mode' : ''}" style="height:100%">
        <div class="fmco-list-col" data-co-list>${emailListHtml()}</div>
        <div class="fmco-mail-peek" data-co-mail-peek hidden aria-hidden="true"></div>
        <div class="fmco-thread-view">
          ${thread ? `
            ${String(emailHeadHtml(thread))}
            <div class="fmco-msgs fmco-mail-msgs" data-co-scroll>${String(emailMsgsHtml(thread))}</div>
            <div class="fmco-composer">${String(composerHtml('reply'))}</div>
          ` : state.emailComposeOpen ? `
            <div class="fmco-thread-head"><div style="min-width:0"><div class="fmco-thread-title">${(globalThis.PlatformLanguage?.htmlText("comms","m_71e31660564d5a","New email") ?? "New email")}</div>${String(state.inboxAddress ? `<div class="fmco-thread-sub" title="${esc(state.inboxAddress)}">${((v1) => globalThis.PlatformLanguage?.htmlText("comms","m_75109744834b1c",`Sending as ${v1}`,{v1}) ?? `Sending as ${v1}`)(esc(state.inboxAddress))}</div>` : '')}</div><button type="button" class="fmco-btn" data-co-thread-close><i class="fa-solid fa-xmark"></i></button></div>
            <div class="fmco-composer fmco-email-compose" style="border-top:0">
              ${String(emailRecipientFieldsHtml())}
              <input type="text" class="fmco-input" placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_bfb9f300f17496","Subject") ?? "Subject")}" value="${String(esc(state.emailDraft.subject))}" data-co-email-subject>
              ${String(composerHtml('compose'))}
            </div>
          ` : `
            <div class="fmco-empty" style="align-self:center;margin:auto"><i class="fa-solid fa-envelope"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_ee23091a29828f","Select a thread or start a new email.") ?? "Select a thread or start a new email.")}</p></div>
          `}
        </div>
      </div>
    `;
    bindEmailList(root.querySelector('[data-co-list]') || root);
    bindThreadClose(root);
    threadEnter(root, 'email', thread ? clean(thread.id) : state.emailComposeOpen ? 'compose' : '');
    [['to','[data-co-email-to]'], ['cc','[data-co-email-cc]'], ['bcc','[data-co-email-bcc]']].forEach(([key, selector]) => {
      root.querySelector(selector)?.addEventListener('input', (event) => { state.emailDraft[key] = event.target.value; });
    });
    root.querySelectorAll('[data-co-add-email]').forEach((button) => {
      button.addEventListener('click', () => {
        const target = clean(button.dataset.coTarget) || 'to';
        state.emailDraft[target] = addRecipient(state.emailDraft[target], clean(button.dataset.coAddEmail));
        render();
      });
    });
    root.querySelector('[data-co-email-subject]')?.addEventListener('input', (event) => { state.emailDraft.subject = event.target.value; });
    bindHintTips(root);
    if (thread && state.emailReply.threadId !== clean(thread.id)) state.emailReply = { threadId:clean(thread.id), body:'', files:[] };
    const composer = thread ? 'reply' : state.emailComposeOpen ? 'compose' : '';
    if (composer) {
      mountComposer(root, composer);
      root.querySelector('.fmco-rich-send')?.addEventListener('click', () => sendComposer(composer, thread));
    }
    bindEmailCards(root.querySelector('.fmco-mail-msgs'));
    scrollToNewestEmail(root);
  }

  // SMS -----------------------------------------------------------------------

  function smsConversations(){
    return Array.isArray(object(state.sms).conversations) ? object(state.sms).conversations : [];
  }

  function activeSmsConversation(){
    if (isPending(state.activeSmsId)) {
      // A new text that is still sending: its conversation shows at once, with the message in it.
      const item = state.pending.find((entry) => entry.key === state.activeSmsId);
      return item ? { id:item.key, provisional:true, participants:item.participants, messages:[] } : null;
    }
    return smsConversations().find((conversation) => clean(conversation.id) === state.activeSmsId) || null;
  }

  /** The conversation to ask the server for (a new text still sending has none yet). */
  function smsRequestId(){ return isPending(state.activeSmsId) ? '' : state.activeSmsId; }

  /** A project contact's name for a phone number, compared by its digits. */
  function contactNameForPhone(address){
    const digits = clean(address).replace(/\D/g, '').slice(-10);
    return digits ? clean(overviewContacts().find((contact) => clean(contact.phone).replace(/\D/g, '').slice(-10) === digits)?.name) : '';
  }

  // FM-588: Texts offer New text only once texting works (voice/status `channels`, comms/setup.ts phoneChannels).
  // Until then the tab says where setup stands. Without an answer it behaves as before.
  async function loadPhoneStatus(){
    try {
      const phone = Portal.CustomerPhone;
      const status = typeof phone?.refreshStatus === 'function' ? await phone.refreshStatus() : await api2().customer(orgId(), 'voice/status');
      state.phone = object(status);
    } catch (_) { state.phone = state.phone || {}; }
  }

  function phoneChannel(channel){ return clean(object(state.phone?.channels)[channel]) || 'ready'; }

  // FM-594: the same panel as the project's Calls (CommunicationsUI.setupPanel in comms/communications-ui.js).
  function phoneSetupHtml(channel){
    const status = phoneChannel(channel);
    const setUp = status !== 'pending' && typeof rootWindow.FirstMateGuides?.play === 'function';
    const copy = status === 'pending'
      ? { icon:'hourglass-half', title:`${(globalThis.PlatformLanguage?.htmlText("comms","m_2285049db07c36","Texts are pending approval") ?? "Texts are pending approval")}`, body:`${(globalThis.PlatformLanguage?.htmlText("comms","m_8517b659bbefd9","Carriers are reviewing your texting registration. This can take a few days, so check back later.") ?? "Carriers are reviewing your texting registration. This can take a few days, so check back later.")}` }
      : status === 'attention'
        ? { icon:'triangle-exclamation', title:`${(globalThis.PlatformLanguage?.htmlText("comms","m_856e6f0aa78a99","Texting registration needs changes") ?? "Texting registration needs changes")}`, body:`${(globalThis.PlatformLanguage?.htmlText("comms","m_6a5f5a12429e2d","Carriers did not approve your texting registration. Continue setup to fix it and send it again.") ?? "Carriers did not approve your texting registration. Continue setup to fix it and send it again.")}` }
        : { icon:'comment-sms', title:`${(globalThis.PlatformLanguage?.htmlText("comms","m_976928725a48f4","Texts are not set up yet") ?? "Texts are not set up yet")}`, body:`${(globalThis.PlatformLanguage?.htmlText("comms","m_53db3de27dfd79","Finish setting up texts and calls to text customers from their project.") ?? "Finish setting up texts and calls to text customers from their project.")}` };
    return Portal.CommunicationsUI.setupPanel({ status, ...copy, attrs:`data-co-phone-setup="${esc(status)}"`,
      button: setUp ? { label:`${(globalThis.PlatformLanguage?.htmlText("comms","m_00f67583b123a0","Continue setup") ?? "Continue setup")}`, attrs:'data-co-setup="phone"', note:'data-co-setup-note' } : null });
  }

  function smsListHtml(){
    const active = activeSmsConversation();
    const ready = phoneChannel('texts') === 'ready';
    const starting = state.pending.filter((item) => item.channel === 'sms' && isPending(item.thread));
    const fresh = markNew('list:sms', [...starting.map((item) => item.key), ...smsConversations().map((conversation) => clean(conversation.id))]);
    const conversations = typedItems('sms', smsConversations());
    const filter = smsConversations().length ? typeFilterHtml('sms', smsConversations()) : '';
    const compose = ready ? `<button type="button" class="fmco-btn primary" data-co-sms-compose style="justify-content:center"><i class="fa-solid fa-pen"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_3c10edbba72365","New text") ?? "New text")}</button>` : phoneSetupHtml('texts');
    return `
      ${String(!filter ? compose : ready ? `<div class="fmco-mail-tools">${compose}${filter}</div>` : `${compose}<div class="fmco-mail-tools">${filter}</div>`)}
      ${String(starting.map((item) => pendingRowHtml(item, state.activeSmsId === item.key, fresh.has(item.key), false)).join(''))}
      ${String(conversations.length || starting.length ? conversations.map((conversation) => `
        <button type="button" class="fmco-thread-row${active && clean(active.id) === clean(conversation.id) ? ' active' : ''}${fresh.has(clean(conversation.id)) ? ' fmco-new' : ''}" data-co-sms-thread="${esc(clean(conversation.id))}">
          <span class="fmco-thread-subject"><span>${esc(recipientNames(conversation.participants))}</span></span>
          <span class="fmco-thread-meta"><span>${((v4,v5) => globalThis.PlatformLanguage?.htmlText("comms","m_2de5206655064d",`${v4} message${v5}`,{v4,v5}) ?? `${v4} message${v5}`)(Number(conversation.message_count || 0),Number(conversation.message_count || 0) === 1 ? '' : 's')}</span><span>${esc(timeLabel(conversation.last_message_at))}</span></span>
        </button>
      `).join('') : ready ? `<div class="fmco-empty"><i class="fa-solid fa-comment-sms"></i><p>${smsConversations().length ? (globalThis.PlatformLanguage?.htmlText("comms","contacts_type_no_texts","No texts with the contacts shown.") ?? "No texts with the contacts shown.") : (globalThis.PlatformLanguage?.htmlText("comms","m_25af8c4f012bc1","No text threads yet.") ?? "No text threads yet.")}</p></div>` : '')}
    `;
  }

  function bindSmsList(scope){
    scope.querySelector('[data-co-sms-compose]')?.addEventListener('click', () => { beginSmsDraft(); render(); });
    scope.querySelector('[data-contact-type-filter]')?.addEventListener('click', (event) => {
      const list = event.currentTarget.closest('[data-co-list]');
      openTypeFilter(event.currentTarget, 'sms', smsConversations, () => { if (list?.isConnected) { list.innerHTML = smsListHtml(); bindSmsList(list); } });
    });
    if (ContactTypes() && scope.querySelector('[data-contact-type-filter]')) ContactTypes().refresh(scope, typeOptions('sms', smsConversations()));
    scope.querySelectorAll('[data-co-setup]').forEach((button) => {
      button.addEventListener('click', () => { void setUpChannel(button.dataset.coSetup, button); });
    });
    scope.querySelectorAll('[data-co-sms-thread]').forEach((button) => {
      button.addEventListener('click', () => {
        if (state.activeSmsId === clean(button.dataset.coSmsThread) && !state.smsComposeOpen) return;
        state.activeSmsId = clean(button.dataset.coSmsThread);
        state.smsComposeOpen = false;
        render();
      });
    });
  }

  function smsMsgsHtml(conversation){
    const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
    const pending = pendingIn('sms', conversation?.id);
    const fresh = markNew(conversation?.id, [...messages.map((message) => clean(message.id)), ...pending.map((item) => item.key)]);
    const enter = (message) => fresh.has(clean(message.id)) ? ' fmco-new' : '';
    return messages.length || pending.length ? messages.map((message) => `
      <div class="fmco-msg-meta ${message.direction}${enter(message)}">${esc(messageWho(message))} · ${esc(timeLabel(message.created_at))} ${badges(message)}</div>
      <div class="fmco-msg ${message.direction}${message.source_kind === 'ai' ? ' ai' : ''}${enter(message)}">${esc(clean(message.text))}${smsImageHtml(message)}${audioHtml(message)}</div>
    `).join('') + pending.map((item) => pendingBubbleHtml(item, fresh.has(item.key))).join('') : `<div class="fmco-empty" style="margin:auto"><i class="fa-solid fa-comment-sms"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_06fc4f53d27077","No text messages yet.") ?? "No text messages yet.")}</p></div>`;
  }

  function renderSms(root){
    if (state.loading && !state.sms) { root.innerHTML = loadingHtml(); return; }
    const ready = phoneChannel('texts') === 'ready';
    if (!ready) state.smsComposeOpen = false;
    if (!ready && !smsConversations().length) {
      root.innerHTML = `${errorHtml()}<div class="fmcm-setup-page">${phoneSetupHtml('texts')}</div>`;
      bindSmsList(root);
      return;
    }
    const active = activeSmsConversation();
    const hasWorkspace = state.smsComposeOpen || active;
    root.innerHTML = `
      ${errorHtml()}
      <div class="fmco-split${hasWorkspace ? ' thread-mode' : ''}" style="height:100%">
        <div class="fmco-list-col" data-co-list>${smsListHtml()}</div>
        <div class="fmco-thread-view">
          ${state.smsComposeOpen ? `
            <div class="fmco-thread-head"><span class="fmco-thread-title">${(globalThis.PlatformLanguage?.htmlText("comms","m_3c10edbba72365","New text") ?? "New text")}</span><button type="button" class="fmco-btn" data-co-sms-close><i class="fa-solid fa-xmark"></i></button></div>
            <div class="fmco-composer" style="border-top:0">
              <div class="fmco-tip-host"><div class="fmco-recipient-box" aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_9cdf1c6f55699f","Text recipients") ?? "Text recipients")}">
                <div class="fmco-recipient-row has-tip"><label class="fmco-recipient-label" for="fmcoSmsTo">${(globalThis.PlatformLanguage?.htmlText("comms","m_af8bc9e774b68c","To") ?? "To")}</label><input id="fmcoSmsTo" class="fmco-recipient-input" type="text" value="${String(esc(state.smsDraft.to))}" placeholder="+1 206 555 1234" data-co-sms-to>${String(hintTip(globalThis.PlatformLanguage?.text("comms","m_6530a8d89e9c93","Separate multiple phone numbers with commas to start a group thread") ?? "Separate multiple phone numbers with commas to start a group thread"))}</div>
              </div></div>
              ${String(contactChipsHtml('sms', 'to'))}
              ${String(composerHtml('sms-compose'))}
            </div>
          ` : active ? `
            <div class="fmco-thread-head">
              <div style="min-width:0"><div class="fmco-thread-title"><i class="fa-solid fa-comment-sms" style="margin-right:7px;color:#667085"></i>${String(esc(recipientNames(active.participants)))}</div><div class="fmco-recipient-summary">${String(esc((active.participants || []).map((participant) => clean(participant.address)).filter(Boolean).join(', ')))}</div></div>
              <button type="button" class="fmco-btn" data-co-sms-close><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="fmco-msgs" data-co-scroll>${String(smsMsgsHtml(active))}</div>
            ${String(ready ? '' : `<div class="fmco-composer" data-co-sms-off><span class="fmco-composer-hint">${phoneChannel('texts') === 'pending' ? (globalThis.PlatformLanguage?.htmlText("comms","m_651562ad9e13ae","You can reply once texting is approved.") ?? "You can reply once texting is approved.") : (globalThis.PlatformLanguage?.htmlText("comms","m_537214cee9376e","You can reply once texts are set up.") ?? "You can reply once texts are set up.")}</span></div>`)}
            <div class="fmco-composer"${ready ? '' : ' hidden'}>${String(composerHtml('sms-reply'))}</div>
          ` : `<div class="fmco-empty" style="margin:auto"><i class="fa-solid fa-comment-sms"></i><p>${ready ? (globalThis.PlatformLanguage?.htmlText("comms","m_bd100abbcef202","Select a text thread or start a new one.") ?? "Select a text thread or start a new one.") : (globalThis.PlatformLanguage?.htmlText("comms","m_5e1987c94b5e12","Select a text thread to read it.") ?? "Select a text thread to read it.")}</p></div>`}
        </div>
      </div>
    `;
    bindSmsList(root.querySelector('[data-co-list]') || root);
    threadEnter(root, 'sms', state.smsComposeOpen ? 'compose' : clean(active?.id));
    root.querySelector('[data-co-sms-close]')?.addEventListener('click', () => {
      state.smsComposeOpen = false;
      state.activeSmsId = '';
      render();
    });
    root.querySelector('[data-co-sms-to]')?.addEventListener('input', (event) => { state.smsDraft.to = event.target.value; });
    bindHintTips(root);
    root.querySelectorAll('[data-co-add-sms]').forEach((button) => {
      button.addEventListener('click', () => {
        state.smsDraft.to = addRecipient(state.smsDraft.to, clean(button.dataset.coAddSms));
        render();
      });
    });
    if (active && state.smsReply.threadId !== clean(active.id)) state.smsReply = { threadId:clean(active.id), body:'', files:[] };
    const composer = state.smsComposeOpen ? 'sms-compose' : active && ready ? 'sms-reply' : '';
    if (composer) {
      mountComposer(root, composer);
      root.querySelector('.fmco-rich-send')?.addEventListener('click', () => sendComposer(composer, active));
    }
    rootWindow.FirstMateAudioNotes?.hydrate?.(root);
    scrollBottom(root);
  }

  // Portal chat ---------------------------------------------------------------

  function chatActiveConversation(){
    return state.chatConversations.find((conversation) => clean(conversation.id) === state.activeChatId) || null;
  }

  function chatListHtml(){
    const conversations = state.chatConversations;
    const active = chatActiveConversation();
    return conversations.length ? conversations.map((conversation) => `
      <button type="button" class="fmco-thread-row${String(active && clean(conversation.id) === clean(active.id) ? ' active' : '')}" data-co-chat="${String(esc(clean(conversation.id)))}">
        <span class="fmco-thread-subject"><span><i class="fa-solid fa-message" style="margin-right:6px;color:#667085"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_2ad7b94cffe1d4","Portal chat") ?? "Portal chat")}</span></span>
        <span class="fmco-thread-meta"><span>${String(esc(clean(object(conversation.last_message).text).slice(0, 44)))}</span><span>${String(esc(timeLabel(conversation.last_message_at)))}</span></span>
      </button>
    `).join('') : `<div class="fmco-empty"><i class="fa-solid fa-message"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_816bc81cdff2c4","No portal chat conversations for this project yet.") ?? "No portal chat conversations for this project yet.")}</p></div>`;
  }

  function bindChatList(scope){
    scope.querySelectorAll('[data-co-chat]').forEach((button) => {
      button.addEventListener('click', () => { state.activeChatId = button.dataset.coChat; state.chatPicking = false; render(); });
    });
  }

  function chatMsgsHtml(active){
    const messages = Array.isArray(active?.messages) ? active.messages : [];
    const pending = pendingIn('chat', active?.id);
    const fresh = markNew(active?.id, [...messages.map((message) => clean(message.id)), ...pending.map((item) => item.key)]);
    const enter = (message) => fresh.has(clean(message.id)) ? ' fmco-new' : '';
    return messages.map((message) => `
      <div class="fmco-msg-meta ${message.direction}${enter(message)}">${esc(messageWho(message))} · ${esc(timeLabel(message.created_at))} ${badges(message)}</div>
      <div class="fmco-msg ${message.direction}${message.source_kind === 'ai' ? ' ai' : ''}${enter(message)}">${esc(clean(message.text))}${audioHtml(message)}</div>
      ${pageContextHtml(message)}
    `).join('') + pending.map((item) => pendingBubbleHtml(item, fresh.has(item.key))).join('');
  }

  function renderChat(root){
    if (state.loading && !state.chatConversations.length) { root.innerHTML = loadingHtml(); return; }
    const active = chatActiveConversation();
    root.innerHTML = `
      ${errorHtml()}
      <div class="fmco-split${active ? ' thread-mode' : ''}" style="height:100%">
        <div class="fmco-list-col" data-co-list>${chatListHtml()}</div>
        <div class="fmco-thread-view">
          ${active ? `
            <div class="fmco-thread-head">
              <span class="fmco-thread-title">${((v0) => globalThis.PlatformLanguage?.htmlText("comms","m_b968d55aeebd47",`Portal chat · ${v0}`,{v0}) ?? `Portal chat · ${v0}`)(esc(clean(active.status) || 'open'))}</span>
              <button type="button" class="fmco-btn fmco-phone-only" data-co-chat-close aria-label="${(globalThis.PlatformLanguage?.htmlText("comms","m_3742924668fb10","Close") ?? "Close")}"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="fmco-msgs" data-co-scroll>${String(chatMsgsHtml(active))}</div>
            <div class="fmco-composer">
              <div style="display:flex;gap:8px;align-items:flex-end">
                <textarea class="fmco-textarea" style="min-height:44px" placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_5287d898a85931","Reply in the customer portal chat…") ?? "Reply in the customer portal chat…")}" data-co-chat-input></textarea>
                ${String(clean(state.chatVoice.mode) !== 'off' ? `<button type="button" class="fmco-btn fmco-voice" data-co-chat-voice><span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/${clean(state.chatVoice.mode) === 'dictation' ? 'dictation' : 'record'}.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/${clean(state.chatVoice.mode) === 'dictation' ? 'dictation' : 'record'}.svg) center/contain no-repeat"></span><small>${clean(state.chatVoice.mode) === 'dictation' ? 'Dictate' : 'Audio'}</small></button>` : '')}
                <button type="button" class="fmco-btn primary" style="height:38px" data-co-chat-send><i class="fa-solid fa-paper-plane"></i></button>
              </div>
              <div class="fmco-voice-mount" data-co-chat-voice-mount></div>
              <div class="fmco-composer-row"><span class="fmco-composer-hint">${(globalThis.PlatformLanguage?.htmlText("comms","m_db210487843b3a","The customer sees this in their portal chat instantly") ?? "The customer sees this in their portal chat instantly")}</span></div>
            </div>
          ` : `<div class="fmco-empty" style="margin:auto"><i class="fa-solid fa-message"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_43e38330c9efc3","Select a conversation.") ?? "Select a conversation.")}</p></div>`}
        </div>
      </div>
    `;
    bindChatList(root.querySelector('[data-co-list]') || root);
    threadEnter(root, 'chat', clean(active?.id));
    // Phone: an open chat fills the tab, so this goes back to the list (and
    // keeps the poll from opening the first chat again).
    root.querySelector('[data-co-chat-close]')?.addEventListener('click', () => { state.activeChatId = ''; state.chatPicking = true; render(); });
    root.querySelector('[data-co-chat-voice]')?.addEventListener('click', () => recordComposerVoice(root, 'chat', root.querySelector('[data-co-chat-input]')));
    restoreComposerVoice(root, 'chat');
    // GP-12: the reply shows in the chat at once as "Sending…", then as sent (or "Not sent" with Try again).
    root.querySelector('[data-co-chat-send]')?.addEventListener('click', () => {
      const input = root.querySelector('[data-co-chat-input]');
      const text = clean(input?.value);
      if (!text || !active || state.sending) return;
      const voice = state.pendingVoice.chat;
      const conversationId = clean(active.id);
      const body = { message:text, ...(voice?.attachment ? { audio_note:{ ...voice.metadata, ...voice.attachment } } : {}) };
      const item = { key:tempKey(), kind:'chat', channel:'chat', thread:conversationId, project:projectId(), status:'sending', error:'', text, audio:!!voice?.attachment,
        who:outboundName(active.messages), files:[], created_at:new Date().toISOString(), draft:{ body:text },
        request:() => api2().chat.send(orgId(), projectId(), conversationId, body) };
      if (input) input.value = '';
      state.pendingVoice.chat = null;
      root.querySelector('[data-co-chat-voice-mount]')?.replaceChildren();
      state.pending.push(item);
      paintThread({ toEnd:true, smooth:true });
      void deliver(item);
    });
    scrollBottom(root);
    rootWindow.FirstMateAudioNotes?.hydrate?.(root);
  }

  // Search --------------------------------------------------------------------

  function renderSearch(root){
    const results = state.search.results;
    root.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
        <p class="fmco-section-title" style="margin:0">${((v0) => globalThis.PlatformLanguage?.htmlText("comms","m_0e1b50405bc620",`Search results${v0}`,{v0}) ?? `Search results${v0}`)(state.search.busy ? ' · searching…' : ` · ${results.length}`)}</p>
        <button type="button" class="fmco-btn" data-co-search-close><i class="fa-solid fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_3742924668fb10","Close") ?? "Close")}</button>
      </div>
      ${String(results.length ? `<div class="fmco-feed">${results.map((hit) => `
        <div class="fmco-feed-row" data-co-hit-channel="${esc(clean(hit.channel))}" data-co-hit-conversation="${esc(clean(hit.conversation_id))}">
          <div class="fmco-feed-ico ${hit.direction === 'inbound' ? 'inbound' : ''}"><i class="fa-solid ${CHANNEL_ICONS[hit.channel] || 'fa-envelope'}"></i></div>
          <div class="fmco-feed-main">
            <div class="fmco-feed-line1"><span class="fmco-feed-who">${esc(messageWho(hit))}</span>${badges(hit)}</div>
            <div class="fmco-result-snippet">${clean(hit.snippet) ? esc(clean(hit.snippet)).replace(/\[(.*?)\]/g, '<b>$1</b>') : esc(messagePreview(hit))}</div>
          </div>
          <span class="fmco-feed-time">${esc(timeLabel(hit.created_at))}</span>
        </div>
      `).join('')}</div>` : (state.search.busy ? loadingHtml() : `<div class="fmco-empty"><i class="fa-solid fa-magnifying-glass"></i><p>${(globalThis.PlatformLanguage?.htmlText("comms","m_ceb00ee26ffd50","No messages match that search.") ?? "No messages match that search.")}</p></div>`))}
    `;
    root.querySelector('[data-co-search-close]')?.addEventListener('click', () => {
      state.search.open = false;
      const input = state.panelRoot?.querySelector('[data-co-search]');
      if (input) input.value = '';
      render();
    });
    root.querySelectorAll('[data-co-hit-channel]').forEach((row) => {
      row.addEventListener('click', async () => {
        const channel = row.dataset.coHitChannel;
        const conversationId = clean(row.dataset.coHitConversation);
        state.search.open = false;
        if (channel === 'email') {
          setView('email', { pushRoute:true });
          if (conversationId) await openEmailThread(conversationId);
        } else if (channel === 'webchat') {
          state.activeChatId = conversationId;
          setView('chat', { pushRoute:true });
        } else {
          setView('sms', { pushRoute:true });
        }
      });
    });
  }

  let searchTimer = 0;
  // On Calls the one search box filters the project's calls; elsewhere it searches every message.
  function syncSearchBox(clear){
    const input = state.panelRoot?.querySelector('[data-co-search]');
    if (!input) return;
    if (clear) { input.value = ''; state.search.query = ''; if (searchTimer) clearTimeout(searchTimer); }
    input.placeholder = state.view === 'calls'
      ? (globalThis.PlatformLanguage?.text("comms","m_eb57b9fe518a5c",'Search calls…',{v0:'calls'}) ?? 'Search calls…')
      : (globalThis.PlatformLanguage?.text("comms","m_ba670f4714e86b","Search all communications…") ?? "Search all communications…");
  }
  function bindSearch(){
    const input = state.panelRoot?.querySelector('[data-co-search]');
    if (!input || input.dataset.coBound === '1') return;
    input.dataset.coBound = '1';
    input.addEventListener('input', () => {
      const query = clean(input.value);
      state.search.query = query;
      if (searchTimer) clearTimeout(searchTimer);
      if (state.view === 'calls') { state.callsHandle?.search(query); return; }
      if (!query) { state.search.open = false; render(); return; }
      searchTimer = setTimeout(async () => {
        state.search.open = true;
        state.search.busy = true;
        render();
        try {
          const result = await api2().search(orgId(), { q:query, project_id:projectId() });
          state.search.results = Array.isArray(result.results) ? result.results : [];
        } catch (_) {
          state.search.results = [];
        }
        state.search.busy = false;
        render();
      }, 280);
    });
  }

  // Left column ---------------------------------------------------------------

  const NOTIFY_ROLES = [
    { id:'office', label:(globalThis.PlatformLanguage?.text("comms","m_aa20efe27f3230","Office") ?? "Office") },
    { id:'sales', label:(globalThis.PlatformLanguage?.text("comms","m_2680c31facb03d","Sales") ?? "Sales") },
    { id:'operations', label:(globalThis.PlatformLanguage?.text("comms","m_33dfb8f7cb012a","Operations") ?? "Operations") },
    { id:'crew', label:(globalThis.PlatformLanguage?.text("comms","m_5b8ee9e9110e54","Crew") ?? "Crew") }
  ];

  function leftContentRoot(){
    return state.settingsDrawer?.body?.querySelector('[data-project-comms-settings]')||null;
  }
  function legacyLeftContentRoot(){
    // The left region app can render after our mount; resolve lazily.
    if (!state.sidebarRoot || !state.sidebarRoot.isConnected) {
      state.sidebarRoot = state.context?.sidebarRoot || state.context?.roots?.sidebar
        || document.querySelector('#rOverlay #coSidebarSection') || state.sidebarRoot;
    }
    if (!state.sidebarRoot) return null;
    let list = state.sidebarRoot.querySelector('#coSidebarList');
    if (!list) {
      state.sidebarRoot.innerHTML = `
        <div class="r-step-shell" style="grid-template-rows:1fr"><div class="r-step-inner"><div class="r-step-body">
          <label id="coSidebarLabel">${(globalThis.PlatformLanguage?.htmlText("comms","m_da0c54815d9259","Comms") ?? "Comms")}</label>
          <div class="r-proposal-listing" id="coSidebarList"></div>
        </div></div></div>
      `;
      list = state.sidebarRoot.querySelector('#coSidebarList');
    }
    return list;
  }

  async function loadLeftData(){
    if (state.settings.loaded || !api2() || !orgId() || !projectId()) return;
    try {
      const [result, globalResult] = await Promise.all([
        api2().settings.loadProject(orgId(), projectId()),
        api2().settings.load(orgId())
      ]);
      state.settings.overrides = object(result.overrides);
      state.voiceSettings = { ...state.voiceSettings, ...object(object(globalResult.settings).voice) };
      state.settings.loaded = true;
      renderLeft({ force:true });
    } catch (_) {}
  }

  let leftRetryTimer = 0;
  let leftRetries = 0;
  function renderLeft(options = {}){
    if (!state.active || !state.mounted) return;
    if(!state.settingsDrawer?.body?.isConnected)return;
    const target = leftContentRoot();
    if (!target) {
      // The left region app can mount after us on a direct deep link; retry
      // briefly instead of waiting for the next poll.
      if (leftRetries < 10 && !leftRetryTimer) {
        leftRetries += 1;
        leftRetryTimer = setTimeout(() => { leftRetryTimer = 0; renderLeft(); }, 350);
      }
      return;
    }
    leftRetries = 0;
    // Poll-driven refreshes must not rebuild the column while it exists —
    // that would wipe in-progress edits in the instructions textarea. Only a
    // missing shell (first render / region-app re-render) or an explicit
    // force (settings save) rebuilds.
    const existing = target.querySelector('.fmco-left');
    if (existing && !options.force) {
      if (existing.contains(document.activeElement)) return;
      const overviewNow = object(state.overview);
      const channelsNow = object(overviewNow.channels);
      existing.querySelectorAll('[data-co-stat]').forEach((node) => {
        const total = String(Number(object(channelsNow[node.dataset.coStat]).total || 0));
        if (node.textContent !== total) node.textContent = total;
      });
      return;
    }
    // The left region is a SHARED container (#coSidebarList) that other main
    // apps (proposals, materials) render into and never clear when their tab
    // deactivates. Take full ownership: drop everything that isn't ours —
    // the owner app rebuilds its content when its own tab activates again.
    Array.from(target.children || []).forEach((child) => {
      if (!child.classList || !child.classList.contains('fmco-left')) child.remove();
    });
    target.querySelector?.('.fmco-left')?.remove();
    const overrides = object(state.settings.overrides);
    const notifications = object(overrides.notifications);
    const inherit = notifications.inherit !== false;
    const roles = Array.isArray(notifications.target_role_ids) ? notifications.target_role_ids : [];
    const overview = object(state.overview);
    const channels = object(overview.channels);
    const shell = document.createElement('div');
    shell.className = 'fmco-left';
    shell.innerHTML = `
      <div class="fmco-left-card">
        <span class="fmco-left-title"><i class="fa-solid fa-tower-broadcast"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_dc8b4f6c066b30","Channels") ?? "Channels")}</span>
        ${String(state.inboxAddress ? `<div class="fmco-left-row"><i class="fa-solid fa-envelope"></i><span title="${esc(state.inboxAddress)}">${esc(state.inboxAddress)}</span></div>` : '')}
        <div class="fmco-left-stat"><span>${(globalThis.PlatformLanguage?.htmlText("comms","m_5d2b9327181e33","Email") ?? "Email")}</span><b data-co-stat="email">${String(Number(object(channels.email).total || 0))}</b></div>
        <div class="fmco-left-stat"><span>${(globalThis.PlatformLanguage?.htmlText("comms","m_502193b4922098","Texts") ?? "Texts")}</span><b data-co-stat="sms">${String(Number(object(channels.sms).total || 0))}</b></div>
        <div class="fmco-left-stat"><span>${(globalThis.PlatformLanguage?.htmlText("comms","m_2ad7b94cffe1d4","Portal chat") ?? "Portal chat")}</span><b data-co-stat="webchat">${String(Number(object(channels.webchat).total || 0))}</b></div>
      </div>
      <div class="fmco-left-card">
        <span class="fmco-left-title"><i class="fa-solid fa-bell"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_1c74bcbcebceaa","Who gets notified") ?? "Who gets notified")}</span>
        <div class="fmco-role-chips">
          <button type="button" class="fmco-role-chip${String(inherit ? ' on' : '')}" data-co-notify-inherit>${(globalThis.PlatformLanguage?.htmlText("comms","m_4072ee4e7867cd","Company default") ?? "Company default")}</button>
          ${String(NOTIFY_ROLES.map((role) => `
            <button type="button" class="fmco-role-chip${!inherit && roles.includes(role.id) ? ' on' : ''}" data-co-notify-role="${role.id}" ${inherit ? 'disabled' : ''}>${esc(role.label)}</button>
          `).join(''))}
        </div>
        <span class="fmco-left-hint">${(globalThis.PlatformLanguage?.htmlText("comms","m_69062bfc16f5e8","Inbound customer messages on this project notify these people. Pipeline automations can add stage-based routing on top.") ?? "Inbound customer messages on this project notify these people. Pipeline automations can add stage-based routing on top.")}</span>
      </div>
      ${String(can('comms.agent') ? `
        <div class="fmco-left-card">
          <span class="fmco-left-title"><i class="fa-solid fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("comms","m_9b382173066415","AI for this project") ?? "AI for this project")}</span>
          <textarea data-co-agent-notes placeholder="${(globalThis.PlatformLanguage?.htmlText("comms","m_f21cbc2e6a63ee","Project-specific instructions, e.g. “Customer prefers texts, never call before noon.”") ?? "Project-specific instructions, e.g. “Customer prefers texts, never call before noon.”")}">${esc(clean(overrides.agent_instructions))}</textarea>
          ${can('comms.auto_response') ? `
            <select data-co-auto-mode>
              <option value="inherit"${clean(overrides.auto_response) === 'inherit' || !clean(overrides.auto_response) ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_c0888d774a9fc5","Auto-reply: company default") ?? "Auto-reply: company default")}</option>
              <option value="off"${clean(overrides.auto_response) === 'off' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_d398221c829b80","Auto-reply: off for this project") ?? "Auto-reply: off for this project")}</option>
              <option value="draft"${clean(overrides.auto_response) === 'draft' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_4fa2295071335a","Auto-reply: draft for review") ?? "Auto-reply: draft for review")}</option>
              <option value="send"${clean(overrides.auto_response) === 'send' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("comms","m_ff3f10c06cefde","Auto-reply: send automatically") ?? "Auto-reply: send automatically")}</option>
            </select>
          ` : ''}
          <button type="button" class="fmco-btn primary fmco-left-save" data-co-left-save ${state.settings.saving ? 'disabled' : ''}>${state.settings.saving ? 'Saving…' : 'Save'}</button>
        </div>
      ` : '')}
    `;
    target.appendChild(shell);

    shell.querySelector('[data-co-notify-inherit]')?.addEventListener('click', () => {
      const next = object(state.settings.overrides);
      next.notifications = { ...object(next.notifications), inherit: !(object(next.notifications).inherit !== false) };
      state.settings.overrides = next;
      saveLeft();
    });
    shell.querySelectorAll('[data-co-notify-role]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const next = object(state.settings.overrides);
        const notificationsNext = { ...object(next.notifications), inherit:false };
        const current = new Set(Array.isArray(notificationsNext.target_role_ids) ? notificationsNext.target_role_ids : []);
        const role = chip.dataset.coNotifyRole;
        if (current.has(role)) current.delete(role); else current.add(role);
        notificationsNext.target_role_ids = [...current];
        next.notifications = notificationsNext;
        state.settings.overrides = next;
        saveLeft();
      });
    });
    shell.querySelector('[data-co-left-save]')?.addEventListener('click', () => {
      const next = object(state.settings.overrides);
      next.agent_instructions = clean(shell.querySelector('[data-co-agent-notes]')?.value);
      const mode = clean(shell.querySelector('[data-co-auto-mode]')?.value);
      if (mode) next.auto_response = mode;
      state.settings.overrides = next;
      saveLeft();
    });
  }

  async function saveLeft(){
    if (state.settings.saving) return;
    state.settings.saving = true;
    renderLeft({ force:true });
    try {
      const result = await api2().settings.saveProject(orgId(), projectId(), object(state.settings.overrides));
      state.settings.overrides = object(result.overrides);
    } catch (_) {}
    state.settings.saving = false;
    renderLeft({ force:true });
  }

  // ── Utilities ────────────────────────────────────────────────────────────

  function scrollBottom(root){
    const scroll = root.querySelector('[data-co-scroll]');
    if (!scroll) return;
    scroll.scrollTop = scroll.scrollHeight;
    // A text's image has no height until it loads: stay at the bottom when it arrives (FM-587).
    scroll.querySelectorAll('.fmco-msg-image img').forEach((image) => {
      if (!image.complete) image.addEventListener('load', () => { if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < image.offsetHeight + 80) scroll.scrollTop = scroll.scrollHeight; }, { once:true });
    });
  }

  function schedulePoll(){
    stopPoll();
    state.pollTimer = setTimeout(async () => {
      if (state.mounted && state.active && !state.search.open && !state.sending) {
        // A draft project was saved while the tab was open: load it for real (GP-193).
        if (projectId() !== clean(state.loadedFor)) await loadView().catch(() => null);
        // Incremental pull: patches only changed containers, never composers.
        else try { await syncView(); } catch (_) {}
      }
      if (state.mounted && state.active) schedulePoll();
    }, document.hidden ? 20000 : 6000);
  }

  function stopPoll(){
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = 0;
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  function projectFromContext(context){
    return context.project || context.projectModel?.project || null;
  }

  function mount(context = {}){
    css();
    const nextProjectId = clean(projectFromContext(context)?.id || context.projectId || context.entityId);
    const previousProjectId = mountedProjectId();
    state.context = context;
    state.host = context.host || context.projectWorkspace || state.host;
    state.project = projectFromContext(context);
    state.panelRoot = context.panelRoot || context.roots?.main || context.root || state.panelRoot;
    state.sidebarRoot = context.sidebarRoot || context.roots?.sidebar || state.sidebarRoot;
    state.active = context.active !== false;
    document.getElementById('rOverlay')?.classList.toggle('communications-wide',state.active);
    state.mounted = !!state.panelRoot;
    if (previousProjectId && nextProjectId && previousProjectId !== nextProjectId) reset();
    if (state.panelRoot && !state.panelRoot.querySelector('[data-comms-root]')) {
      state.panelRoot.innerHTML = panelHtml();
    }
    state.panelRoot?.querySelector('[data-comms-root]')?.removeAttribute('data-co-pending');
    mountCommsSlot();
    bindPendingActions(contentRoot());
    // The host may pre-render panelHtml() into the panel before mount runs,
    // so header bindings happen here — idempotently via a marker attribute.
    bindSearch();
    bindSend();
    // In the slot, the gear is the slot's (comms.settings); this binds the fallback.
    const settingsButton=state.panelRoot?.querySelector('[data-co-settings]:not(app-slot *)');
    if(settingsButton&&!settingsButton.dataset.bound){settingsButton.dataset.bound='1';settingsButton.onclick=()=>openCommsSettings();}
    state.sidebarRoot?.querySelector?.('#coSidebarList .fmco-left')?.remove();
    state.sidebarRoot?.classList?.remove('visible','mode-edit','mode-list','mode-send');
    const route = Portal.navigation?.read?.() || {};
    if (clean(route.commsView)) state.view = clean(route.commsView);
    state.search.calls = state.view === 'calls';
    syncSearchBox(false);
    renderTabs();
    loadView().catch(() => null);
    loadLeftData();
    renderLeft();
    if (state.active) schedulePoll();
    return api;
  }

  function setActive(active){
    state.active = !!active;
    document.getElementById('rOverlay')?.classList.toggle('communications-wide',state.active);
    if (state.active) {
      renderLeft();
      loadLeftData();
      loadView().catch(() => null);
      schedulePoll();
    } else {
      stopPoll();
      if (leftRetryTimer) { clearTimeout(leftRetryTimer); leftRetryTimer = 0; }
      state.sidebarRoot?.querySelector?.('#coSidebarList .fmco-left')?.remove();
      const activeTab = state.host?.getActivePreviewTab?.() || '';
      if (!['proposal', 'materials', 'schedule', 'money', 'comms'].includes(activeTab)) {
        state.sidebarRoot?.classList?.remove('visible', 'mode-edit', 'mode-list', 'mode-send');
      }
    }
  }

  function reset(){
    state.settingsDrawer?.close();state.settingsDrawer=null;
    state.callsHandle?.destroy();state.callsHandle=null;
    state.view = 'overview';
    state.overview = null;
    state.contactTypes = { key:'', kinds:null, records:new Map() };
    state.emailThreads = [];
    state.emailThread = null;
    state.emailComposeOpen = false;
    state.emailDraft = { to:'', cc:'', bcc:'', subject:'', body:'', files:[] };
    state.emailReply = { threadId:'', body:'', files:[] };
    state.pendingCompose = null;
    state.sms = null;
    state.phone = null;
    state.activeSmsId = '';
    state.smsComposeOpen = false;
    state.smsDraft = { to:'', body:'', files:[] };
    state.smsReply = { threadId:'', body:'', files:[] };
    state.chatConversations = [];
    state.chatVoice = { mode:'attachment', max_seconds:120 };
    state.activeChatId = '';
    state.chatPicking = false;
    state.search = { open:false, query:'', results:[], busy:false };
    state.settings = { overrides:null, saving:false, loaded:false };
    state.voiceSettings = { sms:'attachment', email:'dictation' };
    state.pendingVoice = { chat:null };
    state.sync = { overview:'', emailList:'', emailMsgs:'', sms:'', chatList:'', chatMsgs:'' };
    state.inboxAddress = '';
    state.error = '';
    state.pending = [];
    state.sending = false;
    state.shown = new Map();
    state.drawn = { content:'', thread:{} };
    state.emailCache = new Map();
    state.emailOpenSeq += 1;
  }

  function destroy(){
    closeSendMenu();
    document.getElementById('rOverlay')?.classList.remove('communications-wide');
    stopPoll();
    if (leftRetryTimer) { clearTimeout(leftRetryTimer); leftRetryTimer = 0; }
    state.sidebarRoot?.querySelector?.('#coSidebarList .fmco-left')?.remove();
    state.sidebarRoot?.classList?.remove('visible', 'mode-edit', 'mode-list', 'mode-send');
    reset();
    state.mounted = false;
    state.panelRoot = null;
    state.sidebarRoot = null;
  }

  function openContactDraft(channel,recipient){
    if(!['email','sms'].includes(channel) || !visibleTabs().some(tab=>tab.id===channel))throw new Error('This communication channel is not available.');
    if(channel==='email'){beginEmailDraft();state.emailDraft.to=clean(recipient);}
    else {beginSmsDraft();state.smsDraft.to=clean(recipient);}
    setView(channel,{pushRoute:true});
  }
  // GP-243: another tab starts a new email here, filled in (the Customer portal tab's Email): `body` is Markdown and
  // `button` ({ label, url }) is added below it as a button. Without email set up the Overview opens, with its
  // Set up email card, and the draft opens once that setup turns email on.
  function composeEmail(input = {}){
    const { to = '', subject = '', body = '', button = null } = input;
    state.pendingCompose = null;
    if (!visibleTabs().some((tab) => tab.id === 'email')) { state.pendingCompose = input; setView('overview', { pushRoute:true }); return false; }
    beginEmailDraft();
    const url = clean(button?.url).replace(/\(/g, '%28').replace(/\)/g, '%29');
    const link = url ? `[${clean(button.label || url).replace(/([\[\]\\])/g, '\\$1')}](${url})` : '';
    Object.assign(state.emailDraft, { to:clean(to), subject:clean(subject), body:[String(body || '').trim(), link].filter(Boolean).join('\n\n'), buttons:url ? [url] : [] });
    setView('email', { pushRoute:true });
    return true;
  }
  const api = {
    openContactDraft,
    composeEmail,
    mount,
    setActive,
    activate: () => setActive(true),
    deactivate: () => setActive(false),
    render,
    reset,
    destroy,
    unmount: destroy,
    context: () => ({ mounted: state.mounted, active: state.active, view: state.view, channels: { email: can('comms.email'), sms: can('comms.sms') } }),
    // The dev console (dev-console/sections/comms.js) simulates the customer replying on this project.
    async simulateInbound({ channel, text }) {
      if (!state.mounted || !['email', 'sms'].includes(channel) || !clean(text)) throw new Error('Open a project\'s Comms tab first.');
      if (state.simulateBusy) return;
      state.simulateBusy = true;
      try {
        await api2().simulateInbound(orgId(), projectId(), { channel, text: clean(text), ...(channel === 'email' ? { subject: 'Message from your customer' } : {}) });
        await loadView();
      } finally { state.simulateBusy = false; }
    }
  };

  Portal.modules = Portal.modules || {};
  Portal.modules.commsTab = api;
  Portal.CommsTab = api;

  Portal.navigation?.registerHandler?.('project-comms-route', {
    priority:600,
    apply:(route) => {
      if (!route.project || route.projectTab !== 'comms' || !state.mounted) return;
      const view = clean(route.commsView);
      if (view && view !== state.view) setView(view);
      const conversation = clean(route.commsConversation);
      if (conversation && state.view === 'email') openEmailThread(conversation).catch(() => null);
      if (conversation && state.view === 'sms') { state.activeSmsId = conversation; state.smsComposeOpen = false; loadView().catch(() => null); }
      if (conversation && state.view === 'chat') { state.activeChatId = conversation; render(); }
    }
  });

  // The Communications setup turned a channel on: show its tab and drop its setup card.
  rootWindow.addEventListener('fm:comms:setup-changed', () => {
    if (!state.mounted) return;
    if (state.pendingCompose && visibleTabs().some((tab) => tab.id === 'email')) { composeEmail(state.pendingCompose); return; }
    renderTabs();
    if (state.view === 'overview') render();
    else if (state.view === 'sms') loadView().catch(() => null);
  });

  // Deep link from notifications (topbar routes open_project_comms here).
  rootWindow.addEventListener('fm:open-project-comms', (event) => {
    const detail = object(event.detail);
    if (!state.mounted) return;
    const view = clean(detail.comms_view);
    if (view) setView(view, { pushRoute:true });
  });

  runtime?.registerApp?.({
    id: 'project.comms',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("comms","m_da0c54815d9259","Comms") ?? "Comms"),
    label: (globalThis.PlatformLanguage?.text("comms","m_da0c54815d9259","Comms") ?? "Comms"),
    icon: 'fa-comments',
    order: 45,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    dependencies: [],
    panelHtml,
    mount
  });
})();

/* public/libraries/apps/settings/api-agents.js
 *
 * window.FirstMateApiAgents: Settings › API & agents (docs/architecture/api-access.md, "Credentials").
 *
 *   My keys                 the person's own keys: make one (shown once, with a ready setup for the chosen agent), revoke
 *   Everyone's connections  administrators (manage_company_users): every connection of the organization, revoke any
 *
 * Whether someone may connect is the server's answer (`/connections/options`): the organization switch
 * `platform.api_access` and the permissions `connect_api` / `connect_api_write`. When they may not, the page says who
 * to ask instead of hiding. OAuth connections ("Connect" in claude.ai, ChatGPT and other hosted clients) appear in the
 * same lists with `credential_kind: "oauth"`.
 *
 * The setup text for each agent comes from window.FirstMateAgentSetup (libraries/api-access/agent-setup.js), shared
 * with the API documentation. Every string is in STRINGS (namespace `api-access`). The layout follows the pane's own
 * width (container queries), never the screen's.
 */
(function () {
  'use strict';
  const NS = 'api-access';
  const STRINGS = {
    loading: 'Loading…',
    load_failed: 'This page could not be loaded. Try again.',
    retry: 'Try again',
    intro_title: 'Connect your own AI agent',
    intro_text: 'Give Claude, Codex, Cursor, Antigravity, ChatGPT or your own program a key, and it can look things up and do work in FirstMate for you.',
    can_title: 'What a connected agent can do',
    can_as_you: 'It acts as you, with your permissions. It never sees or does more than you can.',
    can_read_everything: 'It can read everything you may read: projects, contacts, schedules, documents, and transactions, pay and payroll when your role shows them.',
    can_write: 'With a key that can make changes, it can update records the way you would. Each change shows in history as made by the agent.',
    cannot_title: 'What it cannot do',
    cannot_messages: 'Send texts, emails or calls.',
    cannot_documents: 'Send documents for signature.',
    cannot_money: 'Take or refund payments, or change payments and payroll.',
    cannot_secrets: 'Receive passwords, secrets, tokens, or card and bank account numbers.',
    cannot_note_send: 'These are off for every agent. Send and pay in FirstMate yourself.',
    off_title: 'The FirstMate API is turned off',
    off_text: 'Your organization has connecting agents turned off. Ask an administrator if you need it.',
    denied_title: 'Your role cannot connect agents',
    denied_text: 'Ask an administrator to give you the “Connect agents and apps” permission in People › Roles & access.',
    tab_mine: 'My keys',
    tab_everyone: 'Everyone’s connections',
    tabs_label: 'API & agents views',
    new_key: 'New key',
    mine_empty: 'You have no keys yet. Make one for each agent or program you connect.',
    everyone_empty: 'Nobody in your organization has connected an agent yet.',
    none_active: 'No active keys or connections.',
    col_name: 'Name',
    col_person: 'Person',
    col_client: 'Agent',
    col_access: 'Access',
    col_created: 'Created',
    col_expires: 'Expires',
    col_last_used: 'Last used',
    access_read: 'Read only',
    access_read_write: 'Read & make changes',
    never_used: 'Never',
    status_revoked: 'Revoked',
    status_expired: 'Expired',
    kind_oauth: 'Connected app',
    revoke: 'Revoke',
    revoke_confirm_title: 'Revoke “{name}”?',
    revoke_confirm_text: 'Anything using this key stops working at its next request. This cannot be undone.',
    revoke_confirm_other: 'This connection belongs to {person}. Anything using it stops working at its next request. This cannot be undone.',
    revoke_yes: 'Revoke key',
    cancel: 'Cancel',
    revoked_toast: '“{name}” was revoked.',
    revoke_failed: 'The key could not be revoked. Try again.',
    show_inactive: 'Show revoked and expired ({count})',
    hide_inactive: 'Hide revoked and expired',
    apps_title: 'Connected apps',
    apps_text: 'Apps you connect with a “Connect” button, like claude.ai or ChatGPT, will appear here too. Until then, use a key.',
    form_title: 'New key',
    form_name: 'Name',
    form_name_hint: 'Something you will recognize later, like “Claude on my laptop”.',
    form_client: 'Which agent will use it?',
    form_access: 'What may it do?',
    form_access_read: 'Read only',
    form_access_read_hint: 'Look things up. It cannot change anything.',
    form_access_write: 'Read and make changes',
    form_access_write_hint: 'Also create and update records, as you could.',
    form_access_read_only_note: 'Keys you make are read only. An administrator can let your role make changes through agents.',
    form_lifetime: 'Expires after',
    days_30: '30 days',
    days_90: '90 days',
    days_180: '6 months',
    days_365: '1 year',
    form_create: 'Create key',
    form_creating: 'Creating…',
    form_name_required: 'Give the key a name.',
    create_failed: 'The key could not be made. Try again.',
    created_title: 'Your key for “{name}”',
    created_once: 'Copy it now. For your security it is shown only this once; if you lose it, revoke it and make a new one.',
    key_label: 'API key',
    copy: 'Copy',
    copied: 'Copied',
    copy_failed: 'Select the text and copy it.',
    setup_other: 'Other setups',
    done: 'Done',
    expires_on: 'Expires {date}',
    client_other: 'Other'
  };
  const CLIENT_LABELS = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', antigravity: 'Antigravity', chatgpt: 'ChatGPT', other: 'Other' };
  const LIFETIMES = [30, 90, 180, 365];

  function format(text, values) {
    return String(text).replace(/\{(\w+)\}/g, (match, key) => (values && values[key] != null ? String(values[key]) : match));
  }
  function T(key, values) {
    const fallback = STRINGS[key] == null ? key : STRINGS[key];
    const language = window.PlatformLanguage;
    try { if (language && typeof language.text === 'function') return String(language.text(NS, key, fallback, values || {})); } catch (_) { /* fall through */ }
    return format(fallback, values);
  }
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const H = (key, values) => esc(T(key, values));
  const locale = () => { try { return (window.PlatformLanguage && window.PlatformLanguage.formatLocale && window.PlatformLanguage.formatLocale()) || undefined; } catch (_) { return undefined; } };
  const day = (ms) => { try { return new Intl.DateTimeFormat(locale(), { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(ms)); } catch (_) { return new Date(ms).toDateString(); } };
  const clientLabel = (kind) => (kind === 'other' ? T('client_other') : CLIENT_LABELS[kind] || T('client_other'));

  function csrfToken() {
    const session = String(window.__APP?.platformSessionCookieName || 'fm_platform_session');
    const entry = document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith(session + '_csrf='));
    return entry ? decodeURIComponent(entry.slice(entry.indexOf('=') + 1)) : '';
  }
  async function request(orgId, path, method, body) {
    const response = await fetch(`/v1/api/organizations/${encodeURIComponent(orgId)}${path}`, {
      method: method || 'GET',
      credentials: 'same-origin',
      // A body-less DELETE must not claim a JSON body: the server refuses an empty one.
      headers: { Accept: 'application/json', ...(method && method !== 'GET' ? { 'X-CSRF-Token': csrfToken() } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok || !data || data.ok === false) {
      const error = new Error((data && (data.message || data.error?.message)) || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  const STYLE_ID = 'fm-api-agents-style';
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.fmapi{container-type:inline-size;container-name:fmapi;display:flex;flex-direction:column;gap:16px;color:#101828;font-size:14px;line-height:1.45}
.fmapi *{box-sizing:border-box}
.fmapi h3{margin:0;font-size:16px;font-weight:650}
.fmapi h4{margin:0 0 6px;font-size:13px;font-weight:650;color:#344054}
.fmapi p{margin:0}
.fmapi .fmapi-muted{color:#667085;font-size:13px}
.fmapi .fmapi-card{border:1px solid #e4e7ec;border-radius:12px;padding:16px;background:#fff}
.fmapi .fmapi-intro{display:grid;grid-template-columns:1fr;gap:14px}
.fmapi .fmapi-rules{display:grid;grid-template-columns:1fr;gap:12px}
.fmapi .fmapi-rules ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}
.fmapi .fmapi-rules li{display:flex;gap:8px;align-items:flex-start;font-size:13px;color:#344054}
.fmapi .fmapi-rules li i{margin-top:3px;width:14px;text-align:center}
.fmapi .fmapi-yes i{color:#12b76a}.fmapi .fmapi-no i{color:#d92d20}
.fmapi .fmapi-notice{display:flex;gap:12px;align-items:flex-start;border:1px solid #fedf89;background:#fffaeb;border-radius:12px;padding:14px 16px}
.fmapi .fmapi-notice i{color:#dc6803;margin-top:3px}
.fmapi .fmapi-head{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.fmapi .fmapi-tabs{display:flex;gap:6px;flex-wrap:wrap}
.fmapi .fmapi-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #d0d5dd;background:#fff;color:#344054;border-radius:8px;padding:7px 12px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;min-height:34px}
.fmapi .fmapi-btn:hover{background:#f9fafb}
.fmapi .fmapi-btn:disabled{opacity:.55;cursor:default}
.fmapi .fmapi-btn.primary{background:var(--fm-primary,#1570ef);border-color:var(--fm-primary,#1570ef);color:#fff}
.fmapi .fmapi-btn.primary:hover{filter:brightness(.95)}
.fmapi .fmapi-btn.danger{color:#b42318;border-color:#fda29b}
.fmapi .fmapi-btn.danger.solid{background:#d92d20;border-color:#d92d20;color:#fff}
.fmapi .fmapi-btn.small{padding:4px 10px;min-height:28px;font-size:12px}
.fmapi .fmapi-table{display:flex;flex-direction:column;border:1px solid #e4e7ec;border-radius:12px;overflow:hidden;background:#fff}
.fmapi .fmapi-row{display:grid;grid-template-columns:1fr;gap:4px 12px;padding:12px 14px;border-top:1px solid #f2f4f7;align-items:center}
.fmapi .fmapi-row:first-child{border-top:0}
.fmapi .fmapi-row.header{display:none;background:#f9fafb;color:#667085;font-size:12px;font-weight:600;padding-top:9px;padding-bottom:9px}
.fmapi .fmapi-row.inactive{color:#98a2b3}
.fmapi .fmapi-cell{min-width:0;overflow-wrap:anywhere}
.fmapi .fmapi-cell[data-label]::before{content:attr(data-label) ': ';color:#667085;font-size:12px}
.fmapi .fmapi-name{font-weight:600}
.fmapi .fmapi-prefix{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:#667085;margin-left:6px}
.fmapi .fmapi-pill{display:inline-block;max-width:100%;border-radius:10px;padding:1px 8px;font-size:12px;font-weight:600;line-height:1.5;background:#f2f4f7;color:#344054}
.fmapi .fmapi-pill.write{background:#fef0c7;color:#93370d}
.fmapi .fmapi-pill.off{background:#f2f4f7;color:#98a2b3}
.fmapi .fmapi-actions{display:flex;justify-content:flex-start}
.fmapi .fmapi-confirm{grid-column:1/-1;display:flex;flex-direction:column;gap:8px;border:1px solid #fda29b;background:#fef3f2;border-radius:10px;padding:12px}
.fmapi .fmapi-confirm .fmapi-confirm-actions{display:flex;gap:8px;flex-wrap:wrap}
.fmapi .fmapi-empty{padding:18px 14px;color:#667085;font-size:13px}
.fmapi .fmapi-form{display:flex;flex-direction:column;gap:14px}
.fmapi .fmapi-field{display:flex;flex-direction:column;gap:6px}
.fmapi .fmapi-field>label,.fmapi .fmapi-field>.fmapi-label{font-weight:600;font-size:13px;color:#344054}
.fmapi input[type=text],.fmapi select{font:inherit;font-size:14px;border:1px solid #d0d5dd;border-radius:8px;padding:8px 10px;background:#fff;color:#101828;width:100%;max-width:420px}
.fmapi .fmapi-clients{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;max-width:640px}
.fmapi .fmapi-choice{display:flex;align-items:flex-start;gap:8px;border:1px solid #d0d5dd;border-radius:10px;padding:9px 10px;cursor:pointer;background:#fff;font-size:13px}
.fmapi .fmapi-choice:has(input:checked){border-color:var(--fm-primary,#1570ef);box-shadow:0 0 0 1px var(--fm-primary,#1570ef) inset}
.fmapi .fmapi-choice input{margin:2px 0 0}
.fmapi .fmapi-choice small{display:block;color:#667085;font-size:12px}
.fmapi .fmapi-access{display:grid;grid-template-columns:1fr;gap:8px;max-width:640px}
.fmapi .fmapi-error{color:#b42318;font-size:13px}
.fmapi .fmapi-form-actions{display:flex;gap:8px;flex-wrap:wrap}
.fmapi .fmapi-secret{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}
.fmapi .fmapi-secret code{flex:1 1 260px;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;background:#f9fafb;border:1px solid #d0d5dd;border-radius:8px;padding:8px 10px;overflow-wrap:anywhere;user-select:all}
.fmapi .fmapi-once{display:flex;gap:8px;align-items:flex-start;color:#93370d;background:#fffaeb;border:1px solid #fedf89;border-radius:10px;padding:10px 12px;font-size:13px}
.fmapi .fmapi-setup{display:flex;flex-direction:column;gap:12px}
.fmapi .fmapi-step{display:flex;flex-direction:column;gap:6px}
.fmapi .fmapi-step p{font-size:13px;color:#344054}
.fmapi .fmapi-code{position:relative}
.fmapi .fmapi-code pre{margin:0;background:#101828;color:#f2f4f7;border-radius:10px;padding:12px 14px;padding-right:76px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.5;overflow-x:auto;white-space:pre}
.fmapi .fmapi-code .fmapi-btn{position:absolute;top:8px;right:8px;background:#1d2939;border-color:#344054;color:#f2f4f7}
.fmapi .fmapi-code .fmapi-btn:hover{background:#344054}
.fmapi details.fmapi-more>summary{cursor:pointer;font-weight:600;font-size:13px;color:#344054}
.fmapi details.fmapi-more[open]>summary{margin-bottom:10px}
.fmapi .fmapi-toast{font-size:13px;color:#027a48}
.fmapi .fmapi-link{background:none;border:0;padding:0;color:var(--fm-primary,#1570ef);font:inherit;font-size:13px;cursor:pointer;text-decoration:underline}
@container fmapi (min-width:560px){
  .fmapi .fmapi-rules{grid-template-columns:1fr 1fr}
  .fmapi .fmapi-clients{grid-template-columns:repeat(3,minmax(0,1fr))}
  .fmapi .fmapi-access{grid-template-columns:1fr 1fr}
}
@container fmapi (min-width:820px){
  .fmapi .fmapi-row{grid-template-columns:minmax(150px,2fr) minmax(80px,1fr) minmax(150px,1.3fr) minmax(90px,1fr) minmax(90px,1fr) minmax(80px,1fr) 92px}
  .fmapi .fmapi-row.with-person{grid-template-columns:minmax(110px,1.3fr) minmax(130px,1.8fr) minmax(70px,.9fr) minmax(110px,1.3fr) minmax(90px,1fr) minmax(90px,1fr) minmax(80px,1fr) 92px}
  .fmapi .fmapi-row.header{display:grid}
  .fmapi .fmapi-cell[data-label]::before{content:none}
  .fmapi .fmapi-actions{justify-content:flex-end}
}`;
    document.head.appendChild(style);
  }

  function copyText(text, button) {
    const done = (ok) => {
      if (!button) return;
      const label = button.querySelector('span') || button;
      const before = button.dataset.label || label.textContent;
      button.dataset.label = before;
      label.textContent = ok ? T('copied') : T('copy_failed');
      button.dataset.copied = ok ? '1' : '0';
      clearTimeout(button.__copyTimer);
      button.__copyTimer = setTimeout(() => { label.textContent = before; delete button.dataset.copied; }, 2000);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => done(true), () => done(fallbackCopy(text)));
    } catch (_) { /* fall back */ }
    done(fallbackCopy(text));
    return Promise.resolve();
  }
  function fallbackCopy(text) {
    const area = document.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.appendChild(area); area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    area.remove();
    return ok;
  }

  function mount(host, options) {
    if (!host) return null;
    const orgId = String(options?.orgId || '');
    ensureStyle();
    const state = { view: 'mine', options: null, mine: null, everyone: null, creating: false, created: null, confirm: '', showInactive: { mine: false, everyone: false }, toast: '', formError: '', draft: null, loadError: '' };
    let disposed = false;
    host.classList.add('fmapi');
    host.setAttribute('data-api-agents', '');

    const origin = () => String(options?.origin || window.location.origin);
    const setup = () => window.FirstMateAgentSetup;

    async function load() {
      state.loadError = '';
      render();
      try {
        const opts = await request(orgId, '/connections/options');
        state.options = opts;
        if (opts.may_connect) state.mine = (await request(orgId, '/connections')).connections || [];
        if (opts.is_admin && state.view === 'everyone') state.everyone = (await request(orgId, '/connections?all=1')).connections || [];
      } catch (error) {
        state.loadError = error?.message || T('load_failed');
      }
      render();
    }
    async function loadEveryone() {
      try { state.everyone = (await request(orgId, '/connections?all=1')).connections || []; }
      catch (error) { state.everyone = []; state.toast = error?.message || T('load_failed'); }
      render();
    }

    function rulesHtml() {
      return `<div class="fmapi-card fmapi-intro" data-api-intro>
        <div><h3>${H('intro_title')}</h3><p class="fmapi-muted" style="margin-top:4px">${H('intro_text')}</p></div>
        <div class="fmapi-rules">
          <div><h4>${H('can_title')}</h4><ul class="fmapi-yes">
            <li><i class="fas fa-user-check" aria-hidden="true"></i><span>${H('can_as_you')}</span></li>
            <li><i class="fas fa-magnifying-glass" aria-hidden="true"></i><span>${H('can_read_everything')}</span></li>
            <li><i class="fas fa-pen" aria-hidden="true"></i><span>${H('can_write')}</span></li>
          </ul></div>
          <div><h4>${H('cannot_title')}</h4><ul class="fmapi-no">
            <li><i class="fas fa-comment-slash" aria-hidden="true"></i><span>${H('cannot_messages')}</span></li>
            <li><i class="fas fa-file-signature" aria-hidden="true"></i><span>${H('cannot_documents')}</span></li>
            <li><i class="fas fa-ban" aria-hidden="true"></i><span>${H('cannot_money')}</span></li>
            <li><i class="fas fa-user-secret" aria-hidden="true"></i><span>${H('cannot_secrets')}</span></li>
          </ul><p class="fmapi-muted" style="margin-top:6px">${H('cannot_note_send')}</p></div>
        </div>
      </div>`;
    }

    function tabsHtml() {
      if (!state.options?.is_admin) return '';
      const items = [{ id: 'mine', label: T('tab_mine'), icon: 'fas fa-key' }, { id: 'everyone', label: T('tab_everyone'), icon: 'fas fa-users' }];
      const helper = window.FirstMateSettingsPages;
      if (helper && typeof helper.subTabs === 'function') {
        try { return helper.subTabs({ id: 'api-agents', items, active: state.view, ariaLabel: T('tabs_label') }); } catch (_) { /* fall back */ }
      }
      return `<nav class="fmapi-tabs" role="tablist" aria-label="${H('tabs_label')}">${items.map((item) => `<button type="button" class="fmapi-btn${item.id === state.view ? ' primary' : ''}" role="tab" aria-selected="${item.id === state.view}" data-settings-subtab="api-agents:${item.id}" data-settings-subtab-value="${item.id}">${esc(item.label)}</button>`).join('')}</nav>`;
    }

    function statusOf(connection) {
      if (connection.revoked_at) return 'revoked';
      if (!connection.active || connection.expires_at <= Date.now()) return 'expired';
      return 'active';
    }

    function rowHtml(connection, withPerson) {
      const status = statusOf(connection);
      const active = status === 'active';
      const label = (key) => esc(T(key));
      const access = connection.scope === 'read_write' ? `<span class="fmapi-pill write">${label('access_read_write')}</span>` : `<span class="fmapi-pill">${label('access_read')}</span>`;
      const client = connection.credential_kind === 'oauth' ? `${esc(clientLabel(connection.client_kind))} · ${label('kind_oauth')}` : esc(clientLabel(connection.client_kind));
      const expires = status === 'revoked' ? `<span class="fmapi-pill off">${label('status_revoked')}</span>` : status === 'expired' ? `<span class="fmapi-pill off">${label('status_expired')}</span>` : esc(day(connection.expires_at));
      const confirming = state.confirm === connection.id;
      const mineConnection = !withPerson || (state.options && connection.user_id === state.options.user_id);
      const confirmText = withPerson && connection.person_name && !mineConnection ? T('revoke_confirm_other', { person: connection.person_name }) : T('revoke_confirm_text');
      return `<div class="fmapi-row${withPerson ? ' with-person' : ''}${active ? '' : ' inactive'}" role="row" data-connection="${esc(connection.id)}" data-status="${status}">
        ${withPerson ? `<div class="fmapi-cell" role="cell" data-label="${label('col_person')}">${esc(connection.person_name || '—')}</div>` : ''}
        <div class="fmapi-cell" role="cell"><span class="fmapi-name">${esc(connection.name)}</span>${connection.prefix ? `<span class="fmapi-prefix">${esc(connection.prefix)}…</span>` : ''}</div>
        <div class="fmapi-cell" role="cell" data-label="${label('col_client')}">${client}</div>
        <div class="fmapi-cell" role="cell" data-label="${label('col_access')}">${access}</div>
        <div class="fmapi-cell" role="cell" data-label="${label('col_created')}">${esc(day(connection.created_at))}</div>
        <div class="fmapi-cell" role="cell" data-label="${label('col_expires')}">${expires}</div>
        <div class="fmapi-cell" role="cell" data-label="${label('col_last_used')}">${connection.last_used_at ? esc(day(connection.last_used_at)) : label('never_used')}</div>
        <div class="fmapi-cell fmapi-actions" role="cell">${active && !confirming ? `<button type="button" class="fmapi-btn danger small" data-action="revoke" data-id="${esc(connection.id)}" aria-label="${esc(T('revoke'))} ${esc(connection.name)}">${label('revoke')}</button>` : ''}</div>
        ${confirming ? `<div class="fmapi-confirm" role="alertdialog" aria-label="${esc(T('revoke_confirm_title', { name: connection.name }))}">
          <strong>${esc(T('revoke_confirm_title', { name: connection.name }))}</strong>
          <p style="font-size:13px">${esc(confirmText)}</p>
          <div class="fmapi-confirm-actions"><button type="button" class="fmapi-btn danger solid small" data-action="revoke-yes" data-id="${esc(connection.id)}">${label('revoke_yes')}</button><button type="button" class="fmapi-btn small" data-action="revoke-no">${label('cancel')}</button></div>
        </div>` : ''}
      </div>`;
    }

    function tableHtml(list, which) {
      const withPerson = which === 'everyone';
      const activeOnes = list.filter((c) => statusOf(c) === 'active');
      const inactive = list.length - activeOnes.length;
      const shown = state.showInactive[which] ? list : activeOnes;
      const header = `<div class="fmapi-row header${withPerson ? ' with-person' : ''}" role="row">${withPerson ? `<div role="columnheader">${H('col_person')}</div>` : ''}<div role="columnheader">${H('col_name')}</div><div role="columnheader">${H('col_client')}</div><div role="columnheader">${H('col_access')}</div><div role="columnheader">${H('col_created')}</div><div role="columnheader">${H('col_expires')}</div><div role="columnheader">${H('col_last_used')}</div><div></div></div>`;
      const body = shown.length ? shown.map((c) => rowHtml(c, withPerson)).join('') : `<div class="fmapi-empty">${H(inactive ? 'none_active' : which === 'mine' ? 'mine_empty' : 'everyone_empty')}</div>`;
      const toggle = inactive ? `<button type="button" class="fmapi-link" data-action="toggle-inactive" data-which="${which}">${state.showInactive[which] ? H('hide_inactive') : H('show_inactive', { count: inactive })}</button>` : '';
      return `<div class="fmapi-table" role="table" data-connections="${which}">${shown.length ? header : ''}${body}</div>${toggle ? `<div>${toggle}</div>` : ''}`;
    }

    function formHtml() {
      const draft = state.draft;
      const kinds = Array.isArray(state.options?.client_kinds) && state.options.client_kinds.length ? state.options.client_kinds : Object.keys(CLIENT_LABELS);
      const mayWrite = !!state.options?.may_write;
      return `<form class="fmapi-card fmapi-form" data-api-new-key novalidate>
        <h3>${H('form_title')}</h3>
        <div class="fmapi-field"><label for="fmapi-name">${H('form_name')}</label><input type="text" id="fmapi-name" name="name" maxlength="80" autocomplete="off" value="${esc(draft.name)}" placeholder="${esc(T('form_name_hint'))}"><span class="fmapi-muted">${H('form_name_hint')}</span></div>
        <fieldset class="fmapi-field" style="border:0;padding:0;margin:0"><legend class="fmapi-label" style="font-weight:600;font-size:13px;color:#344054;margin-bottom:6px">${H('form_client')}</legend>
          <div class="fmapi-clients">${kinds.map((kind) => `<label class="fmapi-choice"><input type="radio" name="client_kind" value="${esc(kind)}"${draft.client_kind === kind ? ' checked' : ''}><span>${esc(clientLabel(kind))}</span></label>`).join('')}</div>
        </fieldset>
        <fieldset class="fmapi-field" style="border:0;padding:0;margin:0"><legend class="fmapi-label" style="font-weight:600;font-size:13px;color:#344054;margin-bottom:6px">${H('form_access')}</legend>
          ${mayWrite ? `<div class="fmapi-access">
            <label class="fmapi-choice"><input type="radio" name="scope" value="read"${draft.scope !== 'read_write' ? ' checked' : ''}><span>${H('form_access_read')}<small>${H('form_access_read_hint')}</small></span></label>
            <label class="fmapi-choice"><input type="radio" name="scope" value="read_write"${draft.scope === 'read_write' ? ' checked' : ''}><span>${H('form_access_write')}<small>${H('form_access_write_hint')}</small></span></label>
          </div>` : `<p class="fmapi-muted" data-read-only-note>${H('form_access_read_only_note')}</p>`}
        </fieldset>
        <div class="fmapi-field"><label for="fmapi-days">${H('form_lifetime')}</label><select id="fmapi-days" name="days">${LIFETIMES.map((d) => `<option value="${d}"${Number(draft.days) === d ? ' selected' : ''}>${H('days_' + d)}</option>`).join('')}</select></div>
        ${state.formError ? `<p class="fmapi-error" role="alert">${esc(state.formError)}</p>` : ''}
        <div class="fmapi-form-actions"><button type="submit" class="fmapi-btn primary"${state.creating ? ' disabled' : ''}>${state.creating ? H('form_creating') : H('form_create')}</button><button type="button" class="fmapi-btn" data-action="cancel-new">${H('cancel')}</button></div>
      </form>`;
    }

    function codeHtml(code, id) {
      return `<div class="fmapi-code"><pre tabindex="0"><code>${esc(code)}</code></pre><button type="button" class="fmapi-btn small" data-action="copy" data-copy="${esc(id)}"><span>${H('copy')}</span></button></div>`;
    }

    function setupHtml(guide) {
      if (!guide) return '';
      return `<div class="fmapi-setup" data-setup="${esc(guide.id)}"><h4 style="font-size:14px;margin:0">${esc(guide.title)}</h4>${guide.steps.map((step, index) => `<div class="fmapi-step">${step.text ? `<p>${esc(step.text)}</p>` : ''}${step.code ? codeHtml(step.code, `${guide.id}:${index}`) : ''}</div>`).join('')}</div>`;
    }

    function createdHtml() {
      const created = state.created;
      const lib = setup();
      const input = { client: created.connection.client_kind, origin: origin(), key: created.key, name: created.connection.name };
      const guides = lib ? lib.setups(input) : [];
      const chosen = guides.filter((g, index) => index === 0 || g.client === created.connection.client_kind);
      const others = guides.filter((g) => !chosen.includes(g));
      return `<div class="fmapi-card fmapi-form" data-api-created>
        <h3>${esc(T('created_title', { name: created.connection.name }))}</h3>
        <div class="fmapi-once"><i class="fas fa-triangle-exclamation" aria-hidden="true" style="margin-top:3px"></i><span>${H('created_once')}</span></div>
        <div class="fmapi-field"><span class="fmapi-label">${H('key_label')}</span><div class="fmapi-secret"><code data-api-key>${esc(created.key)}</code><button type="button" class="fmapi-btn primary" data-action="copy" data-copy="key"><i class="fas fa-copy" aria-hidden="true"></i><span>${H('copy')}</span></button></div>
          <span class="fmapi-muted">${esc(T('expires_on', { date: day(created.connection.expires_at) }))}</span></div>
        ${chosen.map(setupHtml).join('')}
        ${others.length ? `<details class="fmapi-more"><summary>${H('setup_other')}</summary><div style="display:flex;flex-direction:column;gap:18px">${others.map(setupHtml).join('')}</div></details>` : ''}
        <div class="fmapi-form-actions"><button type="button" class="fmapi-btn" data-action="done">${H('done')}</button></div>
      </div>`;
    }

    function copyValue(id) {
      if (!state.created) return '';
      if (id === 'key') return state.created.key;
      const [guideId, index] = id.split(':');
      const lib = setup();
      const guide = lib ? lib.setups({ client: state.created.connection.client_kind, origin: origin(), key: state.created.key, name: state.created.connection.name }).find((g) => g.id === guideId) : null;
      return guide?.steps?.[Number(index)]?.code || '';
    }

    function render() {
      if (disposed) return;
      const o = state.options;
      let html = '';
      if (!o && !state.loadError) html = `<p class="fmapi-muted" role="status">${H('loading')}</p>`;
      else if (state.loadError) html = `<div class="fmapi-notice" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div><p>${esc(state.loadError)}</p><p style="margin-top:8px"><button type="button" class="fmapi-btn small" data-action="reload">${H('retry')}</button></p></div></div>`;
      else {
        html += rulesHtml();
        if (!o.enabled) html += `<div class="fmapi-notice" data-api-off><i class="fas fa-power-off" aria-hidden="true"></i><div><strong>${H('off_title')}</strong><p class="fmapi-muted">${H('off_text')}</p></div></div>`;
        else if (!o.may_connect && !o.is_admin) html += `<div class="fmapi-notice" data-api-denied><i class="fas fa-lock" aria-hidden="true"></i><div><strong>${H('denied_title')}</strong><p class="fmapi-muted">${H('denied_text')}</p></div></div>`;
        if (o.enabled && (o.may_connect || o.is_admin)) {
          html += `<div class="fmapi-head">${tabsHtml()}${state.view === 'mine' && o.may_connect && !state.draft && !state.created ? `<button type="button" class="fmapi-btn primary" data-action="new"><i class="fas fa-plus" aria-hidden="true"></i><span>${H('new_key')}</span></button>` : ''}</div>`;
          if (state.toast) html += `<p class="fmapi-toast" role="status" data-api-toast>${esc(state.toast)}</p>`;
          if (state.view === 'mine') {
            if (!o.may_connect) html += `<div class="fmapi-notice" data-api-denied><i class="fas fa-lock" aria-hidden="true"></i><div><strong>${H('denied_title')}</strong><p class="fmapi-muted">${H('denied_text')}</p></div></div>`;
            else {
              if (state.created) html += createdHtml();
              else if (state.draft) html += formHtml();
              html += state.mine ? tableHtml(state.mine, 'mine') : `<p class="fmapi-muted">${H('loading')}</p>`;
              html += `<div class="fmapi-card" data-connected-apps><h4>${H('apps_title')}</h4><p class="fmapi-muted">${H('apps_text')}</p></div>`;
            }
          } else {
            html += state.everyone ? tableHtml(state.everyone, 'everyone') : `<p class="fmapi-muted">${H('loading')}</p>`;
          }
        }
      }
      const focusName = host.contains(document.activeElement) && document.activeElement?.name === 'name';
      host.innerHTML = html;
      if (focusName || (state.draft && !state.draft.focused)) {
        const input = host.querySelector('#fmapi-name');
        if (input) { input.focus(); const len = input.value.length; try { input.setSelectionRange(len, len); } catch (_) { /* */ } }
        if (state.draft) state.draft.focused = true;
      }
    }

    function readDraft(form) {
      const data = new FormData(form);
      return { ...state.draft, name: String(data.get('name') || ''), client_kind: String(data.get('client_kind') || state.draft.client_kind), scope: String(data.get('scope') || 'read'), days: Number(data.get('days') || 90) };
    }

    async function revoke(id) {
      const list = state.view === 'everyone' ? state.everyone : state.mine;
      const connection = (list || []).find((c) => c.id === id);
      state.confirm = '';
      try {
        await request(orgId, `/connections/${encodeURIComponent(id)}`, 'DELETE');
        state.toast = T('revoked_toast', { name: connection?.name || '' });
        if (state.options.may_connect) state.mine = (await request(orgId, '/connections')).connections || [];
        if (state.view === 'everyone') state.everyone = (await request(orgId, '/connections?all=1')).connections || [];
      } catch (error) {
        state.toast = error?.message || T('revoke_failed');
      }
      render();
    }

    async function create(form) {
      state.draft = readDraft(form);
      if (!state.draft.name.trim()) { state.formError = T('form_name_required'); render(); return; }
      state.formError = ''; state.creating = true; render();
      try {
        const body = { name: state.draft.name.trim(), client_kind: state.draft.client_kind, scope: state.options.may_write && state.draft.scope === 'read_write' ? 'read_write' : 'read', days: state.draft.days };
        const result = await request(orgId, '/connections', 'POST', body);
        state.created = { key: result.key, connection: result.connection };
        state.draft = null; state.toast = '';
        state.mine = (await request(orgId, '/connections')).connections || [];
      } catch (error) {
        state.formError = error?.message || T('create_failed');
      }
      state.creating = false;
      render();
      if (state.created) host.querySelector('[data-api-created]')?.scrollIntoView?.({ block: 'nearest' });
    }

    function onClick(event) {
      const tab = event.target.closest('[data-settings-subtab-value]');
      if (tab && host.contains(tab) && String(tab.dataset.settingsSubtab || '').startsWith('api-agents:')) {
        const view = tab.dataset.settingsSubtabValue;
        if (view !== state.view) {
          state.view = view; state.confirm = ''; state.toast = '';
          if (view === 'everyone') { state.everyone = null; render(); loadEveryone(); } else render();
        }
        return;
      }
      const button = event.target.closest('[data-action]');
      if (!button || !host.contains(button)) return;
      const action = button.dataset.action;
      if (action === 'reload') load();
      else if (action === 'new') { state.draft = { name: '', client_kind: 'claude', scope: 'read', days: 90, focused: false }; state.created = null; state.formError = ''; state.toast = ''; render(); }
      else if (action === 'cancel-new') { state.draft = null; state.formError = ''; render(); }
      else if (action === 'done') { state.created = null; render(); }
      else if (action === 'revoke') { state.confirm = button.dataset.id; state.toast = ''; render(); host.querySelector('[data-action="revoke-no"]')?.focus(); }
      else if (action === 'revoke-no') { state.confirm = ''; render(); }
      else if (action === 'revoke-yes') revoke(button.dataset.id);
      else if (action === 'toggle-inactive') { const which = button.dataset.which; state.showInactive[which] = !state.showInactive[which]; render(); }
      else if (action === 'copy') copyText(copyValue(button.dataset.copy), button);
    }
    function onSubmit(event) {
      const form = event.target.closest('[data-api-new-key]');
      if (!form) return;
      event.preventDefault();
      create(form);
    }
    function onChange(event) {
      const form = event.target.closest('[data-api-new-key]');
      if (form && state.draft) state.draft = readDraft(form);
    }
    host.addEventListener('click', onClick);
    host.addEventListener('submit', onSubmit);
    host.addEventListener('change', onChange);
    host.addEventListener('input', onChange);
    const onLanguage = () => render();
    window.addEventListener('fm:language:updated', onLanguage);
    try { const language = window.PlatformLanguage; if (language && language.ensure) Promise.resolve(language.ensure([NS])).then(render, () => {}); } catch (_) { /* English */ }
    load();
    return {
      refresh: load,
      destroy() {
        disposed = true;
        host.removeEventListener('click', onClick);
        host.removeEventListener('submit', onSubmit);
        host.removeEventListener('change', onChange);
        host.removeEventListener('input', onChange);
        window.removeEventListener('fm:language:updated', onLanguage);
      }
    };
  }

  window.FirstMateApiAgents = { mount, STRINGS };
})();

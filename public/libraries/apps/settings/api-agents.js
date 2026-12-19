/* public/libraries/apps/settings/api-agents.js
 *
 * window.FirstMateApiAgents: Settings › API & agents (docs/architecture/api-access.md, "Credentials").
 *
 * One page (GP-647): a short line on what a connected agent may and may not do (the detail is in each chip's tooltip),
 * then one list of keys and connections. A person sees their own; an administrator (manage_company_users) sees every
 * connection of the organization in the same list, with whose it is, and may revoke any. Keys are made from the same
 * page (shown once, with a ready setup for the chosen agent).
 *
 * Whether someone may connect is the server's answer (`/connections/options`): the organization switch
 * `platform.api_access` and the permissions `connect_api` / `connect_api_write`. When they may not, the page says who
 * to ask instead of hiding. OAuth connections ("Connect" in claude.ai, ChatGPT and other hosted clients) appear in the
 * same list with `credential_kind: "oauth"`.
 *
 * The setup text for each agent comes from window.FirstMateAgentSetup (libraries/api-access/agent-setup.js), shared
 * with the API documentation. Every string is in STRINGS (namespace `api-access`). Colours are the `--fm-*` tokens
 * and the brand (docs/architecture/color-scheme.md). The layout follows the pane's own width (container queries),
 * never the screen's.
 */
(function () {
  'use strict';
  const NS = 'api-access';
  const STRINGS = {
    loading: 'Loading…',
    load_failed: 'This page could not be loaded. Try again.',
    retry: 'Try again',
    summary_text: 'Give Claude, ChatGPT, Cursor or your own program a key. It works as you, with your permissions.',
    chip_reads: 'Reads what you can',
    chip_changes: 'Makes changes if the key allows',
    chip_no_messages: 'No texts, emails or calls',
    chip_no_signatures: 'No signature requests',
    chip_no_money: 'No payments or payroll',
    chip_no_secrets: 'Never sees passwords or card numbers',
    can_as_you: 'It acts as you, with your permissions. It never sees or does more than you can.',
    can_read_everything: 'It can read everything you may read: projects, contacts, schedules, documents, and transactions, pay and payroll when your role shows them.',
    can_write: 'With a key that can make changes, it can update records the way you would. Each change shows in history as made by the agent.',
    cannot_messages: 'Send texts, emails or calls.',
    cannot_documents: 'Send documents for signature.',
    cannot_money: 'Take or refund payments, or change payments and payroll.',
    cannot_secrets: 'Receive passwords, secrets, tokens, or card and bank account numbers.',
    off_title: 'The FirstMate API is turned off',
    off_text: 'Your organization has connecting agents turned off. Ask an administrator if you need it.',
    denied_title: 'Your role cannot connect agents',
    denied_text: 'Ask an administrator to give you the “Connect agents and apps” permission in People › Roles & access.',
    list_title: 'Keys and connections',
    list_scope_all: 'Everyone in your organization',
    new_key: 'New key',
    empty_title: 'No keys yet',
    empty_text: 'Make one for each agent or program you connect. Apps connected with a “Connect” button show here too.',
    none_active: 'No active keys or connections.',
    col_name: 'Name',
    col_person: 'Person',
    col_client: 'Agent',
    col_access: 'Access',
    col_created: 'Created',
    col_expires: 'Expires',
    col_last_used: 'Last used',
    person_you: 'You',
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
  const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.fmapi{container-type:inline-size;container-name:fmapi;display:flex;flex-direction:column;gap:20px;color:var(--fm-text,#101828);font-size:14px;line-height:1.45}
.fmapi *{box-sizing:border-box}
.fmapi h3{margin:0;font-size:16px;font-weight:650;color:var(--fm-text,#101828)}
.fmapi h4{margin:0;font-size:14px;font-weight:650;color:var(--fm-text,#101828)}
.fmapi p{margin:0}
.fmapi .fmapi-muted{color:var(--fm-text-3,#667085);font-size:13px}
.fmapi .fmapi-card{border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;padding:20px;background:var(--fm-surface,#fff)}
.fmapi .fmapi-summary{display:flex;gap:14px;align-items:flex-start}
.fmapi .fmapi-summary-icon{flex:0 0 auto;width:40px;height:40px;border-radius:10px;display:none;place-items:center;background:var(--fm-brand-soft,rgba(217,48,37,.10));color:var(--primary-readable,var(--primary,#d93025));font-size:17px}
.fmapi .fmapi-summary-body{display:flex;flex-direction:column;gap:12px;min-width:0}
.fmapi .fmapi-summary-text{color:var(--fm-text-2,#344054)}
.fmapi .fmapi-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmapi .fmapi-chip{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 10px 3px 8px;font-size:12px;font-weight:600;line-height:1.5;border:1px solid transparent;cursor:default}
.fmapi .fmapi-chip i{font-size:11px}
.fmapi .fmapi-chip.yes{background:var(--fm-success-soft,#ecfdf3);border-color:var(--fm-success-line,#abefc6);color:var(--fm-success,#067647)}
.fmapi .fmapi-chip.no{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
.fmapi .fmapi-chip.no i{color:var(--fm-danger,#b42318)}
.fmapi .fmapi-notice{display:flex;gap:12px;align-items:flex-start;border:1px solid var(--fm-warning-line,#fedf89);background:var(--fm-warning-soft,#fffaeb);border-radius:12px;padding:14px 16px}
.fmapi .fmapi-notice>i{color:var(--fm-warning,#b54708);margin-top:3px}
.fmapi .fmapi-notice strong{display:block;margin-bottom:2px}
.fmapi .fmapi-section{display:flex;flex-direction:column;gap:12px}
.fmapi .fmapi-head{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;min-height:36px}
.fmapi .fmapi-head-title{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;min-width:0}
.fmapi .fmapi-count{display:inline-block;min-width:22px;text-align:center;border-radius:999px;padding:0 7px;font-size:12px;font-weight:650;line-height:20px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
.fmapi .fmapi-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);border-radius:8px;padding:7px 14px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;min-height:36px;white-space:nowrap}
.fmapi .fmapi-btn:hover{background:var(--fm-hover,rgba(16,24,40,.04))}
.fmapi .fmapi-btn:disabled{opacity:.55;cursor:default}
.fmapi .fmapi-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmapi .fmapi-btn.primary:hover{filter:brightness(.95)}
.fmapi .fmapi-btn.danger{color:var(--fm-danger,#b42318);border-color:var(--fm-danger-line,#fecdca)}
.fmapi .fmapi-btn.danger:hover{background:var(--fm-danger-soft,#fef3f2)}
.fmapi .fmapi-btn.danger.solid{background:#d92d20;border-color:#d92d20;color:#fff}
.fmapi .fmapi-btn.small{padding:4px 10px;min-height:30px;font-size:12px}
.fmapi .fmapi-table{display:flex;flex-direction:column;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;overflow:hidden;background:var(--fm-surface,#fff)}
.fmapi .fmapi-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 12px;padding:14px 16px;border-top:1px solid var(--fm-border,#e4e7ec);align-items:center}
.fmapi .fmapi-row:first-child{border-top:0}
.fmapi .fmapi-row.header{display:none;background:var(--fm-surface-2,#f8fafc);color:var(--fm-text-3,#667085);font-size:12px;font-weight:600;padding-top:10px;padding-bottom:10px}
.fmapi .fmapi-row.inactive .fmapi-name,.fmapi .fmapi-row.inactive .fmapi-cell{color:var(--fm-text-4,#98a2b3)}
.fmapi .fmapi-cell{min-width:0;overflow-wrap:anywhere;color:var(--fm-text-2,#344054);font-size:13px}
.fmapi .fmapi-cell.fmapi-main{grid-column:1}
.fmapi .fmapi-cell.fmapi-actions{grid-column:2;grid-row:1;display:flex;justify-content:flex-end}
.fmapi .fmapi-cell.fmapi-meta{grid-column:1/-1;display:none}
.fmapi .fmapi-meta-line{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:4px 14px;color:var(--fm-text-3,#667085);font-size:12px}
.fmapi .fmapi-name{display:block;font-weight:600;color:var(--fm-text,#101828);font-size:14px}
.fmapi .fmapi-sub{display:block;color:var(--fm-text-3,#667085);font-size:12px;margin-top:1px}
.fmapi .fmapi-prefix{font-family:${MONO};font-size:11.5px}
.fmapi .fmapi-pill{display:inline-block;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:600;line-height:1.6;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
.fmapi .fmapi-pill.write{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
.fmapi .fmapi-pill.off{color:var(--fm-text-4,#98a2b3)}
.fmapi .fmapi-confirm{grid-column:1/-1;display:flex;flex-direction:column;gap:8px;border:1px solid var(--fm-danger-line,#fecdca);background:var(--fm-danger-soft,#fef3f2);border-radius:10px;padding:12px 14px}
.fmapi .fmapi-confirm p{font-size:13px;color:var(--fm-text-2,#344054)}
.fmapi .fmapi-confirm-actions{display:flex;gap:8px;flex-wrap:wrap}
.fmapi .fmapi-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:32px 20px}
.fmapi .fmapi-empty>i{font-size:22px;color:var(--fm-text-4,#98a2b3);margin-bottom:4px}
.fmapi .fmapi-empty p{max-width:440px}
.fmapi .fmapi-empty .fmapi-btn{margin-top:8px}
.fmapi .fmapi-form{display:flex;flex-direction:column;gap:18px}
.fmapi .fmapi-field{display:flex;flex-direction:column;gap:6px;border:0;padding:0;margin:0;min-width:0}
.fmapi .fmapi-label,.fmapi .fmapi-field>label{font-weight:600;font-size:13px;color:var(--fm-text-2,#344054);padding:0;margin:0 0 2px}
.fmapi input[type=text],.fmapi select{font:inherit;font-size:14px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;padding:8px 10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);width:100%;max-width:420px;min-height:38px}
.fmapi .fmapi-clients{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;max-width:640px}
.fmapi .fmapi-choice{display:flex;align-items:flex-start;gap:8px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;padding:10px 12px;cursor:pointer;background:var(--fm-surface,#fff);font-size:13px;color:var(--fm-text,#101828)}
.fmapi .fmapi-choice.checked{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px var(--primary,#d93025) inset;background:var(--fm-brand-soft,rgba(217,48,37,.10))}
.fmapi .fmapi-choice input{margin:2px 0 0;accent-color:var(--primary,#d93025)}
.fmapi .fmapi-choice small{display:block;color:var(--fm-text-3,#667085);font-size:12px;margin-top:2px}
.fmapi .fmapi-access{display:grid;grid-template-columns:1fr;gap:8px;max-width:640px}
.fmapi .fmapi-error{color:var(--fm-danger,#b42318);font-size:13px}
.fmapi .fmapi-form-actions{display:flex;gap:8px;flex-wrap:wrap}
.fmapi .fmapi-secret{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}
.fmapi .fmapi-secret code{flex:1 1 260px;min-width:0;font-family:${MONO};font-size:13px;background:var(--fm-surface-2,#f8fafc);color:var(--fm-text,#101828);border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;padding:8px 10px;overflow-wrap:anywhere;user-select:all}
.fmapi .fmapi-once{display:flex;gap:8px;align-items:flex-start;color:var(--fm-warning,#b54708);background:var(--fm-warning-soft,#fffaeb);border:1px solid var(--fm-warning-line,#fedf89);border-radius:10px;padding:10px 12px;font-size:13px}
.fmapi .fmapi-once i{margin-top:3px}
.fmapi .fmapi-setup{display:flex;flex-direction:column;gap:10px}
.fmapi .fmapi-step{display:flex;flex-direction:column;gap:6px}
.fmapi .fmapi-step p{font-size:13px;color:var(--fm-text-2,#344054)}
.fmapi .fmapi-code{position:relative}
.fmapi .fmapi-code pre{margin:0;background:#101828;color:#f2f4f7;border-radius:10px;padding:12px 14px;padding-right:76px;font-family:${MONO};font-size:12.5px;line-height:1.5;overflow-x:auto;white-space:pre}
.fmapi .fmapi-code .fmapi-btn{position:absolute;top:8px;right:8px;background:#1d2939;border-color:#344054;color:#f2f4f7}
.fmapi .fmapi-code .fmapi-btn:hover{background:#344054}
.cx .fmapi .fmapi-code pre{background:var(--fm-surface-2,#f8fafc);color:var(--ls-text,#101828);padding:14px 80px 14px 12px;white-space:pre-wrap;overflow-wrap:anywhere}
.cx .fmapi .fmapi-code .ls-btn{background:var(--fm-surface,#fff);color:var(--ls-text,#101828);border-color:var(--fm-border-strong,#d0d5dd)}
.cx .fmapi .fmapi-code .ls-btn:hover{background:var(--fm-hover,#f2f4f7)}
.cx .fmapi [data-agent-client]{max-width:100%;width:100%}
.cx .fmapi .cx-card{margin-bottom:0}
.fmapi details.fmapi-more>summary{cursor:pointer;font-weight:600;font-size:13px;color:var(--fm-text-2,#344054)}
.fmapi details.fmapi-more[open]>summary{margin-bottom:10px}
.fmapi .fmapi-more-body{display:flex;flex-direction:column;gap:18px}
.fmapi .fmapi-toast{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--fm-success,#067647)}
.fmapi .fmapi-toast.error{color:var(--fm-danger,#b42318)}
.fmapi .fmapi-link{align-self:flex-start;background:none;border:0;padding:0;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.fmapi .fmapi-link:hover{text-decoration:underline}
@container fmapi (min-width:560px){
  .fmapi .fmapi-summary-icon{display:grid}
  .fmapi .fmapi-clients{grid-template-columns:repeat(3,minmax(0,1fr))}
  .fmapi .fmapi-access{grid-template-columns:1fr 1fr}
}
@container fmapi (min-width:900px){
  .fmapi .fmapi-row{grid-template-columns:minmax(170px,2.2fr) minmax(90px,1fr) minmax(140px,1.2fr) minmax(90px,1fr) minmax(90px,1fr) 96px}
  .fmapi .fmapi-row.with-person{grid-template-columns:minmax(160px,2fr) minmax(110px,1.3fr) minmax(90px,1fr) minmax(140px,1.2fr) minmax(90px,1fr) minmax(90px,1fr) 96px}
  .fmapi .fmapi-row.header{display:grid}
  .fmapi .fmapi-cell.fmapi-main,.fmapi .fmapi-cell.fmapi-actions{grid-column:auto;grid-row:auto}
  .fmapi .fmapi-cell.fmapi-meta{display:block;grid-column:auto}
  .fmapi .fmapi-meta-line{display:none}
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
    // One list: the person's own connections, or every connection of the organization for an administrator.
    const state = { options: null, list: null, creating: false, created: null, confirm: '', showInactive: false, toast: null, formError: '', draft: null, loadError: '' };
    let disposed = false;
    host.classList.add('fmapi');
    host.setAttribute('data-api-agents', '');

    const origin = () => String(options?.origin || window.location.origin);
    const setup = () => window.FirstMateAgentSetup;
    const everyone = () => !!state.options?.is_admin;
    const readList = async () => (await request(orgId, everyone() ? '/connections?all=1' : '/connections')).connections || [];

    async function load() {
      state.loadError = '';
      render();
      try {
        const opts = await request(orgId, '/connections/options');
        state.options = opts;
        state.list = opts.enabled && (opts.may_connect || opts.is_admin) ? await readList() : [];
      } catch (error) {
        state.loadError = error?.message || T('load_failed');
      }
      render();
    }

    function summaryHtml() {
      const chip = (yes, icon, key, tip) => `<span class="fmapi-chip ${yes ? 'yes' : 'no'}" title="${esc(T(tip))}"><i class="fas ${icon}" aria-hidden="true"></i>${H(key)}</span>`;
      return `<div class="fmapi-card fmapi-summary" data-api-intro>
        <div class="fmapi-summary-icon" aria-hidden="true"><i class="fas fa-robot"></i></div>
        <div class="fmapi-summary-body">
          <p class="fmapi-summary-text" title="${esc(T('can_as_you'))}">${H('summary_text')}</p>
          <div class="fmapi-chips" data-api-rules>
            ${chip(true, 'fa-check', 'chip_reads', 'can_read_everything')}
            ${chip(true, 'fa-check', 'chip_changes', 'can_write')}
            ${chip(false, 'fa-xmark', 'chip_no_messages', 'cannot_messages')}
            ${chip(false, 'fa-xmark', 'chip_no_signatures', 'cannot_documents')}
            ${chip(false, 'fa-xmark', 'chip_no_money', 'cannot_money')}
            ${chip(false, 'fa-xmark', 'chip_no_secrets', 'cannot_secrets')}
          </div>
        </div>
      </div>`;
    }

    function noticeHtml(kind, icon, title, text) {
      return `<div class="fmapi-notice" data-api-${kind}><i class="fas ${icon}" aria-hidden="true"></i><div><strong>${H(title)}</strong><p class="fmapi-muted">${H(text)}</p></div></div>`;
    }

    function statusOf(connection) {
      if (connection.revoked_at) return 'revoked';
      if (!connection.active || connection.expires_at <= Date.now()) return 'expired';
      return 'active';
    }
    const isMine = (connection) => !!state.options && connection.user_id === state.options.user_id;

    function rowHtml(connection, withPerson) {
      const status = statusOf(connection);
      const active = status === 'active';
      const access = connection.scope === 'read_write' ? `<span class="fmapi-pill write">${H('access_read_write')}</span>` : `<span class="fmapi-pill">${H('access_read')}</span>`;
      const client = connection.credential_kind === 'oauth' ? `${esc(clientLabel(connection.client_kind))} · ${H('kind_oauth')}` : esc(clientLabel(connection.client_kind));
      const expires = status === 'revoked' ? `<span class="fmapi-pill off">${H('status_revoked')}</span>` : status === 'expired' ? `<span class="fmapi-pill off">${H('status_expired')}</span>` : esc(day(connection.expires_at));
      const lastUsed = connection.last_used_at ? esc(day(connection.last_used_at)) : H('never_used');
      const person = isMine(connection) ? T('person_you') : connection.person_name || '—';
      const confirming = state.confirm === connection.id;
      const confirmText = !isMine(connection) && connection.person_name ? T('revoke_confirm_other', { person: connection.person_name }) : T('revoke_confirm_text');
      const created = `${T('col_created')} ${day(connection.created_at)}`;
      // Narrow panes show one line of facts under the name instead of columns.
      const meta = [withPerson ? esc(person) : '', client, access, `${H('col_last_used')}: ${lastUsed}`, status === 'active' ? `${H('col_expires')}: ${expires}` : expires].filter(Boolean).map((part) => `<span>${part}</span>`).join('');
      return `<div class="fmapi-row${withPerson ? ' with-person' : ''}${active ? '' : ' inactive'}" role="row" data-connection="${esc(connection.id)}" data-status="${status}"${isMine(connection) ? ' data-mine' : ''}>
        <div class="fmapi-cell fmapi-main" role="cell"><span class="fmapi-name">${esc(connection.name)}</span><span class="fmapi-sub" title="${esc(created)}">${connection.prefix ? `<span class="fmapi-prefix">${esc(connection.prefix)}…</span>` : esc(created)}</span></div>
        ${withPerson ? `<div class="fmapi-cell fmapi-meta" role="cell" data-person>${esc(person)}</div>` : ''}
        <div class="fmapi-cell fmapi-meta" role="cell">${client}</div>
        <div class="fmapi-cell fmapi-meta" role="cell">${access}</div>
        <div class="fmapi-cell fmapi-meta" role="cell">${lastUsed}</div>
        <div class="fmapi-cell fmapi-meta" role="cell">${expires}</div>
        <div class="fmapi-cell fmapi-actions" role="cell">${active && !confirming ? `<button type="button" class="ls-btn fmapi-btn danger small" data-action="revoke" data-id="${esc(connection.id)}" aria-label="${esc(T('revoke'))} ${esc(connection.name)}">${H('revoke')}</button>` : ''}</div>
        <div class="fmapi-meta-line" aria-hidden="true">${meta}</div>
        ${confirming ? `<div class="fmapi-confirm" role="alertdialog" aria-label="${esc(T('revoke_confirm_title', { name: connection.name }))}">
          <strong>${esc(T('revoke_confirm_title', { name: connection.name }))}</strong>
          <p>${esc(confirmText)}</p>
          <div class="fmapi-confirm-actions"><button type="button" class="ls-btn fmapi-btn danger solid small" data-action="revoke-yes" data-id="${esc(connection.id)}">${H('revoke_yes')}</button><button type="button" class="ls-btn fmapi-btn small" data-action="revoke-no">${H('cancel')}</button></div>
        </div>` : ''}
      </div>`;
    }

    function newKeyButton() {
      return `<button type="button" class="ls-btn fmapi-btn primary" data-action="new"><i class="fas fa-plus" aria-hidden="true"></i><span>${H('new_key')}</span></button>`;
    }
    const mayMake = () => !!state.options?.may_connect && !state.draft && !state.created;

    function listHtml() {
      const list = state.list || [];
      const withPerson = everyone();
      const activeOnes = list.filter((c) => statusOf(c) === 'active');
      const inactive = list.length - activeOnes.length;
      const shown = state.showInactive ? list : activeOnes;
      // Nothing to show (or only revoked and expired ones, folded): the empty state, with the button in it.
      const empty = !shown.length;
      const toggle = inactive ? `<button type="button" class="fmapi-link" data-action="toggle-inactive">${state.showInactive ? H('hide_inactive') : H('show_inactive', { count: inactive })}</button>` : '';
      const head = `<div class="cx-card-head fmapi-head"><div class="fmapi-head-title"><h3>${H('list_title')}</h3>${activeOnes.length ? `<span class="fmapi-count" data-api-count>${activeOnes.length}</span>` : ''}${withPerson ? `<span class="fmapi-muted">${H('list_scope_all')}</span>` : ''}</div>${mayMake() && !empty ? newKeyButton() : ''}</div>`;
      if (empty) {
        return `<section class="fmapi-section" data-connections>${head}<div class="fmapi-table"><div class="fmapi-empty" data-api-empty><i class="fas fa-key" aria-hidden="true"></i><h4>${H(list.length ? 'none_active' : 'empty_title')}</h4><p class="fmapi-muted">${H('empty_text')}</p>${mayMake() ? newKeyButton() : ''}</div></div>${toggle}</section>`;
      }
      const header = `<div class="fmapi-row header${withPerson ? ' with-person' : ''}" role="row"><div role="columnheader">${H('col_name')}</div>${withPerson ? `<div role="columnheader">${H('col_person')}</div>` : ''}<div role="columnheader">${H('col_client')}</div><div role="columnheader">${H('col_access')}</div><div role="columnheader">${H('col_last_used')}</div><div role="columnheader">${H('col_expires')}</div><div></div></div>`;
      return `<section class="fmapi-section" data-connections>${head}<div class="fmapi-table" role="table">${header}${shown.map((c) => rowHtml(c, withPerson)).join('')}</div>${toggle}</section>`;
    }

    function formHtml() {
      const draft = state.draft;
      const kinds = Array.isArray(state.options?.client_kinds) && state.options.client_kinds.length ? state.options.client_kinds : Object.keys(CLIENT_LABELS);
      const mayWrite = !!state.options?.may_write;
      const choice = (name, value, checked, body) => `<label class="fmapi-choice${checked ? ' checked' : ''}"><input type="radio" name="${name}" value="${esc(value)}"${checked ? ' checked' : ''}><span>${body}</span></label>`;
      return `<form class="fmapi-card fmapi-form" data-api-new-key novalidate>
        <h3>${H('form_title')}</h3>
        <div class="fmapi-field"><label for="fmapi-name">${H('form_name')}</label><input type="text" id="fmapi-name" name="name" maxlength="80" autocomplete="off" value="${esc(draft.name)}" placeholder="${esc(T('form_name_hint'))}"></div>
        <fieldset class="fmapi-field"><legend class="fmapi-label">${H('form_client')}</legend>
          <div class="fmapi-clients">${kinds.map((kind) => choice('client_kind', kind, draft.client_kind === kind, esc(clientLabel(kind)))).join('')}</div>
        </fieldset>
        <fieldset class="fmapi-field"><legend class="fmapi-label">${H('form_access')}</legend>
          ${mayWrite ? `<div class="fmapi-access">
            ${choice('scope', 'read', draft.scope !== 'read_write', `${H('form_access_read')}<small>${H('form_access_read_hint')}</small>`)}
            ${choice('scope', 'read_write', draft.scope === 'read_write', `${H('form_access_write')}<small>${H('form_access_write_hint')}</small>`)}
          </div>` : `<p class="fmapi-muted" data-read-only-note>${H('form_access_read_only_note')}</p>`}
        </fieldset>
        <div class="fmapi-field"><label for="fmapi-days">${H('form_lifetime')}</label><select id="fmapi-days" name="days">${LIFETIMES.map((d) => `<option value="${d}"${Number(draft.days) === d ? ' selected' : ''}>${H('days_' + d)}</option>`).join('')}</select></div>
        ${state.formError ? `<p class="fmapi-error" role="alert">${esc(state.formError)}</p>` : ''}
        <div class="fmapi-form-actions"><button type="submit" class="ls-btn fmapi-btn primary"${state.creating ? ' disabled' : ''}>${state.creating ? H('form_creating') : H('form_create')}</button><button type="button" class="ls-btn fmapi-btn" data-action="cancel-new">${H('cancel')}</button></div>
      </form>`;
    }

    function codeHtml(code, id) {
      return `<div class="fmapi-code"><pre tabindex="0"><code>${esc(code)}</code></pre><button type="button" class="ls-btn fmapi-btn small" data-action="copy" data-copy="${esc(id)}"><span>${H('copy')}</span></button></div>`;
    }

    function setupHtml(guide) {
      if (!guide) return '';
      return `<div class="fmapi-setup" data-setup="${esc(guide.id)}"><h4>${esc(guide.title)}</h4>${guide.steps.map((step, index) => `<div class="fmapi-step">${step.text ? `<p>${esc(step.text)}</p>` : ''}${step.code ? codeHtml(step.code, `${guide.id}:${index}`) : ''}</div>`).join('')}</div>`;
    }

    function createdHtml() {
      const created = state.created;
      const lib = setup();
      const input = { client: created.connection.client_kind, origin: origin(), key: created.key, name: created.connection.name };
      const guides = lib ? lib.setups(input) : [];
      const chosen = guides.filter((g, index) => index === 0 || g.client === created.connection.client_kind);
      const others = guides.filter((g) => !chosen.includes(g));
      return `<div class="fmapi-card fmapi-form" data-api-created data-fmr-ignore>
        <h3>${esc(T('created_title', { name: created.connection.name }))}</h3>
        <div class="fmapi-once"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${H('created_once')}</span></div>
        <div class="fmapi-field"><span class="fmapi-label">${H('key_label')}</span><div class="fmapi-secret"><code data-api-key>${esc(created.key)}</code><button type="button" class="ls-btn fmapi-btn primary" data-action="copy" data-copy="key"><i class="fas fa-copy" aria-hidden="true"></i><span>${H('copy')}</span></button></div>
          <span class="fmapi-muted">${esc(T('expires_on', { date: day(created.connection.expires_at) }))}</span></div>
        ${chosen.map(setupHtml).join('')}
        ${others.length ? `<details class="fmapi-more"><summary>${H('setup_other')}</summary><div class="fmapi-more-body">${others.map(setupHtml).join('')}</div></details>` : ''}
        <div class="fmapi-form-actions"><button type="button" class="ls-btn fmapi-btn" data-action="done">${H('done')}</button></div>
      </div>`;
    }

    let selected = 'codex';
    const guides = () => setup().installs({ origin: origin() });
    const steps = guide => {
      const instructions = [...guide.steps, ...guide.signIn];
      if (guide.id === 'codex') return [
        { ...instructions[0], text: 'Run this in your terminal, then sign in to FirstMate in your browser.' },
        { ...instructions[1], text: 'If the browser does not open, run this command.' }
      ];
      if (guide.id === 'claude-code') return [
        { ...instructions[0], text: 'Run this in the project where you use Claude Code.' },
        { text: 'In Claude Code, type /mcp, choose firstmate, then Authenticate. Sign in to FirstMate and choose Allow.' }
      ];
      return instructions;
    };
    function guideHtml() {
      const { card, item } = options.ui;
      const clients = guides();
      const guide = clients.find(g => g.id === selected);
      const pick = `<select class="ls-btn" data-agent-client aria-label="AI assistant">${clients.map(g => `<option value="${esc(g.id)}"${selected === g.id ? ' selected' : ''}>${esc(g.title)}</option>`).join('')}</select>`;
      const instructions = steps(guide).map((step, i) => `<div class="fmapi-step"><p>${esc(step.text)}</p>${step.code ? codeHtml(step.code, 'install:' + i) : ''}${step.link ? `<a class="ls-btn" href="${esc(step.link)}">Add to Cursor</a>` : ''}</div>`).join('');
      return card('Connect an assistant', [
        item({ title: 'Sign in with FirstMate', text: 'Start with read-only access. Approve changes only if you need them.', wide: true, side: pick }),
        `<div class="cx-item"><div class="cx-item-text fmapi-setup" data-install="${selected}">${instructions}</div></div>`,
        item({ title: 'MCP server URL', text: esc(setup().mcpUrl(origin())), side: '<button type="button" class="ls-btn" data-action="copy" data-copy="server"><span>Copy</span></button>' })
      ]);
    }

    function copyValue(id) {
      if (id === 'server') return setup().mcpUrl(origin());
      if (id.startsWith('install:')) return steps(guides().find(g => g.id === selected))[Number(id.split(':')[1])]?.code || '';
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
      else if (state.loadError) html = `<div class="fmapi-notice" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div><p>${esc(state.loadError)}</p><p style="margin-top:8px"><button type="button" class="ls-btn fmapi-btn small" data-action="reload">${H('retry')}</button></p></div></div>`;
      else {
        if (options.ui) {
          const active = (state.list || []).filter(c => isMine(c) && statusOf(c) === 'active').length;
          options.ui.panel.set({
            status: active ? ['active', 'Connected'] : null,
            meta: 'Manage access for AI assistants and programs.',
            actions: '<button type="button" class="ls-btn" data-agent-refresh>Refresh</button>'
          });
          options.ui.panel.root.querySelector('[data-agent-refresh]').onclick = load;
          if (o.enabled && mayMake()) html += guideHtml();
        } else html += summaryHtml();
        if (!o.enabled) html += noticeHtml('off', 'fa-power-off', 'off_title', 'off_text');
        else {
          if (!o.may_connect) html += noticeHtml('denied', 'fa-lock', 'denied_title', 'denied_text');
          if (state.created) html += createdHtml();
          else if (state.draft) html += formHtml();
          if (state.toast) html += `<p class="fmapi-toast${state.toast.error ? ' error' : ''}" role="status" data-api-toast><i class="fas ${state.toast.error ? 'fa-circle-exclamation' : 'fa-circle-check'}" aria-hidden="true"></i>${esc(state.toast.text)}</p>`;
          if (o.may_connect || o.is_admin) html += state.list ? listHtml() : `<p class="fmapi-muted">${H('loading')}</p>`;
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
      const connection = (state.list || []).find((c) => c.id === id);
      state.confirm = '';
      try {
        await request(orgId, `/connections/${encodeURIComponent(id)}`, 'DELETE');
        state.toast = { text: T('revoked_toast', { name: connection?.name || '' }) };
        state.list = await readList();
      } catch (error) {
        state.toast = { text: error?.message || T('revoke_failed'), error: true };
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
        state.draft = null; state.toast = null;
        state.list = await readList();
      } catch (error) {
        state.formError = error?.message || T('create_failed');
      }
      state.creating = false;
      render();
      if (state.created) host.querySelector('[data-api-created]')?.scrollIntoView?.({ block: 'nearest' });
    }

    function onClick(event) {
      const button = event.target.closest('[data-action]');
      if (!button || !host.contains(button)) return;
      const action = button.dataset.action;
      if (action === 'reload') load();
      else if (action === 'new') { state.draft = { name: '', client_kind: 'claude', scope: 'read', days: 90, focused: false }; state.created = null; state.formError = ''; state.toast = null; render(); }
      else if (action === 'cancel-new') { state.draft = null; state.formError = ''; render(); }
      else if (action === 'done') { state.created = null; render(); }
      else if (action === 'revoke') { state.confirm = button.dataset.id; state.toast = null; render(); host.querySelector('[data-action="revoke-no"]')?.focus(); }
      else if (action === 'revoke-no') { state.confirm = ''; render(); }
      else if (action === 'revoke-yes') revoke(button.dataset.id);
      else if (action === 'toggle-inactive') { state.showInactive = !state.showInactive; render(); }
      else if (action === 'copy') copyText(copyValue(button.dataset.copy), button);
    }
    function onSubmit(event) {
      const form = event.target.closest('[data-api-new-key]');
      if (!form) return;
      event.preventDefault();
      create(form);
    }
    function onChange(event) {
      if (event.target.matches('[data-agent-client]')) {
        if (event.target.value === selected) return;
        selected = event.target.value;
        render();
        host.querySelector('[data-agent-client]')?.focus();
        return;
      }
      const form = event.target.closest('[data-api-new-key]');
      if (!form || !state.draft) return;
      state.draft = readDraft(form);
      // The chosen card is marked with a class, not :has() (frontend performance).
      if (event.target.type === 'radio') form.querySelectorAll(`input[name="${event.target.name}"]`).forEach((input) => input.closest('.fmapi-choice')?.classList.toggle('checked', input.checked));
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

  async function connected(orgId) {
    const { connections } = await request(orgId, '/connections');
    return connections.some(c => c.active && !c.revoked_at && c.expires_at > Date.now());
  }
  window.FirstMateApiAgents = { mount, connected, STRINGS };
})();

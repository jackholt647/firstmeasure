/* public/libraries/message-editor/message-editor.js
 *
 * The one editor for a text, an email and the other short messages a company writes (docs/architecture/message-editor.md).
 * It draws the message as the customer gets it, a phone bubble or the email with the company's look, and the person types
 * in that. The same editor has two sizes: the message and one row of icons inside a panel, a dialog or a widget; opened
 * large, the editor frame (EF.workspace, kind `message`) around it.
 *
 *   FirstMateMessageEditor.mount(host, options) -> handle
 *     channels    ['sms'], ['email'], ['sms','email'] (a switch; `switcher: false` when the place has its own, `channel` the
 *                 first shown), ['portal'] (a card), ['post'] (a social post),
 *                 ['line'] (one line with values in it, such as what a to-do says)
 *     value       { body } | { subject, body } | { title, body, button }; with two channels { sms: {…}, email: {…} }
 *     fields      instead of value: the place's own hidden inputs, same shape. They are read once and written, with an
 *                 `input` event, when the person changes something. An untouched message is never written.
 *     variables   what this message's sender can fill: keys, or { key, label?, sample?, link?, as? }. Nothing else
 *                 is offered. `as` names what a sender means by a key: a blast's company_name is the 'customer_company'.
 *     samples     whose values are shown: [{ id, name, address?, values }]; else a sample customer (`sample` names another
 *                 one) and the real contacts
 *     tail        (channel, words) => what the sender adds after them, drawn dimmed and counted; refresh() draws it again
 *     source      the frame's source when opened large (name, state, …)
 *     key         which message this is (`appointment_confirmation`, a template's id): its own conversation with the
 *                 assistant. Without one, the conversation is about this opening only.
 *     frame       it fills the host as the large editor at once, for a place that is an editor's screen (Templates' Messages
 *                 tab): the frame's back ({ label, run }) and tab, and the row's note, actions, menu. Nothing over the page
 *     max, label, footer, look, compact: false (no large), disabled, assistant: false (the place has its own way to be filled), onChange(value, { channel, field }), onSample(who, i)
 *   handle: element, value, channel, setChannel, set(value), apply(draft), setSamples(list, index), setDisabled, refresh(), context(),
 *           hold() (before the place moves it; what it returns puts the caret back), focus(field), openLarge(), close(), destroy()
 *
 *   FirstMateMessageEditor.picture(host, options) -> { set(value), destroy() }: the message as it arrives, small, to look at
 *   FirstMateMessageEditor.places: what a message FirstMate sends by itself can be filled with, the same in its settings and
 *                                  in the Messages tab: template(), feedback(), confirmation(), onMyWay(), visitReminder(), visitChange(id), reminder(id)
 *
 * Saved text stays the text each place stores (message-format.js). A key is never shown: a value is one chip with what
 * it says for the sample customer.
 */
(function (root) {
  'use strict';
  if (root.FirstMateMessageEditor) return;
  const doc = root.document, F = () => root.FMMessageFormat, EF = () => root.FirstMateEditorFrame;
  const NS = 'message-editor';
  const L = (key, text, values) => root.PlatformLanguage?.text?.(NS, key, text, values) ?? text.replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all);
  const esc = (value) => F().escapeHtml(value);
  const text = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const EASE = 'cubic-bezier(.22,.8,.24,1)', JOIN = '\ufeff', LEAVE = 220;

  // ------------------------------------------------------------- what there is
  /** What a kind of message is made of. rich: links, buttons and pictures; count: a carrier's parts. */
  const CHANNELS = {
    sms: { icon: 'fa-message', label: () => L('text', 'Text'), fields: ['body'], count: true, max: 1600 },
    email: { icon: 'fa-envelope', label: () => L('email', 'Email'), fields: ['subject', 'body'], rich: true, max: 20000 },
    portal: { icon: 'fa-window-maximize', label: () => L('portal', 'Portal'), fields: ['title', 'body', 'button'] },
    post: { icon: 'fa-share-nodes', label: () => L('post', 'Post'), fields: ['body'] },
    line: { icon: 'fa-i-cursor', label: () => L('line', 'One line'), fields: ['title'] }
  };
  const FIELDS = {
    subject: { line: true, label: () => L('subject', 'Subject'), max: 300 }, title: { line: true, label: () => L('headline', 'Headline') },
    button: { line: true, plain: true, label: () => L('button_words', 'Button') }, body: { label: () => L('message', 'Message') }
  };
  /** One name for each value, the names documents use (documents/variables/fields.ts), whatever a sender calls it. */
  const VALUES = {
    first_name: () => L('v_first_name', 'First name'), customer_first_name: () => L('v_first_name', 'First name'), last_name: () => L('v_last_name', 'Last name'),
    name: () => L('v_customer_name', 'Customer name'), customer_name: () => L('v_customer_name', 'Customer name'), company_name: () => L('v_company_name', 'Company name'), customer_company: () => L('v_customer_company', 'Customer company'),
    project_name: () => L('v_project', 'Project title'), project_title: () => L('v_project', 'Project title'), phone: () => L('v_phone', 'Customer phone'), sender_name: () => L('v_sender', 'Your name'),
    appointment_time: () => L('v_appointment_time', 'Appointment time'), appointment_summary: () => L('v_appointment', 'Appointment'), appointment_list: () => L('v_appointments', 'All appointments'),
    link: () => L('v_link', 'Feedback link'), confirm_link: () => L('v_confirm_link', 'Confirmation link'), portal_link: () => L('v_portal_link', 'Portal link')
  };
  const humanize = (key) => { const words = String(key).replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); return words ? words[0].toUpperCase() + words.slice(1) : L('value', 'Value'); };
  const brand = (given) => {
    const theme = obj(root.Portal?.currentTheme || root.__APP?.theme), css = root.getComputedStyle?.(doc.documentElement);
    const look = { name: text(theme.name || theme.company_name || obj(root.Portal?.org).name) || L('your_company', 'Your company'), logo: text(theme.logo || theme.logo_url), primary: text(theme.primary || css?.getPropertyValue('--primary')) };
    return { ...look, ...obj(given), ...(ourName ? { name: ourName } : {}) };
  };
  // What the senders sign with is the organization's name; the page's theme may have a branch's. Read once a page.
  let ourName = '', namedBy = null;
  const readName = () => namedBy ||= Promise.resolve(root.PlatformAPI?.orgs?.get?.(orgId())).then((answer) => { ourName = text(obj(answer?.organization).name); }).catch(() => {}).then(() => { if (!ourName) namedBy = null; });
  const person = (contact = {}) => {
    const name = text(contact.name) || text(`${text(contact.first_name)} ${text(contact.last_name)}`), parts = name.split(/\s+/);
    return { first: text(contact.first_name) || parts[0] || '', last: text(contact.last_name) || parts.slice(1).join(' '), name, phone: text(contact.phone), email: text(contact.email), company: text(contact.company_name || contact.company) };
  };
  const PERSON = { first_name: 'first', customer_first_name: 'first', last_name: 'last', name: 'name', customer_name: 'name', phone: 'phone', customer_company: 'company' };
  const sampleCustomer = () => ({ id: '', name: L('sample_name', 'Alex Rivera'), phone: '(555) 010-0142', email: 'alex@example.com' });

  // ------------------------------------------------------- the page's assistant
  /** The page's assistant knows the message on the screen and may write in it; with several, the newest that shows. */
  const beside = [];
  function besideAssistant(handle, seen) {
    const A = root.PlatformAssistant;
    if (!A?.provideContext || !A?.watchTurns) return () => {};
    const entry = { handle, seen };
    beside.push(entry);
    if (beside.length === 1) {
      const current = () => beside.filter((one) => one.seen()).at(-1)?.handle;
      const stops = [A.provideContext('open_message', () => current()?.context().open_message), A.watchTurns((phase, message) => {
        if (phase !== 'done') return;
        const written = (Array.isArray(message?.data?.renders) ? message.data.renders : []).find((render) => render?.type === 'agentic_widget' && render.widget === 'message' && render.set);
        if (written) current()?.take(written.set);
      })];
      beside.stop = () => stops.forEach((stop) => stop?.());
    }
    return () => { const at = beside.indexOf(entry); if (at >= 0) beside.splice(at, 1); if (!beside.length) { beside.stop?.(); beside.stop = null; } };
  }

  // ------------------------------------------------------------------ look
  function styles() {
    if (doc.getElementById('fmme-css')) return;
    const style = doc.createElement('style');
    style.id = 'fmme-css';
    style.textContent = `
.fmme{--me-accent:var(--primary-readable,var(--primary,#1570ef));container:fmme/inline-size;display:flex;flex-direction:column;min-width:0;color:var(--fm-app-text,var(--fm-text,#101828));font-size:14px;line-height:1.45;text-align:left}
.fmme *{box-sizing:border-box}
.fmme[data-light]{--fm-surface:#fff;--fm-surface-3:#f2f4f7;--fm-text:#101828;--fm-app-text:#101828;--fm-text-3:#667085;--fm-border:#e4e7ec;--fm-hover:#f2f4f7;--me-accent:var(--primary,#1570ef)}
.fmme-stage{min-width:0;display:flex;flex-direction:column}
.fmme-field{min-width:0;outline:none;white-space:pre-wrap;overflow-wrap:anywhere;cursor:text;caret-color:currentColor;-webkit-user-modify:read-write}
.fmme-field[aria-readonly=true]{cursor:default}
/* The hint takes its own lines, and the caret still stands at its start. */
.fmme-field[data-empty]{display:flow-root}
.fmme-field[data-empty]::before{content:attr(data-placeholder);float:left;width:100%;margin-right:-100%;pointer-events:none;opacity:.5}
.fmme-field[data-line]{white-space:pre-wrap;overflow:hidden}
/* A value: what it says for the sample customer. Marked, so it reads as one thing that changes. */
.fmme-chip{display:inline;border-radius:5px;padding:1px 3px;margin:0 -1px;background:color-mix(in srgb,currentColor 11%,transparent);box-decoration-break:clone;-webkit-box-decoration-break:clone;cursor:pointer;user-select:all;-webkit-user-select:all;transition:background .15s,box-shadow .15s}
.fmme-chip:hover,.fmme-chip.is-open{background:color-mix(in srgb,currentColor 20%,transparent)}
.fmme-chip.is-empty{font-style:italic;opacity:.65}
.fmme-chip.is-link{text-decoration:underline;text-underline-offset:2px}
.fmme-chip.is-unknown{box-shadow:inset 0 0 0 1.5px #dc6803}
.fmme-atom{cursor:pointer;user-select:all;-webkit-user-select:all;border-radius:4px;transition:box-shadow .15s}
.fmme-atom:hover,.fmme-atom.is-open{box-shadow:0 0 0 2px color-mix(in srgb,var(--me-accent) 45%,transparent)}
/* The message is in the reader's own letters, not the portal's. */
.fmme :is(.fmme-bubble,.fmme-bubble *,.fmme-mail,.fmme-mail *){font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}
/* A text, as it arrives. */
.fmme-text{display:flex;flex-direction:column;align-items:flex-start;min-width:0;padding:2px 0 0 7px}
.fmme-bubble{position:relative;max-width:min(100%,440px);min-width:min(220px,100%);padding:9px 14px 10px;border-radius:19px;background:color-mix(in srgb,var(--fm-app-text,var(--fm-text,#101828)) 10%,var(--fm-surface,#fff));color:var(--fm-app-text,var(--fm-text,#101828));font-size:15.5px;line-height:1.36;transition:box-shadow .18s}
.fmme-bubble::after{content:"";position:absolute;left:-6px;bottom:0;width:16px;height:17px;background:inherit;clip-path:path("M16 0C16 9 11 16 0 17C4 14 6 10 6 4V0Z")}
.fmme-bubble:focus-within,.fmme-card:focus-within,.fmme-mail:focus-within{box-shadow:0 0 0 2px color-mix(in srgb,var(--me-accent) 40%,transparent)}
.fmme-bubble .fmme-field{min-height:21px}
.fmme-tail{white-space:pre-wrap;overflow-wrap:anywhere;opacity:.55}.fmme-mail .fmme-tail{margin-top:14px}
/* An email: paper, light in dark mode too. */
.fmme-mail{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;overflow:hidden;background:#fff;color:#101828;transition:box-shadow .18s}
.fmme-mail-top{padding:11px 16px;border-bottom:1px solid #eaecf0;display:grid;gap:3px;color:#101828}
.fmme-mail-top .fmme-field{font-size:15.5px;font-weight:700;line-height:1.35}
.fmme-mail-who{display:flex;align-items:center;gap:7px;min-width:0;color:#667085;font-size:12px}
.fmme-mail-who b{color:#344054;font-weight:650}.fmme-mail-who span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmme .fmme-mail-page{padding:16px 12px}
@container fmme (max-width:520px){.fmme .fmme-mail-page{padding:0!important}.fmme .fmme-mail-card{border-radius:0!important;padding:18px 16px 22px!important}}
.fmme-mail-card .fmme-field{min-height:74px}
.fmme-mail-card a,.fmme-mail-card img{cursor:pointer}
/* A card in the portal, a post. */
.fmme-card{display:grid;gap:7px;justify-items:start;padding:15px 16px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);transition:box-shadow .18s}
.fmme-card .fmme-field{width:100%}.fmme-card [data-field=title]{font-size:16px;font-weight:750}.fmme-card [data-field=body]{min-height:20px}
.fmme-card [data-field=button]{width:auto;min-width:64px;min-height:36px;margin-top:4px;padding:8px 16px;border-radius:9px;background:var(--primary,#1570ef);color:var(--on-primary,#fff);font-weight:700}
.fmme-post-who{display:flex;align-items:center;gap:9px;font-weight:700;font-size:13.5px}.fmme-post-who img,.fmme-post-who i{width:30px;height:30px;border-radius:50%;object-fit:contain;background:var(--fm-surface-3,#f2f4f7);display:grid;place-items:center;font-style:normal;font-size:13px}
.fmme-card[data-post] [data-field=body]{min-height:92px}
.fmme-card.is-line{padding:8px 12px;border-radius:9px;border-color:var(--fm-border-strong,#d0d5dd)}.fmme-card.is-line [data-field=title]{font-size:13.5px;font-weight:400}
/* One row of icons. */
.fmme-row{display:flex;align-items:center;gap:2px;min-width:0;padding-top:6px;color:var(--fm-text-3,#667085)}
.fmme-tool{appearance:none;flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:32px;height:32px;padding:0 8px;border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:650;cursor:pointer;transition:background .15s,color .15s,opacity .15s}
.fmme-tool:hover:not([disabled]),.fmme-tool[aria-expanded=true]{background:var(--fm-hover,#f2f4f7);color:var(--fm-app-text,var(--fm-text,#101828))}
.fmme-tool[aria-pressed=true]{background:color-mix(in srgb,var(--me-accent) 14%,transparent);color:var(--me-accent)}
.fmme-tool[disabled]{opacity:.4;cursor:default}.fmme-tool[hidden]{display:none}
.fmme-tool:focus-visible,.fmme-pop :is(button,input):focus-visible{outline:2px solid var(--me-accent);outline-offset:1px}
.fmme-braces{font:700 13px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:1px}
.fmme-gap{flex:1 1 0;min-width:4px}
.fmme-who{min-width:0;flex:0 1 auto}.fmme-who span{min-width:0;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmme-count{flex:none;padding:0 6px;font-size:12px;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}
.fmme-count.is-more{color:var(--fm-warning,#b54708)}.fmme-count.is-over{color:var(--fm-danger,#d92d20)}
@container fmme (max-width:380px){.fmme-who span{display:none}}
.fmme.is-disabled .fmme-row{opacity:.55;pointer-events:none}
.fmme-glow{animation:fmme-glow 1.7s ease-out}@keyframes fmme-glow{0%,35%{box-shadow:0 0 0 4px color-mix(in srgb,var(--me-accent) 45%,transparent)}100%{box-shadow:0 0 0 12px transparent}}
/* What opens over it: choosing a value, a link's words and address, the sample customer. */
.fmme-pop{position:fixed;z-index:2147483600;box-sizing:border-box;width:264px;max-width:calc(100vw - 20px);max-height:min(330px,60vh);display:flex;flex-direction:column;padding:6px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 12px 32px rgba(16,24,40,.2);font:500 13.5px/1.35 inherit;font-family:inherit;opacity:0;transform:translateY(-6px) scale(.98);transform-origin:var(--me-from,top left);transition:opacity .16s ease,transform .2s ${EASE};pointer-events:none}
.fmme-pop *{box-sizing:border-box}
.fmme-pop.is-open{opacity:1;transform:none;pointer-events:auto}
.fmme-list{overflow:auto;overscroll-behavior:contain;min-height:0}
.fmme-pop button{appearance:none;font:inherit;color:inherit;border:0;background:transparent;cursor:pointer}
.fmme-opt{display:flex;align-items:center;gap:10px;width:100%;min-height:36px;padding:5px 10px;border-radius:9px;text-align:left}
.fmme-opt b{flex:none;max-width:60%;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmme-opt small{flex:1;min-width:0;font-size:12px;color:var(--fm-text-3,#667085);text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmme-opt:hover,.fmme-opt.is-on{background:var(--fm-hover,#f2f4f7)}
.fmme-opt.is-danger{color:var(--fm-danger,#d92d20)}.fmme-opt>i{width:16px;text-align:center;color:var(--fm-text-3,#667085)}.fmme-opt.is-danger>i{color:inherit}
.fmme-none{padding:12px 10px;color:var(--fm-text-3,#667085)}
.fmme-pop hr{border:0;border-top:1px solid var(--fm-border,#eef0f3);margin:5px 4px;width:auto}
.fmme-form{display:grid;gap:8px;padding:6px}
.fmme-pop input{width:100%;height:38px;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:14px}
.fmme-pop input[aria-invalid=true]{border-color:var(--fm-danger,#d92d20)}
.fmme-pick{display:flex;flex-wrap:wrap;gap:6px}.fmme-pick button{min-height:32px;padding:0 11px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;font-weight:600}.fmme-pick button[aria-pressed=true]{border-color:var(--me-accent);color:var(--me-accent)}
.fmme-foot{display:flex;align-items:center;gap:6px}.fmme-foot span{flex:1}
.fmme-foot button{height:34px;min-width:34px;padding:0 12px;border-radius:10px;font-weight:700}.fmme-foot button:hover{background:var(--fm-hover,#f2f4f7)}
.fmme-pop .fmme-foot .is-main{background:var(--primary,#1570ef);color:var(--on-primary,#fff)}.fmme-pop .fmme-foot .is-main:hover{filter:brightness(.94)}
/* Opened large. */
.fmme-large{position:fixed;inset:0;z-index:2147483400;display:flex;flex-direction:column;background:var(--fm-bg,var(--fm-surface-2,#f4f5f7));color:var(--fm-text,#101828);padding:env(safe-area-inset-top,0) env(safe-area-inset-right,0) env(safe-area-inset-bottom,0) env(safe-area-inset-left,0);opacity:0;transform:translateY(14px) scale(.985);transition:opacity .2s ease,transform .28s ${EASE};pointer-events:none}
.fmme-large.is-open{opacity:1;transform:none;pointer-events:auto}
.fmme-large-host{flex:1;min-height:0;min-width:0}
.fmme-desk{flex:1;min-height:0;overflow:auto;display:flex;justify-content:center;padding:22px 4px 30px}
.fmme[data-size=large]{width:100%;max-width:760px;margin:0 0 auto;flex:none}
.fmme[data-size=large][data-channel=sms],.fmme[data-size=large][data-channel=portal]{max-width:390px}
.fmme-phone-top{display:none}
.fmme[data-size=large] .fmme-text{min-height:min(620px,64vh);padding:0 16px 26px 22px;border:9px solid #1d2939;border-radius:44px;background:var(--fm-surface,#fff);justify-content:flex-start;gap:16px}
.fmme[data-size=large] .fmme-phone-top{display:grid;justify-items:center;gap:5px;align-self:stretch;margin:0 -16px 0 -22px;padding:20px 12px 12px;border-bottom:1px solid var(--fm-border,#e4e7ec);font-size:12px;font-weight:650}
.fmme-face{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;overflow:hidden;background:var(--fm-surface-3,#e4e7ec);font-size:17px;font-weight:750}.fmme-face img{width:100%;height:100%;object-fit:contain;background:#fff}
.fmme[data-size=large] .fmme-mail-card .fmme-field{min-height:240px}
/* A picture of it, for a card: the same message, smaller, with nothing to press. */
.fmme[data-size=card]{--me-scale:.62;width:calc(100%/var(--me-scale));transform:scale(var(--me-scale));transform-origin:0 0;pointer-events:none;user-select:none}
.fmme[data-size=card]:is([data-channel=sms],[data-channel=portal]){--me-scale:.8}
.fmme[data-size=card] :is(.fmme-chip,.fmme-chip:hover){background:none;box-shadow:none;padding:0;margin:0}
.fmme[data-size=card] .fmme-field{min-height:0;cursor:inherit}.fmme[data-size=card] .fmme-field[data-empty]::before{content:none}
.fmme[data-size=card] .fmme-bubble{min-width:56px;min-height:41px;background:var(--fm-surface,#fff)}
.fmme[data-size=card] .fmme-mail{border-color:transparent;border-radius:12px 12px 0 0}
.fmme[data-size=card] .fmme-mail-top .fmme-field{font-size:18px}
.efr-tools .fmme-row{padding:0}.efr-tools .fmme-tool{height:34px}
.efr-tools .fmme-who span{max-width:120px}@container efr (max-width:760px){.efr-tools .fmme-who span{display:none}}
.fmme-on .efr-pop{z-index:2147483600}
@media (prefers-reduced-motion:reduce){.fmme-pop,.fmme-large,.fmme-tool,.fmme-chip,.fmme-bubble,.fmme-glow{transition:none!important;animation:none!important}}
@media (pointer:coarse){.fmme-tool{min-width:38px;height:38px}.fmme-pop input{font-size:16px}}
@container fmme (max-width:350px){.fmme-tool{min-width:0;flex:0 1 38px;padding:0 4px}}
@container efr (max-width:520px){.efr-tools .fmme-row{gap:0}.efr-tools .fmme-tool{flex:0 1 auto;width:36px;min-width:0;padding:0}.efr-tools .fmme-gap{display:none}}
`;
    doc.head.append(style);
  }

  /** In the dark, a place that still draws a white card (docs/architecture/color-scheme.md) gets the light colours on it. */
  function onLight(el) {
    let light = false;
    if (doc.documentElement.dataset.fmTheme === 'dark') for (let at = el.parentElement; at; at = at.parentElement) {
      const [r, g, b, a = 1] = (root.getComputedStyle(at).backgroundColor.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number);
      if (a > .5) { light = r + g + b > 480; break; }
    }
    el.toggleAttribute('data-light', light);
  }

  // ------------------------------------------------------------------ popover
  let openPop = null;
  /** One popover at a time. anchor: an element or () => rect. build(el, close) fills it. keep: typing stays in the message. */
  function popover(anchor, build, { keep = false, label = '', onClose } = {}) {
    const was = openPop?.anchor;
    openPop?.close();
    if (was === anchor && typeof anchor !== 'function') return null;
    const el = doc.createElement('div');
    el.className = 'fmme-pop';
    el.setAttribute('role', keep ? 'listbox' : 'dialog');
    if (label) el.setAttribute('aria-label', label);
    const rect = () => typeof anchor === 'function' ? anchor() : anchor.getBoundingClientRect();
    const place = () => {
      const at = rect(), view = root.visualViewport, high = view ? view.height + view.offsetTop : root.innerHeight, tall = el.offsetHeight, up = at.bottom + tall + 12 > high && at.top > tall + 12;
      el.style.left = `${Math.round(Math.max(10, Math.min(at.left, root.innerWidth - el.offsetWidth - 10)))}px`;
      el.style.top = `${Math.round(up ? at.top - tall - 6 : Math.max(10, Math.min(at.bottom + 6, high - tall - 10)))}px`;
      el.style.setProperty('--me-from', `${up ? 'bottom' : 'top'} left`);
    };
    const inside = (target) => el.contains(target) || (typeof anchor !== 'function' && anchor.contains(target));
    const away = (event) => { if (!inside(event.target)) pop.close(); };
    const key = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); pop.close(true); } };
    const scrolled = (event) => { if (!el.contains(event.target)) place(); };
    const pop = { anchor, el, place, close(back) {
      if (openPop !== pop) return;
      openPop = null;
      root.removeEventListener('pointerdown', away, true); root.removeEventListener('keydown', key, true); root.removeEventListener('scroll', scrolled, true); root.removeEventListener('resize', place);
      if (typeof anchor !== 'function') { anchor.setAttribute?.('aria-expanded', 'false'); anchor.classList?.remove('is-open'); if (back && anchor.isConnected) anchor.focus?.({ preventScroll: true }); }
      el.classList.remove('is-open');
      setTimeout(() => el.remove(), LEAVE);
      onClose?.();
    } };
    openPop = pop;
    // The portal's own "outside" and focus handling must not see it as leaving the dialog the message is in.
    for (const type of ['pointerdown', 'mousedown', 'click', 'focusin']) el.addEventListener(type, (event) => event.stopPropagation());
    if (keep) el.addEventListener('mousedown', (event) => event.preventDefault());
    build(el, pop.close);
    doc.body.append(el);
    place();
    el.getBoundingClientRect();
    el.classList.add('is-open');
    if (typeof anchor !== 'function') { anchor.setAttribute?.('aria-expanded', 'true'); if (anchor.classList?.contains('fmme-chip') || anchor.classList?.contains('fmme-atom')) anchor.classList.add('is-open'); }
    root.addEventListener('pointerdown', away, true); root.addEventListener('keydown', key, true); root.addEventListener('scroll', scrolled, true); root.addEventListener('resize', place);
    return pop;
  }
  const option = (name, note, run, { icon = '', danger = false, on = false } = {}) => {
    const button = doc.createElement('button');
    button.type = 'button'; button.className = `fmme-opt${danger ? ' is-danger' : ''}${on ? ' is-on' : ''}`; button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(on));
    button.innerHTML = `${icon ? `<i class="fas ${icon}" aria-hidden="true"></i>` : ''}<b>${esc(name)}</b>${note ? `<small>${esc(note)}</small>` : ''}`;
    button.addEventListener('click', run);
    return button;
  };

  // ------------------------------------------------------------- text and page
  // A field shows the stored text with a chip for each value and one item for each link, button and picture. Positions
  // count characters of the stored text, so the page and the text are the same thing seen twice.
  const isAtom = (node) => node?.nodeType === 1 && node.dataset.raw !== undefined;
  const isEnd = (node) => node?.nodeName === 'BR' && node.dataset.end !== undefined;
  const joined = (value) => value.split(JOIN).join('');
  /** The text a field shows, up to a point in it when one is given. */
  function readField(el, stop) {
    let out = '', done = false;
    const visit = (node) => {
      if (done) return;
      if (stop && node === stop.node && node.nodeType === 3) { out += joined(node.data.slice(0, stop.offset)); done = true; return; }
      if (node.nodeType === 3) { out += joined(node.data).replace(/\r\n?/g, '\n'); return; }
      if (node.nodeType !== 1) return;
      if (isAtom(node)) { if (stop && node.contains(stop.node)) { if (stop.offset) out += node.dataset.raw; done = true; return; } out += node.dataset.raw; return; }
      if (node.nodeName === 'BR') { if (!isEnd(node)) out += '\n'; return; }
      if (node !== el && /^(DIV|P|LI)$/.test(node.nodeName) && out && !out.endsWith('\n')) out += '\n';
      [...node.childNodes].some((child, at) => { if (stop && node === stop.node && at === stop.offset) done = true; if (!done) visit(child); return done; });
      if (stop && node === stop.node) done = true;
    };
    visit(el);
    return out;
  }
  function selectionIn(el) {
    const selection = root.getSelection();
    if (!selection?.rangeCount || !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) return null;
    const range = selection.getRangeAt(0);
    return [readField(el, { node: range.startContainer, offset: range.startOffset }).length, readField(el, { node: range.endContainer, offset: range.endOffset }).length];
  }
  function pointAt(el, offset) {
    let left = offset, last = null;
    for (const node of el.childNodes) {
      if (node.nodeType === 3) {
        const size = joined(node.data).length;
        if (left <= size) {
          let at = 0;
          while (at < node.data.length && (left > 0 || node.data[at] === JOIN)) { if (node.data[at] !== JOIN) left -= 1; at += 1; }
          return [node, at];
        }
        left -= size; last = [node, node.data.length];
      } else if (isAtom(node)) { left -= node.dataset.raw.length; if (left < 0) return [el, [...el.childNodes].indexOf(node) + 1]; }
    }
    return last && left <= 0 ? last : [el, el.childNodes.length];
  }
  function select(el, [from, to]) {
    const range = doc.createRange();
    range.setStart(...pointAt(el, from)); range.setEnd(...pointAt(el, to));
    const selection = root.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
  }

  // ------------------------------------------------------------------ the editor
  function mount(host, options = {}) {
    styles();
    const channels = (Array.isArray(options.channels) && options.channels.length ? options.channels : ['sms']).filter((id) => CHANNELS[id]);
    const several = channels.length > 1, switcher = several && options.switcher !== false, many = (all, id) => several ? obj(obj(all)[id]) : obj(all);
    const variables = new Map((options.variables || []).map((entry) => typeof entry === 'string' ? { key: entry } : entry).map((entry) => [entry.key, { ...entry, label: text(entry.label) || VALUES[entry.as || entry.key]?.() || humanize(entry.key), link: entry.link ?? /(^|_)(link|url)$/.test(entry.key) }]));
    const listeners = new Set(), surfaces = new Set();
    const messageKey = text(options.key).replace(/[^a-z0-9_.:-]+/gi, '-').replace(/^[^a-z0-9]+/i, '').slice(0, 120) || `once.${Math.random().toString(36).slice(2, 12)}`;
    let channel = channels.includes(options.channel) ? options.channel : channels[0], disabled = options.disabled === true, destroyed = false, active = null, large = null, uploading = false;
    let samples = [], sampleAt = 0, past = [], future = [], lastEdit = { at: 0, field: '' };

    // What is stored. `raw` is exactly that; `text` is the same with one kind of line break, which is what a page can show.
    const store = {};
    const inputOf = (id, name) => many(options.fields, id)[name] || null;
    const hold = (raw) => { const stored = String(raw ?? ''); return { raw: stored, text: stored.replace(/\r\n?/g, '\n'), first: stored, crlf: /\r\n/.test(stored) && !/(^|[^\r])\n/.test(stored) }; };
    for (const id of channels) {
      store[id] = {};
      for (const name of CHANNELS[id].fields) store[id][name] = hold(inputOf(id, name) ? inputOf(id, name).value : typeof options.value === 'string' && name === 'body' ? options.value : many(options.value, id)[name]);
    }
    const at = (name, id = channel) => store[id][name];
    const valueOf = (id) => Object.fromEntries(CHANNELS[id].fields.map((name) => [name, at(name, id).raw]));
    const value = () => several ? Object.fromEntries(channels.map((id) => [id, valueOf(id)])) : valueOf(channel);
    const maxOf = (name, id = channel) => Number(obj(options.max)[name] ?? (typeof options.max === 'number' && name === 'body' ? options.max : 0)) || FIELDS[name].max || (name === 'body' && CHANNELS[id].max) || 100000;
    const rich = (name) => CHANNELS[channel].rich === true && name === 'body' && options.rich !== false;
    const pictures = () => options.pictures !== false;

    // ---- whose values are shown
    const firstSample = () => ({ ...sampleCustomer(), ...obj(options.sample) });
    function setList(list, index = 0) {
      samples = Array.isArray(list) && list.length ? list : [firstSample()];
      sampleAt = Math.max(0, Math.min(index, samples.length - 1));
    }
    setList(options.samples);
    const sample = () => samples[sampleAt] || samples[0];
    /** What a value says for the sample customer; undefined when nothing fills it. */
    function said(key) {
      const entry = variables.get(key), who = sample(), given = obj(who.values);
      if (Object.prototype.hasOwnProperty.call(given, key)) return text(given[key]);
      if (!entry) return undefined;
      if (entry.sample !== undefined) return text(typeof entry.sample === 'function' ? entry.sample(who) : entry.sample);
      const means = entry.as || key;
      if (PERSON[means]) return person(who)[PERSON[means]];
      if (means === 'company_name') return brand(options.look).name;
      return '';
    }
    const labelOf = (key) => variables.get(key)?.label || VALUES[key]?.() || humanize(key);
    const shortLink = (url) => url.replace(/^https?:\/\/(www\.)?/, '');
    const filled = (name, id = channel) => F().fill(at(name, id).text, said);
    const tail = () => text(options.tail?.(channel, filled('body')));

    // ---- drawing one field
    function atomEl(part, style) {
      const el = doc.createElement(part.type === 'picture' ? 'img' : part.type === 'value' ? 'span' : 'span');
      el.contentEditable = 'false';
      el.dataset.raw = part.raw; el.dataset.kind = part.type;
      if (part.type === 'value') {
        const known = variables.has(part.key) || options.size === 'card', words = said(part.key), link = variables.get(part.key)?.link;
        el.className = `fmme-chip${link ? ' is-link' : ''}${known ? words ? '' : ' is-empty' : ' is-unknown'}`;
        el.textContent = words ? link ? shortLink(words) : words : labelOf(part.key);
        el.title = known ? words ? labelOf(part.key) : L('empty_value', '{value}: empty for this customer', { value: labelOf(part.key) }) : L('unknown_value', '{value} is not filled in here', { value: labelOf(part.key) });
        return el;
      }
      el.className = 'fmme-atom';
      const words = F().fill(part.label, said);
      if (part.type === 'picture') { el.src = F().fill(part.url, said); el.alt = words; el.style.cssText = style.picture; el.title = words || L('picture', 'Picture'); return el; }
      el.textContent = words;
      el.style.cssText = part.type === 'button' ? style.button : style.link;
      el.title = shortLink(F().fill(part.url, (key) => variables.get(key)?.label));
      return el;
    }
    function drawField(el) {
      const name = el.dataset.field, stored = at(name).text, style = F().styles(brand(options.look)), nodes = [];
      const parts = FIELDS[name].plain ? stored ? [{ type: 'text', raw: stored }] : [] : F().parse(stored, { rich: rich(name) });
      parts.forEach((part, index) => {
        if (part.type === 'text') { nodes.push(doc.createTextNode(part.raw)); return; }
        // A caret can only stand in text, so an item always has some on both sides.
        if (parts[index - 1]?.type !== 'text' || /\n$/.test(parts[index - 1].raw)) nodes.push(doc.createTextNode(JOIN));
        nodes.push(atomEl(part, style));
        if (parts[index + 1]?.type !== 'text' || /^\n/.test(parts[index + 1].raw)) nodes.push(doc.createTextNode(JOIN));
      });
      if (!nodes.length) nodes.push(doc.createTextNode(''));
      if (!stored || stored.endsWith('\n')) { const end = doc.createElement('br'); end.dataset.end = ''; nodes.push(end); }
      el.replaceChildren(...nodes);
      el.normalize();
      dress(el);
    }
    function dress(el) {
      const empty = !at(el.dataset.field).text;
      if (el.hasAttribute('data-empty') !== empty) el.toggleAttribute('data-empty', empty);
    }

    // ---- changing it
    const snapshot = () => ({ channel, store: Object.fromEntries(channels.map((id) => [id, Object.fromEntries(CHANNELS[id].fields.map((name) => [name, at(name, id).text]))])), caret: active?.isConnected ? [active.dataset.field, selectionIn(active)] : null });
    function remember(field, typing) {
      const now = Date.now();
      if (!typing || lastEdit.field !== field || now - lastEdit.at > 900) { past.push(snapshot()); if (past.length > 200) past.shift(); }
      lastEdit = { at: typing ? now : 0, field };
      future = [];
    }
    function put(name, next, id = channel) {
      const entry = at(name, id);
      if (entry.text === next) return false;
      entry.text = next;
      entry.raw = next === entry.first.replace(/\r\n?/g, '\n') ? entry.first : entry.crlf ? next.replace(/\n/g, '\r\n') : next;
      const input = inputOf(id, name);
      if (input) { input.value = entry.raw; input.dispatchEvent(new Event('input', { bubbles: true })); }
      options.onChange?.(value(), { channel: id, field: name });
      return true;
    }
    /** Every copy on screen follows, except the field the browser has just changed itself. */
    function follow(except) {
      for (const surface of surfaces) surface.refresh(except);
      for (const listener of listeners) listener();
    }
    const fits = (name, next) => next.length <= maxOf(name) || next.length <= at(name).text.length;
    /** Replaces part of a field with text and leaves the caret after it. */
    function replace(el, [from, to], words, { typing = false, caret } = {}) {
      const name = el.dataset.field, now = at(name).text;
      if (FIELDS[name].line) words = words.replace(/\s*\n\s*/g, ' ');
      const next = now.slice(0, from) + words + now.slice(to);
      if (next === now) return false;
      if (!fits(name, next)) { shake(el); return false; }
      remember(name, typing);
      put(name, next);
      follow();
      const spot = caret ?? from + words.length;
      select(el, [spot, spot]);
      return true;
    }
    function shake(el) { const count = el.closest('.fmme')?.querySelector('.fmme-count'); count?.animate?.([{ transform: 'none' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'none' }], { duration: 180 }); }
    function step(from, to) {
      const back = from.pop();
      if (!back) return;
      to.push(snapshot());
      lastEdit = { at: 0, field: '' };
      if (back.channel !== channel) switchTo(back.channel);
      for (const id of channels) for (const name of CHANNELS[id].fields) put(name, back.store[id][name], id);
      follow();
      const [name, caret] = back.caret || [], el = name && active?.closest('.fmme')?.querySelector(`[data-field=${name}]`);
      if (el && caret) { el.focus({ preventScroll: true }); select(el, caret.map((spot) => Math.min(spot, at(name).text.length))); }
    }
    const undo = () => step(past, future), redo = () => step(future, past);

    /** After the browser changed a field: read it back, and draw it again only when it is not what the text would draw. */
    function typed(el) {
      const name = el.dataset.field, before = at(name).text;
      let next = readField(el);
      const caret = selectionIn(el);
      if (FIELDS[name].line) next = next.replace(/\n/g, ' ');
      if (next === before) return;
      if (!fits(name, next)) { drawField(el); const spot = Math.max(0, Math.min(before.length, (caret?.[0] ?? 0) - (next.length - before.length))); select(el, [spot, spot]); shake(el); return; }
      remember(name, true);
      put(name, next);
      const parts = FIELDS[name].plain ? [] : F().parse(next, { rich: rich(name) }).filter((part) => part.type !== 'text').map((part) => part.raw).join('\n');
      const drawn = [...el.childNodes], same = !drawn.some((node) => node.nodeType === 1 && !isAtom(node) && !isEnd(node)) && drawn.filter(isAtom).map((node) => node.dataset.raw).join('\n') === String(parts);
      if (!same || !next || /\n$/.test(next)) { drawField(el); if (caret) select(el, caret); } else dress(el);
      follow(el);
      choosing?.typed();
    }

    // ---- choosing a value where the caret is
    let choosing = null;
    const shown = (query) => { const want = query.toLowerCase(); return [...variables.values()].filter((entry) => !want || entry.label.toLowerCase().includes(want) || entry.key.toLowerCase().includes(want)); };
    function valueOptions(list, entries, run, on = 0) {
      list.replaceChildren(...entries.map((entry, index) => { const words = said(entry.key); return option(entry.label, words ? entry.link ? shortLink(words) : words.split('\n')[0] : '', () => run(entry), { on: index === on }); }));
      if (!entries.length) { const none = doc.createElement('div'); none.className = 'fmme-none'; none.textContent = L('no_value', 'Nothing by that name'); list.append(none); }
    }
    /** Opens at the caret. `from`: where the typed "{" is, so choosing replaces it. */
    function chooseValue(el, from = null, anchor = null) {
      if (!variables.size || disabled) return;
      let on = 0, entries = shown(''), list = null;
      const range = selectionIn(el) || [at(el.dataset.field).text.length, at(el.dataset.field).text.length];
      const take = (entry) => {
        const now = selectionIn(el) || range, start = from ?? range[0];
        pop?.close();
        el.focus({ preventScroll: true });
        replace(el, [start, from === null ? range[1] : Math.max(now[0], start + 1)], F().write.value(entry.key));
      };
      const caretRect = () => { const selection = root.getSelection(), at = selection?.rangeCount ? selection.getRangeAt(0).getClientRects()[0] || selection.getRangeAt(0).getBoundingClientRect() : null; return at && (at.left || at.top) ? at : el.getBoundingClientRect(); };
      const spot = anchor ? null : caretRect();
      const pop = popover(anchor || (() => spot), (box) => {
        list = doc.createElement('div'); list.className = 'fmme-list'; box.append(list);
        valueOptions(list, entries, take, on);
      }, { keep: true, label: L('insert_value', 'Insert a value'), onClose: () => { choosing = null; } });
      if (!pop) return;
      choosing = {
        /** The person goes on typing: what is after "{" narrows the list. */
        typed() {
          if (from === null) { pop.close(); return; }
          const caret = selectionIn(el), now = at(el.dataset.field).text;
          if (!caret || caret[0] <= from || now[from] !== '{') { pop.close(); return; }
          const query = now.slice(from, caret[0]).replace(/^\{+\s*/, '');
          if (/[\n}]/.test(query) || query.length > 24 || (query && !shown(query).length)) { pop.close(); return; }
          on = 0; entries = shown(query); valueOptions(list, entries, take, on); pop.place();
        },
        key(event) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { on = (on + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length; valueOptions(list, entries, take, on); list.children[on]?.scrollIntoView({ block: 'nearest' }); return true; }
          if (event.key === 'Enter' || event.key === 'Tab') { take(entries[on]); return true; }
          return false;
        }
      };
    }

    // ---- a value, a link, a button or a picture that is there already
    function spanOf(el, atom) { let from = 0; for (const node of el.childNodes) { if (node === atom) break; from += node.nodeType === 3 ? joined(node.data).length : isAtom(node) ? node.dataset.raw.length : 0; } return [from, from + atom.dataset.raw.length]; }
    function openAtom(el, atom) {
      if (disabled) return;
      const span = spanOf(el, atom), kind = atom.dataset.kind, part = F().parse(atom.dataset.raw, { rich: true }).find((entry) => entry.type !== 'text');
      const change = (raw) => { el.focus({ preventScroll: true }); replace(el, span, raw); };
      if (kind === 'value') {
        popover(atom, (box, close) => {
          const list = doc.createElement('div'); list.className = 'fmme-list';
          valueOptions(list, [...variables.values()], (entry) => { close(); if (entry.key !== part.key) change(F().write.value(entry.key)); }, [...variables.keys()].indexOf(part.key));
          box.append(list, doc.createElement('hr'), option(L('remove', 'Remove'), '', () => { close(); change(''); }, { icon: 'fa-trash-can', danger: true }));
        }, { label: labelOf(part.key) });
        return;
      }
      openWords(atom, kind, part, (label, url) => change(F().write[kind](label, url)), () => change(''));
    }
    /** The words and the address of a link or a button, or what a picture shows. */
    function openWords(anchor, kind, part, save, remove) {
      const links = [...variables.values()].filter((entry) => entry.link), picture = kind === 'picture';
      let chosen = /^\{\{[^{}]+\}\}$/.test(part?.url || '') ? part.url.slice(2, -2).trim() : '';
      popover(anchor, (box, close) => {
        box.innerHTML = `<form class="fmme-form" novalidate><input name="words" maxlength="200" aria-label="${esc(picture ? L('picture_words', 'What it shows') : L('words', 'Words'))}" placeholder="${esc(picture ? L('picture_words', 'What it shows') : kind === 'button' ? L('button_words', 'Button') : L('words', 'Words'))}" value="${esc(part?.label || '')}">
          ${picture ? '' : `${links.length ? `<div class="fmme-pick">${links.map((entry) => `<button type="button" data-link="${esc(entry.key)}" aria-pressed="${entry.key === chosen}">${esc(entry.label)}</button>`).join('')}</div>` : ''}<input name="url" inputmode="url" autocomplete="off" aria-label="${esc(L('address', 'Address'))}" placeholder="https://" value="${esc(chosen ? '' : part?.url || '')}">`}
          <div class="fmme-foot">${remove ? `<button type="button" data-remove aria-label="${esc(L('remove', 'Remove'))}" title="${esc(L('remove', 'Remove'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button>` : ''}<span></span><button type="submit" class="is-main">${esc(L('done', 'Done'))}</button></div></form>`;
        const form = box.firstElementChild, url = form.elements.url;
        const mark = () => form.querySelectorAll('[data-link]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.link === chosen)));
        form.addEventListener('click', (event) => {
          const pick = event.target.closest('[data-link]');
          if (pick) { chosen = chosen === pick.dataset.link ? '' : pick.dataset.link; if (chosen) url.value = ''; if (chosen && !text(form.elements.words.value)) form.elements.words.value = labelOf(chosen); mark(); }
          if (event.target.closest('[data-remove]')) { close(); remove(); }
        });
        url?.addEventListener('input', () => { url.removeAttribute('aria-invalid'); if (text(url.value)) { chosen = ''; mark(); } });
        form.addEventListener('submit', (event) => {
          event.preventDefault();
          let to = picture ? part.url : chosen ? F().write.value(chosen) : text(url.value);
          if (!picture && !chosen && to && !/^(https?:\/\/|mailto:|tel:|\{\{)/i.test(to)) to = /^[^\s@/]+@[^\s@]+\.[^\s@]+$/.test(to) ? `mailto:${to}` : `https://${to}`;
          to = to.replace(/[()\s]/g, encodeURIComponent).replace(/\(/g, '%28').replace(/\)/g, '%29');
          const words = text(form.elements.words.value) || (picture ? '' : chosen ? labelOf(chosen) : shortLink(to));
          const read = F().parse(F().write[kind](words, to), { rich: true });
          if (read.length !== 1 || read[0].type !== kind || (!picture && !chosen && !/^(mailto:|tel:)|\.|localhost/i.test(to))) { url?.setAttribute('aria-invalid', 'true'); url?.focus(); return; }
          close(); save(words, to);
        });
        setTimeout(() => (text(form.elements.words.value) && url && !chosen && !part?.url ? url : form.elements.words).focus({ preventScroll: true }), 30);
      }, { label: kind === 'button' ? L('button', 'Button') : picture ? L('picture', 'Picture') : L('link', 'Link') });
    }

    // ---- putting one in
    const bodyOf = (surface) => active?.isConnected && surface.element.contains(active) ? active : surface.element.querySelector('[data-field=body]');
    const spotIn = (el) => selectionIn(el) || lastSpot.get(el) || [at(el.dataset.field).text.length, at(el.dataset.field).text.length];
    const lastSpot = new WeakMap();
    function insert(el, [from, to], raw, alone) {
      const now = at(el.dataset.field).text;
      if (alone) { if (from && now[from - 1] !== '\n') raw = `\n${raw}`; if (now[to] !== '\n') raw += '\n'; }
      el.focus({ preventScroll: true });
      replace(el, [from, to], raw, { caret: from + raw.length + (alone && now[to] === '\n' ? 1 : 0) });
    }
    function add(surface, kind, button) {
      const el = surface.element.querySelector('[data-field=body]'), spot = spotIn(el), words = at('body').text.slice(...spot);
      openWords(button, kind, { label: /[\n{[]/.test(words) ? '' : words, url: '' }, (label, url) => insert(el, spot, F().write[kind](label, url), kind === 'button'));
    }
    async function addPicture(surface) {
      const el = surface.element.querySelector('[data-field=body]'), spot = spotIn(el), before = at('body').text;
      const picker = doc.createElement('input');
      picker.type = 'file'; picker.accept = 'image/jpeg,image/png,image/gif';
      picker.addEventListener('change', async () => {
        const file = picker.files?.[0];
        if (!file) return;
        uploading = true; follow();
        try {
          const url = await (options.uploadPicture || uploadPicture)(file);
          if (destroyed) return;
          const now = at('body').text, here = now === before ? spot : [Math.min(spot[1], now.length), Math.min(spot[1], now.length)];
          insert(el.isConnected ? el : bodyOf([...surfaces][0]), here, F().write.picture('', url), true);
        } catch (error) { say(text(error?.message) || L('picture_failed', 'The picture could not be added.'), false); }
        finally { uploading = false; follow(); }
      });
      picker.click();
    }

    // ---- whose values: the sample customer, or a real one, to read the message as they would
    function openSamples(button) {
      popover(button, (box, close) => {
        const list = doc.createElement('div'); list.className = 'fmme-list';
        const pick = (index) => { close(); sampleAt = index; options.onSample?.(samples[index], index); follow(); };
        const own = Array.isArray(options.samples) || !root.PlatformAPI?.contacts?.list;
        if (own) { list.append(...samples.map((who, index) => option(who.name || who.address || L('customer', 'Customer'), who.name ? who.address || '' : '', () => pick(index), { on: index === sampleAt }))); box.append(list); setTimeout(() => list.children[sampleAt]?.scrollIntoView({ block: 'nearest' })); return; }
        const find = doc.createElement('input'); find.type = 'search'; find.placeholder = L('find_customer', 'Find a customer'); find.setAttribute('aria-label', find.placeholder);
        const choose = (who) => { close(); setList([who]); options.onSample?.(who, 0); follow(); };
        let ticket = 0, wait = 0;
        const draw = async () => {
          const turn = ++ticket, first = firstSample(), query = text(find.value);
          if (!query) list.replaceChildren(option(first.name, L('sample', 'Sample'), () => choose(first), { on: !sample().id }));
          const page = await root.PlatformAPI.contacts.list(orgId(), { q: query, limit: 8 }).catch(() => null);
          if (turn !== ticket || !box.isConnected) return;
          const rows = (page?.contacts || []).map((contact) => ({ ...person(contact), id: contact.id || contact.contact_id })).filter((who) => who.name);
          list.replaceChildren(...query ? [] : [option(first.name, L('sample', 'Sample'), () => choose(first), { on: !sample().id })], ...rows.map((who) => option(who.name, who.email || who.phone, () => choose(who), { on: who.id === sample().id })));
          if (!list.children.length) { const none = doc.createElement('div'); none.className = 'fmme-none'; none.textContent = L('no_customer', 'No one by that name'); list.append(none); }
          openPop?.place();
        };
        find.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(draw, 180); });
        const top = doc.createElement('div'); top.style.padding = '2px 2px 6px'; top.append(find);
        box.append(top, list); void draw();
        if (!root.matchMedia?.('(pointer:coarse)').matches) setTimeout(() => find.focus({ preventScroll: true }), 30);
      }, { label: L('shown_for', 'Shown for') });
    }

    // ---- one place it is drawn
    const field = (name, id = channel) => `<div class="fmme-field" data-field="${name}" role="textbox" spellcheck="true" ${FIELDS[name].line ? 'data-line' : 'aria-multiline="true"'} aria-label="${esc(id === 'line' && options.label || FIELDS[name].label())}" data-placeholder="${esc(text(obj(options.placeholder)[name]) || (name === 'body' ? id === 'email' ? L('write_email', 'Write an email') : id === 'post' ? L('write_post', 'Write a post') : L('text_unwritten', 'Write your text. Nothing is sent until you do.') : FIELDS[name].label()))}"></div>`;
    const face = (look) => look.logo ? `<img src="${esc(look.logo)}" alt="">` : esc((look.name[0] || '?').toUpperCase());
    function stageHtml() {
      const look = brand(options.look), style = F().styles(look);
      if (channel === 'email') return `<div class="fmme-mail"><div class="fmme-mail-top">${field('subject')}<div class="fmme-mail-who"><b data-me-our>${esc(look.name)}</b><span data-me-to></span></div></div>
        <div class="fmme-mail-page" style="${style.page}"><div style="${style.sheet}"><div class="fmme-mail-card" style="${style.card}"><div style="${style.brand}">${look.logo ? `<img src="${esc(look.logo)}" alt="${esc(look.name)}" style="${style.logo}">` : `<span data-me-our>${esc(look.name)}</span>`}</div><div style="${style.body}">${field('body')}<div class="fmme-tail" data-me-tail hidden></div></div></div>${options.footer ? `<div data-me-footer style="${style.foot}">${options.footer}</div>` : ''}</div></div></div>`;
      if (channel === 'portal') return `<div class="fmme-card">${field('title')}${field('body')}${field('button')}</div>`;
      if (channel === 'line') return `<div class="fmme-card is-line">${field('title')}</div>`;
      if (channel === 'post') return `<div class="fmme-card" data-post><div class="fmme-post-who">${look.logo ? `<img src="${esc(look.logo)}" alt="">` : `<i>${face(look)}</i>`}<span data-me-our>${esc(look.name)}</span></div>${field('body')}</div>`;
      return `<div class="fmme-text"><div class="fmme-phone-top"><span class="fmme-face">${face(look)}</span><span data-me-our>${esc(look.name)}</span></div><div class="fmme-bubble">${field('body')}<div class="fmme-tail" data-me-tail hidden></div></div></div>`;
    }
    function surfaceIn(place, { size, rowHost = null }) {
      const el = doc.createElement('div'), stage = doc.createElement('div'), row = doc.createElement('div');
      el.className = 'fmme'; el.dataset.size = size; stage.className = 'fmme-stage'; row.className = 'fmme-row';
      row.setAttribute('role', 'toolbar'); row.setAttribute('aria-label', L('tools', 'Message tools'));
      el.append(stage); place.append(el);
      if (rowHost) rowHost.append(row); else if (size !== 'card') el.append(row);
      if (size === 'card') { el.inert = true; el.setAttribute('aria-hidden', 'true'); }
      let drawn = '';
      const tool = (id, icon, label, run, extra = '') => ({ id, icon, label, run, extra });
      function tools() {
        const spec = CHANNELS[channel], list = [];
        if (switcher && size === 'compact') for (const id of channels) list.push({ ...tool(`channel-${id}`, CHANNELS[id].icon, CHANNELS[id].label(), () => { switchTo(id); }), pressed: id === channel });
        if (variables.size) list.push(tool('value', '', L('insert_value', 'Insert a value'), (button) => { const target = bodyOf(surface); chooseValue(target.dataset.field === 'button' ? el.querySelector('[data-field=body]') : target, null, button); }, '<span class="fmme-braces" aria-hidden="true">{ }</span>'));
        if (spec.rich && options.rich !== false) {
          list.push(tool('link', 'fa-link', L('link', 'Link'), (button) => add(surface, 'link', button)));
          if (pictures()) list.push({ ...tool('picture', uploading ? 'fa-circle-notch fa-spin' : 'fa-image', L('picture', 'Picture'), () => void addPicture(surface)), busy: uploading });
          list.push(tool('button', 'fa-hand-pointer', L('button', 'Button'), (button) => add(surface, 'button', button)));
        }
        if (size === 'large') list.push({ ...tool('undo', 'fa-rotate-left', L('undo', 'Undo'), undo), busy: !past.length }, { ...tool('redo', 'fa-rotate-right', L('redo', 'Redo'), redo), busy: !future.length });
        return list;
      }
      function drawRow() {
        const list = tools(), who = sample(), spec = CHANNELS[channel];
        const key = JSON.stringify([list.map(({ run, ...rest }) => rest), who.name, samples.length, disabled]);
        if (key !== drawn) {
          drawn = key;
          row.innerHTML = `${list.map((entry) => `<button type="button" class="fmme-tool" data-me-tool="${entry.id}" title="${esc(entry.label)}" aria-label="${esc(entry.label)}"${entry.pressed === undefined ? '' : ` aria-pressed="${entry.pressed}"`}${entry.busy || disabled ? ' disabled' : ''}>${entry.extra || `<i class="fas ${entry.icon}" aria-hidden="true"></i>`}</button>`).join('')}<span class="fmme-gap"></span>
            ${variables.size ? `<button type="button" class="fmme-tool fmme-who" data-me-tool="sample" title="${esc(L('shown_for_name', 'Shown for {name}', { name: who.name || who.address || '' }))}" aria-label="${esc(L('shown_for_name', 'Shown for {name}', { name: who.name || who.address || '' }))}"><i class="fas fa-user" aria-hidden="true"></i><span>${esc(who.name || who.address || '')}</span></button>` : ''}
            ${spec.count ? '<span class="fmme-count" data-me-count></span>' : ''}
            ${size === 'compact' && options.compact !== false && EF() ? `<button type="button" class="fmme-tool" data-me-tool="large" title="${esc(L('open_large', 'Open large'))}" aria-label="${esc(L('open_large', 'Open large'))}"><i class="fas fa-up-right-and-down-left-from-center" aria-hidden="true"></i></button>` : ''}`;
        }
        const added = tail(), after = el.querySelector('[data-me-tail]');
        if (after && after.textContent !== added) { after.textContent = added; after.hidden = !added; }
        const count = row.querySelector('[data-me-count]');
        if (count) {
          const c = F().smsCount(filled('body') + (added ? `\n${added}` : '')), over = at('body').text.length > maxOf('body');
          count.textContent = c.segments > 1 ? L('count_parts', '{n} · {parts} texts', { n: c.characters.toLocaleString(), parts: c.segments }) : String(c.characters);
          count.title = c.segments > 1 ? L('count_parts_tip', '{n} characters, sent as {parts} texts', { n: c.characters, parts: c.segments }) : L('count_tip', '{n} of {max} characters in one text', { n: c.characters, max: c.perSegment });
          count.classList.toggle('is-more', c.segments > 1); count.classList.toggle('is-over', over);
        }
        const to = el.querySelector('[data-me-to]');
        if (to) to.textContent = L('to_name', 'to {name}', { name: who.address || who.email || who.name || '' });
      }
      row.addEventListener('mousedown', (event) => { if (event.target.closest('button')) event.preventDefault(); });
      row.addEventListener('click', (event) => {
        const button = event.target.closest('[data-me-tool]');
        if (!button || button.disabled) return;
        const id = button.dataset.meTool;
        if (id === 'sample') openSamples(button);
        else if (id === 'large') openLarge(button);
        else tools().find((entry) => entry.id === id)?.run(button);
      });
      stage.addEventListener('focusin', (event) => { const target = event.target.closest?.('.fmme-field'); if (target) active = target; });
      stage.addEventListener('focusout', (event) => { const target = event.target.closest?.('.fmme-field'), spot = target && selectionIn(target); if (spot) lastSpot.set(target, spot); });
      stage.addEventListener('click', (event) => {
        const atom = event.target.closest('[data-raw]');
        if (atom) { event.preventDefault(); openAtom(atom.closest('.fmme-field'), atom); return; }
        // The bubble and the card are the message: a click beside the words writes.
        if (!event.target.closest('.fmme-field')) { const target = event.target.closest('.fmme-bubble,.fmme-mail-card,.fmme-card')?.querySelector('[data-field=body]'); if (target && !disabled) { target.focus({ preventScroll: true }); const end = at('body').text.length; select(target, [end, end]); } }
      });
      stage.addEventListener('beforeinput', (event) => {
        const target = event.target.closest?.('.fmme-field');
        if (!target) return;
        const type = event.inputType, spot = selectionIn(target);
        if (disabled || /^format|insertHorizontalRule|insert(Un)?[Oo]rderedList|insertLink/.test(type)) { event.preventDefault(); return; }
        if (type === 'historyUndo' || type === 'historyRedo') { event.preventDefault(); (type === 'historyUndo' ? undo : redo)(); return; }
        if (type === 'insertParagraph' || type === 'insertLineBreak') { event.preventDefault(); if (spot && !FIELDS[target.dataset.field].line) replace(target, spot, '\n', { typing: true }); return; }
        if (/^insertFrom(Paste|Drop|Yank)/.test(type)) {
          event.preventDefault();
          const words = (event.dataTransfer?.getData('text/plain') ?? event.data ?? '').replace(/\r\n?/g, '\n'), dropped = event.getTargetRanges?.()[0];
          const place = type === 'insertFromDrop' && dropped && target.contains(dropped.startContainer) ? [readField(target, { node: dropped.startContainer, offset: dropped.startOffset }).length, readField(target, { node: dropped.endContainer, offset: dropped.endOffset }).length] : spot;
          if (words && place) replace(target, place, words);
          return;
        }
        if (/^delete/.test(type) && spot && !event.isComposing) {
          // A whole item goes at once, and a selection that has one in it goes as text, so nothing is left of it.
          if (spot[0] !== spot[1]) { event.preventDefault(); replace(target, spot, ''); return; }
          const back = /Backward$/.test(type), edge = [...target.children].filter(isAtom).map((node) => spanOf(target, node)).find(([from, to]) => back ? to === spot[0] : from === spot[0]);
          if (edge) { event.preventDefault(); replace(target, edge, ''); }
        }
      });
      stage.addEventListener('input', (event) => {
        const target = event.target.closest?.('.fmme-field');
        if (!target) return;
        event.stopPropagation();
        if (event.isComposing) { dress(target); return; }
        typed(target);
        if (event.inputType === 'insertText' && event.data === '{' && !FIELDS[target.dataset.field].plain) { const spot = selectionIn(target); if (spot) chooseValue(target, spot[0] - 1); }
      });
      stage.addEventListener('compositionend', (event) => { const target = event.target.closest?.('.fmme-field'); if (target) typed(target); });
      stage.addEventListener('keydown', (event) => {
        const target = event.target.closest?.('.fmme-field');
        if (!target) return;
        if (choosing?.key(event)) { event.preventDefault(); event.stopPropagation(); return; }
        const command = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
        if (command && !event.altKey && key === 'z') { event.preventDefault(); (event.shiftKey ? redo : undo)(); return; }
        if (command && key === 'y') { event.preventDefault(); redo(); return; }
        if (command && key === 'k' && rich(target.dataset.field)) { event.preventDefault(); event.stopPropagation(); add(surface, 'link', row.querySelector('[data-me-tool=link]')); return; }
        // Enter in one line never sends or saves the form around it.
        if (event.key === 'Enter' && FIELDS[target.dataset.field].line) { event.preventDefault(); target.closest('.fmme').querySelector('[data-field=body]')?.focus(); }
      });
      stage.addEventListener('copy', copied); stage.addEventListener('cut', copied);
      /** What is copied is the message's own text, so pasting it keeps its values. */
      function copied(event) {
        const target = event.target.closest?.('.fmme-field') || active, spot = target && selectionIn(target);
        if (!spot || spot[0] === spot[1]) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', at(target.dataset.field).text.slice(...spot));
        if (event.type === 'cut' && !disabled) replace(target, spot, '');
      }
      const surface = {
        element: el, row,
        /** Everything again: another channel, another look. */
        draw() {
          el.dataset.channel = channel;
          stage.innerHTML = stageHtml();
          for (const target of stage.querySelectorAll('.fmme-field')) {
            // What drag, drop and paste bring is read as text, so the plain editing every browser has is enough.
            target.contentEditable = String(!disabled);
            if (disabled) target.setAttribute('aria-readonly', 'true');
            drawField(target);
          }
          el.classList.toggle('is-disabled', disabled);
          onLight(el);
          drawRow();
        },
        refresh(except) {
          for (const target of stage.querySelectorAll('.fmme-field')) {
            if (target === except) continue;
            const caret = doc.activeElement === target ? selectionIn(target) : null;
            drawField(target);
            if (caret) select(target, caret.map((spot) => Math.min(spot, at(target.dataset.field).text.length)));
          }
          drawRow();
        },
        destroy() { surfaces.delete(surface); el.remove(); row.remove(); }
      };
      surfaces.add(surface);
      surface.draw();
      return surface;
    }

    function switchTo(id) {
      if (!store[id] || id === channel) return;
      channel = id; active = null; openPop?.close();
      for (const surface of surfaces) surface.draw();
      for (const listener of listeners) listener();
      options.onChannel?.(id);
    }

    // ---- opened large: the editor frame around the same message
    function openLarge(button) {
      if (large || !EF()) return;
      openPop?.close();
      const el = doc.createElement('div'), place = doc.createElement('div'), title = text(options.label) || CHANNELS[channel].label();
      el.className = 'fmme-large'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', title);
      place.className = 'fmme-large-host'; el.append(place); doc.body.append(el); doc.documentElement.classList.add('fmme-on');
      el.getBoundingClientRect(); el.classList.add('is-open');
      for (const type of ['pointerdown', 'mousedown', 'click', 'focusin', 'keydown']) el.addEventListener(type, (event) => event.stopPropagation());
      const key = (event) => { if (event.key === 'Escape' && !openPop && !doc.querySelector('.efr-pop.is-open')) { event.preventDefault(); event.stopImmediatePropagation(); large?.close(); } };
      root.addEventListener('keydown', key, true);
      let workspace = null, inner = null;
      large = { close() {
        const was = large; if (!was) return;
        large = null; openPop?.close();
        root.removeEventListener('keydown', key, true);
        el.classList.remove('is-open');
        doc.documentElement.classList.remove('fmme-on');
        setTimeout(() => { inner?.destroy(); try { workspace?.close(); } catch (_) { /* gone */ } el.remove(); }, LEAVE + 60);
        surfaces.delete(inner);
        if (button?.isConnected) button.focus({ preventScroll: true });
      } };
      void framed(place, { back: { label: L('close', 'Close'), run: () => large?.close() } }, title, (surface) => { inner = surface; }).then((opened) => { workspace = opened; });
    }
    /** The editor frame filling `place`, the message large in it. extra: the frame's back and tab, the row's note, actions and menu. */
    function framed(place, extra, title, made) {
      const source = options.source || { name: title, state: () => ({ id: 'loading' }) };
      return EF().workspace(place, {
        orgId: orgId(), kind: 'message', flowId: 'message_edit', subject: { message_key: messageKey }, back: extra.back,
        ...(extra.tab ? { tab: extra.tab } : {}), ...(extra.redraw ? { redraw: extra.redraw } : {}),
        context: () => handle.context(),
        widget: { id: 'message', label: title, mount(target, frame) {
          const head = EF().head({ ...frame, source, kind: 'message', icon: 'fa-message', note: extra.note, actions: extra.actions, menu: extra.menu }), desk = doc.createElement('div');
          target.classList.add('efr-fill');
          let rowPlace = null;
          head.row(target, { modes: switcher ? channels.map((id) => ({ id, label: CHANNELS[id].label(), icon: CHANNELS[id].icon })) : [], mode: () => channel, onMode: switchTo, tools: (host) => { rowPlace = doc.createElement('div'); rowPlace.style.display = 'contents'; host.append(rowPlace); } });
          desk.className = 'fmme-desk efr-under'; target.append(desk);
          const surface = surfaceIn(desk, { size: 'large', rowHost: rowPlace });
          made(surface);
          const redraw = () => { head.draw(); head.drawModes?.(); };
          listeners.add(redraw);
          const body = surface.element.querySelector('[data-field=body]');
          if (body && !disabled && !root.matchMedia?.('(pointer:coarse)').matches) { body.focus({ preventScroll: true }); const end = at('body').text.length; select(body, [end, end]); }
          return { refresh: (set) => handle.take(set), destroy() { listeners.delete(redraw); head.destroy(); surface.destroy(); } };
        } }
      });
    }
    /** `frame`: the place itself is the large editor. A window that crosses a phone's width is laid out again, the words kept. */
    let main = null, screen = null;
    async function openScreen() {
      const title = text(options.label) || CHANNELS[channel].label();
      screen?.close(); screen = null;
      const opened = await framed(host, { ...options.frame, redraw: () => { if (!destroyed) void openScreen(); } }, title, (surface) => { main = surface; });
      if (destroyed) opened.close(); else screen = opened;
    }

    // ---- for the place it is in
    const handle = {
      get element() { return main?.element || host; },
      get value() { return value(); },
      get channel() { return channel; },
      get sample() { return sample(); },
      setChannel: switchTo,
      /** The place's own newer text (a save elsewhere, another record). Not a change to save, and its undo starts again. */
      set(next) {
        for (const id of channels) for (const name of CHANNELS[id].fields) { const given = many(next, id)[name]; if (given !== undefined && String(given ?? '') !== at(name, id).raw) store[id][name] = hold(given); }
        past = []; future = []; follow();
      },
      /** A draft from the assistant: one undo takes all of it back, and it shows where it landed. */
      apply(draft = {}) {
        const names = CHANNELS[channel].fields.filter((name) => draft[name] !== undefined || (name === 'body' && draft.text !== undefined));
        const next = names.map((name) => [name, String(draft[name] ?? draft.text ?? '').replace(/\r\n?/g, '\n').slice(0, maxOf(name))]).filter(([name, words]) => words !== at(name).text);
        if (disabled || !next.length) return false;
        remember('', false);
        for (const [name, words] of next) put(name, words);
        follow();
        const surface = [...surfaces].at(-1), target = surface.element.querySelector(`[data-field=${next[0][0]}]`), box = target.closest('.fmme-bubble,.fmme-mail,.fmme-card');
        const seen = box.getBoundingClientRect();
        if (seen.bottom < 0 || seen.top > root.innerHeight) box.scrollIntoView({ block: 'nearest', behavior: root.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        box.classList.remove('fmme-glow'); void box.offsetWidth; box.classList.add('fmme-glow'); setTimeout(() => box.classList.remove('fmme-glow'), 1800);
        return true;
      },
      /** The assistant's message_write, as a reply hands it over. */
      take: (set) => handle.apply(Object.fromEntries(['subject', 'title', 'button', 'body'].map((name) => [name, obj(set)[`message_${name === 'body' ? 'text' : name}`]]).filter(([, words]) => typeof words === 'string'))),
      setSamples(list, index = 0) { options.samples = list; setList(list, index); follow(); },
      refresh: () => follow(),
      setDisabled(on) { if (disabled === !!on) return; disabled = !!on; openPop?.close(); for (const surface of surfaces) surface.draw(); },
      /** What the assistant is told is open: the whole wording as it is now (ui_context.open_message, comms/message-assistant.ts). */
      context() {
        const has = (name) => CHANNELS[channel].fields.includes(name), at_ = (name) => at(name).text;
        return { open_message: { channel, place: text(options.label).slice(0, 200), ...(has('subject') ? { subject: at_('subject').slice(0, 1000) } : {}), ...(has('title') ? { title: at_('title').slice(0, 400) } : {}), ...(has('button') ? { button: at_('button').slice(0, 200) } : {}),
          text: at_('body').slice(0, 20000), values: [...variables.keys()].map(String).slice(0, 60), max: maxOf('body') } };
      },
      undo, redo,
      hold() {
        const el = doc.activeElement?.closest?.('.fmme-field'), spot = el && main?.element.contains(el) ? selectionIn(el) : null;
        return () => { if (!spot || !el.isConnected) return; el.focus({ preventScroll: true }); select(el, spot); };
      },
      focus(name = 'body') { const target = main?.element.querySelector(`[data-field=${name}]`); if (!target) return; target.focus({ preventScroll: true }); const end = lastSpot.get(target) || [at(name).text.length, at(name).text.length]; select(target, end.map((spot) => Math.min(spot, at(name).text.length))); },
      openLarge: () => { if (!options.frame) openLarge(main.row.querySelector('[data-me-tool=large]')); },
      close: () => large?.close(),
      destroy() { if (destroyed) return; destroyed = true; unhook(); scheme?.disconnect(); openPop?.close(); large?.close(); screen?.close(); main?.destroy(); listeners.clear(); }
    };
    if (options.frame) void openScreen(); else main = surfaceIn(host, { size: options.size === 'card' ? 'card' : 'compact' });
    // The large editor has the assistant beside it, which is told what is open as it is written.
    const unhook = options.assistant === false || options.frame ? () => {} : besideAssistant(handle, () => !destroyed && !disabled && main.element.isConnected && main.element.getClientRects().length > 0);
    const scheme = root.MutationObserver ? new MutationObserver(() => { for (const surface of surfaces) onLight(surface.element); }) : null;
    if (!ourName) void readName().then(() => {
      if (destroyed || !ourName) return;
      for (const surface of surfaces) { surface.element.querySelectorAll('[data-me-our]').forEach((el) => { el.textContent = ourName; }); surface.refresh(); }
    });
    scheme?.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-fm-theme'] });
    return handle;
  }

  // ------------------------------------------------------------------ the portal
  const orgId = () => text(root.__APP?.userOrgId || root.__APP?.orgId);
  const say = (message, ok) => (EF()?.toast || (() => {}))(message, ok);
  /** Keeps the picture as the person's own file and gives the address a customer's mail program can open. */
  async function uploadPicture(file) {
    if (!/^image\/(jpeg|png|gif)$/.test(file.type)) throw new Error(L('picture_kind', 'Choose a JPG, PNG or GIF.'));
    const api = root.PlatformAPI, sent = await api.media.upload(orgId(), file, { ownerType: 'user', ownerId: text(root.__APP?.userId || root.Portal?.currentUser?.id), slot: 'email_image', scope: 'communications', resize: { maxEdge: 1400, quality: 0.85 } });
    const answer = await api.request(`${root.location.origin}/v1/comms/organizations/${encodeURIComponent(orgId())}/email-images`, { method: 'POST', body: { media_id: sent.media?.id || sent.id } });
    return answer.url;
  }

  /** The message as it arrives, small and only to look at: what a card in a list shows. options as mount. */
  function picture(host, options = {}) {
    const made = mount(host, { ...options, size: 'card', assistant: false });
    return { set: (value) => made.set(value), destroy: () => made.destroy() };
  }

  // ------------------------------------------------------------------ what FirstMate sends by itself
  const word = (space, key, words) => root.PlatformLanguage?.text?.(space, key, words) ?? words;
  /** One set of options for each: its settings page and the Messages tab show it with the same values, and count the same. */
  const places = {
    /** A template the team picks while writing: what the reply box can fill (libraries/communications-templates). */
    template: () => ({ variables: (root.FirstMateMessageTemplates?.variableCatalog || []).map((item) => ['project_name', 'sender_name', 'appointment_time'].includes(item.key) ? { key: item.key, sample: item.example } : item.key) }),
    feedback: () => ({
      key: 'feedback_request', label: word('settings', 'feedback_request', 'Feedback request'), sample: { id: '', name: 'Sarah Mitchell', email: 'sarah@example.com', phone: '(555) 010-0142' },
      variables: ['customer_first_name', 'customer_name', 'company_name', { key: 'project_title', sample: 'the roof replacement' }, { key: 'link', sample: `${/^(127\.0\.0\.1|localhost)$/i.test(root.location.hostname) ? 'http://127.0.0.1:8011' : 'https://app.1m8.ai'}/l/feedback-preview` }]
    }),
    /** portal(): whether the portal's link goes with it. A message without its link gets it at the end (appointments/service.ts): that is shown, and counted. */
    confirmation: ({ portal = () => false } = {}) => {
      const links = { confirm: `${root.location.origin}/v1/appointments/public/0123456789abcdef0123456789abcdef/app`, portal: `${root.location.origin}/p/0123456789abcdef` }, visit = L('sample_visit', 'Roof inspection, Tuesday at 9:00 AM');
      return {
        key: 'appointment_confirmation', label: L('confirmation', 'Appointment confirmation'), max: { subject: 998, body: 20000 },
        tail: (channel, body) => [!body.includes(links.confirm) && (channel === 'sms' ? links.confirm : `Confirm here: ${links.confirm}`), portal() && !body.includes(links.portal) && `${channel === 'sms' ? 'Your project portal:' : 'You can see everything about your project here:'} ${links.portal}`].filter(Boolean).join(channel === 'sms' ? '\n' : '\n\n'),
        variables: ['customer_first_name', 'customer_name', 'company_name', { key: 'appointment_summary', sample: visit }, { key: 'appointment_list', sample: visit }, { key: 'confirm_link', sample: links.confirm }, { key: 'portal_link', sample: () => portal() ? links.portal : '' }]
      };
    },
    onMyWay: () => ({
      key: 'appointment_on_my_way', label: word('settings', 'on_my_way_text', '“I’m on my way” text'), max: { body: 20000 },
      variables: [{ key: 'customer.name', as: 'customer_name' }, { key: 'technician.name', label: L('v_technician', 'Who is coming'), sample: L('sample_technician', 'Jordan Lee') }, { key: 'project.address', label: L('v_address', 'Address'), sample: '12 Oak Street' }, { key: 'arrival.eta', label: L('v_arrival', 'Arrival time'), sample: L('sample_arrival', '9:30 AM') }]
    }),
    /** The reminder before a visit (appointments/service.ts sendReminder). */
    visitReminder: () => ({
      key: 'appointment_reminder', label: L('visit_reminder', 'Appointment reminder'), max: { subject: 998, body: 20000 },
      variables: ['customer_first_name', 'customer_name', 'company_name', { key: 'appointment_summary', sample: L('sample_visit', 'Roof inspection, Tuesday at 9:00 AM') }, { key: 'appointment_time', sample: L('sample_visit_time', 'Tuesday at 9:00 AM') }, { key: 'technician_name', label: L('v_technician', 'Who is coming'), sample: L('sample_technician', 'Jordan Lee') }, { key: 'project_address', label: L('v_address', 'Address'), sample: '12 Oak Street' }]
    }),
    /** What a customer reads while they move a visit, in the portal and by text (appointments/availability.ts, policy messages). */
    visitChange: (id = '') => ({
      key: `appointment_change.${id}`, max: { body: 1500 },
      variables: ['success', 'approved'].includes(id) ? [{ key: 'appointment_time', sample: L('sample_visit_time', 'Tuesday at 9:00 AM') }] : []
    }),
    /** A payment reminder keeps {invoice} where the editor writes {{invoice}}: `read` and `write` go between the two. */
    reminder: (id = '') => {
      const locale = root.PlatformLanguage?.formatLocale?.('en-US') || 'en-US';
      const values = [['customer', 'insert_customer', 'Customer', 'Alex Rivera'], ['invoice', 'insert_invoice', 'Invoice number', 'INV-1042'], ['amount', 'insert_amount', 'Amount', new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(1250)],
        ['due_date', 'insert_due', 'Due date', new Date().toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })], ['days_past_due', 'insert_late', 'Days late', '3'], ['company', 'insert_company', 'Your company']];
      return {
        key: `payment_reminder.${id}`, rich: false, max: { subject: 300, body: 4000 },
        variables: values.map(([key, name, words, says]) => ({ key, label: word('finance', name, words), ...(says ? {} : { as: 'company_name' }) })),
        samples: [{ id: 'example', name: 'Alex Rivera', values: Object.fromEntries(values.filter(([, , , says]) => says).map(([key, , , says]) => [key, says])) }],
        read: (words) => text(words).replace(/\{(\w+)\}/g, '{{$1}}'), write: (words) => String(words ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, '{$1}')
      };
    }
  };

  root.FirstMateMessageEditor = { version: 2, mount, picture, places, bodyHtml: (...args) => F().bodyHtml(...args) };
})(window);

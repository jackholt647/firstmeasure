// The project Comms tab (FM-474) is drawn in the organization's primary color, never black,
// and has a phone layout like Photos and Docs: one header row, a channel strip that scrolls
// sideways (five channels never push the tab wider than the screen), and a way back from an
// open portal chat to the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/libraries/apps/comms/project.js'), 'utf8');
const css = source.slice(source.indexOf('function css(){'), source.indexOf('// ── Shell'));
const rule = (selector) => {
  const match = new RegExp(`(?:^|[\\s}])${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`, 'm').exec(css);
  assert.ok(match, `no rule for ${selector}`);
  return match[1];
};

test('filled accents use the primary color, not black', () => {
  for (const selector of ['.fmco-btn.primary', '.fmco-msg.outbound']) {
    const body = rule(selector);
    assert.match(body, /background:var\(--primary,/, `${selector} background`);
    assert.match(body, /color:var\(--on-primary,/, `${selector} text`);
  }
  assert.match(rule('.fmco-tab.active,.fmco-tab.active:hover'), /background:var\(--primary,[^;]*;color:var\(--on-primary,/);
  assert.doesNotMatch(css, /background:#(101828|111827|000|000000|232f47)\b/i, 'a black fill is back');
});

test('the channel tabs scroll instead of widening the tab', () => {
  const tabs = rule('.fmco-tabs');
  assert.match(tabs, /overflow-x:auto/);
  assert.match(tabs, /min-width:0/);
  assert.doesNotMatch(tabs, /flex:0 0 auto/);
});

test('a phone layout exists at the platform window breakpoint', () => {
  const start = css.indexOf('@media(max-width:760px){');
  assert.ok(start > 0, 'no phone block');
  const phone = css.slice(start, css.indexOf('\n      }\n', start));
  for (const piece of ['.fmco-head-icon{display:inline-flex', '.fmco-tabs{order:3;flex:1 1 100%', '.fmco-phone-only{display:inline-flex}']) {
    assert.ok(phone.includes(piece), `phone block lacks ${piece}`);
  }
  assert.match(source, /<span class="fmco-head-icon" aria-hidden="true">/);
});

test('an open portal chat can go back to the list on a phone', () => {
  assert.match(source, /data-co-chat-close/);
  assert.match(source, /\[data-co-chat-close\]'\)\?\.addEventListener\('click', \(\) => \{ state\.activeChatId = ''; state\.chatPicking = true;/);
  assert.equal((source.match(/!state\.activeChatId && !state\.chatPicking &&/g) || []).length, 2, 'both auto-selects respect chatPicking');
});

// FM-512: the group-text hint is an (i) on the To line of a new text, not a line under Send.
test('the new-text group hint is a tip on the To line', () => {
  const start = source.indexOf('${state.smsComposeOpen ? `');
  const compose = source.slice(start, source.indexOf('` : active ? `', start));
  const to = compose.slice(compose.indexOf('<div class="fmco-recipient-row has-tip">'), compose.indexOf('</div>', compose.indexOf('data-co-sms-to')));
  assert.match(to, /data-co-sms-to>\$\{String\(hintTip\(globalThis\.PlatformLanguage\?\.text\("comms","m_6530a8d89e9c93"/);
  assert.doesNotMatch(compose, /fmco-composer-hint[^]*m_6530a8d89e9c93/, 'the hint is back under the composer');
  assert.match(source, /bindHintTips\(root\);/);
  assert.match(rule('.fmco-tip-host'), /position:relative/);
  assert.match(rule('.fmco-hint-tip'), /position:absolute;[^}]*top:calc\(100% \+ 6px\)/);
});

// FM-514: on a phone the overview's channel cards (Email, Texts, Calls) share one row, and an
// empty channel shows its 0 without a "No messages yet" line under it.
test('the overview channel cards share one row on a phone and say nothing when empty', () => {
  const start = css.indexOf('@media(max-width:760px){');
  const phone = css.slice(start, css.indexOf('\n      }\n', start));
  assert.ok(phone.includes('.fmco-cards{grid-template-columns:repeat(var(--fmco-channels,2),minmax(0,1fr))'), 'phone cards are not one column per channel');
  assert.ok(phone.includes('.fmco-setup-card{grid-column:1/-1}'), 'a setup card squeezes into a channel column');
  assert.ok(phone.includes('.fmco-card:not(.fmco-setup-card) .fmco-card-sub{display:none}'), 'the received/last line is back in a narrow card');
  assert.match(source, /<div class="fmco-cards" data-co-channels="\$\{cards\.length\}" style="--fmco-channels:\$\{Math\.max\(1, cards\.length\)\}">/);
  assert.doesNotMatch(source, /No messages yet/);
});

// FM-587: email and texts use the notes rich editor (format bar, attach, emoji, dictate and audio) in one
// composer; the comma hint is an (i) on the To line, and the sending address is a gray subtitle by "New email".
test('the email composer is the shared rich editor with attachments and no always-visible hints', () => {
  const start = source.indexOf('  function renderEmail(root){');
  const view = source.slice(start, source.indexOf('  // SMS ----', start));
  assert.doesNotMatch(view, /fmco-composer-hint|<textarea/, 'a plain textarea or an always-visible hint is back in the email view');
  assert.match(view, /<div class="fmco-thread-title">\$\{\(globalThis\.PlatformLanguage\?\.htmlText\("comms","m_71e31660564d5a","New email"\)[^\n]*<div class="fmco-thread-sub"[^\n]*"m_75109744834b1c",`Sending as \$\{v1\}`/);
  assert.match(view, /composerHtml\('reply'\)/);
  assert.match(view, /composerHtml\('compose'\)/);
  const recipients = source.slice(source.indexOf('function emailRecipientFieldsHtml(){'), source.indexOf('function bindEmailList('));
  assert.match(recipients, /<div class="fmco-recipient-row has-tip">[^\n]*data-co-email-to>\$\{String\(hintTip\(\(globalThis\.PlatformLanguage\?\.text\("comms","m_275d433a1ef093","Separate multiple addresses with commas"\)/);
  assert.match(recipients, /<div class="fmco-tip-host">/);
  const composer = source.slice(source.indexOf('function composerHtml(kind){'), source.indexOf('function smsImageHtml('));
  for (const piece of ['data-co-composer-attach', 'data-co-composer-emoji', 'data-co-composer-dictate', 'data-co-composer-audio', "voiceIcon('dictation')", "voiceIcon('record')"]) assert.ok(composer.includes(piece), `composer lacks ${piece}`);
  assert.match(composer, /widgets\?\.createEditor \? widgets\.createEditor\(placeholder\)/);
  assert.match(composer, /if \(widgets\?\.formatBar\) mount\.append\(widgets\.formatBar\(editor, channel === 'sms' \? SMS_FORMATS : undefined\)\);/);
  // Files go up as the sender's own media in the slot the send route accepts, and are sent by id with the Markdown body.
  assert.match(composer, /uploadComposerFile\(upload, sms \? 'sms_image' : 'email_attachment'\)/);
  assert.match(fs.readFileSync(path.join(root, 'public/v1/comms/email-attachments.ts'), 'utf8'), /EMAIL_ATTACHMENT_SLOT = "email_attachment"/);
  assert.match(composer, /format:'markdown', \.\.\.\(html \? \{ html \} : \{\}\), \.\.\.\(attachments\.length \? \{ attachments \} : \{\}\)/);
  assert.match(rule('.fmco-rich-box'), /border:1px solid #d0d5dd/);
  assert.match(rule('.fmco-msg-rich'), /white-space:normal/);
});

// FM-587: texts use the same composer with a shorter format bar, sent as plain text, with one image or audio note.
test('the text composers are the shared rich editor, limited to what a text can carry', () => {
  const start = source.indexOf('  function renderSms(root){');
  const view = source.slice(start, source.indexOf('  // Portal chat ----', start));
  // The only hint line left is FM-588's "texting isn't ready" status in place of the reply box.
  assert.doesNotMatch(view.replace(/[^\n]*data-co-sms-off[^\n]*/, ''), /<textarea|fmco-composer-hint|data-co-sms-voice/, 'a plain text box, its own voice button or an always-visible hint is back in Texts');
  assert.match(view, /<div class="fmco-composer"\$\{ready \? '' : ' hidden'\}>\$\{String\(composerHtml\('sms-reply'\)\)\}<\/div>/);
  assert.match(view, /composerHtml\('sms-compose'\)/);
  assert.match(view, /composerHtml\('sms-reply'\)/);
  assert.match(view, /mountComposer\(root, composer\)/);
  assert.match(source, /const SMS_FORMATS = \['Bulleted list', 'Numbered list', 'Link'\];/);
  assert.match(source, /const text = smsText\(draft\.body\);/);
  assert.match(source, /if \(sms && kept\.length\) Object\.assign\(item, \{ status:'failed'/, 'a text takes one image or one audio note');
  assert.match(source, /Portal\.PhoneTexting\?\.prepareImage/);
  assert.match(fs.readFileSync(path.join(root, 'public/libraries/apps/comms/phone-tray.js'), 'utf8'), /Portal\.PhoneTexting\.prepareImage=prepareSmsImage;/);
});

// smsText is the plain text a text message sends: run the function from the source.
test('a text flattens links and stray emphasis to plain text and keeps lists', () => {
  const body = source.slice(source.indexOf('  function smsText(markdown){'), source.indexOf('  function composerHtml(kind){'));
  const withoutTableWidths = source.match(/const withoutTableWidths = ([^\n]+);/)[1];
  const smsText = new Function(`const withoutTableWidths = ${withoutTableWidths};\n${body}\nreturn smsText;`)();
  assert.equal(smsText('Hi **Pat**, see [the quote](https://example.com/q%281%29) and https://x.test\n- Tear-off\n- New _shingles_\n1. One'),
    'Hi Pat, see the quote (https://example.com/q(1)) and https://x.test\n- Tear-off\n- New shingles\n1. One');
  assert.equal(smsText('[https://a.test](https://a.test)'), 'https://a.test');
  assert.equal(smsText('snake_case_name stays'), 'snake_case_name stays');
});

// FM-594: a project's Texts and Calls that are not set up show one panel (CommunicationsUI.setupPanel), and the
// Calls view sits on the tab without its own gray background and second padding.
test('Texts and Calls share one not-set-up panel and Calls has no extra wrapper', () => {
  const dir = path.join(root, 'public/libraries/apps/comms');
  const ui = fs.readFileSync(path.join(dir, 'communications-ui.js'), 'utf8');
  const workspace = fs.readFileSync(path.join(dir, 'workspace.js'), 'utf8');
  const sheet = fs.readFileSync(path.join(dir, 'communications.css'), 'utf8');
  assert.match(ui, /const setupPanel=\(\{status,icon:name,title,body,attrs='',button=null\}\)=>`<div class="fmcm-setup"/);
  assert.match(ui, /Portal\.CommunicationsUI=\{[^}]*\bsetupPanel\b/);
  const texts = source.slice(source.indexOf('  function phoneSetupHtml(channel){'), source.indexOf('  function smsListHtml(){'));
  assert.match(texts, /return Portal\.CommunicationsUI\.setupPanel\(\{ status, \.\.\.copy, attrs:`data-co-phone-setup=/);
  const calls = workspace.slice(workspace.indexOf('    function callsSetupHtml(calls){'), workspace.indexOf('    function phoneButton(){'));
  assert.match(calls, /const panel=ui\.setupPanel\(\{status,\.\.\.copy,attrs:`data-calls-setup="\$\{status\}"`,button\}\);/);
  assert.match(calls, /return calls\.length\?panel:`<div class="fmcm-setup-page">\$\{panel\}<\/div>`;/);
  assert.doesNotMatch(calls + texts, /fmcm-empty|fmcc-notice|fmco-phone-setup|fmco-btn|fmcm-primary/, 'a setup state has its own look again');
  assert.match(source, /<div class="fmcm-setup-page">\$\{phoneSetupHtml\('texts'\)\}<\/div>/);
  // The panel's button beats `.fmcm button` (0,1,1) so it looks the same inside Calls.
  assert.match(sheet, /\.fmcm-setup \.fmcm-setup-btn\{[^}]*background:var\(--primary,/);
  assert.match(rule('.fmco-content:has(>.fmcm){padding:0}.fmco-content>.fmcm'), /background:transparent/);
  assert.match(css, /\.fmco-content>\.fmcm>\.fmcm-view\{padding:16px\}/);
});

// GP-201: the Overview's Texts and Calls cards say where phone setup stands (as their tabs do) and offer Continue setup.
test('the overview Texts and Calls cards show phone setup with a Continue setup button', () => {
  const body = source.slice(source.indexOf('  function overviewSetupHtml(card){'), source.indexOf('  function renderOverview(root){'));
  const make = (channels, comms = true) => new Function('state', 'can', 'rootWindow', 'clean', 'object', 'esc',
    `const phoneChannel = (channel) => clean(object(state.phone?.channels)[channel]) || 'ready';\n${body}\nreturn overviewSetupHtml;`)(
    { phone: { channels } }, (key) => key !== 'comms.sms' || comms, { FirstMateGuides: { play() {} } },
    (value) => String(value ?? '').trim(), (value) => (value && typeof value === 'object' ? value : {}), (value) => String(value));
  const html = make({ texts: 'setup', calls: 'pending' });
  assert.match(html({ id: 'sms' }), /data-co-card-setup="setup".*Texts are not set up yet.*data-co-setup="phone">Continue setup/s);
  assert.match(html({ id: 'call' }), /Calls are pending approval/);
  assert.doesNotMatch(html({ id: 'call' }), /data-co-setup=/, 'nothing to continue while carriers review');
  assert.match(make({ texts: 'attention' })({ id: 'sms' }), /Texting registration needs changes.*Continue setup/s);
  assert.equal(make({ texts: 'ready', calls: 'ready' })({ id: 'sms' }), '');
  assert.equal(make({})({ id: 'call' }), '', 'no status: the card is as before');
  assert.equal(make({ texts: 'setup' })({ id: 'email' }), '');
  assert.equal(make({ texts: 'setup' }, false)({ id: 'sms' }), '', 'with comms.sms off the Texts and calls setup card offers it');
  const load = source.slice(source.indexOf('  async function loadView(){'), source.indexOf("      } else if (state.view === 'email') {"));
  assert.match(load, /loadPhoneStatus\(\)/, 'the overview loads the phone status');
  assert.match(source, /\['sms', 'overview'\]\.includes\(state\.view\)\) loadView\(\)/, 'after setup the overview shows where it stands');
  // On a phone the whole card opens its tab (.fmco-card-open::after); the button sits above that.
  assert.match(css, /\.fmco-card-setup-btn\{position:relative;z-index:1;/);
});

// GP-10: an email row keeps no empty gutter on its left for the unread dot; the dot sits before
// the name, so a read row lines up with the New email button like a text thread row.
test('email rows have no left gutter for the unread dot', () => {
  assert.match(rule('.fmco-mail-row'), /padding:11px 14px 10px;/);
  assert.match(rule('.fmco-mail-row.unread .fmco-mail-who:before'), /content:'';flex:none;align-self:center;width:7px;height:7px;[^}]*background:var\(--primary,/);
  assert.doesNotMatch(css, /\.fmco-mail-row\{[^}]*padding:[^;}]* 24px[;}]/, 'a 24px left gutter is back');
  assert.doesNotMatch(css, /\.fmco-mail-row(\.unread)?:before/, 'the dot is back in the row gutter');
});

// GP-232: the project window has one AI, the Agent tray (project-trays.js); the Comms tab has no Ask AI button
// or AI panel of its own. Messages an AI sent keep their AI chip.
test('the Comms tab has no Ask AI button or AI panel of its own', () => {
  for (const gone of ['data-co-ai-toggle', 'data-co-agent ', 'data-co-agent>', 'data-co-agent-send', 'fmco-ai-btn', 'fmco-agent-', 'state.agent', 'm_fe8a5736f9bbac', '.agent.createThread(', '.agent.send(']) {
    assert.ok(!source.includes(gone), `${gone} is back in the Comms tab`);
  }
  assert.match(source, /class="fmco-ai-chip"/);
  const trays = fs.readFileSync(path.join(root, 'public/libraries/project-trays/project-trays.js'), 'utf8');
  assert.match(trays, /\['agent',\{id:'agent',label:'Agent',icon:'fa-wand-magic-sparkles',capability:'apps.assistant'\}\]/);
});

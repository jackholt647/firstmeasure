// GP-402 (GP-398): the website chat's polls patch the conversation by key; they never rebuild it. A message already on
// screen stays the same node, the offline details form keeps what the visitor typed, the typing dots come and go in
// place, and a visitor scrolled up is not pulled to the end (docs/architecture/incremental-refresh.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const source = readFileSync(new URL('../public/libraries/chat-embed/firstmate-chat-embed.js', import.meta.url), 'utf8');
const body = (name) => {
  const start = source.indexOf(`\n    ${name}(`);
  assert.ok(start > 0, name);
  return source.slice(start, source.indexOf('\n    }\n', start));
};

test('renderBody patches the body by key and scrolls only when the visitor was at the end', () => {
  const render = body('renderBody');
  assert.doesNotMatch(render, /innerHTML/, 'no innerHTML on the body');
  assert.match(render, /this\.patchBody\(parts\)/);
  assert.match(render, /if \(options\.toEnd \|\| switched \|\| \(changed && atEnd\)\) this\.scrollToEnd\(\);/);
  assert.match(body('patchBody'), /node\.__fmceHtml !== html/, 'unchanged markup is left alone');
  assert.match(body('messageParts'), /`msg:\$\{key\}`/, 'messages are keyed by id');
});

test('controls are bound once on the body, and the poll renders only on a change', () => {
  assert.match(body('wireBody'), /this\.body\.addEventListener\('click'/);
  assert.doesNotMatch(body('wireBody'), /querySelectorAll/);
  assert.match(body('mount'), /this\.wireBody\(\);/);
  assert.doesNotMatch(body('renderBody'), /wireBody/);
  assert.match(body('async loadFeed'), /if \(added \|\| initial \|\| this\.agentTyping !== this\.lastAgentTyping/);
});

function chromePath(){
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!base || !existsSync(base)) return null;
  const dir = readdirSync(base).filter((name) => /^chromium-\d+$/.test(name)).sort().pop();
  const path = dir && `${base}/${dir}/chrome-linux64/chrome`;
  return path && existsSync(path) ? path : null;
}

test('a poll tick keeps nodes, scroll and form input', { skip: !chromePath() && 'set CHROME_PATH' }, async () => {
  const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch({ executablePath: chromePath() });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body></body>');
    await page.evaluate(() => {
      const at = (minutes) => new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString();
      window.__feed = {
        conversation: { status: 'open', live_status: 'offline', handling: 'human' },
        messages: Array.from({ length: 30 }, (_, index) => ({ id: `m${index}`, direction: index % 2 ? 'outbound' : 'inbound', text: `Message ${index}`, created_at: at(index), cursor: `c${String(index).padStart(3, '0')}` })),
        cursor: 'c029'
      };
      window.fetch = async (url) => {
        const path = String(url);
        const reply = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (/\/feed/.test(path)) {
          const after = new URL(path).searchParams.get('after');
          const feed = window.__feed;
          return reply({ ...feed, messages: after ? feed.messages.filter((message) => message.cursor > after) : feed.messages });
        }
        if (/\/messages$/.test(path)) return reply({ message: { id: 'm31', direction: 'inbound', text: 'Thanks', created_at: new Date(Date.UTC(2026, 11, 1, 12, 31)).toISOString(), cursor: 'c031' } });
        if (/\/sessions$/.test(path)) return reply({ visitor_token: 'v1', conversations: [{ id: 'c1', status: 'open' }], identified: false });
        return reply({ widget: { status: 'offline', ai: false, history_visible: false, voice: { mode: 'off' }, pre_chat: {}, copy: { greeting: 'Hi', offline_message: 'Away' }, appearance: { position: 'bottom_right', launcher_label: 'Chat', show_branding: false, font_family: 'Inter' } } });
      };
    });
    await page.addScriptTag({ content: source });
    const result = await page.evaluate(async () => {
      const widget = window.FirstMateChatEmbed.init({ widgetKey: 'cw_test', baseUrl: 'https://example.test/v1/chat' });
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      while (!widget.body) await wait(10);
      await widget.openPanel();
      clearTimeout(widget.pollTimer);
      const scroller = widget.body;
      scroller.style.scrollBehavior = 'auto';
      const marked = [...scroller.querySelectorAll('.fmce-msg')];
      marked.forEach((node) => { node.__mark = true; });
      const email = scroller.querySelector('[data-form="details"] input[name="email"]');
      email.value = 'visitor@example.test';
      scroller.scrollTop = 40;
      const scrolledTo = scroller.scrollTop;
      const nothingChanged = (() => { const count = scroller.children.length; return count; })();
      await widget.loadFeed();
      const sameAfterNoop = scroller.children.length === nothingChanged && scroller.scrollTop === scrolledTo;
      // An agent types, then answers.
      window.__feed.conversation.agent_typing = true;
      await widget.loadFeed();
      const typing = scroller.querySelector('.fmce-typing');
      window.__feed.conversation.agent_typing = false;
      window.__feed.messages.push({ id: 'm30', direction: 'outbound', text: 'New answer', created_at: new Date(Date.UTC(2026, 11, 1, 12, 30)).toISOString(), cursor: 'c030' });
      window.__feed.cursor = 'c030';
      await widget.loadFeed();
      const after = [...scroller.querySelectorAll('.fmce-msg')];
      const scrollKept = scroller.scrollTop === scrolledTo;
      // The visitor's own message: shown at once at the end, and the same bubble once the server has it.
      widget.input.value = 'Thanks';
      const sending = widget.handleSend();
      const pending = scroller.querySelector('.fmce-msg.pending');
      const atEndWhileSending = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
      await sending;
      clearTimeout(widget.pollTimer);
      return {
        ownMessageKept: !!pending && pending.isConnected && !pending.classList.contains('pending') && atEndWhileSending,
        sameAfterNoop,
        typingShown: !!typing,
        typingGone: !scroller.querySelector('.fmce-typing'),
        kept: marked.every((node) => node.isConnected && node.__mark),
        fresh: after.filter((node) => !node.__mark).map((node) => node.textContent),
        scrollKept,
        emailKept: scroller.querySelector('[data-form="details"] input[name="email"]') === email && email.value === 'visitor@example.test'
      };
    });
    assert.deepEqual(result, { ownMessageKept: true, sameAfterNoop: true, typingShown: true, typingGone: true, kept: true, fresh: ['New answer'], scrollKept: true, emailKept: true });
  } finally {
    await browser.close();
  }
});

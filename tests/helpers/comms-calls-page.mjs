// A page with the real comms call files and a stubbed comms API, for the call views' browser tests (GP-749):
// public/v1/tests/comms-call-views-browser.test.mjs.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../../public/v1/package.json', import.meta.url))('playwright-core');
const library = (name) => readFileSync(new URL(`../../public/libraries/${name}`, import.meta.url), 'utf8');
const ORIGIN = 'https://fm.test';
const SCRIPTS = ['platform-ui/platform-ui.js', 'app-runtime/slot-resolve.js', 'app-runtime/app-slots.js', 'audio-player/audio-player.js', 'apps/comms/communications-ui.js', 'apps/comms/workspace.js'];
const PAGE = `<!doctype html><html><head><meta charset="utf-8">${SCRIPTS.map((name) => `<script src="/libraries/${name}"></script>`).join('')}</head>
  <body style="margin:0;font-family:Arial"><div id="root" style="height:100vh"></div></body></html>`;

export const launch = () => chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });

/**
 * `answers` is what the comms API says: { 'GET calls/call_1': {...} } by method and path without its query, read again
 * on every request. `window.data` holds it in the page, `window.sent` every request, `window.opened` every opened call.
 */
export async function open(browser, { viewport = { width: 1200, height: 800 }, answers = {}, calling = true, permissions = {}, dark = false, flags = {}, late = false } = {}) {
  const page = await browser.newPage({ viewport, colorScheme: dark ? 'dark' : 'light' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (pathname.endsWith('/media')) return route.fulfill({ contentType: 'audio/mpeg', body: '' });
    if (!pathname.startsWith('/libraries/')) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: library(pathname.slice('/libraries/'.length)) });
  });
  // workspace.js takes Portal.CustomerPhone when it loads, so the stubs come first.
  await page.addInitScript(({ answers, calling, permissions, flags, late }) => {
    // As platform-attention does: every() hands back what stops it.
    window.polls = new Set();
    window.PlatformAttention = { every: (ms, run) => { const id = setInterval(run, ms); window.polls.add(id); return { stop: () => { clearInterval(id); window.polls.delete(id); } }; } };
    window.data = answers; window.sent = []; window.opened = []; window.did = [];
    window.__APP = { orgId: 'org_1', userId: 'user_1' };
    const answer = async (method, path, body) => {
      window.sent.push({ method, path, body });
      const found = window.data[`${method} ${path.split('?')[0]}`];
      if (found?.fail) throw Object.assign(new Error(found.fail), { status: found.status });
      return structuredClone(found ?? {});
    };
    window.CommsAPI = { customerUrl: (org, path) => `/v1/comms/organizations/${org}/${path}`, customer: (_org, path, body, method) => answer(method || (body ? 'POST' : 'GET'), path, body) };
    window.PlatformAPI = { request: (path, { method = 'GET', body } = {}) => answer(method, path, body) };
    const status = { voice_feature: calling, channels: { calls: calling ? 'ready' : 'off' }, settings: { enabled: calling }, permissions };
    // `late`: the phone status has not answered yet; window.answerStatus() is its answer.
    const known = status.permissions;
    if (late) { delete status.permissions; window.answerStatus = () => { status.permissions = known; window.dispatchEvent(new Event('fm:customer-calls:changed')); }; }
    const openCall = async (input) => { window.opened.push(input); return true; };
    window.Portal = {
      CustomerPhone: { status, dialer: { active: false }, currentCall: null, refreshStatus: async () => status, open: openCall,
        supervise: async (mode) => { window.did.push(['supervise', mode]); }, startDialer: async (options) => { window.did.push(['dial', options]); Portal.CustomerPhone.dialer.active = true; },
        pauseDialer: () => { window.did.push(['pause']); Portal.CustomerPhone.dialer.active = false; }, availability: async (on) => { window.did.push(['availability', on]); } },
      CallTray: { open: openCall, listDone: (id) => window.did.push(['done', id]) },
    };
    Object.assign(window, flags);
  }, { answers, calling, permissions, flags, late });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Portal.CommunicationsUI.cssLoaded());
  return { page, errors };
}
/** Where a drawn element is, or null when it is not shown. */
export const box = (page, selector) => page.evaluate((s) => { const el = document.querySelector(s); if (!el || getComputedStyle(el).visibility === 'hidden') return null; const r = el.getBoundingClientRect(); return r.width && r.height ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; }, selector);
export const overflows = (page) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// The Feedback tab sizes itself by the room it gets, never the screen (2026-12-07, Jack): with the in-page assistant
// docked on the left (400px of a 1280px window) Delivery and Workflow keep the preview on the right of a thin settings
// column that still reads well, Responses keeps its five figures in a row, and nothing overflows. Without room for both
// (a phone) the preview goes under the settings.
const SETTINGS = {
  survey:{ scale:5, question:'How did we do?', comment_prompt:'Anything else?', low_comment_prompt:'What went wrong?', thank_you:'Thanks!' },
  review:{ mode:'threshold', threshold:4, prompt:'Share it?', low_note:'Thanks for telling us.', destinations:[{ id:'google', label:'Google', url:'https://g.page/r/x', icon:'fab fa-google' }] },
  channels:{ sms:true, email:true, portal:false },
  messages:{ sms_text:'Hi {{customer_first_name}}, thanks for choosing {{company_name}}! {{link}}', email_subject:'How did we do?', email_body:'Hi {{link}}' },
  delivery:{ trigger:'project_completed' }
};
const REQUESTS = { totals:{ sent:3, rated:2, average_rating:4.5, review_clicks:1 }, requests:[{ id:'r1', rating:5, rating_scale:5, contact:{ name:'Sarah Mitchell' }, project_title:'Roof replacement', comment:'Great crew', rated_at:'2026-11-01', sends:[{ channel:'sms', sent_at:'2026-10-30' }] }] };

// The page's own width: a 1280px window less the left column (250), the docked assistant (400 + 16) and the page's padding.
const CASES = [
  { name:'beside the docked assistant', width:565, side:true },
  { name:'a wide page', width:1140, side:true },
  { name:'a phone', width:366, side:false }
];

test('Feedback lays out by the width it has: the preview beside a thin settings column, under it on a phone', async () => {
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless:true });
  try {
    const page = await browser.newPage({ viewport:{ width:1280, height:900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent('<style>body{margin:0;font:14px Arial}main{height:100vh;display:flex;flex-direction:column}.scroller{flex:1 1 0;min-height:0;overflow:auto;box-sizing:content-box}</style><main></main>');
    await page.evaluate(({ settings, requests }) => {
      window.PlatformAPI = { request:async (path, options) => path.endsWith('/requests') ? requests : { settings:options?.method === 'PUT' ? options.body : settings, revision:1, available_channels:{ sms:true, email:true, portal:true } } };
    }, { settings:SETTINGS, requests:REQUESTS });
    await page.addScriptTag({ content:await readFile(new URL('../../libraries/app-runtime/app-slots.js', import.meta.url), 'utf8') });
    await page.addScriptTag({ content:await readFile(new URL('../../libraries/apps/settings/feedback.js', import.meta.url), 'utf8') });
    for (const layout of CASES) {
      for (const view of ['delivery', 'workflow', 'responses']) {
        const measured = await page.evaluate(async ({ width, view }) => {
          window.FirstMateFeedbackSettings.destroy(window.__host);
          const header = document.createElement('div');
          const host = document.createElement('div');
          host.className = 'scroller';
          host.style.width = `${width}px`;
          document.querySelector('main').replaceChildren(header, host);
          window.__host = host;
          window.FirstMateFeedbackSettings.mount(host, { orgId:'org-one', initialView:view, headerHost:header });
          for (let i = 0; i < 100 && !host.querySelector('.fb-card,.fb-row'); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const box = (selector) => host.querySelector(selector)?.getBoundingClientRect() || null;
          const col = box('.fb-col'), preview = box('.fb-preview');
          const overflowing = [...host.querySelectorAll('.fb-root *')].filter((element) => element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX === 'visible' && !element.closest('.fb-filters')).map((element) => element.className || element.tagName);
          const stats = [...host.querySelectorAll('.fb-stat')].map((stat) => Math.round(stat.getBoundingClientRect().top));
          return { col:col && Math.round(col.width), beside:!!(col && preview && preview.left >= col.right - 1), sideways:host.scrollWidth - host.clientWidth, overflowing, statRows:new Set(stats).size };
        }, { width:layout.width, view });
        const where = `${layout.name}, ${view}`;
        assert.equal(measured.sideways, 0, `${where}: nothing scrolls sideways`);
        assert.deepEqual(measured.overflowing, [], `${where}: nothing overflows`);
        if (view === 'responses') {
          if (layout.width >= 480) assert.equal(measured.statRows, 1, `${where}: the five figures in one row`);
          continue;
        }
        assert.equal(measured.beside, layout.side, `${where}: the preview ${layout.side ? 'beside' : 'under'} the settings`);
        if (layout.side) assert.ok(measured.col >= 280, `${where}: the settings column keeps room to read (${measured.col}px)`);
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

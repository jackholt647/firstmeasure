import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// FM-548: the Feedback tab on a phone: explanations are (i) tips, not paragraphs; nothing scrolls sideways. Since
// 2026-12-07 (Jack) the portal tab draws the shared app header (AppChrome.header through AppSlots: icon and title, the
// Delivery / Workflow / Responses strip) above the page, the views have no intro, options have no notes, the channels
// follow the organization, and Delivery and Workflow share one preview with its Text / Email / Portal switch under it.
// Settings keeps its own heading.
const SETTINGS = {
  survey:{ scale:5, question:'How did we do?', comment_prompt:'Anything else?', low_comment_prompt:'What went wrong?', thank_you:'Thanks!' },
  review:{ mode:'threshold', threshold:4, prompt:'Share it?', low_note:'Thanks for telling us.', destinations:[{ id:'google', label:'Google', url:'', icon:'fab fa-google' }] },
  channels:{ sms:true, email:true, portal:false },
  messages:{ sms_text:'Hi {{customer_first_name}} {{link}}', email_subject:'How did we do?', email_body:'Hi {{link}}' },
  delivery:{ trigger:'project_completed' }
};

async function mounted(page, surface, view, available = { sms:true, email:true, portal:true }){
  return page.evaluate(async ({ settings, surface, view, available }) => {
    window.__available = available;
    window.FirstMateFeedbackSettings.destroy(window.__host);
    const shell = document.createElement('div');
    shell.className = 'shell';
    const header = document.createElement('div');
    const host = document.createElement('div');
    host.className = 'scroller';
    shell.append(header, host);
    document.querySelector('main').replaceChildren(shell);
    window.__host = host;
    window.FirstMateFeedbackSettings.mount(host, { orgId:'org-one', surface, initialView:view, ...(surface === 'settings' ? {} : { headerHost:header }) });
    for (let i = 0; i < 100 && !(host.querySelector('.fb-card,.fb-stats')); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    return !!shell.querySelector('[data-fb-tab]') && !!settings;
  }, { settings:SETTINGS, surface, view, available });
}

test('the Feedback tab: shared header, no intros or notes, channels by organization, one preview, phone layout', async () => {
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless:true });
  try {
    const page = await browser.newPage({ viewport:{ width:433, height:870 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent('<style>body{margin:0;font:14px Arial}main{height:100vh}.shell{height:100%;display:flex;flex-direction:column}.scroller{flex:1 1 0;min-height:0;overflow:auto;padding:12px;box-sizing:border-box}</style><main></main>');
    await page.evaluate((settings) => {
      window.PlatformAPI = { request:async (path, options) => path.endsWith('/requests')
        ? { totals:{ sent:3, rated:2, average_rating:4.5, review_clicks:1 }, requests:[{ id:'r1', rating:5, contact:{ name:'Sarah Mitchell' }, project_title:'Roof replacement', comment:'Great crew', rated_at:'2026-11-01' }] }
        : { settings:options?.method === 'PUT' ? options.body : { ...settings, delivery:{ trigger:window.__trigger || settings.delivery.trigger } }, revision:1, available_channels:window.__available,
          timing_rules:{ timings:{
            project_completed:{ rule_id:'platform_feedback_after_completion', event:'work.plan.completed', limit:{ template_ids:[], category_ids:[] }, applies_to:'all' },
            final_payment:{ rule_id:'platform_feedback_after_final_payment', event:'payment.received', limit:{ template_ids:[], category_ids:[] }, applies_to:'all' },
            crew_completed:{ rule_id:'platform_feedback_after_crew_closeout', event:'crew.checklist.completed', limit:{ template_ids:[], category_ids:[] }, applies_to:'all' } },
            kinds_of_work:{ templates:[{ id:'roofing', name:'Roofing', category_ids:['production'] }, { id:'gutters', name:'Gutters', category_ids:['production'] }], categories:[{ id:'production', label:'Production' }] } } } };
    }, SETTINGS);
    await page.addScriptTag({ content:await readFile(new URL('../../libraries/app-runtime/app-slots.js', import.meta.url), 'utf8') });
    await page.addScriptTag({ content:await readFile(new URL('../../libraries/apps/settings/feedback.js', import.meta.url), 'utf8') });

    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    for (const view of ['delivery', 'workflow', 'responses']) {
      assert.ok(await mounted(page, undefined, view), view);
      assert.equal(await page.locator('[data-app-header="shared"] h1').textContent(), 'Feedback', `${view}: the shared app header`);
      assert.equal(await page.locator('[data-app-header="shared"] app-tab-strip [data-fb-tab]').count(), 3, `${view}: the views are the platform tab strip`);
      assert.equal(await page.locator('[data-app-header="shared"] [data-fb-tab][aria-current="page"]').getAttribute('data-fb-tab'), view);
      assert.equal(await page.locator('.fb-head').count(), 0, `${view}: no second heading`);
      assert.equal(await page.locator('.fb-page-intro').count(), 0, `${view}: no view intro`);
      assert.equal(await sideways(), 0, `${view} scrolls sideways`);
    }

    await mounted(page, undefined, 'delivery');
    // Delivery asks two questions, with no tips or notes: when (the timing presets, one column, each an automation
    // rule whose words show under the chosen one) and what each message says (one channel per tab).
    assert.deepEqual((await page.locator('.fb-card-head strong').allTextContents()).map((words) => words.trim()), ['When should this be sent?', 'What should each message say?']);
    assert.equal(await page.locator('.fb-root [data-fb-tip]').count(), 0, 'Delivery has no tips');
    assert.deepEqual(await page.locator('.fb-rule-pick').evaluateAll((options) => options.map((option) => option.textContent.trim())),
      ['Manually only', 'When work is completed', 'After final payment'], 'the timings, one column, no crew closeout');
    const columns = await page.locator('.fb-rule').evaluateAll((rows) => new Set(rows.map((row) => Math.round(row.getBoundingClientRect().left))).size);
    assert.equal(columns, 1);
    assert.equal(await page.locator('.fb-root p').count(), 1, 'the only words are the chosen rule\'s');
    assert.match(await page.locator('.fb-rule.on .fb-rule-text').textContent(), /every stage of its scope is done.*Runs for every project: Roofing and Gutters\./);
    assert.equal(await page.locator('.fb-rule-details').count(), 0, 'details wait for More details');
    await page.locator('[data-fb-rule-more]').click();
    assert.match(await page.locator('.fb-rule-details').textContent(), /platform_feedback_after_completion/);
    assert.match(await page.locator('.fb-rule-details').textContent(), /Text and Email/);
    // Edit opens the in-page assistant with the rule in its message box.
    await page.evaluate(() => { window.__opened = 0; window.__draft = ''; window.PlatformAssistant = { open(){ window.__opened += 1; }, setDraft(text){ window.__draft = text; } }; });
    await page.locator('[data-fb-rule-edit]').click();
    assert.equal(await page.evaluate(() => window.__opened), 1);
    assert.match(await page.evaluate(() => window.__draft), /^I want to make some small changes to this automation: "When work is completed" \(automation rule platform_feedback_after_completion\)/);
    // Picking a preset types its rule's words in; manual has no rule to edit.
    await page.locator('[data-fb-trigger="final_payment"]').click();
    assert.equal(await page.locator('.fb-rule.on [data-fb-trigger]').getAttribute('data-fb-trigger'), 'final_payment');
    await page.waitForFunction(() => /final payment comes in\. Runs for every project/.test(document.querySelector('.fb-rule.on [data-fb-rule-text]')?.textContent || ''));
    assert.match(await page.locator('.fb-rule.on .fb-sr').textContent(), /final payment comes in/, 'a screen reader gets the words at once');
    await page.locator('[data-fb-trigger="manual"]').click();
    assert.equal(await page.locator('[data-fb-rule-edit]').count(), 0);
    assert.equal(await page.locator('.fb-savebar').isVisible(), true, 'a new timing waits for Save');
    await page.locator('[data-fb-discard]').click();
    // A company still on the crew closeout keeps seeing it, chosen, under the three.
    await page.evaluate(() => { window.__trigger = 'crew_completed'; });
    await mounted(page, undefined, 'delivery');
    assert.deepEqual(await page.locator('.fb-rule-pick').allTextContents(), ['Manually only', 'When work is completed', 'After final payment', 'After crew closeout']);
    assert.equal(await page.locator('.fb-rule.on [data-fb-trigger]').getAttribute('data-fb-trigger'), 'crew_completed');
    await page.evaluate(() => { window.__trigger = ''; });
    await mounted(page, undefined, 'delivery');
    // Each channel is a tab holding its on/off and, while on, its message.
    assert.deepEqual(await page.locator('.fb-message-tabs [data-fb-message-tab]').allTextContents(), ['Text', 'Email', 'Portal']);
    assert.equal(await page.locator('[data-fb-input="sms"]').count(), 1);
    await page.locator('[data-fb-channel-set="off"]').click();
    assert.equal(await page.locator('[data-fb-input="sms"]').count(), 0, 'a channel switched off hides its message');
    assert.equal(await page.locator('[data-fb-message-tab="sms"]').getAttribute('class'), 'is-off');
    await page.locator('[data-fb-discard]').click();
    // The tab is the channel the preview shows.
    await page.locator('.fb-message-tabs [data-fb-message-tab="email"]').click();
    assert.equal(await page.locator('[data-fb-preview] [data-fb-pv-screen]').getAttribute('data-fb-pv-screen'), 'email');
    await page.locator('.fb-message-tabs [data-fb-message-tab="sms"]').click();
    const tipHost = async () => { await mounted(page, undefined, 'workflow'); return page.locator('.fb-card-head [data-fb-tip]').first(); };
    const tip = await tipHost();
    assert.equal(await tip.locator('.fb-hint-tip').isVisible(), false);
    await tip.click();
    assert.equal(await tip.locator('.fb-hint-tip').isVisible(), true, 'a tap opens a tip');
    await page.locator('.fb-card-head strong').nth(1).click();
    assert.equal(await tip.locator('.fb-hint-tip').isVisible(), false, 'a tap elsewhere closes it');
    await mounted(page, undefined, 'delivery');
    assert.equal(await page.locator('.fb-savebar').isVisible(), false, 'the hidden save bar takes no room');

    // One preview on both views: the phone, then the Text / Email / Portal switch (the platform segmented control).
    const preview = async () => page.locator('[data-fb-preview]').evaluate((wrap) => ({
      parts:[...wrap.children].map((child) => child.className.trim()),
      channels:[...wrap.querySelectorAll('[data-fb-pv-tab]')].map((button) => button.textContent.trim()),
      screen:wrap.querySelector('[data-fb-pv-screen]').dataset.fbPvScreen
    }));
    const delivery = await preview();
    assert.deepEqual(delivery.parts, ['fb-phone', 'fb-segmented fill']);
    assert.deepEqual(delivery.channels, ['Text', 'Email', 'Portal']);
    assert.equal(delivery.screen, 'sms');
    await page.locator('[data-fb-pv-tab="email"]').click();
    assert.equal((await preview()).screen, 'email');
    assert.equal(await page.locator('.fb-message-tabs [data-fb-message-tab="email"]').getAttribute('aria-pressed'), 'true', 'the message editor follows the channel previewed');
    await page.locator('[data-fb-pv-open]').first().click();
    assert.equal((await preview()).screen, 'page', 'the link opens the rating page');
    await mounted(page, undefined, 'workflow');
    const workflow = await preview();
    assert.deepEqual(workflow.parts, delivery.parts, 'Workflow has the same preview');
    assert.deepEqual(workflow.channels, delivery.channels);
    assert.equal(workflow.screen, 'page', 'Workflow opens on the rating page');
    await page.locator('[data-fb-pv-tab="portal"]').click();
    assert.equal((await preview()).screen, 'portal', 'every channel previews on Workflow too');
    assert.equal(await page.locator('.fb-mode button[aria-pressed="true"]').getAttribute('data-fb-mode-value'), 'threshold', 'review mode is a segmented control');

    // Channels the organization does not have stay as locked tabs, with the reason; nothing to switch on or edit.
    await mounted(page, undefined, 'delivery', { sms:false, email:true, portal:false });
    const text = page.locator('.fb-message-tabs [data-fb-message-tab="sms"]');
    assert.equal(await text.getAttribute('class'), 'locked');
    assert.match(await text.getAttribute('data-fm-tooltip'), /Text messages are off/);
    await text.click();
    assert.match(await page.locator('.fb-channel-locked').textContent(), /Text messages are off for your company/);
    assert.equal(await page.locator('[data-fb-channel-set], [data-fb-input="sms"]').count(), 0, 'a locked channel cannot be switched on or edited');
    assert.equal(await page.locator('.fb-savebar').isVisible(), false, 'nothing changed');
    assert.equal(await page.locator('.fb-message-tabs [data-fb-message-tab="portal"]').getAttribute('class'), 'locked');
    assert.equal(await page.locator('.fb-message-tabs [data-fb-message-tab="email"]').getAttribute('class'), 'is-on');

    // Inside Settings the app keeps its own heading (Settings decides what to show around it), and its views are the
    // `.fb-subtabs` row Settings lifts into its own sub-tab bar.
    await mounted(page, 'settings', 'delivery');
    assert.equal(await page.locator('.fb-head').isVisible(), true);
    assert.equal(await page.locator('[data-app-header]').count(), 0);
    assert.equal(await page.locator('.fb-subtabs [data-fb-tab]').count(), 3);

    // A desktop: the header's title shows, the preview is a sticky column the height of the visible page.
    await page.setViewportSize({ width:1440, height:900 });
    await mounted(page, undefined, 'delivery');
    assert.equal(await page.locator('[data-app-header="shared"] h1').isVisible(), true);
    const box = await page.locator('[data-fb-preview]').evaluate((wrap) => {
      const scroller = wrap.closest('.scroller'), before = wrap.getBoundingClientRect().top;
      scroller.scrollTop = 400;
      return { height:wrap.getBoundingClientRect().height, visible:scroller.clientHeight - 24, position:getComputedStyle(wrap).position, moved:wrap.getBoundingClientRect().top - before, scrolled:scroller.scrollTop };
    });
    assert.equal(box.position, 'sticky');
    assert.ok(Math.abs(box.height - box.visible) <= 1, `the preview uses the visible height (${box.height} of ${box.visible})`);
    if (box.scrolled > 0) assert.equal(box.moved, 0, 'the preview does not drift as the page scrolls');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

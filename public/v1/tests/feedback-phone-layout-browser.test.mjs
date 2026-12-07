import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// FM-548: the Feedback tab on a phone: explanations are (i) tips, not paragraphs; nothing scrolls sideways. Since
// 2026-12-07 (Jack) the portal tab draws the shared app header (AppChrome.header through AppSlots: icon and title, the
// Delivery / Workflow / Responses strip) above the page, the views have no intro, options have no notes, the channels
// follow the organization, and Delivery and Workflow share one preview. Later that day (Jack) the preview put the
// Text / Email / Portal switch on top and the customer's steps under the phone (numbered, named in tooltips, with
// Restart), and Workflow became three questions, each with an eye that shows its step. Settings keeps its own heading.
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
    // Channels on come first, then off but available, then ones the company does not have; the first is what opens.
    await mounted(page, undefined, 'delivery', { sms:false, email:false, portal:true });
    assert.deepEqual(await page.locator('[data-fb-message-tab]').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.fbMessageTab)), ['portal', 'sms', 'email']);
    assert.equal(await page.locator('[data-fb-message-tab="portal"]').getAttribute('aria-pressed'), 'true', 'opens on a channel that can work');
    assert.deepEqual(await page.locator('[data-fb-pv-tab]').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.fbPvTab)), ['portal', 'sms', 'email']);
    assert.equal(await page.locator('[data-fb-preview] [data-fb-pv-screen]').getAttribute('data-fb-pv-screen'), 'portal');
    await mounted(page, undefined, 'delivery');
    assert.deepEqual(await page.locator('[data-fb-message-tab]').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.fbMessageTab)), ['sms', 'email', 'portal'], 'on, on, off');
    // Workflow asks its questions with no tips either.
    await mounted(page, undefined, 'workflow');
    assert.equal(await page.locator('.fb-root [data-fb-tip]').count(), 0, 'Workflow has no tips');
    // A review link with no address asks nobody for a review: the Workflow says so in red, the preview (only what the
    // customer sees) just thanks them, and typing an address clears the warning.
    assert.equal(await page.locator('[data-fb-no-review-link]').isVisible(), true);
    await page.locator('[data-fb-pv-step]').nth(3).click();
    assert.equal(await page.locator('[data-fb-preview] .fb-pv-warn').count(), 0, 'no note for staff inside the preview');
    assert.equal(await page.locator('[data-fb-preview] .fb-pv-dest').count(), 0);
    await page.locator('[data-fb-dest-url="0"]').fill('https://g.page/r/x');
    assert.equal(await page.locator('[data-fb-no-review-link]').isVisible(), false);
    assert.equal(await page.locator('[data-fb-preview] .fb-pv-dest').count(), 1);
    await page.locator('[data-fb-discard]').click();
    await mounted(page, undefined, 'delivery');
    assert.equal(await page.locator('.fb-savebar').isVisible(), false, 'the hidden save bar takes no room');

    // One preview on both views: the Text / Email / Portal switch (the platform segmented control), the phone, the steps.
    const preview = async () => page.locator('[data-fb-preview]').evaluate((wrap) => ({
      parts:[...wrap.children].map((child) => child.className.trim()),
      channels:[...wrap.querySelectorAll('[data-fb-pv-tab]')].map((button) => button.textContent.trim()),
      steps:[...wrap.querySelectorAll('[data-fb-pv-step]')].map((button) => `${button.textContent.trim()} ${button.dataset.fmTooltip}${button.getAttribute('aria-current') ? '*' : ''}`),
      screen:wrap.querySelector('[data-fb-pv-screen]').dataset.fbPvScreen
    }));
    const delivery = await preview();
    assert.deepEqual(delivery.parts, ['fb-segmented fill fb-pv-channels', 'fb-phone', 'fb-pv-nav'], 'switch on top, phone, steps under it');
    assert.deepEqual(delivery.channels, ['Text', 'Email', 'Portal']);
    assert.deepEqual(delivery.steps, ['1 Text message*', '2 Rating page', '3 Follow-up', '4 Review ask', '5 Lower rating'], 'each step is named in its tooltip');
    assert.equal(delivery.screen, 'sms');
    await page.locator('[data-fb-pv-tab="email"]').click();
    assert.equal((await preview()).screen, 'email');
    assert.equal((await preview()).steps[0], '1 Email*', 'the first step is the channel switched to');
    assert.equal(await page.locator('.fb-message-tabs [data-fb-message-tab="email"]').getAttribute('aria-pressed'), 'true', 'the message editor follows the channel previewed');
    await page.locator('[data-fb-pv-open]').first().click();
    assert.equal((await preview()).screen, 'rating', 'the link opens the rating page');
    await page.locator('[data-fb-pv-star="2"]').click();
    assert.equal((await preview()).screen, 'comment', 'a star opens the follow-up');
    assert.match(await page.locator('.fb-pv-textarea').textContent(), /What went wrong/, 'a low rating gets the low-rating follow-up');
    await page.locator('[data-fb-pv-send]').click();
    assert.equal((await preview()).screen, 'private', 'a low rating ends on the private note');
    assert.match(await page.locator('[data-fb-pv-stage]').textContent(), /Thanks for telling us/);
    await page.locator('[data-fb-pv-step="review"]').click();
    assert.equal((await preview()).screen, 'review', 'a step in the strip jumps there');
    await page.locator('[data-fb-pv-restart]').click();
    assert.equal((await preview()).steps[0], '1 Email*', 'Restart goes back to step 1');
    assert.equal(await page.evaluate(() => window.FirstMateFeedbackSettings.previewSteps(window.__host).length), 5);
    await page.evaluate(() => window.FirstMateFeedbackSettings.preview(window.__host, { channel:'portal', step:'message' }));
    assert.equal((await preview()).screen, 'portal', 'the preview API switches the channel');

    await mounted(page, undefined, 'workflow');
    const workflow = await preview();
    assert.deepEqual(workflow.parts, delivery.parts, 'Workflow has the same preview');
    assert.deepEqual(workflow.channels, delivery.channels);
    assert.equal(workflow.screen, 'rating', 'Workflow opens on the rating page');
    assert.deepEqual(await page.locator('.fb-wf-title').allTextContents(),
      ['What should we say to ask for a rating?', 'When should we ask them to leave a review?', 'How should we ask for the review?'], 'three questions');
    assert.equal(await page.locator('.fb-col p').count(), 0, 'no subtitles');
    for (const [section, screen] of [['how', 'review'], ['when', 'private'], ['ask', 'rating']]) {
      await page.locator(`[data-fb-wf="${section}"] .fb-eye`).click();
      assert.equal((await preview()).screen, screen, `the ${section} section's eye shows its step`);
    }
    assert.equal(await page.locator('[data-fb-wf="how"] [data-fb-dest-add]').count(), 5, 'the review links live in the how section');
    await page.locator('[data-fb-pv-tab="portal"]').click();
    assert.equal((await preview()).screen, 'portal', 'every channel previews on Workflow too');
    assert.equal(await page.locator('.fb-mode button[aria-pressed="true"]').getAttribute('data-fb-mode-value'), 'threshold', 'review mode is a segmented control');
    await page.locator('[data-fb-mode-value="never"]').click();
    assert.equal(await page.locator('[data-fb-wf="how"]').count(), 0, 'no review ask: the how section goes');
    assert.deepEqual((await preview()).steps.map((step) => step.replace('*', '')), ['1 Customer portal', '2 Rating page', '3 Follow-up', '4 Thank you', '5 Lower rating'], 'never asking for a review ends on the thank-you or the private note');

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
      const gap = () => Math.round(wrap.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
      const top = gap();
      // Make the page taller than the preview, so it scrolls.
      wrap.parentElement.querySelector('.fb-col').style.paddingBottom = '1200px';
      scroller.scrollTop = 400;
      return { height:wrap.getBoundingClientRect().height, visible:scroller.clientHeight - 24, position:getComputedStyle(wrap).position, moved:wrap.getBoundingClientRect().top - before, scrolled:scroller.scrollTop, top, scrolledGap:gap() };
    });
    assert.equal(box.top, 12, 'the preview starts at the scroller padding');
    assert.ok(box.scrolled > 0);
    assert.equal(box.scrolledGap, box.top, 'scrolled, the gap above the preview stays the same (its sticky top is not the padding twice)');
    assert.equal(box.position, 'sticky');
    assert.ok(Math.abs(box.height - box.visible) <= 1, `the preview uses the visible height (${box.height} of ${box.visible})`);
    if (box.scrolled > 0) assert.equal(box.moved, 0, 'the preview does not drift as the page scrolls');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

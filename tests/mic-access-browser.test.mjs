// GP-432: asking for the microphone never just fails. FirstMateMicAccess.getStream explains a refusal and offers
// Try again (and app settings inside the phone app), retries once by itself inside the app (Android refuses a
// request while another is being answered), and runs one request at a time. Audio notes use it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const micAccess = readFileSync(new URL('../public/libraries/mic-access/mic-access.js', import.meta.url), 'utf8');
const audioNotes = readFileSync(new URL('../public/libraries/audio-notes/audio-notes.js', import.meta.url), 'utf8');

// getUserMedia answers from a script: each call takes the next outcome ('ok' or an error name).
const stub = (outcomes, extra = '') => `
  window.__calls = [];
  window.__outcomes = ${JSON.stringify(outcomes)};
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async (constraints) => {
    window.__calls.push(constraints);
    const next = window.__outcomes.shift() || 'ok';
    if (next !== 'ok') throw new DOMException('stubbed ' + next, next);
    return { getTracks: () => [], getAudioTracks: () => [] };
  } } });
  ${extra}`;

async function withPage(run){
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body></body>');
    await run(page);
  } finally { await browser.close(); }
}

test('a refused microphone is explained and Try again asks again', async () => {
  await withPage(async (page) => {
    await page.addScriptTag({ content: stub(['NotAllowedError', 'ok']) });
    await page.addScriptTag({ content: micAccess });
    await page.evaluate(() => { window.__result = FirstMateMicAccess.getStream({ audio:true }, { purpose:'record audio' }).then(() => 'stream', (error) => error.code); });
    await page.waitForSelector('.fm-mic-dialog');
    const text = await page.textContent('.fm-mic-dialog');
    assert.match(text, /Allow the microphone|microphone is blocked/);
    assert.match(text, /record audio/);
    assert.match(text, /NotAllowedError/);
    assert.equal(await page.$('.fm-mic-settings'), null, 'a browser has no app settings button');
    await page.click('.fm-mic-retry');
    assert.equal(await page.evaluate(() => window.__result), 'stream');
    assert.equal(await page.evaluate(() => window.__calls.length), 2);
    assert.equal(await page.$('.fm-mic-dialog'), null);
  });
});

test('closing the explanation rejects as cancelled', async () => {
  await withPage(async (page) => {
    await page.addScriptTag({ content: stub(['NotReadableError']) });
    await page.addScriptTag({ content: micAccess });
    await page.evaluate(() => { window.__result = FirstMateMicAccess.getStream().then(() => 'stream', (error) => [error.code, error.message, error.errorName]); });
    await page.waitForSelector('.fm-mic-dialog');
    assert.match(await page.textContent('.fm-mic-dialog'), /microphone is busy/);
    await page.click('.fm-mic-cancel');
    const [code, message, name] = await page.evaluate(() => window.__result);
    assert.equal(code, 'cancelled');
    assert.match(message, /cancelled/);
    assert.equal(name, 'NotReadableError');
  });
});

test('inside the phone app a refusal is retried once quietly, then offers app settings', async () => {
  await withPage(async (page) => {
    const app = `window.__settings = 0; window.PhoneFeatures = { isNative: () => true, openSettings: async () => { window.__settings++; } };`;
    await page.addScriptTag({ content: stub(['NotAllowedError', 'ok'], app) });
    await page.addScriptTag({ content: micAccess });
    assert.equal(await page.evaluate(() => FirstMateMicAccess.getStream().then(() => 'stream')), 'stream');
    assert.equal(await page.$('.fm-mic-dialog'), null, 'the quiet retry needs no dialog');

    await page.evaluate(() => { window.__outcomes = ['NotAllowedError', 'NotAllowedError', 'ok']; window.__result = FirstMateMicAccess.getStream().then(() => 'stream'); });
    await page.waitForSelector('.fm-mic-settings');
    await page.click('.fm-mic-settings');
    assert.equal(await page.evaluate(() => window.__settings), 1);
    await page.click('.fm-mic-retry');
    assert.equal(await page.evaluate(() => window.__result), 'stream');
  });
});

test('requests run one at a time and fall back from constraints the device cannot meet', async () => {
  await withPage(async (page) => {
    await page.addScriptTag({ content: stub(['OverconstrainedError', 'ok', 'ok']) });
    await page.addScriptTag({ content: micAccess });
    const result = await page.evaluate(async () => {
      const order = [];
      const real = navigator.mediaDevices.getUserMedia;
      let active = 0, overlap = false;
      navigator.mediaDevices.getUserMedia = async (c) => { active++; overlap ||= active > 1; await new Promise((r) => setTimeout(r, 20)); try { return await real(c); } finally { active--; } };
      await Promise.all([1, 2].map((n) => FirstMateMicAccess.getStream({ audio:{ deviceId:{ exact:'gone' } } }).then(() => order.push(n))));
      return { order, overlap, calls: window.__calls };
    });
    assert.deepEqual(result.order, [1, 2]);
    assert.equal(result.overlap, false);
    assert.deepEqual(result.calls[1], { audio:true });
  });
});

test('audio notes ask through the helper instead of failing with "Microphone access is required"', async () => {
  await withPage(async (page) => {
    await page.addScriptTag({ content: stub(['NotAllowedError']) + 'window.MediaRecorder = function(){};' });
    await page.addScriptTag({ content: micAccess });
    await page.addScriptTag({ content: audioNotes });
    await page.evaluate(() => { const mount = document.createElement('div'); document.body.append(mount); window.__result = FirstMateAudioNotes.recordInline({ mount }).then(() => 'recorded', (error) => error.message); });
    await page.waitForSelector('.fm-mic-dialog');
    await page.click('.fm-mic-cancel');
    const message = await page.evaluate(() => window.__result);
    assert.match(message, /cancelled/);
    assert.doesNotMatch(message, /Microphone access is required/);
  });
});

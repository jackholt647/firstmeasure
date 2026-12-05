// The shared audio player (libraries/audio-player): nothing is fetched before play, seeking asks the media route
// for a byte range instead of the whole file, the speed control sets the rate, a waveform is drawn only from
// stored peaks, and audio-notes' player API hands off to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

function wav(seconds){
  const rate = 8000, data = Buffer.alloc(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) data.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('one player for recordings: lazy, ranged, speed control, peaks or a plain bar', async () => {
  const [player, notes] = await Promise.all([
    readFile(new URL('../../libraries/audio-player/audio-player.js', import.meta.url), 'utf8'),
    readFile(new URL('../../libraries/audio-notes/audio-notes.js', import.meta.url), 'utf8')
  ]);
  const file = wav(120);
  const browser = await chromium.launch({executablePath: chromePath, headless: true, args: ['--autoplay-policy=no-user-gesture-required']});
  try {
    const page = await browser.newPage(), errors = [], requests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://player.test/', (route) => route.fulfill({contentType: 'text/html', body: '<!doctype html><body><div id="host"></div></body>'}));
    await page.route('https://player.test/media/**', (route) => {
      const range = route.request().headers().range || '';
      requests.push(range || 'whole');
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (!match) return route.fulfill({status: 200, contentType: 'audio/wav', headers: {'accept-ranges': 'bytes'}, body: file});
      const start = Number(match[1]), end = match[2] ? Math.min(Number(match[2]), file.length - 1) : Math.min(file.length - 1, start + 65535);
      return route.fulfill({status: 206, contentType: 'audio/wav', headers: {'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${file.length}`}, body: file.subarray(start, end + 1)});
    });
    await page.goto('https://player.test/');
    await page.addScriptTag({content: player});
    await page.addScriptTag({content: notes});
    await page.evaluate(() => {
      const host = document.getElementById('host');
      host.innerHTML = window.FirstMateAudioPlayer.html({url: '/media/long.wav', duration: 120, label: 'Call recording'})
        + `<div id="peaks">${window.FirstMateAudioPlayer.html({url: '/media/long.wav', duration: 120, peaks: Array.from({length: 600}, (_, i) => (i % 10) / 10)})}</div>`
        + `<div id="note">${window.FirstMateAudioNotes.playerHtml({url: '/media/long.wav', duration: 4, peaks: [0.2, 0.5, 0.9]})}</div>`;
    });
    const first = page.locator('#host > .fm-an-player');
    assert.equal(await first.locator('audio').getAttribute('preload'), 'none');
    assert.equal(await first.locator('.fm-an-fill').count(), 1, 'no stored peaks: a plain progress bar');
    assert.equal(await first.locator('.fm-an-bar').count(), 0);
    assert.equal(await page.locator('#peaks .fm-an-bar').count(), 120, 'stored peaks are drawn, at most 120 bars');
    assert.equal(await page.locator('#note .fm-an-bar').count(), 3, 'audio notes draw through the shared player');
    assert.equal(await page.locator('#note .fm-an-speed').count(), 0, 'audio notes leave out the speed control');
    assert.match(await first.locator('.fm-an-time').textContent(), /0:00 \/ 2:00/);
    await page.waitForTimeout(150);
    assert.deepEqual(requests, [], 'nothing is fetched before play');

    await first.getByRole('combobox', {name: 'Playback speed'}).selectOption('1.5');
    assert.equal(await first.locator('audio').evaluate((audio) => audio.playbackRate), 1.5);

    // Seek to 75% before anything has loaded, then play: playback starts there.
    const box = await first.locator('[data-fm-audio-seek]').boundingBox();
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
    await first.locator('[data-fm-audio-play]').click();
    await page.waitForFunction(() => document.querySelector('#host > .fm-an-player audio').currentTime > 80);
    assert.ok(await first.locator('[data-fm-audio-play].playing').count(), 'play button shows pause while playing');
    assert.equal(await first.locator('audio').evaluate((audio) => audio.playbackRate), 1.5, 'speed survives loading');
    assert.ok(requests.length > 0 && requests.every((range) => range !== 'whole'), `the browser asks for byte ranges (${requests.join(', ')})`);
    assert.ok(Number(await first.locator('[data-fm-audio-seek]').getAttribute('aria-valuenow')) >= 70);

    // One player at a time.
    await page.locator('#peaks [data-fm-audio-play]').click();
    await page.waitForFunction(() => document.querySelector('#host > .fm-an-player audio').paused);
    await page.locator('#peaks [data-fm-audio-play]').click();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

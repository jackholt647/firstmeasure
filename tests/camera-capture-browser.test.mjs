// The phone camera (public/libraries/camera-capture/camera-capture.js) in headless Chrome with a fake camera: Done
// closes it at once while photos are still encoding or uploading, and they finish behind it (FM-473).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../public/v1/package.json', import.meta.url))('playwright-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const CAMERA = readFileSync(new URL('../public/libraries/camera-capture/camera-capture.js', import.meta.url));

// A phone-sized page with the camera and a stub toast. window.__uploads holds each upload until the test settles it.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script>
window.__toasts = [];
window.Portal = { ui: { showToast: (title, text, ok) => window.__toasts.push({ title, text, ok }) } };
window.__uploads = [];
window.__upload = (file, entry) => new Promise((resolve, reject) => window.__uploads.push({ id: entry.id, session: entry.session, size: file.size, resolve, reject }));
window.__settle = (fail) => { const list = window.__uploads.splice(0); list.forEach((u) => fail ? u.reject(new Error('refused')) : u.resolve({ id: 'media_' + u.id })); return list.length; };
</script>
<script src="/camera-capture.js"></script></head><body style="margin:0"><div id="host" style="position:relative;height:100vh"></div></body></html>`;

async function site() {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/camera-capture.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(CAMERA); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://localhost:${server.address().port}/`, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function phone(t) {
  const s = await site();
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(async () => { await browser.close(); await s.close(); });
  const page = await browser.newPage({ viewport: { width: 433, height: 814 }, hasTouch: true, isMobile: true });
  await page.goto(s.url);
  return page;
}

// Takes `count` photos and taps Done in the same task, before any photo has finished encoding.
const SHOOT_AND_DONE = (count) => {
  const shell = document.querySelector('.fmc-shell');
  for (let i = 0; i < count; i++) shell.querySelector('[data-fmc-shutter]').click();
  shell.querySelector('[data-fmc-done]').click();
  return window.__entries ? window.__entries.map((entry) => ({ status: entry.status, file: !!entry.file, session: entry.session })) : null;
};
const liveCamera = (page) => page.waitForFunction(() => document.querySelector('.fmc-stage.live video')?.videoWidth > 0, null, { timeout: 15000 });

test('Done closes the full-screen camera at once and the photos encode and upload behind it', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    window.__session = FirstMateCamera.open({ title: 'Roof', upload: window.__upload, onDone: (entries) => { window.__entries = entries; } });
  });
  await liveCamera(page);
  const atDone = await page.evaluate(SHOOT_AND_DONE, 2);
  assert.ok(atDone, 'onDone ran in the same tap as Done');
  assert.equal(atDone.length, 2);
  assert.ok(atDone.every((entry) => entry.status === 'pending'), 'the photos were handed on still pending');
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-shell')), null, 'the camera is gone');

  // Encoding finishes and the uploads start in order, in the background.
  await page.waitForFunction(() => window.__uploads.length === 1);
  assert.ok(await page.evaluate(() => window.__uploads[0].size > 0 && !!window.__entries[0].file));
  assert.equal(await page.evaluate(() => window.__entries[0].status), 'uploading');
  // Leaving the page now would lose the photos, so the page asks first.
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);

  await page.evaluate(() => window.__settle());
  await page.waitForFunction(() => window.__uploads.length === 1);
  await page.evaluate(() => window.__settle());
  const settled = await page.evaluate(async () => (await Promise.all(window.__entries.map((entry) => entry.settled))).map((entry) => entry.status));
  assert.deepEqual(settled, ['done', 'done']);
  assert.deepEqual(await page.evaluate(() => window.__toasts), []);
  assert.equal(await page.evaluate(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), false);
  assert.equal((await page.evaluate(() => window.__session.done)).length, 2);
});

test('a photo that fails after the camera closed is told in a toast', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => { FirstMateCamera.open({ upload: window.__upload, onDone: (entries) => { window.__entries = entries; } }); });
  await liveCamera(page);
  await page.evaluate(SHOOT_AND_DONE, 1);
  await page.waitForFunction(() => window.__uploads.length === 1);
  await page.evaluate(() => window.__settle(true));
  await page.waitForFunction(() => window.__toasts.length === 1);
  const [toast] = await page.evaluate(() => window.__toasts);
  assert.equal(toast.ok, false);
  assert.match(toast.text, /did not upload/);
  assert.equal(await page.evaluate(() => window.__entries[0].status), 'failed');
});

test('the "what next" step opens at once and each opening of a mounted camera is its own session', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    window.__steps = [];
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), {
      upload: window.__upload,
      next: (entries, step) => { window.__steps.push(entries.map((entry) => entry.status)); step.setTitle('Next'); return new Promise((resolve) => { window.__next = resolve; }); },
      onDone: (entries, result) => { window.__entries = entries; window.__result = result; }
    });
    window.__cam.open();
  });
  await liveCamera(page);
  await page.evaluate(SHOOT_AND_DONE, 1);
  assert.deepEqual(await page.evaluate(() => window.__steps), [['pending']], 'the step got the photo before it was encoded');
  assert.equal(await page.locator('.fmc-step').count(), 1);
  // Done again (Escape) while the step shows opens no second step.
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.fmc-step').count(), 1);
  await page.evaluate(() => window.__next({ picked: true }));
  await page.waitForFunction(() => window.__result?.picked === true && !window.__cam.isOpen());
  await page.waitForFunction(() => window.__uploads.length === 1);
  const first = await page.evaluate(() => window.__uploads[0].session);
  await page.evaluate(() => window.__settle());

  await page.evaluate(() => window.__cam.open());
  await liveCamera(page);
  await page.evaluate(SHOOT_AND_DONE, 1);
  await page.evaluate(() => window.__next(true));
  await page.waitForFunction(() => window.__uploads.length === 1);
  const second = await page.evaluate(() => window.__uploads[0].session);
  assert.ok(first && second && first !== second, `sessions ${first} and ${second}`);
});

// GP-62: Done is in the strip of photos, at its right end above the shutter row, where a thumb reaches it; the tray
// takes no room until a photo is taken, and a strip too long to fit scrolls beside Done rather than under it.
test('Done sits at the right end of the strip of photos, within thumb reach', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => { FirstMateCamera.mount(document.getElementById('host'), { upload: window.__upload }).open(); });
  await liveCamera(page);
  assert.equal(await page.locator('.fmc-tray').isVisible(), false, 'no tray before a photo');
  await page.evaluate(() => { for (let i = 0; i < 8; i++) document.querySelector('[data-fmc-shutter]').click(); });
  await page.waitForFunction(() => document.querySelectorAll('.fmc-tile').length === 8);
  await page.evaluate(() => Promise.all(document.querySelector('[data-fmc-done]').getAnimations().map((animation) => animation.finished.catch(() => null))));
  const box = await page.evaluate(() => {
    const rect = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON();
    return { done: rect('[data-fmc-done]'), strip: rect('.fmc-strip'), shutter: rect('[data-fmc-shutter]'), head: rect('.fmc-head'), text: document.querySelector('[data-fmc-done]').textContent, inHead: !!document.querySelector('.fmc-head [data-fmc-done]') };
  });
  assert.equal(box.inHead, false, 'Done is not in the top bar');
  assert.match(box.text, /Done · 8/);
  assert.ok(box.done.right >= 433 - 16 && box.done.right <= 433, `Done at the right edge (${box.done.right})`);
  assert.ok(box.done.top >= box.strip.top - 4 && box.done.bottom <= box.strip.bottom + 4, 'Done on the strip row');
  assert.ok(box.done.bottom <= box.shutter.top && box.done.top > 814 / 2, 'Done in the lower half, above the shutter');
  assert.ok(box.strip.right <= box.done.left, 'the strip ends before Done');
  assert.ok(box.done.height >= 44, 'a thumb-sized target');
});

// GP-259: the camera of the project window. No top bar of its own (the window's header stands in), a white shutter
// with the camera roll on its left, modes to switch between, tags picked for the next photos and a pen on each photo
// in the strip; tags and markup are saved once the photo has uploaded, under its media id.
test('modes, tags and quick markup: a scan carries its tags and markup is saved after the upload', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    window.__saved = [];
    window.FirstMateMarkup = { mountQuickMarkup: (host, options) => { window.__markup = options; return { destroy(){} }; } };
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), {
      headless: true, modes: ['photo', 'video', 'scan'], knownTags: () => ['North slope'], upload: window.__upload,
      saveTags: (entry, tags, id) => { window.__saved.push({ kind: 'tags', tags, id }); },
      saveMarkup: (entry, items, id) => { window.__saved.push({ kind: 'markup', items, id }); }
    });
    window.__cam.open();
  });
  await liveCamera(page);
  const layout = await page.evaluate(() => ({
    head: !!document.querySelector('.fmc-head'),
    shutterIcon: !!document.querySelector('[data-fmc-shutter] i'),
    roll: !!document.querySelector('.fmc-controls>.fmc-roll:first-child'),
    modes: [...document.querySelectorAll('[data-fmc-mode]')].map((button) => button.dataset.fmcMode),
    hint: document.querySelector('.fmc-hint').classList.contains('show')
  }));
  assert.deepEqual(layout, { head: false, shutterIcon: false, roll: true, modes: ['photo', 'video', 'scan'], hint: false });

  // Tags: one used before, one typed.
  await page.click('[data-fmc-tags]');
  await page.click('[data-fmc-tag="North slope"]');
  await page.fill('.fmc-tags-add input', 'Skylight');
  await page.press('.fmc-tags-add input', 'Enter');
  await page.click('[data-fmc-tags-done]');
  assert.equal(await page.textContent('[data-fmc-tags] .fmc-badge'), '2');

  await page.click('[data-fmc-mode="scan"]');
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-hint').classList.contains('show')), true, 'the scan hint shows over the preview');
  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => window.__uploads.length === 1);
  const entry = await page.evaluate(() => { const [e] = window.__cam.entries(); return { kind: e.kind, tags: e.tags }; });
  assert.deepEqual(entry, { kind: 'scan', tags: ['North slope', 'Skylight', 'Document'] });

  // The pen opens markup in the preview; Done there keeps it until the photo has uploaded.
  await page.click('.fmc-tile [data-fmc-pen]');
  await page.waitForFunction(() => !!window.__markup);
  await page.evaluate(() => window.__markup.onDone([{ id: 'm1', type: 'stroke', points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.5 }] }]));
  assert.deepEqual(await page.evaluate(() => window.__saved), [], 'nothing is saved before the upload');
  await page.evaluate(() => window.__settle());
  await page.waitForFunction(() => window.__saved.length === 2);
  const saved = await page.evaluate(() => window.__saved);
  const id = saved[0].id;
  assert.match(id, /^media_fmc/);
  assert.deepEqual(saved.map((item) => [item.kind, item.id]), [['tags', id], ['markup', id]]);
  assert.deepEqual(saved[0].tags, ['North slope', 'Skylight', 'Document']);
  assert.equal(saved[1].items.length, 1);
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-tile').classList.contains('marked')), true);
});

// Where tags and markup could not be saved (the Feed's unpaired photos), neither control is offered.
test('no tag button or pen where they cannot be saved', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    window.FirstMateMarkup = { mountQuickMarkup: () => ({ destroy(){} }) };
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), {});
    window.__cam.open();
  });
  await liveCamera(page);
  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => document.querySelectorAll('.fmc-tile').length === 1);
  assert.equal(await page.isVisible('[data-fmc-tags]'), false);
  assert.equal(await page.locator('.fmc-tile [data-fmc-pen]').count(), 0);
});

// GP-265: Walkthrough. The shutter starts it, then takes photos; End stops it. The sound is cut at each photo and each
// stretch is written down on its own, so the photos fall between the words said before and after them. The camera
// hands the walkthrough on at once and shows its save in the strip.
test('walkthrough: one stretch of speech per gap between photos, photos in place, saved in the background', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    window.__heard = [];
    window.__walks = [];
    window.__walkUploads = [];
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), {
      headless: true, modes: ['photo', 'video', 'scan', 'walkthrough'], upload: window.__upload,
      saveTags: () => {},
      uploadWalkthroughPhoto: async (file, entry) => { window.__walkUploads.push({ id: entry.id, walkthrough: entry.walkthrough }); return { attachment: { id: 'att_' + entry.id, media_id: 'media_' + entry.id } }; },
      transcribe: async (file) => { window.__heard.push({ type: file.type, size: file.size }); return `part ${window.__heard.length}`; },
      saveWalkthrough: async (walk) => { window.__walks.push(walk); window.__parts = await walk.ready; }
    });
    window.__cam.open();
  });
  await liveCamera(page);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-fmc-mode]')].map((button) => button.dataset.fmcMode)), ['photo', 'video', 'scan', 'walkthrough']);
  await page.click('[data-fmc-mode="walkthrough"]');
  assert.equal(await page.isVisible('[data-fmc-hint="walkthrough"].show'), true, 'the hint explains it before it starts');
  assert.equal(await page.getAttribute('[data-fmc-shutter]', 'aria-label'), 'Start walkthrough');

  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => document.querySelector('.fmc-shell').classList.contains('walking'));
  const running = await page.evaluate(() => ({
    end: !document.querySelector('[data-fmc-end]').hidden, flip: !document.querySelector('[data-fmc-switch]').hidden,
    hint: document.querySelector('[data-fmc-hint="walkthrough"]').classList.contains('show'), shutter: document.querySelector('[data-fmc-shutter]').getAttribute('aria-label')
  }));
  assert.deepEqual(running, { end: true, flip: false, hint: false, shutter: 'Take photo' }, 'End takes the place of flip and the shutter takes photos');
  await page.evaluate(() => window.__cam.setMode('photo'));
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-shell').dataset.mode), 'walkthrough', 'the mode is locked while it runs');

  await page.waitForTimeout(1600);
  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => window.__walkUploads.length === 1);
  const photo = await page.evaluate(() => { const [e] = window.__cam.entries(); return { tags: e.tags, walkthrough: !!e.walkthrough, at: e.at }; });
  assert.deepEqual(photo.tags, ['Walkthrough']);
  assert.ok(photo.walkthrough && photo.at >= 1400, `photo at ${photo.at} ms`);
  assert.equal(await page.evaluate(() => window.__uploads.length), 0, 'its photo went through the walkthrough uploader only');
  await page.waitForFunction(() => window.__heard.length === 1, null, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('.fmc-caption').textContent === 'part 1');

  await page.waitForTimeout(1200);
  await page.click('[data-fmc-end]');
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-shell').classList.contains('walking')), false, 'End stops it at once');
  assert.equal(await page.evaluate(() => window.__walks.length), 1, 'and hands it on in the same tap');
  assert.equal(await page.evaluate(() => !!document.querySelector('.fmc-tile.walk')), true, 'its tile shows the save');
  await page.waitForFunction(() => !!window.__parts && document.querySelector('.fmc-tile.walk').dataset.status === 'done', null, { timeout: 10000 });
  const parts = await page.evaluate(() => window.__parts.map((part) => part.kind === 'speech' ? ['speech', part.text] : ['photo', part.entry.result.attachment.id]));
  assert.deepEqual(parts, [['speech', 'part 1'], ['photo', await page.evaluate(() => 'att_' + window.__cam.entries()[0].id)], ['speech', 'part 2']]);
  const heard = await page.evaluate(() => window.__heard);
  assert.ok(heard.every((file) => file.type.startsWith('audio/') && file.size > 0), JSON.stringify(heard));
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-shell').dataset.mode), 'walkthrough');
  await page.evaluate(() => window.__cam.setMode('photo'));
  assert.equal(await page.evaluate(() => document.querySelector('.fmc-shell').dataset.mode), 'photo', 'the modes are free again');
});

test('no Walkthrough where it cannot be saved or written down', async (t) => {
  const page = await phone(t);
  const modes = await page.evaluate(() => {
    const list = (options) => { const cam = FirstMateCamera.mount(document.getElementById('host'), { modes: ['photo', 'walkthrough'], ...options }); const found = [...cam.element.querySelectorAll('[data-fmc-mode]')].map((b) => b.dataset.fmcMode); cam.destroy(); return found; };
    return [list({}), list({ saveWalkthrough: () => {} }), list({ saveWalkthrough: () => {}, transcribe: () => '' })];
  });
  assert.deepEqual(modes, [['photo'], ['photo'], ['photo', 'walkthrough']]);
});

// GP-259 (Jack's second pass): the shutter answers on the tap (the photo's tile is in the strip before the tap's task
// ends), markup takes over the whole camera, and a refused microphone is said in a card rather than failing quietly.
test('the tile shows on the tap, markup covers the camera, a refused microphone opens a card', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.__micAsks = 0;
    navigator.mediaDevices.getUserMedia = (constraints) => {
      if (constraints?.audio) { window.__micAsks++; return Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })); }
      return real(constraints);
    };
    window.FirstMateMarkup = { mountQuickMarkup: (host, options) => { window.__markup = options; host.innerHTML = '<div class="qm"></div>'; return { destroy(){} }; } };
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), { headless: true, modes: ['photo', 'video'], upload: window.__upload, saveMarkup: () => {} });
    window.__cam.open();
  });
  await liveCamera(page);
  const sameTask = await page.evaluate(() => { document.querySelector('[data-fmc-shutter]').click(); return document.querySelectorAll('.fmc-tile').length; });
  assert.equal(sameTask, 1, 'the tile is there in the tap itself');
  await page.waitForFunction(() => window.__cam.entries()[0]?.file?.size > 0 && !!document.querySelector('.fmc-tile img')?.getAttribute('src'));

  await page.click('.fmc-tile [data-fmc-pen]');
  assert.ok(await page.evaluate(() => !!window.__markup && !!document.querySelector('.fmc-shell>.fmc-markup .qm')), 'markup opened on the tap');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fmc-tools')).visibility), 'hidden', 'no shutter or strip while marking up');
  await page.evaluate(() => window.__markup.onCancel());
  await page.waitForFunction(() => !document.querySelector('.fmc-markup'));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fmc-tools')).visibility), 'visible');

  // Choosing Video asks for the microphone at once; refused, a card says so and Try again asks again.
  await page.click('[data-fmc-mode="video"]');
  await page.waitForSelector('.fmc-ask');
  assert.match(await page.textContent('.fmc-ask'), /Microphone needed/);
  const asked = await page.evaluate(() => window.__micAsks);
  await page.click('[data-fmc-ask-retry]');
  await page.waitForFunction((n) => window.__micAsks > n && !!document.querySelector('.fmc-ask:not(.leaving)'), asked);
  await page.click('[data-fmc-ask-close]');
  await page.waitForFunction(() => !document.querySelector('.fmc-ask'));
});

// GP-365: in the app, the WebView refuses a permission request that comes while the camera's is still being
// answered, without asking the phone. The microphone waits for the camera to settle, a refusal in the app is asked
// again before it is believed, and only a real refusal opens the card (a busy microphone is said in a line).
test('in the app the microphone waits for the camera and a stray refusal opens no card', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.PhoneFeatures = { isNative: () => true };
    window.__log = []; window.__cameraPending = 0; window.__refuse = 1; window.__busy = false;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.audio) {
        window.__log.push(window.__cameraPending ? 'mic-during-camera' : 'mic');
        // What MainActivity does: anything asked while another request is pending is refused.
        if (window.__cameraPending || window.__refuse-- > 0) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        if (window.__busy) throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
        return real(constraints);
      }
      window.__log.push('camera'); window.__cameraPending++;
      try { await new Promise((resolve) => setTimeout(resolve, 400)); return await real(constraints); } finally { window.__cameraPending--; }
    };
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), { headless: true, modes: ['photo', 'video'], upload: window.__upload });
    window.__cam.open();
    document.querySelector('[data-fmc-mode="video"]').click();
  });
  await liveCamera(page);
  await page.waitForFunction(() => window.__log.filter((x) => x.startsWith('mic')).length >= 2);
  await page.waitForTimeout(300);
  const log = await page.evaluate(() => window.__log);
  assert.ok(!log.includes('mic-during-camera'), `the microphone is not asked while the camera is: ${log}`);
  assert.equal(await page.$('.fmc-ask'), null, 'a refusal that a second ask overturns opens no card');

  // A microphone that is allowed but busy is said in a line, not the "allow it" card.
  await page.evaluate(() => { window.__busy = true; document.querySelector('[data-fmc-mode="photo"]').click(); });
  await page.evaluate(() => { document.querySelector('[data-fmc-mode="video"]').click(); });
  await page.waitForFunction(() => /microphone could not start/i.test(document.querySelector('.fmc-status')?.textContent || ''));
  assert.equal(await page.$('.fmc-ask'), null);

  // A real refusal still opens the card, after the app's extra asks (once the line's quiet time has passed).
  await page.waitForTimeout(1600);
  await page.evaluate(() => { window.__busy = false; window.__refuse = 99; document.querySelector('[data-fmc-mode="photo"]').click(); document.querySelector('[data-fmc-mode="video"]').click(); });
  await page.waitForSelector('.fmc-ask');
  assert.match(await page.textContent('.fmc-ask'), /Microphone needed/);
});

// GP-287: one camera everywhere. The Feed's camera covers the whole screen, above the page's own header, even when its
// host sits inside a stacking context lower down the page, and a camera whose caller lists no modes offers every mode
// that can work there.
test('a covering camera fills the screen above the page header, with every mode by default', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('afterbegin', '<header id="hdr" style="position:fixed;top:0;left:0;right:0;height:120px;z-index:1000;background:#fff"></header>');
    const host = document.getElementById('host');
    host.style.cssText = 'position:relative;height:600px;margin-top:190px;z-index:1;transform:translateZ(0)';
    window.__cam = FirstMateCamera.mount(host, { cover: true, upload: window.__upload });
    window.__cam.open();
  });
  await liveCamera(page);
  await page.waitForTimeout(450);
  const seen = await page.evaluate(() => {
    const shell = window.__cam.element, rect = shell.getBoundingClientRect();
    return {
      parent: shell.parentElement === document.body, bar: window.__cam.bar.parentElement.id,
      rect: [rect.top, rect.left, rect.width, rect.height], size: [innerWidth, innerHeight],
      onTop: !!document.elementFromPoint(innerWidth / 2, 60)?.closest('.fmc-shell'),
      modes: [...shell.querySelectorAll('[data-fmc-mode]')].map((button) => button.dataset.fmcMode),
      tags: !shell.querySelector('[data-fmc-tags]').hidden
    };
  });
  assert.equal(seen.parent, true, 'the open camera is not inside the host');
  assert.equal(seen.bar, 'host', 'the bar stays in the host');
  assert.deepEqual(seen.rect, [0, 0, ...seen.size]);
  assert.equal(seen.onTop, true, 'it is above the page header');
  assert.deepEqual(seen.modes, ['photo', 'video', 'scan'], 'every mode but Walkthrough, which has nowhere to be saved');
  assert.equal(seen.tags, false, 'no tags without an orgId or saveTags');
  await page.evaluate(() => window.__cam.destroy());
  assert.equal(await page.locator('.fmc-shell').count(), 0, 'destroy takes the camera out of the page');
});

// GP-287: with an orgId the camera writes walkthroughs down itself and saves them as a project note; the Feed names
// the project only after Done (walkthroughProject). A session that only took a walkthrough still shows "what next".
test('walkthrough saved as a project note to the project picked after Done', async (t) => {
  const page = await phone(t);
  await page.evaluate(() => {
    window.__notes = [];
    window.Portal.ProjectNotes = { GROUPS: ['office'], add: (project, text, groups, mentions, tags, options) => { window.__notes.push({ project, text, tags, options }); return { id: 'note_1' }; } };
    window.FirstMateAudioNotes = { transcribe: async (orgId, file) => ({ text: `heard for ${orgId}` }) };
    window.__steps = [];
    window.__cam = FirstMateCamera.mount(document.getElementById('host'), {
      cover: true, orgId: 'org_1', upload: window.__upload,
      walkthroughProject: (walk) => new Promise((resolve) => { window.__choose = resolve; window.__walkSession = walk.session; }),
      next: (entries, step) => { window.__steps.push({ photos: entries.length, walks: step.walkthroughs, session: step.session }); return 'picked'; }
    });
    window.__cam.open();
  });
  await liveCamera(page);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-fmc-mode]')].map((button) => button.dataset.fmcMode)), ['photo', 'video', 'scan', 'walkthrough']);
  assert.equal(await page.evaluate(() => !document.querySelector('[data-fmc-tags]').hidden), true, 'tags are saved with the orgId');
  await page.click('[data-fmc-mode="walkthrough"]');
  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => document.querySelector('.fmc-shell').classList.contains('walking'));
  await page.waitForTimeout(1600);
  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => window.__uploads.length === 1);
  await page.evaluate(() => window.__settle());
  await page.waitForTimeout(1200);
  await page.click('[data-fmc-done]');
  await page.waitForFunction(() => window.__steps.length === 1);
  const step = await page.evaluate(() => ({ ...window.__steps[0], same: window.__steps[0].session === window.__walkSession }));
  assert.deepEqual([step.photos, step.walks, step.same], [1, 1, true]);
  await page.evaluate(() => window.__choose({ id: 'project_1' }));
  await page.waitForFunction(() => window.__notes.length === 1, null, { timeout: 10000 });
  const note = await page.evaluate(() => { const n = window.__notes[0]; return { project: n.project.id, tags: n.tags, text: n.text, photos: n.options.metadata.walkthrough.photos, attachments: n.options.attachments, entry: window.__cam.entries()[0].id }; });
  assert.equal(note.project, 'project_1');
  assert.deepEqual(note.tags, ['walkthrough']);
  assert.match(note.text, /heard for org_1/);
  assert.match(note.text, /📷 Photo 1/);
  assert.deepEqual([note.photos.length, note.photos[0].media_id, note.attachments.length], [1, 'media_' + note.entry, 0]);
  assert.equal(await page.evaluate(() => window.__toasts.some((toast) => toast.title === 'Walkthrough saved' && toast.ok)), true);

  // Only a walkthrough this time: no photos, and the step still asks.
  await page.evaluate(() => window.__cam.open());
  await liveCamera(page);
  await page.click('[data-fmc-mode="walkthrough"]');
  await page.click('[data-fmc-shutter]');
  await page.waitForFunction(() => document.querySelector('.fmc-shell').classList.contains('walking'));
  await page.waitForTimeout(1700);
  assert.equal(await page.isVisible('[data-fmc-done]'), false, 'no Done while it runs with no photos');
  await page.click('[data-fmc-end]');
  await page.click('[data-fmc-done]');
  await page.waitForFunction(() => window.__steps.length === 2);
  assert.deepEqual(await page.evaluate(() => [window.__steps[1].photos, window.__steps[1].walks]), [0, 1]);
});

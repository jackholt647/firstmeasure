/* FirstMate camera capture: a phone camera for taking photos into the platform, in the look of a phone's own camera
 * (GP-259): a rounded live preview with settings, flash and tags in its top-right corner and zoom along its bottom,
 * then the photos just taken in a strip (Done at its right end, where a thumb reaches it, GP-62), the camera roll,
 * a plain white shutter and the flip button, and under them the modes (Photo, Video, Scan) to swipe between.
 * The bar that opens it is drawn in the organization's colours (--primary, with a --secondary accent),
 * and keeps above whatever the host puts at the bottom of the screen (--fm-safe-bottom, see project-trays).
 *
 * Two entry points, both phone-only (desktop never shows them):
 *
 *   // 1. A slim bar along the bottom of a host element (the Photos tab). Tapping it expands the bar
 *   //    upwards into a live camera that covers the host; Back collapses it.
 *   const cam = FirstMateCamera.mount(host, {
 *     upload: async (file, entry) => result,      // optional: where a photo goes; throw to show Retry
 *     onCapture(entry) {},                        // optional: each photo, as it is taken or chosen
 *     onDone(entries, nextResult) {},             // optional: when the camera closes, with this session's photos
 *     next: async (entries, step) => value,       // optional "what next" step after Done (see below)
 *     label: 'Take photos',                       // optional bar text
 *     headless: true,                             // optional: no top bar; the host's own header stands in (the project window)
 *     cover: true,                                // optional: the open camera covers the whole screen, above the page's
 *                                                 //   own header (the Feed, GP-287); the bar stays in the host
 *     orgId,                                      // optional: saves tags and markup, writes walkthroughs down (below)
 *     onOpen() {}, onClose() {},                  // optional: the camera opened / closed
 *   });
 *   cam.open(); cam.close(); cam.destroy(); cam.entries();
 *
 *   // 2. Full screen, straight into the camera (My Projects, the Feed). projectId is optional.
 *   const session = FirstMateCamera.open({ orgId, projectId, projectTitle, onDone(entries, nextResult) {}, upload, next });
 *   session.close();                  // ends the session
 *   const entries = await session;    // (or session.done) resolves when it closes
 *
 * Modes (GP-259): `modes: ['photo', 'video', 'scan', 'walkthrough']` lists what the carousel under the shutter offers,
 * starting on the first (only Scan for the document scanner). Every camera gets all four unless its caller lists
 * fewer (GP-287: one camera everywhere); each is left out where it cannot work. Video needs MediaRecorder and an `upload` (or projectId) that takes video files. A scan is a photo
 * taken with the scanning hint over the preview and the tag "Document"; in Scan, a picture chosen with the camera roll
 * button is a scan too. Each entry says which: entry.kind.
 *
 * Walkthrough (GP-265): a dictated transcript with the photos taken during it in place. The shutter starts it (the
 * microphone turns on, with a timer and a level meter), then takes photos; End (where flip was) stops it. The sound is
 * recorded in one stretch between photos, and each stretch is sent to `transcribe(file, segment)` (resolves to its
 * text) as soon as the next photo ends it, so every photo falls exactly between the words said before and after it.
 * Photos go through `uploadWalkthroughPhoto(file, entry)` when given (else `upload`), tagged "Walkthrough", with
 * entry.walkthrough (its walkthrough's id) and entry.at (ms from its start). On End the camera calls
 * `saveWalkthrough(walkthrough)` in the background, with { id, startedAt, duration, tags, ready }, where `ready`
 * resolves, once every stretch is written down and every photo has an upload outcome, to its parts in order:
 * { kind: 'speech', start, end, text, failed } and { kind: 'photo', at, entry }. Its tile in the strip shows the
 * save, and Retry when it threw. The mode is offered only with `saveWalkthrough` and `transcribe`. The sound itself
 * is not kept.
 *
 * Walkthroughs are one system (GP-287): with `orgId`, `transcribe` defaults to the platform's (FirstMateAudioNotes),
 * and a walkthrough is saved as a project note tagged Walkthrough (FirstMateCamera.saveWalkthroughNote(project,
 * walk), the same note everywhere) to `projectId`, or to the project `walkthroughProject(walk)` resolves to (the Feed
 * waits for the project picked after Done; null keeps nothing). A caller's own `saveWalkthrough` replaces that.
 * A walkthrough in the session shows the "what next" step even with no photos (step.walkthroughs counts them).
 *
 * Tags (GP-259): the tag button picks tags for the photos taken next (common home-services tags, the ones
 * `knownTags()` returns, or typed ones); each entry carries them as entry.tags. Once a photo has uploaded they are
 * saved with `saveTags(entry, tags, mediaId)`, else on the media record through PlatformAPI.media (with orgId).
 *
 * Markup (GP-259): each photo in the strip has a pen that opens it in the preview area for a quick markup
 * (FirstMateMarkup.mountQuickMarkup when the markup library has it, else its PhotoMarkup). Done keeps the markup
 * on the entry (entry.markup) and saves it once the photo has uploaded: `saveMarkup(entry, items, mediaId)`, else
 * FirstMateMarkup.saveMarkup with orgId.
 *
 * Uploading: with `upload`, each photo is passed to it (one at a time, in order) and the strip shows
 * progress, a check when done and Retry when it threw. With no `upload` and a projectId, photos go into
 * that project's media through PlatformAPI.media (the project upload pipeline's own owner/slot/metadata).
 * With neither (the Feed's unpaired photos), photos are only collected and handed to onDone/next.
 *
 * Without a connection (docs/architecture/offline.md): `upload` still resolves, because the offline queue
 * keeps the photo on the device and sends it later. The entry is then 'waiting' (a cloud mark, no Retry) and
 * the queue is the one record of it: its tile follows the queue's events, and Retry appears only when the
 * server refused the photo, where it asks the queue to send it again.
 *
 * Done never waits (FM-473): the camera closes (or shows the "what next" step) the moment it is tapped, and
 * photos still encoding or uploading finish in the background. onDone and `next` get the entries as they are:
 * `entry.ready` resolves to the file once it is encoded (null when it could not be), and `entry.settled` resolves
 * once its upload has an outcome (status 'done', 'waiting' or 'failed'). Nothing may call a photo saved before
 * then. A photo that fails after the camera closed is reported in a toast; the page asks before it is left while
 * an upload still runs. A video still recording when Done is tapped is stopped and kept.
 *
 * An entry is { id, session, kind, tags, markup, file, thumbnail, status: 'pending'|'uploading'|'waiting'|'done'|'failed'|'dropped',
 * error, result, queued, ready, settled }. `session` names the camera session (one per opening) it was taken in; 'dropped' is a
 * photo that could not be encoded and has left the session.
 *
 * "What next": when the person taps Done and `next` is given, the camera stops and shows a step panel
 * over the viewport. `next(entries, step)` renders into `step.body` (step.setTitle(text) sets its
 * heading) and resolves with any value, which is passed to onDone as its second argument. Resolve
 * `false` to go back to the camera. Back on the step panel also returns to the camera.
 *
 * The step's `remove(entry)` takes a photo out of the session (and its strip), for a step that lets people drop one;
 * `step.session` names the camera session and `step.walkthroughs` is how many walkthroughs it ended.
 *
 * Scans as documents (GP-273): with `scanReview(scans, step)` (FirstMateDocumentScanner.review), a Scan is a page
 * of a document rather than a photo: it is not uploaded, and Done first shows the review over the scans in the same
 * kind of step panel (false goes back to the camera). The scans then leave the session, saved or discarded; the
 * session's other photos go on to `next` and onDone as usual.
 *
 * `onStarted(live)`, optional, is called each time the camera has started (live true) or could not (false), so a
 * caller can hold heavier work back until the camera is on screen (the quick project camera, FM-559).
 *
 * Opening fast (GP-444): `FirstMateCamera.prestart()` asks for the camera's stream on the tap itself, before anything
 * else runs (a tab switch, a window opening, the camera's own markup), and the camera that opens next takes that
 * stream instead of asking again. Call it first thing in the tap handler, synchronously: iOS ties the camera to the
 * person's gesture. It is shared with the page's same-origin frames (the board's quick camera opens in the project's
 * window); a stream nobody takes within PRESTART_TTL is stopped, and `cancelPrestart()` stops it at once.
 *
 * `onFile(file)`, optional: the device's picker also offers PDFs (a receipt that came by email). One is handed over as it
 * is, not as a photo, and the camera closes.
 *
 * `overlay({ stage, video })`, optional, draws over the live viewport (the document scanner's page outline) and
 * returns a function that removes it.
 *
 * Camera permission refused or no camera: a clear message and a "Choose photos" button that opens the
 * device's picker (with the camera capture hint), feeding the same strip and uploads.
 */
(function(root){
  'use strict';
  if (root.FirstMateCamera) return;
  // PlatformLanguage returns the fallback as written when its catalog has no entry (or is not loaded), so the
  // placeholders are filled here: "Zoom {level}" with { level: '2x' } reads "Zoom 2x".
  const fill = (text, vars) => (vars && typeof text === 'string')
    ? text.replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match)
    : text;
  const T = (key, fallback, vars) => fill(globalThis.PlatformLanguage?.text?.('camera-capture', key, fallback, vars) ?? fallback, vars);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MOBILE = '(max-width: 760px)';
  const SETTINGS_KEY = 'fm.camera.settings.v1';
  // Tags people in home services put on job photos most, in the order they look for them.
  const COMMON_TAGS = ['Front', 'Back', 'Left', 'Right', 'Roof', 'Exterior', 'Interior', 'Before', 'During', 'After', 'Damage', 'Leak',
    'Water damage', 'Gutters', 'Siding', 'Windows', 'Doors', 'Chimney', 'Attic', 'Basement', 'Garage', 'Kitchen', 'Bathroom', 'Deck',
    'Foundation', 'Driveway', 'Fence', 'Landscaping', 'HVAC', 'Electrical', 'Plumbing', 'Materials', 'Measurements', 'Permit',
    'Inspection', 'Safety', 'Dumpster', 'Completed', 'Document'];
  let sequence = 0;

  // The stream asked for at the tap (GP-444), kept on the topmost same-origin window so a project window's camera can
  // take one its portal asked for. The constraints are the ones start() asks with: the back camera, HD or not.
  const PRESTART_TTL = 10000;
  function sharedWindow(){
    let win = root;
    try { while (win.parent && win.parent !== win && win.parent.document) win = win.parent; } catch (_) {}
    return win;
  }
  function videoConstraints(facing, hd){
    const size = hd ? { width: { ideal: 3840 }, height: { ideal: 2160 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } };
    return { audio: false, video: { facingMode: { ideal: facing }, ...size } };
  }
  const streamKey = (facing, hd) => `${facing}|${hd ? 'hd' : 'sd'}`;
  function dropPrestart(entry){
    if (!entry || entry.taken) return;
    entry.taken = true;
    entry.host.clearTimeout(entry.timer);
    if (entry.host.__fmCameraPrestart === entry) entry.host.__fmCameraPrestart = null;
    entry.promise.then((stream) => stream?.getTracks().forEach((track) => track.stop()), () => {});
  }
  function prestart(){
    if (!navigator.mediaDevices?.getUserMedia) return false;
    const host = sharedWindow();
    const hd = !!readSettings().hd, key = streamKey('environment', hd);
    const current = host.__fmCameraPrestart;
    if (current && !current.taken && current.key === key && Date.now() - current.at < PRESTART_TTL) return true;
    dropPrestart(current);
    let promise;
    try { promise = navigator.mediaDevices.getUserMedia(videoConstraints('environment', hd)); } catch (error) { promise = Promise.reject(error); }
    promise.catch(() => {});
    const entry = { key, at: Date.now(), promise, taken: false, host };
    entry.timer = host.setTimeout(() => dropPrestart(entry), PRESTART_TTL);
    host.__fmCameraPrestart = entry;
    return true;
  }
  function takePrestart(key){
    const host = sharedWindow(), entry = host.__fmCameraPrestart;
    if (!entry || entry.taken || entry.key !== key || Date.now() - entry.at >= PRESTART_TTL) return null;
    entry.taken = true;
    host.clearTimeout(entry.timer);
    host.__fmCameraPrestart = null;
    return entry.promise;
  }
  function cancelPrestart(){ dropPrestart(sharedWindow().__fmCameraPrestart); }

  function styles(){
    if (document.getElementById('fm-camera-capture-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-camera-capture-style';
    style.textContent = `
.fmc-bar{display:none}
.fmc-shell{display:none}
@media ${MOBILE}{
  .fmc-host-bar{padding-bottom:0}
  .fmc-bar{--fmc-safe:var(--fm-safe-bottom,env(safe-area-inset-bottom,0px));position:absolute;left:10px;right:10px;bottom:calc(10px + var(--fmc-safe));z-index:40;display:flex;align-items:center;justify-content:center;gap:9px;height:44px;border:0;border-radius:14px;background:var(--fmc-bar-bg,var(--primary,#d93025));color:var(--fmc-bar-fg,var(--on-primary,#fff));font:inherit;font-size:14px;font-weight:700;box-shadow:0 8px 22px rgba(var(--primary-rgb,217,48,37),.32),0 2px 6px rgba(16,24,40,.12);cursor:pointer;transition:transform .24s cubic-bezier(.2,.8,.2,1),opacity .2s ease,filter .16s ease;-webkit-tap-highlight-color:transparent}
  .fmc-bar i{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:var(--fmc-accent-bg,rgba(255,255,255,.22));color:var(--fmc-accent-fg,currentColor);box-shadow:0 0 0 2px var(--fmc-accent-ring,transparent);font-size:13px}
  .fmc-bar:active{transform:scale(.98);filter:brightness(.94)}
  .fmc-bar:focus-visible{outline:3px solid var(--fmc-accent-bg,var(--primary,#d93025));outline-offset:2px}
  .fmc-bar[hidden],.fmc-host.fmc-open>.fmc-bar,.fmc-host.fmc-host-desktop>.fmc-bar{display:none}
  .fmc-shell{--fmc-safe:var(--fm-safe-bottom,env(safe-area-inset-bottom,0px));position:absolute;inset:0;z-index:60;display:flex;flex-direction:column;background:#000;color:#fff;overflow:hidden;clip-path:inset(calc(100% - 54px - var(--fmc-safe)) 10px calc(10px + var(--fmc-safe)) 10px round 16px);opacity:0;pointer-events:none;transition:clip-path .36s cubic-bezier(.2,.8,.2,1),opacity .18s ease}
  .fmc-shell.open{clip-path:inset(0 0 0 0 round 0);opacity:1;pointer-events:auto}
  .fmc-shell.cover{--fmc-top:var(--fm-window-safe-top,env(safe-area-inset-top,0px));--fmc-safe:var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px));position:fixed;z-index:2147483300;padding-top:var(--fmc-top)}
  .fmc-shell.cover .fmc-head{top:var(--fmc-top)}
  .fmc-shell.cover .fmc-step{top:var(--fmc-top)}
}
.fmc-shell.fullscreen{position:fixed;inset:0;z-index:2147483300;display:flex;flex-direction:column;background:#000;color:#fff;overflow:hidden;clip-path:none;opacity:0;transform:translateY(28px);pointer-events:none;transition:opacity .2s ease,transform .32s cubic-bezier(.2,.8,.2,1)}
.fmc-shell.fullscreen.open{opacity:1;transform:none;pointer-events:auto}
.fmc-shell *{box-sizing:border-box}
.fmc-shell button{-webkit-tap-highlight-color:transparent}
.fmc-head{position:relative;z-index:4;display:flex;align-items:center;gap:8px;min-height:50px;padding:calc(env(safe-area-inset-top,0px) + 6px) 10px 6px;background:#000;flex:none}
.fmc-shell:not(.fullscreen) .fmc-head{position:absolute;left:6px;right:6px;top:0;background:none;padding-top:10px;pointer-events:none}
.fmc-shell:not(.fullscreen) .fmc-head>*{pointer-events:auto}
.fmc-head-title{flex:1;min-width:0;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fmc-head-title small{display:block;font-size:11px;font-weight:500;color:rgba(255,255,255,.65)}
.fmc-round{flex:none;width:40px;height:40px;display:grid;place-items:center;border:1px solid rgba(255,255,255,.14);border-radius:50%;background:rgba(16,24,40,.6);color:#fff;font:inherit;font-size:16px;cursor:pointer;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:transform .14s ease,background .2s ease,color .2s ease,opacity .2s ease}
.fmc-shell:not(.open) :is(.fmc-round,.fmc-hint,.fmc-zoom,.fmc-listen){backdrop-filter:none;-webkit-backdrop-filter:none}
.fmc-round:active{transform:scale(.9)}
.fmc-round[aria-pressed=true]{background:#fdb022;border-color:#fdb022;color:#101828}
.fmc-round:disabled{opacity:.35}
.fmc-round[hidden],.fmc-shell [hidden]{display:none!important}
.fmc-shell .fmc-done{flex:none;align-self:center;display:inline-flex;align-items:center;gap:7px;height:48px;padding:0 18px;border:0;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:15px;font-weight:700;white-space:nowrap;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.45);animation:fmcPop .24s ease-out;transition:transform .12s ease}
.fmc-shell .fmc-done:active{transform:scale(.95)}
.fmc-stage{position:relative;flex:1;min-height:0;margin:0 6px;border-radius:20px;overflow:hidden;background:linear-gradient(145deg,#1d2939,#101828);touch-action:none;isolation:isolate}
.fmc-shell.headless .fmc-stage{margin-top:6px}
.fmc-shell.fullscreen .fmc-stage{margin-top:0}
.fmc-stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;visibility:hidden;transform-origin:center;transition:transform .18s ease-out}
.fmc-stage.live video{visibility:visible;animation:fmcFade .3s ease-out}
.fmc-stage.mirror video{scale:-1 1}
.fmc-flash{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;z-index:3}
.fmc-flash.fire{animation:fmcFlash .32s ease-out}
.fmc-grid{position:absolute;inset:0;z-index:1;pointer-events:none;background:linear-gradient(90deg,transparent calc(33.33% - .5px),rgba(255,255,255,.4) calc(33.33% - .5px),rgba(255,255,255,.4) calc(33.33% + .5px),transparent calc(33.33% + .5px),transparent calc(66.66% - .5px),rgba(255,255,255,.4) calc(66.66% - .5px),rgba(255,255,255,.4) calc(66.66% + .5px),transparent calc(66.66% + .5px)),linear-gradient(transparent calc(33.33% - .5px),rgba(255,255,255,.4) calc(33.33% - .5px),rgba(255,255,255,.4) calc(33.33% + .5px),transparent calc(33.33% + .5px),transparent calc(66.66% - .5px),rgba(255,255,255,.4) calc(66.66% - .5px),rgba(255,255,255,.4) calc(66.66% + .5px),transparent calc(66.66% + .5px))}
.fmc-idle{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;color:#cbd5e1}
.fmc-idle>i{font-size:30px}
.fmc-idle p{margin:0;max-width:280px;font-size:14px;line-height:1.45}
.fmc-stage.live .fmc-idle{display:none}
.fmc-pick{height:44px;padding:0 18px;border:0;border-radius:12px;background:#fff;color:#101828;font:inherit;font-size:14px;font-weight:700;display:inline-flex;align-items:center;gap:8px;cursor:pointer}
.fmc-ctrls{position:absolute;top:10px;right:10px;z-index:5;display:flex;flex-direction:column;gap:8px}
.fmc-ctrls .fmc-round{width:40px;height:40px;font-size:15px;background:rgba(0,0,0,.42);border-color:rgba(255,255,255,.18)}
.fmc-ctrls .fmc-round[data-unsupported=true]{opacity:.45}
.fmc-ctrls .fmc-round[aria-expanded=true]{background:#fff;color:#101828;border-color:#fff}
.fmc-badge{position:absolute;top:-3px;right:-3px;min-width:17px;height:17px;padding:0 4px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;font-weight:800;line-height:17px;text-align:center;animation:fmcPop .24s ease-out}
.fmc-badge:empty{display:none}
.fmc-tagline{position:absolute;top:12px;left:12px;right:62px;z-index:4;display:flex;flex-wrap:wrap;gap:5px;pointer-events:none}
.fmc-shell:not(.fullscreen):not(.headless) .fmc-tagline{top:58px}
.fmc-tagline span{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;background:rgba(0,0,0,.5);color:#fff;font-size:11.5px;font-weight:700;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);animation:fmcPop .22s ease-out}
.fmc-tagline i{font-size:9px;opacity:.8}
.fmc-rec{position:absolute;top:12px;left:50%;z-index:5;display:none;align-items:center;gap:7px;height:28px;padding:0 11px;border-radius:8px;background:#d92d20;color:#fff;font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;transform:translateX(-50%)}
.fmc-rec::before{content:'';width:8px;height:8px;border-radius:50%;background:#fff;animation:fmcBlink 1s steps(2,start) infinite}
.fmc-shell.recording .fmc-rec{display:inline-flex;animation:fmcPop .2s ease-out}
.fmc-zoom{position:absolute;left:50%;bottom:12px;z-index:4;display:flex;gap:4px;padding:4px;border-radius:999px;background:rgba(0,0,0,.38);transform:translateX(-50%);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);transition:bottom .28s cubic-bezier(.2,.8,.2,1)}
.fmc-zoom:empty{display:none}
.fmc-zoom button{min-width:34px;height:34px;padding:0 6px;border:0;border-radius:999px;background:rgba(255,255,255,.12);color:#fff;font:inherit;font-size:11.5px;font-weight:800;cursor:pointer;transition:background .18s ease,color .18s ease,transform .18s ease}
.fmc-zoom button[aria-pressed=true]{background:rgba(0,0,0,.6);color:#fdb022;transform:scale(1.12)}
.fmc-hint{position:absolute;left:12px;right:12px;bottom:62px;z-index:4;display:flex;gap:11px;align-items:flex-start;padding:12px 14px;border-radius:16px;background:rgba(16,24,40,.62);color:#fff;font-size:12.5px;line-height:1.4;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);pointer-events:none;opacity:0;transform:translateY(10px);transition:opacity .26s ease,transform .3s cubic-bezier(.2,.8,.2,1)}
.fmc-hint.show{opacity:1;transform:none}
.fmc-hint>i{flex:none;width:30px;height:30px;border-radius:9px;display:grid;place-items:center;background:rgba(255,255,255,.16);font-size:14px}
.fmc-hint strong{display:block;font-size:13.5px;margin-bottom:2px}
.fmc-status{position:absolute;left:12px;right:12px;top:44px;z-index:6;margin:0 auto;max-width:300px;padding:8px 12px;border-radius:12px;background:rgba(16,24,40,.78);color:#fff;font-size:12px;line-height:1.4;text-align:center;pointer-events:none;animation:fmcFade .2s ease-out}
.fmc-status:empty{display:none}
.fmc-tools{position:relative;z-index:4;flex:none;display:flex;flex-direction:column;gap:10px;padding:10px 12px calc(var(--fmc-safe,env(safe-area-inset-bottom,0px)) + 8px);background:#000}
.fmc-shell.fullscreen{--fmc-safe:env(safe-area-inset-bottom,0px)}
.fmc-tray{display:flex;align-items:center;gap:10px;min-height:0}
.fmc-strip{flex:1;min-width:0;display:flex;gap:8px;min-height:0;overflow-x:auto;overflow-y:hidden;padding:2px;scrollbar-width:none;overscroll-behavior-x:contain}
.fmc-strip::-webkit-scrollbar{display:none}
.fmc-strip:empty{display:none}
.fmc-tile{position:relative;flex:0 0 64px;width:64px;height:64px;border-radius:12px;overflow:hidden;background:#1d2939;border:2px solid transparent;animation:fmcTileIn .26s cubic-bezier(.2,.8,.2,1)}
.fmc-tile img{width:100%;height:100%;object-fit:cover;display:block}
.fmc-tile.failed{border-color:#f04438}
.fmc-tile.marked{border-color:var(--primary,#d93025)}
.fmc-tile-kind{position:absolute;left:4px;bottom:4px;display:inline-flex;align-items:center;gap:3px;height:16px;padding:0 5px;border-radius:5px;background:rgba(0,0,0,.6);color:#fff;font-size:9px;font-weight:700}
.fmc-pen{position:absolute;top:3px;right:3px;z-index:2;width:26px;height:26px;padding:0;border:0;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.94);color:#101828;font-size:11px;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35);transition:transform .12s ease}
.fmc-pen:active{transform:scale(.86)}
.fmc-tile.marked .fmc-pen{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmc-busy{position:absolute;right:4px;bottom:4px;width:18px;height:18px;display:grid;place-items:center;border-radius:50%;background:rgba(16,24,40,.62)}
.fmc-busy i{width:11px;height:11px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:fmcSpin .8s linear infinite}
.fmc-ok{position:absolute;right:4px;bottom:4px;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;background:#12b76a;color:#fff;font-size:9px;animation:fmcPop .3s ease-out}
.fmc-wait{position:absolute;right:4px;bottom:4px;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;background:rgba(16,24,40,.78);color:#fff;font-size:9px;animation:fmcPop .3s ease-out}
.fmc-retry{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;border:0;background:rgba(153,43,38,.78);color:#fff;font:inherit;font-size:10px;font-weight:700;cursor:pointer}
.fmc-retry i{font-size:14px}
.fmc-controls{display:grid;grid-template-columns:1fr auto 1fr;align-items:center}
.fmc-controls>:first-child{justify-self:start}.fmc-controls>:last-child{justify-self:end}
.fmc-side{display:flex;align-items:center}
.fmc-end{height:46px;padding:0 16px;border:0;border-radius:999px;background:#f04438;color:#fff;font:inherit;font-size:14px;font-weight:800;display:inline-flex;align-items:center;gap:7px;cursor:pointer;box-shadow:0 4px 14px rgba(240,68,56,.35);animation:fmcPop .22s ease-out;transition:transform .12s ease}
.fmc-end:active{transform:scale(.93)}
.fmc-end i{font-size:11px}
.fmc-roll:disabled{opacity:.35}
.fmc-shell[data-mode=walkthrough] .fmc-shutter::after{inset:22px;background:#f04438}
.fmc-shell.walking .fmc-shutter::after{inset:4px;background:#fff}
.fmc-shell.walking .fmc-rec{display:inline-flex;animation:fmcPop .2s ease-out}
.fmc-listen{position:absolute;left:12px;right:12px;bottom:62px;z-index:4;display:flex;flex-direction:column;gap:5px;padding:10px 14px;border-radius:16px;background:rgba(16,24,40,.62);color:#fff;font-size:13px;line-height:1.4;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);pointer-events:none;opacity:0;transform:translateY(10px);visibility:hidden;transition:opacity .26s ease,transform .3s cubic-bezier(.2,.8,.2,1),visibility 0s .3s}
.fmc-shell.walking .fmc-listen{opacity:1;transform:none;visibility:visible;transition:opacity .26s ease,transform .3s cubic-bezier(.2,.8,.2,1)}
.fmc-listen-head{display:flex;align-items:center;gap:8px;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:rgba(255,255,255,.75)}
.fmc-level{display:flex;align-items:center;gap:2px;height:16px}
.fmc-level span{width:3px;height:calc(3px + var(--l,0) * 13px);border-radius:2px;background:#32d583;transition:height .1s linear}
.fmc-caption{margin:0;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.fmc-caption:empty::before{content:attr(data-empty);color:rgba(255,255,255,.6)}
.fmc-caption.fresh{animation:fmcFade .35s ease-out}
.fmc-tile.walk{display:grid;place-items:center;background:linear-gradient(145deg,#344054,#101828);color:#fff}
.fmc-walk-icon{font-size:22px;opacity:.9}
.fmc-controls .fmc-round{width:46px;height:46px;font-size:18px;background:rgba(255,255,255,.12);border-color:transparent}
.fmc-controls .fmc-round[data-fmc-switch].turn i{animation:fmcTurn .4s ease}
.fmc-roll{position:relative;width:46px;height:46px;padding:0;border:2px solid rgba(255,255,255,.85);border-radius:12px;background:#1d2939;color:#fff;display:grid;place-items:center;font-size:17px;cursor:pointer;overflow:hidden;transition:transform .14s ease}
.fmc-roll:active{transform:scale(.9)}
.fmc-roll img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;animation:fmcFade .3s ease-out}
.fmc-shutter{position:relative;width:76px;height:76px;padding:0;border:4px solid #fff;border-radius:50%;background:transparent;cursor:pointer;touch-action:manipulation}
.fmc-shutter::after{content:'';position:absolute;inset:4px;border-radius:50%;background:#fff;transition:inset .22s cubic-bezier(.2,.8,.2,1),border-radius .22s ease,background .22s ease,transform .1s ease}
.fmc-shutter:active::after{transform:scale(.88)}
.fmc-shutter:disabled{opacity:.45}
.fmc-shell[data-mode=video] .fmc-shutter::after{background:#f04438}
.fmc-shell.recording .fmc-shutter::after{inset:21px;border-radius:7px;background:#f04438}
.fmc-modes{position:relative;height:30px;overflow:hidden;touch-action:pan-y;-webkit-mask-image:linear-gradient(90deg,transparent,#000 22%,#000 78%,transparent);mask-image:linear-gradient(90deg,transparent,#000 22%,#000 78%,transparent)}
.fmc-modes[hidden]{display:none!important}
.fmc-modes-track{position:absolute;left:0;top:0;display:flex;gap:6px;height:100%;transition:transform .34s cubic-bezier(.2,.8,.2,1);will-change:transform}
.fmc-modes-track.dragging{transition:none}
.fmc-modes button{flex:none;height:30px;padding:0 12px;border:0;border-radius:999px;background:none;color:rgba(255,255,255,.66);font:inherit;font-size:12.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;transition:color .22s ease,background .22s ease}
.fmc-modes button[aria-checked=true]{color:#fdb022;background:rgba(255,255,255,.1)}
.fmc-shell.recording .fmc-modes,.fmc-shell.walking .fmc-modes{opacity:.35;pointer-events:none}
.fmc-menu{position:absolute;top:10px;right:58px;z-index:7;width:236px;padding:6px;border-radius:16px;background:rgba(16,24,40,.88);box-shadow:0 12px 30px rgba(0,0,0,.4);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);transform-origin:top right;animation:fmcMenuIn .2s cubic-bezier(.2,.8,.2,1)}
.fmc-menu strong{display:block;padding:8px 10px 4px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:rgba(255,255,255,.6)}
.fmc-menu label{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 10px;border-radius:10px;font-size:14px;cursor:pointer}
.fmc-menu label:active{background:rgba(255,255,255,.08)}
.fmc-menu label i{width:18px;text-align:center;color:rgba(255,255,255,.75)}
.fmc-menu label span{flex:1}
.fmc-menu input{position:absolute;opacity:0;pointer-events:none}
.fmc-switch{flex:none;position:relative;width:38px;height:22px;border-radius:999px;background:rgba(255,255,255,.22);transition:background .2s ease}
.fmc-switch::after{content:'';position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:transform .22s cubic-bezier(.2,.8,.2,1)}
.fmc-menu input:checked+.fmc-switch{background:#32d583}
.fmc-menu input:checked+.fmc-switch::after{transform:translateX(16px)}
.fmc-menu input:focus-visible+.fmc-switch{outline:2px solid #fff;outline-offset:2px}
.fmc-tags{position:absolute;left:0;right:0;bottom:0;z-index:9;display:flex;flex-direction:column;max-height:78%;padding:6px 14px calc(var(--fmc-safe,env(safe-area-inset-bottom,0px)) + 14px);border-radius:20px 20px 0 0;background:#151b26;color:#fff;box-shadow:0 -14px 40px rgba(0,0,0,.5);animation:fmcSheetIn .32s cubic-bezier(.2,.8,.2,1)}
.fmc-tags.leaving{animation:fmcSheetOut .22s ease-in forwards}
.fmc-tags-grip{flex:none;width:40px;height:5px;margin:4px auto 8px;border-radius:999px;background:rgba(255,255,255,.25)}
.fmc-tags-head{flex:none;display:flex;align-items:center;gap:10px;margin-bottom:4px}
.fmc-tags-head strong{flex:1;font-size:17px}
.fmc-tags-head button{height:36px;padding:0 16px;border:0;border-radius:999px;background:#fff;color:#101828;font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.fmc-tags-note{flex:none;margin:0 0 10px;font-size:12px;color:rgba(255,255,255,.6)}
.fmc-tags-add{flex:none;display:flex;gap:8px;margin-bottom:12px}
.fmc-tags-add input{flex:1;min-width:0;height:42px;padding:0 14px;border:1px solid rgba(255,255,255,.16);border-radius:12px;background:rgba(255,255,255,.06);color:#fff;font:inherit;font-size:15px;outline:none}
.fmc-tags-add input:focus{border-color:rgba(255,255,255,.5)}
.fmc-tags-add button{flex:none;width:42px;height:42px;border:0;border-radius:12px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:15px;cursor:pointer}
.fmc-tags-add button:disabled{opacity:.4}
.fmc-tags-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}
.fmc-tags-group{margin-bottom:12px}
.fmc-tags-group>span{display:block;margin-bottom:7px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:rgba(255,255,255,.55)}
.fmc-tags-list{display:flex;flex-wrap:wrap;gap:7px}
.fmc-tag{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 13px;border:1px solid rgba(255,255,255,.18);border-radius:999px;background:transparent;color:#fff;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;transition:background .16s ease,color .16s ease,border-color .16s ease,transform .12s ease}
.fmc-tag:active{transform:scale(.94)}
.fmc-tag[aria-pressed=true]{background:#fff;border-color:#fff;color:#101828}
.fmc-tag[aria-pressed=true]::before{content:'\\2713';font-size:12px}
.fmc-markup{position:absolute;inset:0;z-index:12;display:flex;flex-direction:column;padding-bottom:var(--fmc-safe,env(safe-area-inset-bottom,0px));background:#000;animation:fmcFade .16s ease-out}
.fmc-shell.marking>.fmc-tools,.fmc-shell.marking>.fmc-stage>:not(video){visibility:hidden}
.fmc-markup.leaving{animation:fmcFadeOut .18s ease-in forwards}
.fmc-markup-bar{flex:none;display:flex;align-items:center;gap:8px;padding:8px 10px}
.fmc-markup-bar strong{flex:1;text-align:center;font-size:15px}
.fmc-markup-bar button{height:36px;padding:0 14px;border:0;border-radius:999px;background:rgba(255,255,255,.12);color:#fff;font:inherit;font-size:14px;font-weight:700;cursor:pointer;transition:transform .12s ease}
.fmc-markup-bar button:active{transform:scale(.94)}
.fmc-markup-bar [data-fmc-markup-done]{background:#fff;color:#101828}
.fmc-markup-area{position:relative;flex:1;min-height:0;display:grid;place-items:center;padding:6px 6px 64px}
.fmc-markup-frame{position:relative;max-width:100%;max-height:100%;animation:fmcZoomIn .28s cubic-bezier(.2,.8,.2,1)}
.fmc-markup-frame>img{display:block;width:100%;height:100%;border-radius:10px;object-fit:contain;transition:filter .3s ease}
.fmc-markup-frame>.fm-photo-markup-layer{position:absolute;inset:0;z-index:2;touch-action:none;border-radius:10px;overflow:hidden}
.fmc-markup-frame>img.blur{filter:blur(8px)}
.fmc-markup-quick{position:relative;flex:1;min-height:0}
.fmc-markup-frame .r-proposal-markupdock{position:absolute!important;left:50%!important;right:auto!important;top:auto!important;bottom:-58px!important;z-index:3;display:block!important;width:auto!important;transform:translateX(-50%)}
.fmc-markup-frame .r-proposal-markup-btn{display:none}
.fmc-markup-frame .r-proposal-markup-tools{display:flex!important;flex-direction:row;gap:4px;padding:5px;border-radius:999px;background:rgba(255,255,255,.12);opacity:1!important;visibility:visible!important;max-height:none!important;max-width:none!important;transform:none!important;position:static!important}
.fmc-markup-frame .r-proposal-markup-tool{width:40px;height:40px;border:0;border-radius:50%;background:none;color:#fff;font-size:15px;display:grid;place-items:center;cursor:pointer}
.fmc-markup-frame .r-proposal-markup-tool.active{background:#fff;color:#101828}
.fmc-markup-frame .r-proposal-markup-tool[data-markup-size],.fmc-markup-frame .r-proposal-markup-tool[data-markup-clear]{display:none}
.fmc-markup-frame .r-proposal-markup-tool-swatch{display:block;width:20px;height:20px;border-radius:50%;border:2px solid #fff}
.fmc-markup-frame .r-proposal-markup-pop{position:absolute;bottom:48px;left:50%;transform:translateX(-50%);display:none;padding:8px;border-radius:14px;background:#1d2939}
.fmc-markup-frame .r-proposal-markup-pop.visible{display:block}
.fmc-ask{position:absolute;inset:0;z-index:14;display:grid;place-items:center;padding:20px;background:rgba(0,0,0,.55);animation:fmcFade .16s ease-out}
.fmc-ask.leaving{animation:fmcFadeOut .16s ease-in forwards}
.fmc-ask-card{width:min(100%,340px);padding:20px 18px 14px;border-radius:20px;background:#1d2939;color:#fff;text-align:center;box-shadow:0 18px 50px rgba(0,0,0,.5);animation:fmcZoomIn .22s cubic-bezier(.2,.8,.2,1)}
.fmc-ask-card>i{display:grid;place-items:center;width:46px;height:46px;margin:0 auto 10px;border-radius:50%;background:rgba(240,68,56,.18);color:#f97066;font-size:19px}
.fmc-ask-card strong{display:block;font-size:17px;margin-bottom:6px}
.fmc-ask-card p{margin:0 0 16px;font-size:13.5px;line-height:1.45;color:rgba(255,255,255,.78)}
.fmc-ask-actions{display:flex;gap:8px}
.fmc-ask-actions button{flex:1;height:42px;border:0;border-radius:12px;background:rgba(255,255,255,.12);color:#fff;font:inherit;font-size:14px;font-weight:700;cursor:pointer;transition:transform .12s ease}
.fmc-ask-actions button:active{transform:scale(.95)}
.fmc-ask-actions button.primary{background:#fff;color:#101828}
.fmc-step{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;background:#fff;color:#101828;animation:fmcStepIn .28s cubic-bezier(.2,.8,.2,1)}
.fmc-step-head{display:flex;align-items:center;gap:8px;min-height:52px;padding:calc(var(--fm-window-safe-top,env(safe-area-inset-top,0px)) + 6px) 10px 6px;border-bottom:1px solid #eaecf0}
.fmc-shell:not(.fullscreen) .fmc-step-head{padding-top:6px}
.fmc-step-head strong{flex:1;min-width:0;font-size:16px}
.fmc-step-head .fmc-round{background:#f2f4f7;color:#344054;border-color:transparent}
.fmc-step-body{flex:1;min-height:0;overflow:auto;padding:12px}
@keyframes fmcFlash{0%{opacity:.85}100%{opacity:0}}
@keyframes fmcSpin{to{transform:rotate(360deg)}}
@keyframes fmcTileIn{from{opacity:0;transform:translateY(10px) scale(.9)}}
@keyframes fmcPop{from{transform:scale(.4);opacity:0}}
@keyframes fmcFade{from{opacity:0}}
@keyframes fmcFadeOut{to{opacity:0}}
@keyframes fmcZoomIn{from{opacity:.4;transform:scale(.9)}}
@keyframes fmcMenuIn{from{opacity:0;transform:scale(.9)}}
@keyframes fmcSheetIn{from{transform:translateY(100%)}}
@keyframes fmcSheetOut{to{transform:translateY(100%)}}
@keyframes fmcStepIn{from{opacity:0;transform:translateY(16px)}}
@keyframes fmcBlink{to{opacity:0}}
@keyframes fmcTurn{from{transform:rotate(-180deg)}}
@media(prefers-reduced-motion:reduce){.fmc-shell,.fmc-bar,.fmc-modes-track,.fmc-hint,.fmc-listen,.fmc-stage video{transition:none}.fmc-tile,.fmc-step,.fmc-ok,.fmc-done,.fmc-menu,.fmc-tags,.fmc-markup,.fmc-markup-frame,.fmc-badge,.fmc-tagline span{animation:none}.fmc-flash.fire{animation-duration:.01s}}
`;
    document.head.append(style);
  }

  // The project upload pipeline's ownership and metadata, for a project the page has not loaded.
  function projectUploader(orgId, projectId){
    return async (file, entry) => {
      const media = root.PlatformAPI?.media;
      if (!media?.upload) throw new Error(T('upload_unavailable', 'Uploading is not available here.'));
      const app = root.__APP || {};
      const video = String(file.type || '').startsWith('video/');
      return media.upload(orgId, file, {
        ownerType: 'project', ownerId: projectId, slot: 'photos', collection: 'projects', scope: 'projects', replaceSlot: false,
        thumbnails: true, resize: true, ...(video ? {} : { compression: { quality: 0.88, max_width: 2400, max_height: 2400 } }),
        metadata: { field: 'photos', document_collection: 'projects', document_id: projectId, source: 'project_camera_capture', capture: 'camera', media_type: video ? 'video' : 'image', mime_type: file.type || 'image/jpeg', ...(entry?.tags?.length ? { tags: entry.tags.slice() } : {}), uploaded_by_name: app.userName || '', uploaded_by_email: app.userEmail || '', uploaded_by_user_id: app.userId || app.user_id || '', uploaded_at: new Date().toISOString() }
      });
    };
  }

  // The offline queue's entry for the upload behind a result (a media record, a photo, or an upload answer), or
  // null when the photo went straight to the server. Never waits on a page the offline worker does not control.
  const recordId = (result) => String(result?.media?.id || result?.media_id || result?.photo?.media_id || result?.id || '').trim();
  async function waitingUpload(result){
    const offline = root.PlatformOffline;
    const id = recordId(result);
    if (!id || typeof offline?.pending !== 'function' || offline.state?.().controlled !== true) return null;
    if (typeof result?.queued === 'string' && result.queued) return { id: result.queued, state: 'waiting' };
    const entries = await Promise.race([offline.pending({ record: id }).catch(() => []), new Promise((resolve) => setTimeout(() => resolve([]), 2000))]);
    return (entries || []).find((entry) => entry.kind === 'upload') || null;
  }
  // Uploads still running on this page, across sessions: leaving the page would lose them.
  let running = 0;
  root.addEventListener?.('beforeunload', (event) => { if (running > 0) { event.preventDefault(); event.returnValue = ''; } });
  const toast = (title, text, ok = false) => { try { root.Portal?.ui?.showToast?.(title, text, ok); } catch (_) {} };

  function readSettings(){
    try { return { grid: false, stamp: false, haptics: true, hd: false, ...JSON.parse(root.localStorage?.getItem(SETTINGS_KEY) || '{}') }; }
    catch (_) { return { grid: false, stamp: false, haptics: true, hd: false }; }
  }
  function writeSettings(settings){ try { root.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) {} }
  const cleanTag = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const recorderType = () => {
    if (typeof root.MediaRecorder === 'undefined') return '';
    const types = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    return types.find((type) => { try { return root.MediaRecorder.isTypeSupported?.(type); } catch (_) { return false; } }) || '';
  };
  // The first frame of a video file, as a small JPEG data URL ('' when the browser cannot read it).
  function videoThumbnail(file){
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const probe = document.createElement('video');
      let finished = false;
      const end = (value) => { if (finished) return; finished = true; URL.revokeObjectURL(url); probe.removeAttribute('src'); resolve(value); };
      probe.muted = true; probe.playsInline = true; probe.preload = 'auto';
      probe.onloadeddata = () => { try { probe.currentTime = Math.min(0.1, (probe.duration || 1) / 2); } catch (_) { end(''); } };
      probe.onseeked = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 192; canvas.height = Math.max(1, Math.round(192 * (probe.videoHeight || 1) / (probe.videoWidth || 1)));
          canvas.getContext('2d').drawImage(probe, 0, 0, canvas.width, canvas.height);
          end(canvas.toDataURL('image/jpeg', 0.8));
        } catch (_) { end(''); }
      };
      probe.onerror = () => end('');
      setTimeout(() => end(''), 6000);
      probe.src = url;
    });
  }
  const audioRecorderType = () => {
    if (typeof root.MediaRecorder === 'undefined') return '';
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    return types.find((type) => { try { return root.MediaRecorder.isTypeSupported?.(type); } catch (_) { return false; } }) || '';
  };
  // A live microphone level on a row of bars (each bar's --l, 0 to 1, newest last). Null where it cannot run.
  function levelMeter(audio, bars){
    const Context = root.AudioContext || root.webkitAudioContext;
    if (!Context || !bars.length) return null;
    try {
      const context = new Context();
      const source = context.createMediaStreamSource(audio);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      let frame = 0, tick = 0;
      const levels = bars.map(() => 0);
      const draw = () => {
        frame = requestAnimationFrame(draw);
        if (++tick % 3) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const value of data) { const x = (value - 128) / 128; sum += x * x; }
        levels.shift(); levels.push(Math.min(1, Math.sqrt(sum / data.length) * 5));
        bars.forEach((bar, i) => bar.style.setProperty('--l', levels[i].toFixed(2)));
      };
      context.resume?.().catch(() => {});
      draw();
      return { stop(){ cancelAnimationFrame(frame); try { source.disconnect(); } catch (_) {} context.close?.().catch(() => {}); bars.forEach((bar) => bar.style.removeProperty('--l')); } };
    } catch (_) { return null; }
  }
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  // Walkthroughs (GP-265, GP-287): written down by the platform's transcription and saved as a project note, the same
  // way from every camera. Its photos are the note's attachments when they were uploaded into the note (the project
  // Photos tab), else named by their media ids (photos that went to Photos or, from the Feed, to the project picked).
  const notesApi = () => {
    const notes = root.Portal?.ProjectNotes;
    return notes && typeof notes.add === 'function' ? notes : null;
  };
  const canTranscribe = () => typeof root.FirstMateAudioNotes?.transcribe === 'function';
  async function transcribeWalkthrough(orgId, file){
    const result = await root.FirstMateAudioNotes.transcribe(orgId, file, { prompt: 'A walkthrough of a home services job, said while taking photos.' });
    return String(result?.text ?? result ?? '').trim();
  }
  async function saveWalkthroughNote(project, walk){
    const notes = notesApi();
    if (!notes || !project?.id) throw new Error(T('walk_note_unavailable', 'Walkthroughs cannot be saved here.'));
    const parts = await walk.ready;
    if (walk.saved) return walk.saved;
    let date = '';
    try { date = new Date(walk.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (_) { date = new Date(walk.startedAt).toISOString().slice(0, 10); }
    const lines = [`${T('walk_note_title', 'Walkthrough')} · ${date} · ${clock(walk.duration)}`];
    const attachments = [], photos = [], segments = [];
    let number = 0;
    parts.forEach((part) => {
      if (part.kind === 'speech') {
        segments.push({ start_ms: part.start, end_ms: part.end, text: part.text || '', ...(part.failed ? { failed: true } : {}) });
        if (part.text) lines.push(part.text);
        else if (part.failed) lines.push(T('walk_note_part_failed', '(This part could not be written down.)'));
        return;
      }
      number += 1;
      const attachment = part.entry?.result?.attachment;
      const uploaded = part.entry?.status === 'done' || part.entry?.status === 'waiting';
      const mediaId = attachment?.media_id || (uploaded ? recordId(part.entry?.result) : '');
      lines.push(`📷 ${T('walk_note_photo', 'Photo')} ${number} · ${clock(part.at)}`);
      if (attachment?.id) attachments.push(attachment);
      photos.push({ number, at_ms: part.at, media_id: mediaId, attachment_id: attachment?.id || '', ...(mediaId ? {} : { missing: true }) });
    });
    if (lines.length === 1) lines.push(T('walk_note_nothing_said', '(Nothing was said.)'));
    const note = notes.add(project, lines.join('\n\n'), notes.GROUPS, [], ['walkthrough'], {
      attachments,
      metadata: { walkthrough: { version: 1, started_at: new Date(walk.startedAt).toISOString(), duration_ms: walk.duration, tags: walk.tags || [], photos, segments } }
    });
    if (!note) throw new Error(T('walk_note_not_saved', 'The walkthrough could not be saved.'));
    walk.saved = note;
    toast(T('walk_note_saved_title', 'Walkthrough saved'), photos.some((photo) => photo.missing)
      ? T('walk_note_saved_missing', 'It is in Notes. A photo did not upload and is left out.')
      : photos.length ? T('walk_note_saved', 'It is in Notes, with its photos in Photos.') : T('walk_note_saved_plain', 'It is in Notes.'), true);
    return note;
  }

  // One camera session UI: viewport, controls, strip, uploads. `shell` is created here; the caller places it.
  function createSession(options = {}){
    styles();
    const fullscreen = options.fullscreen === true;
    const headless = !fullscreen && options.headless === true;
    const recordType = recorderType();
    // GP-287: the platform's transcription and the walkthrough note, unless the caller brings its own.
    const orgId = String(options.orgId || '').trim();
    const transcribe = typeof options.transcribe === 'function' ? options.transcribe
      : orgId && canTranscribe() ? (file) => transcribeWalkthrough(orgId, file) : null;
    const saveWalkthrough = typeof options.saveWalkthrough === 'function' ? options.saveWalkthrough
      : typeof options.walkthroughProject === 'function' && notesApi() ? async (walk) => { const project = await options.walkthroughProject(walk); return project ? saveWalkthroughNote(project, walk) : null; }
      : options.projectId && notesApi() ? (walk) => saveWalkthroughNote({ id: String(options.projectId) }, walk) : null;
    options = { ...options, transcribe, saveWalkthrough };
    const canWalk = typeof options.saveWalkthrough === 'function' && typeof options.transcribe === 'function'
      && typeof root.MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
    const modes = (Array.isArray(options.modes) && options.modes.length ? options.modes : ['photo', 'video', 'scan', 'walkthrough'])
      .filter((mode, index, all) => ['photo', 'video', 'scan', 'walkthrough'].includes(mode) && all.indexOf(mode) === index)
      .filter((mode) => mode !== 'video' || !!recordType)
      .filter((mode) => mode !== 'walkthrough' || canWalk);
    if (!modes.length) modes.push('photo');
    const MODE_LABELS = { photo: T('mode_photo', 'Photo'), video: T('mode_video', 'Video'), scan: T('mode_scan', 'Scan'), walkthrough: T('mode_walkthrough', 'Walkthrough') };
    const shell = document.createElement('section');
    shell.className = 'fmc-shell' + (fullscreen ? ' fullscreen' : '') + (headless ? ' headless' : '') + (!fullscreen && options.cover === true ? ' cover' : '');
    shell.dataset.mode = modes[0];
    shell.setAttribute('role', fullscreen ? 'dialog' : 'region');
    shell.setAttribute('aria-label', T('camera', 'Camera'));
    shell.inert = true;
    const title = String(options.title || '');
    shell.innerHTML = `
      ${headless ? '' : `<header class="fmc-head">
        <button type="button" class="fmc-round" data-fmc-back aria-label="${esc(fullscreen ? T('close_camera', 'Close camera') : T('back', 'Back'))}"><i class="fas ${fullscreen ? 'fa-xmark' : 'fa-chevron-left'}" aria-hidden="true"></i></button>
        <div class="fmc-head-title">${title ? `${esc(title)}${options.subtitle ? `<small>${esc(options.subtitle)}</small>` : ''}` : ''}</div>
      </header>`}
      <div class="fmc-stage">
        <video autoplay muted playsinline aria-label="${esc(T('preview', 'Live camera preview'))}"></video>
        <div class="fmc-grid" hidden></div>
        <div class="fmc-idle"><i class="fas fa-camera" aria-hidden="true"></i><p data-fmc-message>${esc(T('starting', 'Starting the camera…'))}</p><button type="button" class="fmc-pick" data-fmc-pick hidden><i class="fas fa-images" aria-hidden="true"></i>${esc(T('choose_photos', 'Choose photos'))}</button></div>
        <div class="fmc-flash"></div>
        <div class="fmc-tagline" aria-hidden="true"></div>
        <div class="fmc-rec" role="timer" aria-live="off">0:00</div>
        <div class="fmc-ctrls">
          <button type="button" class="fmc-round" data-fmc-settings aria-label="${esc(T('settings', 'Camera settings'))}" aria-expanded="false"><i class="fas fa-gear" aria-hidden="true"></i></button>
          <button type="button" class="fmc-round" data-fmc-torch aria-label="${esc(T('flash', 'Flash'))}" aria-pressed="false"><i class="fas fa-bolt" aria-hidden="true"></i></button>
          <button type="button" class="fmc-round" data-fmc-tags aria-label="${esc(T('tags', 'Tags'))}" aria-expanded="false"><i class="fas fa-tag" aria-hidden="true"></i><span class="fmc-badge" aria-hidden="true"></span></button>
        </div>
        <div class="fmc-hint" data-fmc-hint="scan" aria-hidden="true"><i class="fas fa-file-lines"></i><div><strong>${esc(T('scan_hint_title', 'Scan a document'))}</strong>${esc(T('scan_hint', 'Lay the page flat on a darker surface, fit all four corners in the frame and hold still. Take one photo per page, or choose one you already have with the photos button.'))}</div></div>
        ${modes.includes('walkthrough') ? `<div class="fmc-hint" data-fmc-hint="walkthrough" aria-hidden="true"><i class="fas fa-person-walking"></i><div><strong>${esc(T('walk_hint_title', 'Walk and talk'))}</strong>${esc(T('walk_hint', 'Tap the shutter to start, then talk as you walk the job. Take photos as you go: each one is placed where you are in what you say. Tap End when you are done; it is saved as a note.'))}</div></div>
        <div class="fmc-listen" aria-live="polite"><div class="fmc-listen-head"><span class="fmc-level" aria-hidden="true">${'<span></span>'.repeat(7)}</span><span>${esc(T('walk_listening', 'Listening'))}</span></div><p class="fmc-caption" data-empty="${esc(T('walk_caption_empty', 'What you say shows here after each photo.'))}"></p></div>` : ''}
        <div class="fmc-zoom" role="group" aria-label="${esc(T('zoom', 'Zoom'))}"></div>
        <div class="fmc-status" role="status" aria-live="polite"></div>
      </div>
      <div class="fmc-tools">
        <div class="fmc-tray" hidden>
          <div class="fmc-strip" aria-label="${esc(T('taken', 'Photos taken'))}"></div>
          <button type="button" class="fmc-done" data-fmc-done hidden></button>
        </div>
        <div class="fmc-controls">
          <button type="button" class="fmc-roll" data-fmc-library aria-label="${esc(T('camera_roll', 'Camera roll'))}" title="${esc(T('camera_roll', 'Camera roll'))}"><i class="fas fa-images" aria-hidden="true"></i></button>
          <button type="button" class="fmc-shutter" data-fmc-shutter aria-label="${esc(T('take_photo', 'Take photo'))}" disabled></button>
          <span class="fmc-side"><button type="button" class="fmc-round" data-fmc-switch aria-label="${esc(T('switch_camera', 'Switch camera'))}" title="${esc(T('switch_camera', 'Switch camera'))}"><i class="fas fa-camera-rotate" aria-hidden="true"></i></button><button type="button" class="fmc-end" data-fmc-end hidden><i class="fas fa-stop" aria-hidden="true"></i>${esc(T('walk_end', 'End'))}</button></span>
        </div>
        <div class="fmc-modes" role="radiogroup" aria-label="${esc(T('modes', 'Camera mode'))}" ${modes.length > 1 ? '' : 'hidden'}><div class="fmc-modes-track">${modes.map((mode) => `<button type="button" role="radio" data-fmc-mode="${mode}" aria-checked="${mode === modes[0]}">${esc(MODE_LABELS[mode])}</button>`).join('')}</div></div>
      </div>
      <input type="file" accept="image/*${modes.includes('video') ? ',video/*' : ''}${typeof options.onFile === 'function' ? ',application/pdf' : ''}" multiple hidden data-fmc-input>`;
    const $ = (sel) => shell.querySelector(sel);
    const video = $('video'), stage = $('.fmc-stage'), strip = $('.fmc-strip'), tray = $('.fmc-tray'), zoomGroup = $('.fmc-zoom'), status = $('.fmc-status');
    const shutter = $('[data-fmc-shutter]'), torchBtn = $('[data-fmc-torch]'), flip = $('[data-fmc-switch]'), doneBtn = $('[data-fmc-done]'), input = $('[data-fmc-input]');
    const endBtn = $('[data-fmc-end]'), caption = $('.fmc-caption');
    const roll = $('[data-fmc-library]'), settingsBtn = $('[data-fmc-settings]'), tagsBtn = $('[data-fmc-tags]'), modesBox = $('.fmc-modes'), track = $('.fmc-modes-track');
    let stream = null, facing = 'environment', starting = false, torchOn = false, torchSupported = false, zoom = null, devices = 0, active = false, sessionId = '';
    let entries = [], sessionEntries = [], sessionWalks = 0, queue = Promise.resolve(), statusTimer = 0, step = null, mode = modes[0];
    let settings = readSettings(), tags = [], menu = null, tagSheet = null, markup = null, recording = null, walk = null;
    // The microphone (GP-259): asked for as soon as Video or Walkthrough is chosen, so the phone's prompt comes then and a
    // recording starts on the tap. Each recording takes its own copy of the one live microphone stream.
    // GP-365: the app's WebView refuses a permission request that comes while another is still being answered (the
    // camera's, as it starts or restarts), without asking the phone, so the microphone waits for the camera to settle
    // and, in the app, a refusal is asked once or twice more before it is believed.
    let micStream = null, micAsk = null, micToldAt = 0, micError = '', cameraSettled = Promise.resolve();
    const micLive = () => !!micStream?.getAudioTracks().some((track) => track.readyState === 'live');
    const micDenied = () => micError === 'NotAllowedError' || micError === 'SecurityError';
    async function askMic(){
      for (let attempt = 0; ; attempt++) {
        await cameraSettled;
        try { const next = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); micError = ''; return next; } catch (error) {
          micError = error?.name || 'Error';
          if (attempt >= 2 || micError !== 'NotAllowedError' || !active || !inApp()) { console.warn('Microphone unavailable', micError); return null; }
          await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
        }
      }
    }
    function ensureMic(){
      if (micLive()) return Promise.resolve(micStream.clone());
      if (!navigator.mediaDevices?.getUserMedia) { micError = 'NotSupportedError'; return Promise.resolve(null); }
      micAsk ||= askMic().then((next) => {
        if (!next) return null;
        if (!active) { next.getTracks().forEach((track) => track.stop()); return null; }
        micStream?.getTracks().forEach((track) => track.stop());
        micStream = next;
        return true;
      }).finally(() => { micAsk = null; });
      return micAsk.then((ok) => (ok && micLive() ? micStream.clone() : null));
    }
    function releaseMic(){ micStream?.getTracks().forEach((track) => track.stop()); micStream = null; }
    const phoneFeatures = () => { try { return root.top?.PhoneFeatures || root.PhoneFeatures || null; } catch (_) { return root.PhoneFeatures || null; } };
    const inApp = () => { try { return !!phoneFeatures()?.isNative?.() || !!root.top?.document?.documentElement?.dataset?.nativeApp; } catch (_) { return !!root.PhoneFeatures?.isNative?.(); } };
    // A microphone that was refused is said plainly, in a card over the camera, with a way to allow it; one that is
    // allowed but could not start (busy in a call, none on the device) is said in a line, since allowing changes nothing.
    function micFailed(kind){
      if (micDenied()) { micDialog(kind); return; }
      micToldAt = Date.now();
      say(kind === 'walkthrough'
        ? T('mic_busy_walk', 'The microphone could not start, so the walkthrough cannot record. Try again in a moment.')
        : T('mic_busy_video', 'The microphone could not start. Videos record without sound.'), kind === 'walkthrough');
    }
    function micDialog(kind){
      if (shell.querySelector('.fmc-ask:not(.leaving)')) return;
      shell.querySelectorAll('.fmc-ask.leaving').forEach((node) => node.remove());
      micToldAt = Date.now();
      const app = inApp();
      const card = document.createElement('div');
      card.className = 'fmc-ask';
      card.setAttribute('role', 'alertdialog');
      card.setAttribute('aria-label', T('mic_title', 'Microphone needed'));
      const why = kind === 'walkthrough'
        ? T('mic_walk', 'A walkthrough records what you say, so it needs the microphone.')
        : T('mic_video', 'Videos record without sound until the microphone is allowed.');
      const how = app
        ? T('mic_how_app', 'Allow the microphone for FirstMate: tap Try again, or turn on Microphone in the FirstMate app settings.')
        : T('mic_how_browser', 'Allow the microphone for this site in your browser settings, then tap Try again.');
      card.innerHTML = `<div class="fmc-ask-card"><i class="fas fa-microphone-slash" aria-hidden="true"></i><strong>${esc(T('mic_title', 'Microphone needed'))}</strong><p>${esc(why)} ${esc(how)}</p>
        <div class="fmc-ask-actions"><button type="button" data-fmc-ask-close>${esc(T('not_now', 'Not now'))}</button>${app && typeof phoneFeatures()?.openSettings === 'function' ? `<button type="button" data-fmc-ask-settings>${esc(T('open_settings', 'Settings'))}</button>` : ''}<button type="button" class="primary" data-fmc-ask-retry>${esc(T('try_again', 'Try again'))}</button></div></div>`;
      const close = () => { card.classList.add('leaving'); setTimeout(() => card.remove(), 160); };
      card.querySelector('[data-fmc-ask-close]').onclick = close;
      card.querySelector('[data-fmc-ask-settings]')?.addEventListener('click', () => { close(); void phoneFeatures()?.openSettings?.().catch(() => null); });
      card.querySelector('[data-fmc-ask-retry]').onclick = async () => {
        close();
        const copy = await ensureMic();
        if (copy) { copy.getTracks().forEach((track) => track.stop()); say(T('mic_on', 'Microphone on.')); }
        else micFailed(kind);
      };
      shell.append(card);
    }
    // Choosing Video or Walkthrough asks for the microphone right away; Photo and Scan let it go.
    function micForMode(next){
      if (next === 'video' || next === 'walkthrough') {
        void ensureMic().then((copy) => { if (copy) copy.getTracks().forEach((track) => track.stop()); else if (active && mode === next && Date.now() - micToldAt > 1500) micFailed(next); });
      } else if (!recording && !walk) releaseMic();
    }
    const upload = typeof options.upload === 'function' ? options.upload : (options.orgId && options.projectId ? projectUploader(options.orgId, options.projectId) : null);
    // Tags show only where they can be saved: a saveTags callback, or this camera's own project uploads.
    const canTag = typeof options.saveTags === 'function' || (!!orgId && !!upload);
    tagsBtn.hidden = !canTag;
    let removeOverlay = null;
    try { removeOverlay = typeof options.overlay === 'function' ? options.overlay({ stage, video }) : null; } catch (error) { console.warn('Camera overlay failed', error); }

    function say(text, sticky = false){
      clearTimeout(statusTimer);
      status.textContent = text || '';
      if (text && !sticky) statusTimer = setTimeout(() => { status.textContent = ''; }, 2600);
    }
    function fallback(message){
      stage.classList.remove('live');
      $('[data-fmc-message]').textContent = message;
      $('[data-fmc-pick]').hidden = false;
      shutter.disabled = true;
    }
    function stop(){
      if (recording) stopRecording();
      if (walk) endWalkthrough();
      stream?.getTracks().forEach((track) => track.stop());
      stream = null; zoom = null; torchOn = false;
      video.srcObject = null;
      video.style.transform = '';
      stage.classList.remove('live');
      shutter.disabled = true;
      syncControls();
    }
    async function start(){
      if (starting || !active || markup) return;
      if (!navigator.mediaDevices?.getUserMedia) { fallback(T('no_camera_api', 'This browser cannot open the camera. Choose photos instead.')); started(false); return; }
      starting = true;
      let settle = null;
      cameraSettled = new Promise((resolve) => { settle = resolve; });
      $('[data-fmc-message]').textContent = T('starting', 'Starting the camera…');
      $('[data-fmc-pick]').hidden = true;
      try {
        // The stream asked for at the tap (GP-444), when there is one for these constraints and it is still live.
        const ask = () => navigator.mediaDevices.getUserMedia(videoConstraints(facing, !!settings.hd));
        const early = takePrestart(streamKey(facing, !!settings.hd));
        let next = early ? await early : await ask();
        if (early && !next?.getVideoTracks().some((track) => track.readyState === 'live')) { next?.getTracks().forEach((track) => track.stop()); next = await ask(); }
        if (!active) { next.getTracks().forEach((track) => track.stop()); return; }
        stop();
        stream = next;
        video.srcObject = stream;
        const listed = navigator.mediaDevices.enumerateDevices?.().catch(() => []);
        await video.play?.().catch(() => null);
        stage.classList.add('live');
        shutter.disabled = false;
        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() || {}, current = track?.getSettings?.() || {};
        if (current.facingMode) facing = current.facingMode;
        stage.classList.toggle('mirror', facing === 'user');
        // A camera without a zoom control (iPhones, most front cameras) zooms digitally: the preview is scaled and
        // the photo cropped to what it shows.
        zoom = caps.zoom && caps.zoom.max > caps.zoom.min
          ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1, value: current.zoom || caps.zoom.min, digital: false }
          : { min: 1, max: 5, step: 0.1, value: 1, digital: true };
        torchSupported = !!caps.torch;
        devices = (await listed || []).filter((device) => device.kind === 'videoinput').length;
      } catch (error) {
        const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
        const missing = error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError';
        fallback(denied ? T('denied', 'Camera access is off for this site. Allow the camera in your browser settings, or choose photos instead.')
          : missing ? T('missing', 'No camera was found on this device. Choose photos instead.')
          : T('failed', 'The camera could not start. Choose photos instead.'));
      } finally {
        starting = false;
        settle();
        syncControls();
        if (active) started(!!stream);
      }
    }
    function started(live){ try { options.onStarted?.(live); } catch (error) { console.warn('Camera onStarted failed', error); } }
    function syncControls(){
      torchBtn.dataset.unsupported = String(!!stream && !torchSupported);
      torchBtn.setAttribute('aria-pressed', String(torchOn));
      flip.style.visibility = stream && devices > 1 ? '' : 'hidden';
      flip.disabled = !!recording || !!walk;
      flip.hidden = !!walk;
      endBtn.hidden = !walk;
      roll.disabled = !!walk;
      const presets = zoom ? [zoom.min, ...[1, 2, 3, 5].filter((v) => v > zoom.min && v <= zoom.max)].filter((v, i, all) => all.indexOf(v) === i) : [];
      const nearest = presets.reduce((best, v) => (zoom && v <= zoom.value + 0.05 ? v : best), presets[0]);
      const label = (v) => `${Number(v.toFixed(1))}x`;
      zoomGroup.innerHTML = stream && presets.length > 1 ? presets.map((v) => {
        const on = Math.abs(v - nearest) < 0.01;
        const shown = on && Math.abs(zoom.value - v) > 0.05 ? zoom.value : v;
        return `<button type="button" data-zoom="${v}" aria-pressed="${on}" aria-label="${esc(T('zoom_to', 'Zoom {level}', { level: label(v) }))}">${label(shown)}</button>`;
      }).join('') : '';
      const count = sessionEntries.length;
      doneBtn.hidden = !count && !sessionWalks;
      doneBtn.innerHTML = `<i class="fas fa-check" aria-hidden="true"></i>${esc(count ? `${T('done', 'Done')} · ${count}` : T('done', 'Done'))}`;
      tray.hidden = !count && !strip.children.length;
      const last = entries[entries.length - 1];
      const rollImg = roll.querySelector('img');
      if (last?.thumbnail && rollImg?.getAttribute('src') !== last.thumbnail) { roll.innerHTML = '<img alt="">'; roll.querySelector('img').src = last.thumbnail; }
      tagsBtn.querySelector('.fmc-badge').textContent = tags.length ? String(tags.length) : '';
      $('.fmc-tagline').innerHTML = tags.map((tag) => `<span><i class="fas fa-tag"></i>${esc(tag)}</span>`).join('');
      $('.fmc-grid').hidden = !settings.grid;
      shell.querySelectorAll('.fmc-hint').forEach((hint) => hint.classList.toggle('show', hint.dataset.fmcHint === mode && !markup && !walk));
      shutter.setAttribute('aria-label', mode === 'video' ? (recording ? T('stop_video', 'Stop recording') : T('record_video', 'Record video'))
        : mode === 'scan' ? T('scan_page', 'Scan page')
        : mode === 'walkthrough' && !walk ? T('walk_start', 'Start walkthrough') : T('take_photo', 'Take photo'));
      shell.classList.toggle('recording', !!recording);
      shell.classList.toggle('walking', !!walk);
    }
    function applyZoom(){
      if (!zoom) return;
      if (zoom.digital) { video.style.transform = zoom.value > 1.001 ? `scale(${zoom.value})` : ''; return; }
      const track = stream?.getVideoTracks()[0];
      track?.applyConstraints({ advanced: [{ zoom: zoom.value }] }).catch(() => say(T('zoom_failed', 'This camera could not change zoom.')));
    }
    function setZoom(value){
      if (!zoom || !stream) return;
      zoom.value = Math.max(zoom.min, Math.min(zoom.max, value));
      applyZoom();
      syncControls();
    }
    async function setTorch(on){
      const track = stream?.getVideoTracks()[0];
      if (!track) return;
      if (!torchSupported) { say(facing === 'user' ? T('no_flash_front', 'The front camera has no flash.') : T('no_flash', 'This camera has no flash.')); return; }
      // The button answers at once; the light follows.
      torchOn = !!on; syncControls();
      try { await track.applyConstraints({ advanced: [{ torch: !!on }] }); } catch (_) { torchOn = false; syncControls(); say(T('torch_failed', 'The flash could not be turned on.')); }
    }
    function renderTile(entry){
      let tile = strip.querySelector(`[data-fmc-entry="${entry.id}"]`);
      if (!tile) {
        tile = document.createElement('div');
        tile.className = 'fmc-tile';
        tile.dataset.fmcEntry = entry.id;
        tile.innerHTML = '<img alt="">';
        tile.querySelector('img').alt = entry.kind === 'video' ? T('video_n', 'Video {number}', { number: entries.indexOf(entry) + 1 }) : T('photo_n', 'Photo {number}', { number: entries.indexOf(entry) + 1 });
        strip.append(tile);
        strip.scrollTo?.({ left: strip.scrollWidth, behavior: 'smooth' });
      }
      const img = tile.querySelector('img');
      if (entry.thumbnail && img.getAttribute('src') !== entry.thumbnail) img.src = entry.thumbnail;
      tile.classList.toggle('failed', entry.status === 'failed');
      tile.classList.toggle('marked', !!entry.markup?.length);
      tile.querySelectorAll('.fmc-busy,.fmc-ok,.fmc-wait,.fmc-retry,.fmc-pen,.fmc-tile-kind').forEach((node) => node.remove());
      if (entry.kind === 'video') tile.insertAdjacentHTML('beforeend', `<span class="fmc-tile-kind"><i class="fas fa-video" aria-hidden="true"></i>${esc(entry.duration ? clock(entry.duration) : '')}</span>`);
      if (entry.walkthrough) tile.insertAdjacentHTML('beforeend', `<span class="fmc-tile-kind"><i class="fas fa-person-walking" aria-hidden="true"></i>${esc(clock(entry.at || 0))}</span>`);
      else if (entry.kind === 'scan') tile.insertAdjacentHTML('beforeend', `<span class="fmc-tile-kind"><i class="fas fa-file-lines" aria-hidden="true"></i></span>`);
      if (entry.status === 'pending' || entry.status === 'uploading') tile.insertAdjacentHTML('beforeend', `<span class="fmc-busy" role="status" aria-label="${esc(T('uploading', 'Uploading'))}"><i></i></span>`);
      if (entry.status === 'done' && uploaderFor(entry)) tile.insertAdjacentHTML('beforeend', '<span class="fmc-ok" aria-hidden="true"><i class="fas fa-check"></i></span>');
      if (entry.status === 'waiting') tile.insertAdjacentHTML('beforeend', `<span class="fmc-wait" role="img" aria-label="${esc(T('waiting_upload', 'Saved on this device. Uploads when you are back online.'))}" title="${esc(T('waiting_upload', 'Saved on this device. Uploads when you are back online.'))}"><i class="fas fa-cloud-arrow-up" aria-hidden="true"></i></span>`);
      if (entry.status === 'failed') {
        tile.insertAdjacentHTML('beforeend', `<button type="button" class="fmc-retry" title="${esc(entry.error || '')}" aria-label="${esc(T('retry_upload', 'Upload failed. Retry'))}"><i class="fas fa-rotate-right" aria-hidden="true"></i>${esc(T('retry', 'Retry'))}</button>`);
        tile.querySelector('.fmc-retry').onclick = () => retry(entry);
      } else if (canMarkUp(entry)) {
        tile.insertAdjacentHTML('beforeend', `<button type="button" class="fmc-pen" data-fmc-pen aria-label="${esc(T('mark_up', 'Mark up this photo'))}"><i class="fas fa-pen" aria-hidden="true"></i></button>`);
        tile.querySelector('.fmc-pen').onclick = (event) => { event.stopPropagation(); void openMarkup(entry); };
      }
    }
    // A photo the queue holds is sent again by the queue; one that never got there is uploaded again from here
    // (the same file under the same record id, so the server replaces it rather than adding a second).
    function retry(entry){
      if (!entry.queued || !root.PlatformOffline?.retry) return send(entry);
      entry.status = 'waiting'; entry.error = ''; renderTile(entry);
      return root.PlatformOffline.retry(entry.queued).catch(() => { entry.queued = ''; return send(entry); });
    }
    // The queue's news about this session's waiting photos.
    const queueEntry = (detail) => entries.find((entry) => entry.queued && entry.queued === detail?.id);
    const stopQueueEvents = [
      root.PlatformOffline?.on?.('synced', (detail) => { const entry = queueEntry(detail); if (!entry) return; entry.status = 'done'; entry.queued = ''; renderTile(entry); void afterUpload(entry); }),
      root.PlatformOffline?.on?.('failed', (detail) => {
        const entry = queueEntry(detail);
        if (!entry) return;
        entry.status = 'failed'; entry.error = detail?.error?.message || T('upload_failed', 'Upload failed'); renderTile(entry);
        say(T('upload_failed_retry', 'A photo did not upload. Tap it to retry.'), true);
      }),
      root.PlatformOffline?.on?.('discarded', (detail) => {
        const entry = queueEntry(detail);
        if (!entry) return;
        entries = entries.filter((item) => item !== entry); sessionEntries = sessionEntries.filter((item) => item !== entry);
        strip.querySelector(`[data-fmc-entry="${entry.id}"]`)?.remove(); syncControls();
      })
    ];
    // What was added to a photo before it reached the server (its tags, its markup) is saved once it has.
    async function afterUpload(entry){
      const id = recordId(entry.result);
      if (entry.status !== 'done' || !id) return;
      if (entry.tags?.length && !entry.tagsSaved) {
        entry.tagsSaved = true;
        try {
          if (typeof options.saveTags === 'function') await options.saveTags(entry, entry.tags.slice(), id);
          else if (options.orgId && root.PlatformAPI?.media?.updateTags) await root.PlatformAPI.media.updateTags(options.orgId, id, entry.tags.slice());
        } catch (error) { entry.tagsSaved = false; console.warn('Camera tags were not saved', error); }
      }
      if (entry.markup && entry.markupSaved !== entry.markup) {
        const items = entry.markup;
        try {
          if (typeof options.saveMarkup === 'function') await options.saveMarkup(entry, items, id);
          else if (options.orgId && root.FirstMateMarkup?.saveMarkup) await root.FirstMateMarkup.saveMarkup(options.orgId, id, items);
          else return;
          entry.markupSaved = items;
        } catch (error) { console.warn('Camera markup was not saved', error); say(T('markup_failed', 'The markup could not be saved.')); }
      }
    }
    // With scanReview, a scan is a page of a document, not a photo: it is never uploaded, and Done reviews it.
    const scanPage = (entry) => entry.kind === 'scan' && typeof options.scanReview === 'function';
    const uploaderFor = (entry) => (scanPage(entry) ? null : entry.walkthrough && typeof options.uploadWalkthroughPhoto === 'function' ? options.uploadWalkthroughPhoto : upload);
    function send(entry){
      const uploader = uploaderFor(entry);
      if (!uploader) { entry.status = 'done'; renderTile(entry); entry.settled = Promise.resolve(entry); return entry.settled; }
      entry.status = 'pending'; entry.error = ''; renderTile(entry);
      running++;
      queue = queue.then(async () => {
        // A photo just taken may still be encoding; the queue keeps the order they were taken in.
        if (!(await entry.ready)) return;
        entry.status = 'uploading'; renderTile(entry);
        try {
          entry.result = await uploader(entry.file, entry);
          const waiting = await waitingUpload(entry.result);
          entry.queued = waiting ? waiting.id : '';
          entry.status = waiting ? 'waiting' : 'done';
        }
        catch (error) { entry.status = 'failed'; entry.error = error?.message || T('upload_failed', 'Upload failed'); say(error?.code === 'offline_storage_full' ? entry.error : T('upload_failed_retry', 'A photo did not upload. Tap it to retry.'), true); }
        renderTile(entry);
        if (entry.status === 'waiting') say(T('waiting_upload', 'Saved on this device. Uploads when you are back online.'));
        else if (!entries.some((item) => item.status === 'failed')) say('');
        void afterUpload(entry);
      }).finally(() => { running--; });
      entry.settled = queue.then(() => entry, () => entry);
      return entry.settled;
    }
    // file is a File, or a promise of one for a photo still encoding (capture): the entry shows at once and its file
    // is filled in when ready (entry.ready resolves to it, or to null when encoding failed and the entry was dropped).
    function add(file, thumbnail, extra = {}){
      const kind = extra.kind || 'photo';
      const entryTags = [...tags, ...(kind === 'scan' && !tags.includes('Document') ? ['Document'] : []), ...(extra.walkthrough && !tags.includes('Walkthrough') ? ['Walkthrough'] : [])];
      const entry = { id: 'fmc' + (++sequence), session: sessionId, kind, tags: entryTags, markup: null, duration: extra.duration || 0, file: null, thumbnail, status: 'pending', error: '', result: null };
      if (extra.walkthrough) { entry.walkthrough = extra.walkthrough; entry.at = extra.at || 0; }
      entry.ready = Promise.resolve(file).then((ready) => {
        entry.file = ready;
        try { options.onCapture?.(entry); } catch (error) { console.warn('Camera onCapture failed', error); }
        return ready;
      }, () => {
        entry.status = 'dropped';
        entries = entries.filter((item) => item !== entry); sessionEntries = sessionEntries.filter((item) => item !== entry);
        strip.querySelector(`[data-fmc-entry="${entry.id}"]`)?.remove(); syncControls();
        say(T('capture_failed', 'That photo could not be taken. Try again.'));
        return null;
      });
      entries.push(entry); sessionEntries.push(entry);
      renderTile(entry); syncControls();
      void send(entry);
      return entry;
    }
    // The part of the camera's frame the preview shows at the current digital zoom.
    function frameCrop(){
      const w = video.videoWidth, h = video.videoHeight, z = zoom?.digital ? zoom.value : 1;
      const cw = Math.round(w / z), ch = Math.round(h / z);
      return { sx: Math.round((w - cw) / 2), sy: Math.round((h - ch) / 2), sw: cw, sh: ch };
    }
    function stampPhoto(context, width, height){
      const when = new Date();
      let text = '';
      try { text = when.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (_) { text = when.toISOString().slice(0, 16).replace('T', ' '); }
      const lines = [text, String(options.title || '').trim()].filter(Boolean);
      const size = Math.max(14, Math.round(width * 0.026));
      context.font = `700 ${size}px Inter, system-ui, sans-serif`;
      context.textAlign = 'right'; context.textBaseline = 'bottom';
      context.shadowColor = 'rgba(0,0,0,.75)'; context.shadowBlur = size * 0.35;
      context.fillStyle = '#fff';
      lines.reverse().forEach((line, i) => context.fillText(line, width - size, height - size - i * size * 1.3));
      context.shadowBlur = 0;
    }
    // The shutter never waits (FM-374, GP-259): the flash and the photo's place in the strip show on the tap itself.
    // The frame is grabbed off the main thread (createImageBitmap), drawn and encoded behind the next shot, and
    // uploads run one at a time in the background, so photos can be taken as fast as the person taps.
    function grabFrame(){
      if (typeof root.createImageBitmap === 'function') return root.createImageBitmap(video).catch(() => copyFrame());
      return Promise.resolve().then(copyFrame);
    }
    function copyFrame(){
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      return canvas;
    }
    function capture(kind = 'photo', extra = {}){
      if (!stream || !video.videoWidth) return null;
      const flash = $('.fmc-flash'); flash.classList.remove('fire'); void flash.offsetWidth; flash.classList.add('fire');
      if (settings.haptics) navigator.vibrate?.(10);
      const crop = frameCrop(), mirror = facing === 'user', stampIt = !!settings.stamp;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-'), takenAt = Date.now();
      let entry = null;
      const frame = grabFrame();
      const file = frame.then((source) => new Promise((resolve, reject) => {
        const canvas = document.createElement('canvas');
        canvas.width = crop.sw; canvas.height = crop.sh;
        const context = canvas.getContext('2d');
        if (mirror) { context.translate(canvas.width, 0); context.scale(-1, 1); }
        context.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height);
        context.setTransform(1, 0, 0, 1, 0, 0);
        source.close?.();
        if (stampIt) stampPhoto(context, canvas.width, canvas.height);
        const thumb = document.createElement('canvas');
        thumb.width = 192; thumb.height = Math.max(1, Math.round(192 * canvas.height / canvas.width));
        thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
        if (entry) { entry.thumbnail = thumb.toDataURL('image/jpeg', 0.8); renderTile(entry); syncControls(); }
        canvas.toBlob((blob) => blob
          ? resolve(new File([blob], `${kind === 'scan' ? 'scan' : 'photo'}-${stamp}.jpg`, { type: 'image/jpeg', lastModified: takenAt }))
          : reject(new Error('capture')), 'image/jpeg', 0.92);
      }));
      entry = add(file, '', { ...extra, kind });
      return entry;
    }
    // Video: the shutter starts and stops a recording of the live camera, with the microphone when it may be used.
    async function startRecording(){
      if (!stream || recording) return;
      const startedAt = Date.now();
      recording = { recorder: null, chunks: [], startedAt, timer: 0, audio: null, thumb: '', done: null };
      if (settings.haptics) navigator.vibrate?.(15);
      syncControls();
      const crop = frameCrop();
      try {
        const thumb = document.createElement('canvas');
        thumb.width = 192; thumb.height = Math.max(1, Math.round(192 * crop.sh / crop.sw));
        thumb.getContext('2d').drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, thumb.width, thumb.height);
        recording.thumb = thumb.toDataURL('image/jpeg', 0.8);
      } catch (_) {}
      const current = recording;
      const timerEl = $('.fmc-rec');
      timerEl.textContent = '0:00';
      current.timer = setInterval(() => { timerEl.textContent = clock(Date.now() - startedAt); }, 250);
      current.audio = await ensureMic();
      if (recording !== current) { current.audio?.getTracks().forEach((track) => track.stop()); return; }
      if (!current.audio) micFailed('video');
      try {
        const tracks = [...stream.getVideoTracks(), ...(current.audio?.getAudioTracks() || [])];
        const recorder = new root.MediaRecorder(new MediaStream(tracks), { mimeType: recordType, videoBitsPerSecond: 4000000 });
        current.recorder = recorder;
        current.done = new Promise((resolve) => {
          recorder.ondataavailable = (event) => { if (event.data?.size) current.chunks.push(event.data); };
          recorder.onstop = () => resolve();
        });
        recorder.start(1000);
      } catch (error) {
        console.warn('Camera recording failed', error);
        finishRecording(current, false);
        say(T('record_failed', 'This camera could not record video.'));
      }
    }
    function finishRecording(current, keep){
      clearInterval(current.timer);
      current.audio?.getTracks().forEach((track) => track.stop());
      if (recording === current) recording = null;
      syncControls();
      if (!keep) return;
      const duration = Date.now() - current.startedAt;
      const type = (current.recorder?.mimeType || recordType || 'video/webm').split(';')[0];
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const stamp = new Date(current.startedAt).toISOString().replace(/[:.]/g, '-');
      const file = (current.done || Promise.resolve()).then(() => {
        if (!current.chunks.length) throw new Error('empty');
        return new File(current.chunks, `video-${stamp}.${ext}`, { type, lastModified: current.startedAt });
      });
      add(file, current.thumb, { kind: 'video', duration });
    }
    function stopRecording(){
      const current = recording;
      if (!current) return;
      try { if (current.recorder?.state === 'recording') { current.recorder.requestData?.(); current.recorder.stop(); } } catch (_) {}
      finishRecording(current, !!current.recorder);
    }
    // Walkthrough (GP-265): the microphone records one stretch per gap between photos; each stretch is written down
    // as soon as the next photo (or End) closes it, and what came back shows as a caption while the walk goes on.
    // (Live captions from the browser's own speech recognition are left out: Android WebView has none, and on
    // Chrome for Android it takes the microphone from the recording.)
    async function startWalkthrough(){
      if (!stream || walk || markup) return;
      if (navigator.onLine === false) { say(T('walk_offline', 'A walkthrough needs a connection to write down what you say. Try again when you are back online.')); return; }
      const current = { id: 'fmcw' + (++sequence), startedAt: Date.now(), audio: null, type: audioRecorderType(), segments: [], parts: [], photos: 0, timer: 0, meter: null };
      walk = current;
      if (settings.haptics) navigator.vibrate?.(15);
      const timerEl = $('.fmc-rec');
      timerEl.textContent = '0:00';
      current.timer = setInterval(() => { timerEl.textContent = clock(Date.now() - current.startedAt); }, 250);
      caption.textContent = '';
      closeMenu(); closeTags();
      syncControls();
      current.audio = await ensureMic();
      if (walk !== current) { current.audio?.getTracks().forEach((track) => track.stop()); return; }
      if (!current.audio) {
        endWalkthrough(false);
        micFailed('walkthrough');
        return;
      }
      current.meter = levelMeter(current.audio, [...shell.querySelectorAll('.fmc-level span')]);
      if (!nextSegment(current)) { endWalkthrough(false); say(T('walk_failed', 'This phone could not record the walkthrough.'), true); }
    }
    function nextSegment(current){
      const previous = current.segments[current.segments.length - 1];
      try {
        const recorder = new root.MediaRecorder(current.audio, current.type ? { mimeType: current.type } : undefined);
        const segment = { index: current.segments.length, start: Date.now() - current.startedAt, end: 0, chunks: [], recorder, text: null, failed: false };
        segment.stopped = new Promise((resolve) => {
          recorder.ondataavailable = (event) => { if (event.data?.size) segment.chunks.push(event.data); };
          recorder.onstop = () => resolve();
          recorder.onerror = () => resolve();
        });
        // The next stretch starts before the last one stops, so no word falls between them.
        recorder.start();
        current.segments.push(segment);
        current.parts.push({ kind: 'speech', segment });
      } catch (error) {
        console.warn('Walkthrough recording failed', error);
        return false;
      }
      if (previous) closeSegment(current, previous);
      return true;
    }
    function closeSegment(current, segment){
      if (segment.text) return segment.text;
      segment.end = Date.now() - current.startedAt;
      try { if (segment.recorder.state !== 'inactive') segment.recorder.stop(); } catch (_) {}
      segment.text = segment.stopped.then(() => transcribeSegment(current, segment));
      return segment.text;
    }
    async function transcribeSegment(current, segment, attempt = 0){
      const type = String(segment.recorder.mimeType || current.type || 'audio/webm').split(';')[0];
      const blob = new Blob(segment.chunks, { type });
      if (segment.end - segment.start < 700 || blob.size < 1200) return '';
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      try {
        const text = String(await options.transcribe(new File([blob], `walkthrough-${segment.index + 1}.${ext}`, { type }), segment) || '').trim();
        if (text && walk === current) { caption.textContent = text.length > 180 ? '…' + text.slice(-180) : text; caption.classList.remove('fresh'); void caption.offsetWidth; caption.classList.add('fresh'); }
        return text;
      } catch (error) {
        if (attempt < 2) { await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1))); return transcribeSegment(current, segment, attempt + 1); }
        console.warn('Walkthrough transcription failed', error);
        segment.failed = true;
        return '';
      }
    }
    function walkPhoto(){
      const current = walk;
      const at = Date.now() - current.startedAt;
      const entry = capture('photo', { walkthrough: current.id, at });
      if (!entry) return;
      current.photos++;
      current.parts.push({ kind: 'photo', entry, at });
      if (current.audio && current.segments.length) nextSegment(current);
    }
    // End answers at once: the last stretch is closed and the walkthrough is written down and saved behind it.
    function endWalkthrough(keep = true){
      const current = walk;
      if (!current) return;
      walk = null;
      clearInterval(current.timer);
      current.meter?.stop();
      const last = current.segments[current.segments.length - 1];
      if (last) closeSegment(current, last);
      void Promise.all(current.segments.map((segment) => segment.stopped)).finally(() => current.audio?.getTracks().forEach((track) => track.stop()));
      if (settings.haptics) navigator.vibrate?.(15);
      syncControls();
      const duration = Date.now() - current.startedAt;
      if (!keep || (!current.photos && duration < 1500)) return;
      sessionWalks += 1;
      const record = {
        id: current.id, session: sessionId, startedAt: current.startedAt, duration, tags: tags.slice(), status: 'saving', error: '', tile: null,
        ready: Promise.all(current.parts.map(async (part) => part.kind === 'speech'
          ? { kind: 'speech', start: part.segment.start, end: part.segment.end, text: await part.segment.text, failed: part.segment.failed }
          : (await part.entry.settled, { kind: 'photo', at: part.at, entry: part.entry })))
      };
      void saveWalk(record);
    }
    function saveWalk(record){
      record.status = 'saving'; record.error = '';
      renderWalkTile(record);
      running++;
      return Promise.resolve().then(() => options.saveWalkthrough(record)).then(() => { record.status = 'done'; }, (error) => {
        record.status = 'failed'; record.error = error?.message || '';
        console.warn('Walkthrough was not saved', error);
        if (active) say(T('walk_save_failed', 'The walkthrough was not saved. Tap it to try again.'), true);
        else toast(T('walk_save_failed_title', 'Walkthrough not saved'), T('walk_save_failed_closed', 'Open the camera and tap the walkthrough to try again.'));
      }).finally(() => { running--; renderWalkTile(record); });
    }
    function renderWalkTile(record){
      let tile = record.tile;
      if (!tile) {
        tile = document.createElement('div');
        tile.className = 'fmc-tile walk';
        tile.dataset.fmcWalk = record.id;
        strip.append(tile);
        record.tile = tile;
        strip.scrollTo?.({ left: strip.scrollWidth, behavior: 'smooth' });
        syncControls();
      }
      const time = clock(record.duration);
      const label = record.status === 'failed' ? T('walk_tile_failed', 'Walkthrough {time}, not saved', { time })
        : record.status === 'done' ? T('walk_tile_done', 'Walkthrough {time}, saved to notes', { time })
        : T('walk_tile_saving', 'Walkthrough {time}, saving', { time });
      tile.setAttribute('role', 'img');
      tile.setAttribute('aria-label', label);
      tile.title = label;
      tile.dataset.status = record.status;
      tile.classList.toggle('failed', record.status === 'failed');
      tile.innerHTML = `<i class="fas fa-person-walking fmc-walk-icon" aria-hidden="true"></i><span class="fmc-tile-kind"><i class="fas fa-microphone" aria-hidden="true"></i>${esc(time)}</span>`
        + (record.status === 'saving' ? '<span class="fmc-busy" aria-hidden="true"><i></i></span>' : '')
        + (record.status === 'done' ? '<span class="fmc-ok" aria-hidden="true"><i class="fas fa-check"></i></span>' : '')
        + (record.status === 'failed' ? `<button type="button" class="fmc-retry" aria-label="${esc(T('walk_retry', 'Walkthrough not saved. Retry'))}"><i class="fas fa-rotate-right" aria-hidden="true"></i>${esc(T('retry', 'Retry'))}</button>` : '');
      const again = tile.querySelector('.fmc-retry');
      if (again) again.onclick = () => { say(''); void saveWalk(record); };
    }
    function shoot(){
      if (markup) return;
      if (mode === 'walkthrough') { if (walk) walkPhoto(); else void startWalkthrough(); return; }
      if (mode === 'video') { if (recording) stopRecording(); else void startRecording(); return; }
      capture(mode === 'scan' ? 'scan' : 'photo');
    }
    function choose(){ input.value = ''; input.click(); }
    input.addEventListener('change', () => {
      let handed = false;
      for (const file of input.files || []) {
        const type = String(file.type || '');
        if (type === 'application/pdf' && typeof options.onFile === 'function') { options.onFile(file); handed = true; continue; }
        // In Scan, a picture chosen from the device is a page like one taken with the shutter.
        if (type.startsWith('image/')) add(file, URL.createObjectURL(file), mode === 'scan' ? { kind: 'scan' } : {});
        else if (type.startsWith('video/') && modes.includes('video')) {
          const entry = add(file, '', { kind: 'video' });
          void videoThumbnail(file).then((thumb) => { if (thumb) { entry.thumbnail = thumb; renderTile(entry); syncControls(); } });
        }
      }
      if (handed) void finish();
    });

    // Modes: tap one, or swipe the row (or the preview) sideways.
    function centerMode(animate = true){
      const button = track.querySelector(`[data-fmc-mode="${mode}"]`);
      if (!button) return;
      track.classList.toggle('dragging', !animate);
      const offset = modesBox.clientWidth / 2 - (button.offsetLeft + button.offsetWidth / 2);
      track.style.transform = `translateX(${offset}px)`;
    }
    function setMode(next){
      if (!modes.includes(next) || next === mode || recording || walk || markup) return;
      mode = next;
      shell.dataset.mode = mode;
      micForMode(mode);
      track.querySelectorAll('[data-fmc-mode]').forEach((button) => button.setAttribute('aria-checked', String(button.dataset.fmcMode === mode)));
      if (settings.haptics) navigator.vibrate?.(5);
      centerMode();
      syncControls();
    }
    const stepMode = (direction) => setMode(modes[Math.max(0, Math.min(modes.length - 1, modes.indexOf(mode) + direction))]);
    track.addEventListener('click', (event) => { const button = event.target.closest('[data-fmc-mode]'); if (button) setMode(button.dataset.fmcMode); });
    let swipe = null;
    const swipeStart = (event) => { if (event.touches.length === 1 && modes.length > 1) swipe = { x: event.touches[0].clientX, y: event.touches[0].clientY }; };
    const swipeEnd = (event) => {
      if (!swipe) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - swipe.x, dy = touch.clientY - swipe.y;
      swipe = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) stepMode(dx < 0 ? 1 : -1);
    };
    modesBox.addEventListener('touchstart', swipeStart, { passive: true });
    modesBox.addEventListener('touchend', swipeEnd);

    // Pinch on the viewport zooms; a sideways swipe changes the mode.
    let pinch = null;
    const distance = (event) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY);
    stage.addEventListener('touchstart', (event) => {
      if (markup || event.target.closest('.fmc-ctrls,.fmc-zoom,.fmc-menu')) return;
      if (zoom && event.touches.length === 2) { swipe = null; pinch = { d: distance(event), z: zoom.value }; event.preventDefault(); }
      else swipeStart(event);
    }, { passive: false });
    stage.addEventListener('touchmove', (event) => { if (pinch && event.touches.length === 2) { event.preventDefault(); setZoom(pinch.z * distance(event) / Math.max(1, pinch.d)); } }, { passive: false });
    stage.addEventListener('touchend', (event) => { if (event.touches.length < 2) pinch = null; if (!markup) swipeEnd(event); });

    // Settings: a small card beside the controls; it closes on any tap outside it.
    function closeMenu(){ menu?.remove(); menu = null; settingsBtn.setAttribute('aria-expanded', 'false'); }
    function openMenu(){
      if (menu) { closeMenu(); return; }
      closeTags();
      menu = document.createElement('div');
      menu.className = 'fmc-menu';
      menu.setAttribute('role', 'group');
      menu.setAttribute('aria-label', T('settings', 'Camera settings'));
      const row = (key, icon, text) => `<label><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(text)}</span><input type="checkbox" data-fmc-setting="${key}" ${settings[key] ? 'checked' : ''}><span class="fmc-switch" aria-hidden="true"></span></label>`;
      menu.innerHTML = `<strong>${esc(T('settings', 'Camera settings'))}</strong>
        ${row('grid', 'fa-border-all', T('setting_grid', 'Grid lines'))}
        ${row('stamp', 'fa-calendar-day', T('setting_stamp', 'Date stamp on photos'))}
        ${row('hd', 'fa-expand', T('setting_hd', 'Highest resolution'))}
        ${row('haptics', 'fa-mobile-screen', T('setting_haptics', 'Vibrate on capture'))}`;
      menu.addEventListener('change', (event) => {
        const key = event.target?.dataset?.fmcSetting;
        if (!key) return;
        settings = { ...settings, [key]: !!event.target.checked };
        writeSettings(settings);
        syncControls();
        if (key === 'hd' && stream && !recording && !walk) { stop(); void start(); }
      });
      stage.append(menu);
      settingsBtn.setAttribute('aria-expanded', 'true');
    }
    shell.addEventListener('pointerdown', (event) => { if (menu && !menu.contains(event.target) && !settingsBtn.contains(event.target)) closeMenu(); }, true);

    // Tags: a sheet with the common tags, the ones used before and a box to type new ones.
    function closeTags(){
      if (!tagSheet) return;
      const sheet = tagSheet; tagSheet = null;
      tagsBtn.setAttribute('aria-expanded', 'false');
      sheet.classList.add('leaving');
      setTimeout(() => sheet.remove(), 220);
    }
    function openTags(){
      if (tagSheet) { closeTags(); return; }
      closeMenu();
      let known = [];
      try { known = (typeof options.knownTags === 'function' ? options.knownTags() : options.knownTags) || []; } catch (_) {}
      known = [...new Set((Array.isArray(known) ? known : []).map(cleanTag).filter(Boolean))];
      const sheet = document.createElement('div');
      sheet.className = 'fmc-tags';
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-label', T('tags', 'Tags'));
      sheet.innerHTML = `<div class="fmc-tags-grip" aria-hidden="true"></div>
        <div class="fmc-tags-head"><strong>${esc(T('tags', 'Tags'))}</strong><button type="button" data-fmc-tags-done>${esc(T('done', 'Done'))}</button></div>
        <p class="fmc-tags-note">${esc(T('tags_note', 'Added to the photos you take next.'))}</p>
        <form class="fmc-tags-add"><input type="text" enterkeyhint="done" maxlength="40" autocomplete="off" placeholder="${esc(T('tag_placeholder', 'Type a tag'))}" aria-label="${esc(T('new_tag', 'New tag'))}"><button type="submit" aria-label="${esc(T('add_tag', 'Add tag'))}" disabled><i class="fas fa-plus" aria-hidden="true"></i></button></form>
        <div class="fmc-tags-scroll"></div>`;
      const scroll = sheet.querySelector('.fmc-tags-scroll'), field = sheet.querySelector('input'), addBtn = sheet.querySelector('.fmc-tags-add button');
      const draw = () => {
        const query = cleanTag(field.value).toLowerCase();
        const match = (tag) => !query || tag.toLowerCase().includes(query);
        const lower = new Set(tags.map((tag) => tag.toLowerCase()));
        const chip = (tag) => `<button type="button" class="fmc-tag" data-fmc-tag="${esc(tag)}" aria-pressed="${lower.has(tag.toLowerCase())}">${esc(tag)}</button>`;
        const used = known.filter((tag) => match(tag));
        const common = COMMON_TAGS.filter((tag) => match(tag) && !known.some((k) => k.toLowerCase() === tag.toLowerCase()));
        const group = (label, list) => list.length ? `<div class="fmc-tags-group"><span>${esc(label)}</span><div class="fmc-tags-list">${list.map(chip).join('')}</div></div>` : '';
        scroll.innerHTML = group(T('tags_selected', 'Selected'), tags) + group(T('tags_used', 'Used before'), used.filter((tag) => !lower.has(tag.toLowerCase()))) + group(T('tags_common', 'Common'), common.filter((tag) => !lower.has(tag.toLowerCase())));
        addBtn.disabled = !query;
      };
      const toggle = (tag) => {
        const clean = cleanTag(tag);
        if (!clean) return;
        const at = tags.findIndex((item) => item.toLowerCase() === clean.toLowerCase());
        tags = at >= 0 ? tags.filter((_, i) => i !== at) : [...tags, clean];
        if (settings.haptics) navigator.vibrate?.(5);
        draw(); syncControls();
      };
      scroll.addEventListener('click', (event) => { const button = event.target.closest('[data-fmc-tag]'); if (button) toggle(button.dataset.fmcTag); });
      field.addEventListener('input', draw);
      sheet.querySelector('form').addEventListener('submit', (event) => {
        event.preventDefault();
        const clean = cleanTag(field.value);
        if (!clean) return;
        if (!tags.some((item) => item.toLowerCase() === clean.toLowerCase())) toggle(clean);
        if (!known.some((item) => item.toLowerCase() === clean.toLowerCase())) known.unshift(clean);
        field.value = ''; draw();
      });
      sheet.querySelector('[data-fmc-tags-done]').onclick = closeTags;
      sheet.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeTags(); } });
      draw();
      shell.append(sheet);
      tagSheet = sheet;
      tagsBtn.setAttribute('aria-expanded', 'true');
    }

    // Quick markup: a photo from the strip, in the preview area, with the markup tools; Done keeps it on the photo.
    const canMarkUp = (entry) => entry.kind !== 'video' && !!(root.FirstMateMarkup?.mountQuickMarkup || root.FirstMateMarkup?.PhotoMarkup)
      && (typeof options.saveMarkup === 'function' || !!options.orgId);
    // The markup takes the whole camera (no shutter, no strip) until Done or Cancel, and opens on the tap: the photo's
    // thumbnail shows at once and the full photo replaces it as soon as it is encoded.
    function openMarkup(entry){
      if (markup || !canMarkUp(entry)) return;
      closeMenu(); closeTags();
      if (recording) stopRecording();
      const panel = document.createElement('div');
      panel.className = 'fmc-markup';
      panel.innerHTML = `<div class="fmc-markup-bar"><button type="button" data-fmc-markup-cancel>${esc(T('cancel', 'Cancel'))}</button><strong>${esc(T('markup_title', 'Mark up'))}</strong><button type="button" data-fmc-markup-done>${esc(T('done', 'Done'))}</button></div><div class="fmc-markup-area"><div class="fmc-markup-frame"><img alt="" class="blur"></div></div>`;
      const state = { entry, panel, editor: null, url: '', resize: null };
      markup = state;
      shell.append(panel);
      shell.classList.add('marking');
      video.pause?.();
      syncControls();
      if (entry.file) state.url = URL.createObjectURL(entry.file);
      const Markup = root.FirstMateMarkup;
      const finish = (items) => closeMarkup(state, items);
      panel.querySelector('[data-fmc-markup-cancel]').onclick = () => finish(keptItems(state));
      if (typeof Markup.mountQuickMarkup === 'function') {
        const host = document.createElement('div');
        host.className = 'fmc-markup-quick';
        panel.append(host);
        panel.querySelector('.fmc-markup-bar').hidden = true;
        panel.querySelector('.fmc-markup-area').hidden = true;
        // × keeps what was drawn (GP-259: no OK needed); nothing drawn leaves the photo as it was.
        state.editor = Markup.mountQuickMarkup(host, { src: state.url || entry.thumbnail, placeholder: entry.thumbnail, items: entry.markup || [], onDone: (items) => finish(items), onCancel: () => finish(keptItems(state)) });
        if (!state.url) void entry.ready.then((file) => {
          if (!file || markup !== state) return;
          state.url = URL.createObjectURL(file);
          const img = host.querySelector('[data-photo-img]');
          if (img) img.src = state.url;
        });
        return;
      }
      const area = panel.querySelector('.fmc-markup-area'), frame = panel.querySelector('.fmc-markup-frame'), img = frame.querySelector('img');
      img.src = state.url || entry.thumbnail;
      if (state.url) img.classList.remove('blur');
      const fit = () => {
        const w = img.naturalWidth || 4, h = img.naturalHeight || 3;
        const box = area.getBoundingClientRect();
        const maxW = Math.max(1, box.width - 12), maxH = Math.max(1, box.height - 70);
        const scale = Math.min(maxW / w, maxH / h);
        frame.style.width = `${Math.round(w * scale)}px`; frame.style.height = `${Math.round(h * scale)}px`;
      };
      state.resize = fit;
      root.addEventListener('resize', fit);
      img.onload = fit;
      if (img.complete) fit();
      const editor = new Markup.PhotoMarkup(frame, { items: entry.markup || [], size: 1.5, dock: { position: 'dock-bottom-right', expand: 'expand-left' } });
      editor.setActive(true);
      state.editor = editor;
      panel.querySelector('[data-fmc-markup-done]').onclick = () => finish(editor.cloneItems ? editor.cloneItems() : editor.items);
      if (!state.url) void entry.ready.then((file) => {
        if (!file || markup !== state) return;
        state.url = URL.createObjectURL(file);
        img.src = state.url; img.classList.remove('blur');
      });
    }
    function keptItems(state){
      try {
        const items = typeof state.editor?.items === 'function' ? state.editor.items() : (state.editor?.cloneItems ? state.editor.cloneItems() : null);
        if (!Array.isArray(items)) return null;
        return items.length || state.entry.markup?.length ? items : null;
      } catch (_) { return null; }
    }
    function closeMarkup(state, items){
      if (!state || markup !== state) return;
      markup = null;
      shell.classList.remove('marking');
      if (stream) video.play?.().catch(() => null);
      try { state.editor?.destroy?.(); } catch (_) {}
      root.removeEventListener('resize', state.resize);
      state.panel.classList.add('leaving');
      setTimeout(() => { state.panel.remove(); if (state.url) URL.revokeObjectURL(state.url); }, 180);
      if (Array.isArray(items)) {
        const entry = state.entry;
        entry.markup = items.length ? items : (entry.markup ? [] : null);
        renderTile(entry);
        if (entry.markup && items.length) say(T('markup_kept', 'Markup added. It is saved with the photo.'));
        void afterUpload(entry);
      }
      syncControls();
      if (active && !stream && !document.hidden) void start();
    }

    shutter.onclick = shoot;
    roll.onclick = choose;
    endBtn.onclick = () => endWalkthrough();
    $('[data-fmc-pick]').onclick = choose;
    torchBtn.onclick = () => setTorch(!torchOn);
    settingsBtn.onclick = openMenu;
    tagsBtn.onclick = openTags;
    flip.onclick = async () => {
      if (recording) return;
      flip.classList.remove('turn'); void flip.offsetWidth; flip.classList.add('turn');
      facing = facing === 'environment' ? 'user' : 'environment'; stop(); await start();
    };
    zoomGroup.onclick = (event) => { const button = event.target.closest('[data-zoom]'); if (button) setZoom(Number(button.dataset.zoom)); };

    // Done closes at once (FM-473): photos still encoding or uploading are handed on as they are and finish behind it.
    async function finish(){
      if (!active || step) return;
      if (markup) { closeMarkup(markup, null); }
      if (tagSheet) closeTags();
      closeMenu();
      if (recording) stopRecording();
      if (walk) endWalkthrough();
      const remove = (entry) => {
        entries = entries.filter((item) => item !== entry); sessionEntries = sessionEntries.filter((item) => item !== entry);
        strip.querySelector(`[data-fmc-entry="${entry?.id}"]`)?.remove(); syncControls();
      };
      // A step over the stopped camera (a scan's review, "what next"): resolves with its value, false for Back.
      const runStep = async (run, list) => {
        stop();
        step?.remove();
        step = document.createElement('div');
        step.className = 'fmc-step';
        step.innerHTML = `<div class="fmc-step-head"><button type="button" class="fmc-round" data-fmc-step-back aria-label="${esc(T('back_to_camera', 'Back to the camera'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button><strong></strong></div><div class="fmc-step-body"></div>`;
        shell.append(step);
        const back = new Promise((resolve) => { step.querySelector('[data-fmc-step-back]').onclick = () => resolve(false); });
        const api = { element: step, body: step.querySelector('.fmc-step-body'), setTitle: (text) => { step.querySelector('strong').textContent = String(text || ''); }, close: () => {}, remove, session: sessionId, walkthroughs: sessionWalks };
        const result = await Promise.race([Promise.resolve().then(() => run(list, api)), back]);
        step?.remove(); step = null;
        return result;
      };
      // Scans first (GP-273): the pages become one document, then leave the session whether it was saved or discarded.
      const scans = sessionEntries.filter(scanPage);
      if (scans.length) {
        const scanned = await runStep(options.scanReview, scans);
        if (scanned === false) { void start(); return; }
        scans.forEach(remove);
      }
      const taken = sessionEntries.slice();
      let nextResult;
      if (typeof options.next === 'function' && (taken.length || sessionWalks)) {
        nextResult = await runStep(options.next, taken);
        if (nextResult === false) { void start(); return; }
      }
      hide();
      sessionEntries = []; sessionWalks = 0;
      syncControls();
      reportLate(taken);
      try { options.onDone?.(taken, nextResult); } catch (error) { console.warn('Camera onDone failed', error); }
      options.onFinished?.(taken, nextResult);
    }
    // A photo still uploading when the camera closed that then fails is told in a toast, since its Retry tile is
    // out of sight (and, full screen, gone with the camera). Reopened by then, the strip shows it instead.
    function reportLate(taken){
      const late = taken.filter((entry) => entry.status === 'pending' || entry.status === 'uploading');
      if (!late.length) return;
      void Promise.all(late.map((entry) => entry.settled)).then(() => {
        const failed = late.filter((entry) => entry.status === 'failed').length;
        if (!failed || active) return;
        toast(T('upload_failed', 'Upload failed'), fullscreen
          ? (failed === 1 ? T('late_failed_one', 'A photo did not upload. Take it again.') : T('late_failed', '{count} photos did not upload. Take them again.', { count: failed }))
          : (failed === 1 ? T('late_failed_retry_one', 'A photo did not upload. Open the camera and tap it to retry.') : T('late_failed_retry', '{count} photos did not upload. Open the camera and tap them to retry.', { count: failed })));
      });
    }
    if (!headless) $('[data-fmc-back]').onclick = finish;
    doneBtn.onclick = finish;
    const onKey = (event) => {
      if (event.key !== 'Escape' || !active) return;
      event.preventDefault(); event.stopPropagation();
      if (markup) closeMarkup(markup, null);
      else if (tagSheet) closeTags();
      else if (menu) closeMenu();
      else void finish();
    };
    const onVisibility = () => { if (!active) return; if (document.hidden) { if (markup) closeMarkup(markup, keptItems(markup)); stop(); } else void start(); };
    const onResize = () => { if (active) centerMode(false); };

    // GP-270: the app's status and navigation bars go black at the edges the black camera reaches: both full screen,
    // only the bottom when mounted under a host's own header (the project window).
    let releaseBars = null;
    function reachedEdges(){
      if (fullscreen) return { top: true, bottom: true };
      const rect = shell.getBoundingClientRect();
      if (!rect.width || !rect.height) return { top: false, bottom: false };
      let top = rect.top, bottom = rect.bottom, win = root;
      try { while (win !== win.top && win.frameElement) { const frame = win.frameElement.getBoundingClientRect(); top += frame.top; bottom += frame.top; win = win.parent; } } catch (_) {}
      return { top: top <= 2, bottom: bottom >= win.innerHeight - 2 };
    }
    function holdBars(){
      const edges = reachedEdges();
      if (!edges.top && !edges.bottom) return;
      try { releaseBars = phoneFeatures()?.darkSystemBars?.({ owner: root, ...edges }) || null; } catch (_) { releaseBars = null; }
    }
    function show(){
      if (active) return;
      active = true;
      sessionId = 'fmcs' + (++sequence);
      // The stream first (GP-444): the host's onOpen runs while it starts, and the shell is measured for the system
      // bars in the same frame the modes are centred in (one layout, not two).
      void start();
      shell.inert = false;
      requestAnimationFrame(() => { shell.classList.add('open'); centerMode(false); if (active && !releaseBars) holdBars(); });
      root.addEventListener('keydown', onKey, true);
      root.addEventListener('resize', onResize);
      document.addEventListener('visibilitychange', onVisibility);
      options.onOpen?.();
    }
    function hide(){
      if (!active) return;
      active = false;
      stop();
      releaseMic();
      shell.querySelector('.fmc-ask')?.remove();
      if (torchOn) torchOn = false;
      closeMenu();
      shell.classList.remove('open');
      shell.inert = true;
      releaseBars?.(); releaseBars = null;
      root.removeEventListener('keydown', onKey, true);
      root.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      options.onClose?.();
    }
    return {
      shell, show, finish,
      get active(){ return active; },
      entries: () => entries.slice(),
      setMode,
      destroy(){ hide(); step?.remove(); shell.remove(); stopQueueEvents.forEach((stop) => stop?.()); if (typeof removeOverlay === 'function') removeOverlay(); }
    };
  }

  // Keep the camera action's brand treatment stable across organization themes.
  function paintBar(bar){
    bar.style.setProperty('--fmc-bar-bg', 'var(--primary,#d93025)');
    bar.style.setProperty('--fmc-bar-fg', '#fff');
    bar.style.setProperty('--fmc-accent-bg', '#fff');
    bar.style.setProperty('--fmc-accent-fg', 'var(--primary,#d93025)');
    bar.style.setProperty('--fmc-accent-ring', 'transparent');
  }

  // The bar is for taking photos on a phone. A narrow frame on a computer (a docked project pane, GP-501) is not
  // one: the device has a touch screen, or the whole browser window is phone-width.
  function phoneDevice(){
    const touch = root.matchMedia?.('(pointer: coarse)'), top = (() => { try { return root.top.matchMedia?.(MOBILE); } catch (_) { return null; } })() || root.matchMedia?.(MOBILE);
    const queries = [touch, top].filter(Boolean);
    return { matches: () => queries.some((query) => query.matches), watch(fn){ queries.forEach((query) => query.addEventListener?.('change', fn)); return () => queries.forEach((query) => query.removeEventListener?.('change', fn)); } };
  }

  function mount(host, options = {}){
    if (!host) throw new Error('FirstMateCamera.mount needs a host element.');
    styles();
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.classList.add('fmc-host');
    const bar = document.createElement('button');
    bar.type = 'button';
    bar.className = 'fmc-bar';
    bar.setAttribute('aria-label', T('open_camera', 'Open camera'));
    bar.innerHTML = `<i class="fas fa-camera" aria-hidden="true"></i><span>${esc(options.label || T('take_photos', 'Take photos'))}</span>`;
    const session = createSession({ ...options, onOpen: () => { host.classList.add('fmc-open'); options.onOpen?.(); }, onClose: () => { host.classList.remove('fmc-open'); bar.focus({ preventScroll: true }); options.onClose?.(); } });
    // Covering the screen, the camera is not inside the host: no header, transform or stacking order around the host
    // can keep it under the page's own header.
    host.append(bar);
    (options.cover === true ? document.body : host).append(session.shell);
    bar.onclick = () => session.show();
    const repaint = () => paintBar(bar);
    repaint();
    root.addEventListener('fm:theme:updated', repaint);
    const device = phoneDevice(), placeBar = () => host.classList.toggle('fmc-host-desktop', !device.matches());
    placeBar();
    const unwatch = device.watch(placeBar);
    return {
      element: session.shell, bar,
      open: () => session.show(),
      close: () => session.finish(),
      isOpen: () => session.active,
      entries: () => session.entries(),
      setMode: (mode) => session.setMode(mode),
      repaint,
      destroy(){ root.removeEventListener('fm:theme:updated', repaint); unwatch(); session.destroy(); bar.remove(); host.classList.remove('fmc-host', 'fmc-open', 'fmc-host-desktop'); }
    };
  }

  function open(options = {}){
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });
    const session = createSession({
      ...options,
      fullscreen: true,
      title: options.projectTitle || options.title || T('camera', 'Camera'),
      onFinished: (entries, nextResult) => { session.destroy(); settle(entries); }
    });
    document.body.append(session.shell);
    session.show();
    return {
      close: () => session.finish(),
      entries: () => session.entries(),
      done,
      then: (resolve, reject) => done.then(resolve, reject)
    };
  }

  // The camera's styles are added once the page is idle (GP-444), so the tap that opens it does not parse them.
  if (typeof root.requestIdleCallback === 'function') root.requestIdleCallback(() => styles());
  else root.setTimeout(() => styles(), 2000);

  root.FirstMateCamera = { mount, open, prestart, cancelPrestart, saveWalkthroughNote, transcribeWalkthrough, commonTags: COMMON_TAGS.slice(), version: '20261201-gp444-fast-open' };
})(window);

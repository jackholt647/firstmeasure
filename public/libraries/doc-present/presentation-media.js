/**
 * FMPresentationMedia: photos, videos, sound and files for a presentation being made (docs/architecture/
 * presentation-visuals.md, "Media"). One picker over what the company has, and uploads that do not keep anyone waiting:
 * a chosen file is on the slide at once and plays from this device while it is sent, with one quiet line saying how far
 * it is. A video too large to send is made smaller here first.
 *
 *   const media = FMPresentationMedia.create({ orgId, owner: { type, id }, dropped(id) {} });
 *   FMPresentationEditor.mount(el, { media, … });     // media.url(ref, variant), media.pick({ accept, multiple })
 *   media.busy()                                      // something is still being sent
 */
(function (global) {
  'use strict';
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) => (Array.isArray(value) ? value : []);
  const text = (value) => String(value ?? '').trim();
  const lt = (key, words, values) => global.PlatformLanguage?.text?.('documents', key, words, values) ?? words.replace(/\{(\w+)\}/g, (all, name) => (values && name in values ? values[name] : all));
  /** What one upload may weigh (the server takes 128 MB, headers and all). */
  const MOST = 120 * 1024 * 1024;
  const CSS = `
.fmpm{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:2147483400;display:flex;flex-direction:column;gap:8px;width:min(340px,calc(100vw - 24px));transform:translateX(-50%);font:600 12.5px/1.3 Inter,ui-sans-serif,system-ui,sans-serif;pointer-events:none}
.fmpm>div{position:relative;display:flex;align-items:center;gap:10px;min-height:40px;padding:4px 6px 4px 14px;border-radius:12px;overflow:hidden;background:var(--fm-surface-raised,var(--fm-surface,#fff));color:var(--fm-text,#101828);box-shadow:0 1px 2px rgba(16,24,40,.12),0 12px 32px rgba(16,24,40,.2);pointer-events:auto;animation:fmpm-in .22s cubic-bezier(.2,.8,.2,1)}
.fmpm>div.out{animation:fmpm-out .18s ease both}
.fmpm b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.fmpm span{color:var(--fm-text-2,#475467);font-variant-numeric:tabular-nums;white-space:nowrap}
.fmpm i.bar{position:absolute;left:0;bottom:0;height:3px;width:0;background:var(--primary,#d93025);transition:width .25s linear}
.fmpm button{flex:none;min-width:32px;height:32px;padding:0 10px;border:0;border-radius:8px;background:none;color:var(--fm-text-2,#475467);font:inherit;cursor:pointer}.fmpm button:hover{background:var(--fm-hover,#f2f4f7)}.fmpm button.again{color:var(--primary-readable,var(--primary,#d93025))}
.fmpm .bad b{color:var(--fm-danger-text,#b42318);white-space:normal;padding:6px 0}
@keyframes fmpm-in{from{opacity:0;transform:translateY(10px)}}@keyframes fmpm-out{to{opacity:0;transform:translateY(10px)}}
@media(pointer:coarse){.fmpm button{min-width:44px;height:44px}}@media(prefers-reduced-motion:reduce){.fmpm>div,.fmpm>div.out{animation:none}}`;
  const el = (tag, cls, words) => { const node = document.createElement(tag); if (cls) node.className = cls; if (words) node.textContent = words; return node; };
  function lines() {
    let box = document.querySelector('.fmpm');
    if (!box) {
      if (!document.getElementById('fmpm-styles')) { const style = el('style'); style.id = 'fmpm-styles'; style.textContent = CSS; document.head.appendChild(style); }
      box = document.body.appendChild(el('div', 'fmpm')); box.setAttribute('role', 'status');
    }
    return box;
  }
  /** One line about one file: its name, how far it is, a way to stop. */
  function line(name, stop) {
    const row = lines().appendChild(el('div')), words = el('b', '', name), far = el('span'), bar = el('i', 'bar'), x = el('button', '', '\u00d7');
    x.type = 'button'; x.setAttribute('aria-label', lt('pm_stop', 'Stop')); x.addEventListener('click', stop);
    row.append(words, far, x, bar);
    return {
      row,
      far(what, share) { row.classList.remove('bad'); words.textContent = name; far.textContent = `${what} ${Math.round(share * 100)}%`; bar.style.width = `${share * 100}%`; },
      failed(message, again) { row.classList.add('bad'); words.textContent = message; far.textContent = ''; bar.style.width = '0'; row.querySelector('.again')?.remove(); const retry = el('button', 'again', lt('pm_again', 'Try again')); retry.type = 'button'; retry.addEventListener('click', () => { retry.remove(); again(); }); row.insertBefore(retry, x); },
      done() { row.classList.add('out'); setTimeout(() => { row.remove(); const box = document.querySelector('.fmpm'); if (box && !box.childElementCount) box.remove(); }, 180); }
    };
  }

  /** A still of a video's first moments, or ''. */
  function stillOf(src) {
    return new Promise((resolve) => {
      const video = document.createElement('video'); let over = false;
      const finish = (value) => { if (over) return; over = true; clearTimeout(timer); video.removeAttribute('src'); video.load(); resolve(value); };
      const draw = () => { try { const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight)), canvas = document.createElement('canvas'); canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale); canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height); finish(canvas.toDataURL('image/jpeg', .84)); } catch (e) { finish(''); } };
      const timer = setTimeout(() => finish(''), 6000);
      video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = src;
      video.addEventListener('loadeddata', () => { if (!video.videoWidth) { finish(''); return; } video.addEventListener('seeked', draw, { once: true }); video.currentTime = Math.min(.4, (video.duration || 1) / 4); }, { once: true });
      video.addEventListener('error', () => finish(''), { once: true });
    });
  }

  const RECORDS = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F', 'video/mp4'];
  const recordsAs = () => (typeof MediaRecorder === 'function' && typeof HTMLMediaElement.prototype.captureStream === 'function' ? RECORDS.find((type) => MediaRecorder.isTypeSupported(type)) || '' : '');
  /**
   * The same video, small enough to send. It is played once and written down as it plays, so it takes as long as the
   * video; it is on the slide all the while. Null where the browser cannot, or the video is too long for its size.
   */
  function smaller(file, { most = MOST, far = () => {}, signal } = {}) {
    const type = recordsAs();
    if (!type) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const video = document.createElement('video'), src = URL.createObjectURL(file), parts = [];
      let recorder = null, over = false;
      const finish = (value, error) => { if (over) return; over = true; try { video.pause(); } catch (e) { /* gone */ } video.remove(); URL.revokeObjectURL(src); if (error) reject(error); else resolve(value); };
      signal?.addEventListener('abort', () => { try { recorder?.stop(); } catch (e) { /* not running */ } finish(null, new DOMException('Stopped', 'AbortError')); }, { once: true });
      // In the page and played with its sound turned to nothing: a page may not play sound nobody asked for.
      video.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;bottom:0'; video.playsInline = true; video.muted = true; video.src = src; document.body.appendChild(video);
      video.addEventListener('error', () => finish(null), { once: true });
      video.addEventListener('loadedmetadata', async () => {
        const rate = Number.isFinite(video.duration) && video.duration ? most * .85 * 8 / video.duration : 0;
        if (rate < 7e5) { finish(null); return; }
        try {
          await video.play();
          recorder = new MediaRecorder(video.captureStream(), { mimeType: type, videoBitsPerSecond: Math.min(4.5e6, rate - 128e3), audioBitsPerSecond: 128e3 });
          recorder.addEventListener('dataavailable', (event) => { if (event.data?.size) parts.push(event.data); });
          recorder.addEventListener('stop', () => { const blob = new Blob(parts, { type: 'video/mp4' }); finish(blob.size && blob.size <= most ? new File([blob], file.name.replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4', lastModified: file.lastModified }) : null); });
          recorder.addEventListener('error', () => finish(null));
          recorder.start(1000);
          video.addEventListener('timeupdate', () => far(Math.min(1, video.currentTime / video.duration)));
          video.addEventListener('ended', () => recorder.state !== 'inactive' && recorder.stop(), { once: true });
        } catch (e) { finish(null); }
      }, { once: true });
    });
  }

  const kindOf = (type, name) => (/^image\//i.test(type) ? 'image' : /^video\//i.test(type) || /\.(mp4|mov|m4v|webm)$/i.test(name || '') ? 'video' : /^audio\//i.test(type) ? 'audio' : 'file');
  const typeOf = (item) => text(item.content_type || item.mime_type) || ({ image: 'image/jpeg', photo: 'image/jpeg', video: 'video/mp4', audio: 'audio/mpeg' }[text(item.kind)] || '');
  /** Whether a type is one of an `accept` list. */
  const fits = (accept, type, name) => text(accept).split(',').map(text).filter(Boolean).some((want) => want === '*/*' || (want.endsWith('/*') ? type.toLowerCase().startsWith(want.slice(0, -1)) : want.startsWith('.') ? text(name).toLowerCase().endsWith(want) : type.toLowerCase() === want));

  function create(options) {
    const opts = obj(options), api = () => opts.api || global.PlatformAPI, orgId = text(opts.orgId), sending = new Map();
    const refOf = (item) => {
      const id = text(item.media_id || item.id), type = typeOf(item), video = kindOf(type, item.file_name || item.name) === 'video', stills = Object.keys(obj(item.variants)).concat(arr(item.variants));
      return { media_id: id, ...(text(item.file_name || item.name) ? { file_name: text(item.file_name || item.name) } : {}), ...(type ? { content_type: type } : {}), ...(video && (item.still || stills.includes('thumb_640')) ? { still: true } : {}) };
    };

    /** Sends one file. Answers at once with what to put on the slide. */
    async function send(file) {
      const id = api().media.newId(), src = URL.createObjectURL(file), kind = kindOf(file.type, file.name), stop = new AbortController();
      const job = { src, still: '', kind, done: false };
      sending.set(id, job);
      if (kind === 'video') job.still = await stillOf(src);
      const bar = line(file.name, () => { const failed = job.failed; stop.abort(); if (failed) gone(); });
      const gone = () => { sending.delete(id); bar.done(); opts.dropped?.(id); URL.revokeObjectURL(src); };
      let ready = file.size <= MOST ? file : null;
      const run = async () => {
        job.failed = false;
        try {
          if (!ready && kind === 'video') ready = await smaller(file, { signal: stop.signal, far: (share) => bar.far(lt('pm_smaller', 'Making it smaller'), share) });
          if (!ready) throw new Error(kind === 'video' ? lt('pm_too_big_video', '{size} MB is too large to upload. Trim it, or paste a YouTube or Vimeo link.', { size: Math.round(file.size / 1048576) }) : lt('pm_too_big', '{size} MB is too large to upload. The most is {most} MB.', { size: Math.round(file.size / 1048576), most: MOST / 1048576 }));
          bar.far(lt('pm_sending', 'Uploading'), 0);
          await api().media.upload(orgId, ready, { id, ownerType: text(obj(opts.owner).type) || 'document_template', ownerId: text(obj(opts.owner).id) || 'presentation', collection: 'documents', resize: /^image\/(jpeg|heic|heif)$/i.test(file.type) || undefined, signal: stop.signal, onProgress: (share) => bar.far(lt('pm_sending', 'Uploading'), share) });
          if (job.still) await api().request(`/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(id)}/poster`, { method: 'PUT', body: { image: job.still } }).catch(() => null);
          job.done = true; bar.done();
        } catch (error) {
          if (stop.signal.aborted) { gone(); return; }
          job.failed = true;
          bar.failed(text(error?.message) || lt('pm_failed', 'It was not uploaded.'), run);
        }
      };
      job.finished = run();
      return refOf({ id, file_name: file.name, content_type: file.type || ready?.type, still: !!job.still });
    }

    /** Asks for something of a kind: `accept` as on a file input. One reference, several with `multiple`, or null. */
    async function pick(what) {
      const ask = obj(what), accept = text(ask.accept) || 'image/*', several = ask.multiple === true, given = await api().media.list(orgId).catch(() => null), open = global.Portal?.PhotoFeed?.openProjectMediaPicker;
      const list = arr(obj(given).media || obj(given).items).filter((item) => fits(accept, typeOf(item), item.file_name)), video = /video/.test(accept), image = /image/.test(accept);
      if (typeof open !== 'function') return choose(accept, several);
      return new Promise((resolve) => {
        let over = false;
        const finish = (value) => { if (!over) { over = true; resolve(value); } };
        const handle = open({
          id: 'presentation-media-picker', title: image && video ? lt('pm_photo_video', 'Photos and videos') : image ? lt('pm_photos', 'Photos') : video ? lt('pm_videos', 'Videos') : /audio/.test(accept) ? lt('pm_sound', 'Sound') : lt('pm_files', 'Files'), subtitle: ' ',
          photos: list, getPhotos: () => list, multiple: several, imageOnly: image && !video && !/\*\/\*/.test(accept), accept,
          onConfirm(chosen) { const refs = arr(chosen).map(refOf).filter((ref) => ref.media_id); if (!refs.length) return false; finish(several ? refs : refs[0]); return true; },
          // On the slide at once; the line at the foot says how far it is.
          async onUpload(files) { const refs = await Promise.all(Array.from(files || []).map(send)); if (refs.length) { finish(several ? refs : refs[0]); handle.close(); } return { photos: [] }; },
          onClose: () => finish(null)
        });
      });
    }
    function choose(accept, several) {
      return new Promise((resolve) => {
        const input = document.createElement('input'); input.type = 'file'; input.accept = accept; input.multiple = several; input.hidden = true; document.body.appendChild(input);
        input.addEventListener('change', async () => { const refs = await Promise.all(Array.from(input.files || []).map(send)); input.remove(); resolve(refs.length ? (several ? refs : refs[0]) : null); }, { once: true });
        input.addEventListener('cancel', () => { input.remove(); resolve(null); }, { once: true });
        input.click();
      });
    }
    return {
      pick, send,
      url(value, variant) {
        const ref = typeof value === 'string' ? { media_id: value } : obj(value), id = text(ref.media_id || ref.id), job = sending.get(id);
        if (text(ref.url)) return ref.url;
        // This page goes on showing what it has: the same picture or video, and nothing blinks when it has been sent.
        if (job) return job.kind === 'video' && /^thumb_|^display$/.test(text(variant)) ? job.still : job.src;
        return id && api()?.media?.fileUrl ? api().media.fileUrl(orgId, id, variant || ref.variant || 'original') : '';
      },
      busy: () => [...sending.values()].some((job) => !job.done && !job.failed),
      settled: () => Promise.all([...sending.values()].map((job) => job.finished))
    };
  }
  global.FMPresentationMedia = { create, smaller, stillOf, fits, MOST };
})(typeof window !== 'undefined' ? window : globalThis);

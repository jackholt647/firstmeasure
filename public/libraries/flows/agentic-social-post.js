// Shared agentic Flow source. The host owns navigation and chat. Only a human gesture
// can open the OS share sheet. Network rules and permission checks live on the server.
(function (root) {
  'use strict';
  const sessions = new WeakMap();
  const icons = {
    facebook: 'facebook.svg',
    instagram: 'instagram.svg',
    tiktok: 'tiktok.svg',
    google: 'google_my_business.png',
    youtube: 'youtube.png',
    linkedin: 'linkedin.svg',
    threads: 'threads.svg',
    x: 'x.svg',
  };
  function destinationMark(key) {
    const file = icons[key];
    if (!file) return '';
    return file.includes('.')
      ? `<img alt="" width="22" height="22" src="/libraries/service-icons/${file}">`
      : `<i class="fas fa-${file}" aria-hidden="true"></i>`;
  }
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const icon = (name) => '<i aria-hidden="true" class="fas fa-' + name + '"></i>';
  const empty = () => ({ text: '', title: '', channels: [], media_ids: [] });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  function local(date) {
    return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  function tomorrow() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return local(d);
  }
  const button = (id, label, symbol, cls = '') =>
    '<button type="button" class="' +
    cls +
    '" data-do="' +
    id +
    '">' +
    (symbol ? icon(symbol) : '') +
    esc(label) +
    '</button>';
  function styles() {
    if (document.getElementById('fm-social-css')) return;
    const css = document.createElement('style');
    css.id = 'fm-social-css';
    css.textContent = `
.fm-social{--line:var(--fm-border,#e4e7ec);--sheet:var(--fm-surface,#fff);--soft:var(--fm-surface-2,#f8fafc);--ink:var(--fm-text,#101828);--quiet:var(--fm-text-3,#667085);--brand:var(--primary-readable,#b42318);container:post / inline-size;color:var(--ink);font:inherit;font-size:14px;line-height:1.48;max-width:850px;margin:auto;padding:4px 2px 24px;text-align:left}
.fm-social *{box-sizing:border-box}
.fm-social [hidden]{display:none!important}
.fm-social :is(button,input,textarea,select){font:inherit;color:inherit;max-width:100%;border-radius:10px;background:var(--sheet);border:1px solid var(--fm-border-strong,#d0d5dd);padding:9px 12px}
.fm-social :is(button,input,textarea,select,a):focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.fm-social button,.fm-social .link{display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;font-weight:620;font-size:13px;min-height:38px}
.fm-social button:hover:not(:disabled){background:var(--soft);border-color:var(--brand)}
.fm-social button:disabled{opacity:.52;cursor:default}
.fm-social button.primary,.fm-social button.primary:hover:not(:disabled){background:var(--primary,#d93025);color:var(--on-primary,#fff);border-color:transparent}
.fm-social .plain{color:var(--brand);border:0;background:transparent;padding:6px}
.fm-social .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fm-social .spread{justify-content:space-between}
.fm-social :is(h2,h3,p){margin:0}
.fm-social h2{font-size:19px;letter-spacing:-.025em;font-weight:720}
.fm-social h3,.fm-social label{font-size:14px;font-weight:650}
.fm-social :is(small,.note){color:var(--quiet);font-size:12.5px;font-weight:450;overflow-wrap:anywhere}
.fm-social section{padding:17px 0;border-bottom:1px solid var(--line);display:grid;gap:11px;min-width:0}
.fm-social section:last-child{border:0}
.fm-social .targets{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}
.fm-social .targets button{position:relative;display:grid;grid-template-columns:22px minmax(0,1fr);align-items:center;justify-items:start;justify-content:start;text-align:left;gap:4px;min-width:0;padding:11px;font-size:12.5px;line-height:1.3;overflow-wrap:anywhere}
.fm-social .targets img{grid-row:span 2;object-fit:contain}.fm-social [data-channel=x] img{background:#000;padding:4px;border-radius:5px;box-sizing:border-box}
.fm-social .targets i{font-size:19px;grid-row:span 2}.fm-social .targets small{grid-column:2}.fm-social .targets button{padding-right:22px}
.fm-social button[aria-pressed=true]{color:var(--brand);background:color-mix(in srgb,var(--brand) 6%,var(--sheet));border-color:var(--brand);box-shadow:inset 0 0 0 .5px var(--brand)}
.fm-social .targets button[aria-pressed=true]::after{content:'✓';position:absolute;right:9px;top:8px;font-weight:800}
.fm-social .targets small{font-size:11px}
.fm-social .box{background:var(--sheet);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.fm-social .editor:focus-within{border-color:var(--brand)}
.fm-social .editor textarea{display:block;resize:vertical;width:100%;font-size:15px;line-height:1.55;min-height:126px;outline:none;border:none;padding:14px}
.fm-social .tools{padding:8px 11px;border-top:1px solid var(--line);background:var(--soft)}
.fm-social .tiles{display:flex;gap:9px;overflow:auto;padding:0 12px}
.fm-social figure{position:relative;margin:0 0 10px;flex:none}
.fm-social figure :is(img,video){display:block;width:100px;aspect-ratio:1;object-fit:cover;border-radius:9px}
.fm-social figure button{position:absolute;top:4px;right:4px;padding:4px;border-radius:50%;min-width:27px;min-height:27px}
.fm-social figure a{font-size:12px;color:var(--brand)}
.fm-social .notice{background:var(--soft);border-radius:11px;padding:12px;display:grid;gap:6px;font-size:13px;overflow-wrap:anywhere;white-space:pre-wrap}
.fm-social .warning{color:var(--fm-danger,#b42318)}
.fm-social .mode{background:var(--soft);border-radius:12px;padding:4px;display:flex;gap:5px}
.fm-social .mode button{flex:1;background:transparent;border:0}
.fm-social .mode button[aria-pressed=true]{box-shadow:0 1px 4px #0002;background:var(--sheet)}
.fm-social .proof{padding:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.fm-social .proof img,.fm-social .proof video{display:block;margin-top:10px;border-radius:9px;width:100%;max-height:320px;object-fit:contain;background:var(--soft)}
.fm-social .status{min-height:0;font-size:13px;font-weight:600}
.fm-social .graphic{display:grid;grid-template-columns:minmax(100px,1fr) 1.3fr;gap:12px;align-items:center}
.fm-social canvas{width:100%;border-radius:10px}
.fm-social .stack{display:grid;gap:8px;min-width:0}
.fm-social .consent{display:flex;gap:9px;align-items:flex-start;font-weight:450;font-size:13px}
.fm-social [type=checkbox]{width:17px;height:17px;accent-color:var(--primary);flex:none}
@container post (max-width:680px){.fm-social .targets{grid-template-columns:repeat(2,minmax(0,1fr))}.fm-social .targets button{grid-template-columns:23px 1fr;align-items:center;padding:10px 24px 10px 10px}.fm-social .targets small{grid-column:2}.fm-social .targets i{grid-row:span 2}.fm-social .tools{gap:4px}.fm-social .graphic{grid-template-columns:1fr}.fm-social canvas{max-width:200px}.fm-social .primary{width:100%}}
`;
    document.head.append(css);
  }

  function model(ctx) {
    if (sessions.has(ctx.conversation)) return sessions.get(ctx.conversation);
    const api = root.PlatformAPI,
      org = ctx.orgId,
      slot = ctx.flow.id;
    const call = async (action, input, key) => {
      const result = await api.publication.invoke(
        org,
        'social-post.' + action,
        { scope: 'organization', organizationId: org },
        input,
        key ? { idempotencyKey: key } : {},
      );
      return result.value;
    };
    const s = {
      call,
      slot,
      post: empty(),
      revision: 0,
      org,
      api,
      views: new Set(),
      when: ctx.initialDate || tomorrow(),
      mode: ctx.widget.config?.timing || 'schedule',
      pending: false,
      dirty: false,
      busy: false,
      consent: false,
      attempt: null,
      seq: 0,
      success: '',
      error: '',
      message: '',
      idea: null,
      report: null,
    };
    sessions.set(ctx.conversation, s);
    s.update = (full = false) => s.views.forEach((v) => v(full));
    s.inspect = async () => {
      const seq = ++s.seq;
      s.pending = true;
      s.update();
      try {
        const report = await call('inspect', s.post);
        if (seq === s.seq) {
          s.report = report;
        }
      } catch (e) {
        if (seq === s.seq) {
          s.report = null;
          s.error = e.message || 'Unable to check the post.';
        }
      } finally {
        if (seq === s.seq) {
          s.pending = false;
          s.update();
        }
      }
    };
    s.change = (full = false) => {
      s.files = null;
      s.shared = null;
      s.seq++;
      clearTimeout(s.timer);
      s.dirty = true;
      s.pending = true;
      s.error = s.success = s.message = '';
      s.consent = false;
      s.update(full);
      s.timer = setTimeout(s.inspect, 260);
    };
    s.ready = call('draft.read', { slot }).then((d) => {
      s.post = d.post;
      s.revision = d.revision;
      if (!d.revision && ctx.initialChannels) {
        const requested = ctx.initialChannels
          .toLowerCase()
          .split(',')
          .map((k) => k.trim().replace(/^google business profile$/, 'google'));
        s.post.channels = Object.keys(icons).filter((k) => requested.includes(k));
        s.dirty = !!s.post.channels.length;
        if (requested.some((k) => k && !s.post.channels.includes(k)))
          s.message = 'Check your destinations. Some names were not recognized.';
      }
      if (ctx.initialCaption?.trim()) {
        if (d.revision) s.idea = { text: ctx.initialCaption };
        else {
          s.post.text = ctx.initialCaption;
          s.dirty = true;
        }
      }
      return s.inspect();
    });
    return s;
  }

  // Draw the downloadable artwork at publication size. Long text wraps by measured width.
  function poster(canvas, title, brand, accent) {
    const c = canvas.getContext('2d'),
      w = 1080;
    canvas.width = canvas.height = w;
    c.fillStyle = '#142739';
    c.fillRect(0, 0, w, w);
    c.fillStyle = accent;
    c.beginPath();
    c.moveTo(0, 245);
    c.lineTo(720, 0);
    c.lineTo(w, 0);
    c.lineTo(w, 245);
    c.lineTo(720, 115);
    c.lineTo(0, 365);
    c.fill();
    c.fillStyle = '#ffffff';
    c.font = 'bold 40px Arial';
    c.fillText(brand, 76, 980, 920);
    c.fillRect(76, 878, 928, 3);
    for (let size = 102; size >= 32; size -= 2) {
      c.font = 'bold ' + size + 'px Arial';
      let lines = [],
        line = '';
      for (const word of title.trim().split(/\s+/)) {
        if (line && c.measureText(line + ' ' + word).width > 925) {
          lines.push(line);
          line = '';
        }
        line += (line ? ' ' : '') + word;
      }
      lines.push(line);
      if (lines.length * size * 1.13 <= 450) {
        lines.forEach((l, i) => c.fillText(l, 76, 440 + size * (0.84 + i * 1.13), 925));
        break;
      }
    }
  }
  function mount(el, ctx) {
    styles();
    const s = model(ctx),
      opt = ctx.widget.config || {},
      section = opt.section || 'all';
    if (opt.timing === 'now' && !s.hasDelivery && ['all', 'delivery'].includes(section)) s.mode = 'now';
    if (['all', 'delivery'].includes(section)) s.hasDelivery = true;
    const has = (key) => section === 'all' || section === key;
    const url = (id) => s.api.media.fileUrl(s.org, id, 'original');
    const $ = (sel) => el.querySelector(sel);
    let gone = false;
    el.innerHTML = '<div class="fm-social" role="status">Opening your post…</div>';
    function render() {
      if (gone) return;
      el.innerHTML = `<div class="fm-social">
        <div class="row spread"><h2>${esc(section === 'all' ? 'Social post' : ctx.widget.label)}</h2><div class="row"><small data-dirty></small>${button('save', 'Save draft', 'bookmark')}</div></div>
        <div class="status" data-status role="status" aria-live="polite"></div>
        ${
          has('destinations')
            ? `<section><div class="row spread"><h3>Where will you post?</h3><small data-count></small></div>
          <div class="targets" data-targets></div><div class="stack" data-accounts></div><div class="stack" data-notes></div></section>`
            : ''
        }
        ${
          has('compose')
            ? `<section>
          <div class="row spread"><label for="caption-${esc(ctx.widget.id)}">Caption</label>${button('write', 'Write with FirstMate', 'wand-magic-sparkles', 'plain')}</div>
          <div data-idea class="notice" hidden></div>
          <input data-title maxlength="100" placeholder="YouTube video title" aria-label="YouTube video title">
          <div class="box editor">
            <textarea data-caption id="caption-${esc(ctx.widget.id)}" maxlength="5000" placeholder="What would you like to share?">${esc(s.post.text)}</textarea>
            <div class="tiles" data-tiles></div>
            <div class="row spread tools"><div class="row">
              ${button('file', 'Add media', 'images')}${button('design', 'Create graphic', 'palette')}
              <input type="file" hidden multiple accept="image/jpeg,image/png,video/mp4" data-files>
            </div><small data-length></small></div>
          </div>
          <small>JPEG, PNG or MP4 · Drop files into the caption box or choose Add media.</small>
          <div class="graphic box proof" data-design hidden><canvas aria-label="Square graphic preview"></canvas>
            <div class="stack"><label>Headline<input data-headline maxlength="100" placeholder="A new roof before the rains"></label>
              <label>Company<input data-brand maxlength="60" placeholder="Your company name"></label>
              <label class="row">Accent<input type="color" data-accent value="#dc553b"></label>
              ${button('attach', 'Add graphic', 'plus', 'primary')}${button('cancel', 'Cancel', null, 'plain')}</div></div>
        </section>`
            : ''
        }
        ${
          has('delivery')
            ? `<section>
          <div class="row spread"><h3>Delivery</h3>${button('preview', 'Preview', 'eye', 'plain')}</div>
          <div class="box proof" hidden data-preview></div>
          <div class="mode">${button('schedule', 'Schedule', 'calendar-days')}${button('now', 'Post now', 'share-nodes')}</div>
          <div data-future class="stack"><div class="row spread"><label>Publish at <input type="datetime-local" data-when></label><small>${esc(zone)}</small></div>
            <div class="note" data-future-note>FirstMate will add a Marketing event and send you a to-do with the post at this time. You publish it yourself.</div></div>
          <div data-now class="stack"><p class="note" data-now-note>Choose an app in your device’s share sheet, then confirm the account and publish there. You can also copy the caption and download the media.</p>
          <div class="row">${button('copy', 'Copy caption', 'copy')}<span data-downloads class="row"></span></div></div>
          <div data-summary role="status" class="notice"></div>
          <label class="consent"><input type="checkbox" data-consent>I’ve reviewed this post and have permission to share the content and any people or property shown.</label>
          <div class="row spread"><small data-how>Manual publishing</small>${button('deliver', 'Schedule reminder', 'calendar-plus', 'primary')}</div>
          <div class="status" role="status" data-result></div>
        </section>`
            : ''
        }</div>`;
      if ($('[data-title]')) $('[data-title]').value = s.post.title;
      if ($('[data-when]')) $('[data-when]').value = s.when;
      if ($('[data-caption]')) {
        const editor = $('.editor');
        editor.ondragover = (e) => e.preventDefault();
        editor.ondrop = (e) => {
          e.preventDefault();
          if (!s.busy) void perform(() => upload(Array.from(e.dataTransfer.files)));
        };
      }
      sync();
    }
    function media(a, preview) {
      const src = esc(url(a.id));
      return a.type === 'video/mp4'
        ? `<video ${preview ? 'controls' : ''} preload="metadata" src="${src}" aria-label="${esc(a.name)}"></video>`
        : `<img alt="${esc(a.name)}" src="${src}">`;
    }
    function withLink(c) {
      const link = (s.report?.connections || []).find((l) => l.channel === c.channel);
      return link?.connected ? { ...c, delivery: 'connected', account: link.account || '' } : { ...c, delivery: 'manual' };
    }
    function sync(full = false) {
      if (gone || !$('[data-status]')) return;
      const p = s.post,
        checks = s.report?.checks || [],
        // The inspect report's `connections` says which networks post through FirstMate (social/publishers.ts).
        selected = checks.filter((c) => p.channels.includes(c.channel)).map((c) => withLink(c)),
        assets = s.report?.assets || [];
      const set = (sel, html) => {
        const node = $(sel);
        if (node && node._html !== html) {
          node.innerHTML = html;
          node._html = html;
        }
      };
      const notice = s.error || s.message;
      $('[data-status]').textContent = notice;
      $('[data-status]').classList.toggle('warning', !!s.error);
      $('[data-dirty]').textContent = s.busy ? 'Working…' : s.dirty ? 'Unsaved' : s.revision ? 'Saved' : '';
      el.querySelectorAll('button,input,textarea').forEach((b) => (b.disabled = s.busy));
      $('[data-do=save]').disabled = s.busy || !s.dirty;
      set('[data-count]', p.channels.length + ' selected');
      set(
        '[data-targets]',
        checks
          .map(
            (c) =>
              `<button type="button" data-channel="${c.channel}" aria-pressed="${p.channels.includes(c.channel)}" title="${esc(c.note)}">${destinationMark(c.channel)}${esc(c.channel === 'google' ? 'Business Profile' : c.name)}<small>${c.needsMedia ? (c.channel === 'youtube' ? 'Video' : 'Media') : 'Text or media'} · ${c.limit}</small></button>`,
          )
          .join(''),
      );
      const accounts = $('[data-accounts]');
      if (accounts && accounts.dataset.keys !== p.channels.join(',')) {
        accounts.dataset.keys = p.channels.join(',');
        accounts.innerHTML = p.channels
          .map(
            (k) =>
              `<label>${esc(checks.find((c) => c.channel === k)?.name || k)} · account or location (optional)<input type="text" maxlength="100" data-account="${esc(k)}" placeholder="Name for your reminder" value="${esc(p.accounts?.[k] || '')}"></label>`,
          )
          .join('');
      }
      const notes = selected.map((c) => `<div><strong>${esc(c.name)}</strong> · ${esc(c.note)}</div>`).join('');
      set('[data-notes]', notes ? '<div class="notice">' + notes + '</div>' : '');
      if ($('[data-caption]')) {
        if (full) {
          $('[data-caption]').value = p.text;
          $('[data-title]').value = p.title;
        }
        $('[data-title]').hidden = !p.channels.includes('youtube');
        const limit = Math.min(5000, ...selected.map((c) => c.limit));
        const n = [...p.text].length;
        $('[data-length]').textContent = n + ' / ' + limit;
        $('[data-length]').classList.toggle('warning', n > limit);
        $('[data-idea]').hidden = !s.idea;
        set(
          '[data-idea]',
          s.idea
            ? `<strong>FirstMate suggestion</strong><div>${esc([s.idea.title, s.idea.text].filter(Boolean).join('\n'))}</div><div class="row">${button('accept', 'Use suggestion', 'check')}${button('dismiss', 'Dismiss', null, 'plain')}</div>`
            : '',
        );
        set(
          '[data-tiles]',
          p.media_ids
            .map((id, i) => {
              const a = assets.find((a) => a.id === id);
              return `<figure>${a ? media(a, false) : '<small>Attachment ' + (i + 1) + '</small>'}<button aria-label="Remove attachment ${i + 1}" type="button" data-remove="${i}">×</button></figure>`;
            })
            .join(''),
        );
      }
      const issues = selected.flatMap((c) => c.issues.map((t) => c.name + ' · ' + t));
      const valid = !s.pending && s.report?.ready;
      if (!has('delivery')) {
        if (!notice && issues.length) $('[data-status]').textContent = issues.join(' ');
        return;
      }
      const later = s.mode === 'schedule';
      // Networks the organization connected post through FirstMate (social/publishers.ts); the rest stay manual.
      const auto = selected.filter((c) => c.delivery === 'connected'),
        // After posting, what is left to share by hand is every network that did not take the post.
        hand = selected.filter((c) => (s.shared ? !s.shared.published.some((r) => r.channel === c.channel) : c.delivery !== 'connected')),
        names = (list) => list.map((c) => c.name + (c.account ? ' (' + c.account + ')' : '')).join(', '),
        posting = !later && auto.length && !s.shared;
      set(
        '[data-future-note]',
        esc(
          auto.length
            ? 'FirstMate posts to ' + names(auto) + ' at this time' + (hand.length ? ' and sends you a to-do to share it to ' + hand.map((c) => c.name).join(', ') + ' yourself.' : '.')
            : 'FirstMate will add a Marketing event and send you a to-do with the post at this time. You publish it yourself.',
        ),
      );
      set(
        '[data-now-note]',
        esc(
          posting
            ? 'FirstMate posts to ' + names(auto) + '.' + (hand.length ? ' Then share it to ' + hand.map((c) => c.name).join(', ') + ' from your device’s share sheet.' : '')
            : 'Choose an app in your device’s share sheet, then confirm the account and publish there. You can also copy the caption and download the media.',
        ),
      );
      set('[data-how]', esc(!auto.length ? 'Manual publishing' : hand.length ? 'FirstMate and manual publishing' : 'FirstMate publishes'));
      const date = new Date(s.when),
        future = +date > Date.now() && local(date) === s.when;
      $('[data-future]').hidden = !later;
      $('[data-now]').hidden = later;
      for (const id of ['now', 'schedule']) $('[data-do=' + id + ']').setAttribute('aria-pressed', String(s.mode === id));
      if (full) $('[data-when]').value = s.when;
      $('[data-consent]').checked = s.consent;
      const summary = $('[data-summary]');
      const problem = !p.channels.length
        ? 'Select at least one destination.'
        : issues.join('\n') || (later && !future ? 'Choose a valid future time.' : '');
      summary.textContent = s.pending
        ? 'Checking requirements…'
        : !s.report
          ? 'Post check unavailable.'
          : problem ||
            selected.map((c) => c.name).join(' · ') +
              '\n' +
              (later
                ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
                : posting
                  ? 'Ready to post'
                  : 'Ready to share manually');
      summary.classList.toggle('warning', !!problem && !!p.channels.length && !s.pending);
      const deliver = $('[data-do=deliver]');
      deliver.textContent = later
        ? auto.length
          ? 'Schedule post'
          : 'Schedule reminder'
        : posting
          ? 'Post now'
          : p.media_ids.length && !s.files
          ? 'Prepare files'
          : 'Open share sheet';
      deliver.disabled = !!(
        s.busy ||
        !valid ||
        !s.consent ||
        (later && s.success) ||
        (later ? !future : !posting && (!hand.length || !navigator.share))
      );
      $('[data-result]').textContent =
        s.error ||
        s.success ||
        (!later && !posting && hand.length && !navigator.share ? 'Sharing is unavailable here. Use copy and download.' : '');
      $('[data-do=copy]').disabled = s.busy || !p.text;
      set(
        '[data-downloads]',
        assets
          .map((a, i) => `<a download="${esc(a.name)}" class="link" href="${esc(url(a.id))}">Download ${i + 1}</a>`)
          .join(''),
      );
      if (!$('[data-preview]').hidden)
        set(
          '[data-preview]',
          `<strong>${esc(p.title)}</strong><div>${esc(p.text)}</div>${assets.map((a) => media(a, true)).join('')}`,
        );
    }
    async function perform(fn) {
      if (s.busy) return;
      s.busy = true;
      s.error = s.message = '';
      s.update();
      try {
        await fn();
      } catch (e) {
        if (e.name !== 'AbortError') s.error = e.message || 'Try again.';
      } finally {
        s.busy = false;
        s.update();
      }
    }
    async function upload(files) {
      if (!files.length) return;
      if (files.length + s.post.media_ids.length > 10) throw Error('Use up to 10 attachments.');
      if (files.some((f) => !['image/jpeg', 'image/png', 'video/mp4'].includes(f.type) || !f.size))
        throw Error('Choose JPEG, PNG or MP4 files.');
      const uid = root.__APP?.userId || root.Portal?.currentUser?.id;
      if (!uid) throw Error('Sign in again to attach media.');
      try {
        for (const f of files) {
          const item = await s.api.media.upload(s.org, f, {
            ownerType: 'user',
            ownerId: uid,
            slot: 'social_post',
            scope: 'marketing',
          });
          if (!item?.media?.id) throw Error('Upload failed.');
          s.post.media_ids.push(item.media.id);
        }
      } finally {
        s.change();
      }
    }
    function paint() {
      poster($('canvas'), $('[data-headline]').value || 'Your headline', $('[data-brand]').value, $('[data-accent]').value);
    }
    function suggest(render) {
      const set = render?.set;
      if (set && (set.social_caption || set.social_title)) {
        s.idea = { text: set.social_caption, title: set.social_title };
        s.update();
      }
    }
    async function write(action, input) {
      const fingerprint = JSON.stringify([action, input]);
      if (s.attempt?.fingerprint !== fingerprint) s.attempt = { fingerprint, key: crypto.randomUUID() };
      return s.call(action, input, s.attempt.key);
    }
    async function deliver() {
      if (!s.report?.ready || s.pending || !s.consent || (s.mode === 'schedule' && s.success)) return;
      if (s.mode === 'schedule') {
        const date = new Date(s.when);
        if (!(+date > Date.now()) || local(date) !== s.when) throw Error('Choose a valid future time.');
        const result = await write('schedule', { post: s.post, start_at: date.toISOString(), time_zone: zone });
        if (!result?.event_id) throw Error('Could not confirm this event. Check the calendar.');
        const chosen = (s.report.checks || []).filter((c) => s.post.channels.includes(c.channel)).map(withLink),
          auto = chosen.filter((c) => c.delivery === 'connected').length;
        s.success =
          auto && auto === chosen.length
            ? 'Scheduled for ' + date.toLocaleString() + '. FirstMate posts it then.'
            : auto
              ? 'Scheduled for ' + date.toLocaleString() + '. FirstMate posts to your connected networks then and sends you a to-do for the rest.'
              : 'Reminder scheduled for ' + date.toLocaleString() + '. You’ll publish it yourself.';
        root.dispatchEvent(new CustomEvent('fm:social-scheduled', { detail: { orgId: s.org } }));
      } else if (!s.shared && (s.report.checks || []).some((c) => s.post.channels.includes(c.channel) && withLink(c).delivery === 'connected')) {
        const outcomes = (await write('publish', { post: s.post }))?.outcomes || [];
        s.shared = {
          published: outcomes.filter((o) => o.delivery === 'published'),
          failed: outcomes.filter((o) => o.delivery === 'failed').map((o) => ({ channel: o.channel, message: o.error || 'The network refused the post.' })),
          manual: outcomes.filter((o) => o.delivery === 'manual').map((o) => o.channel),
        };
        const name = (k) => (s.report.checks || []).find((c) => c.channel === k)?.name || k;
        s.success = [
          s.shared.published.length ? 'Posted to ' + s.shared.published.map((r) => name(r.channel)).join(', ') + '.' : '',
          ...s.shared.failed.map((f) => name(f.channel) + ': ' + f.message),
          s.shared.manual.length ? 'Now share it to ' + s.shared.manual.map(name).join(', ') + ' from your device.' : '',
        ]
          .filter(Boolean)
          .join(' ');
        if (s.shared.published.length) root.dispatchEvent(new CustomEvent('fm:social-published', { detail: { orgId: s.org, result: s.shared } }));
      } else {
        const data = { text: s.post.text, ...(s.post.title ? { title: s.post.title } : {}) };
        if (s.post.media_ids.length) {
          if (!s.files) {
            const files = [];
            for (const a of s.report.assets) {
              const response = await fetch(url(a.id), { credentials: 'same-origin' });
              if (!response.ok) throw Error('Unable to read the attachment. Download it instead.');
              const blob = await response.blob();
              if (blob.type !== a.type) throw Error('Attachment format changed. Check the file.');
              files.push(new File([blob], a.name, { type: a.type }));
            }
            if (!navigator.canShare?.({ ...data, files }))
              throw Error('These files cannot be shared together on this device. Download them instead.');
            s.files = files;
            s.message = 'Files ready. Open the share sheet to choose an app.';
            return;
          }
          data.files = s.files;
        }
        await navigator.share(data);
        s.message = 'Handed off to the share sheet. Check the destination to confirm publication.';
      }
    }
    function click(e) {
      const b = e.target.closest('button');
      if (!b || s.busy || b.disabled) return;
      const p = s.post,
        cmd = b.dataset.do,
        channel = b.dataset.channel;
      if (channel) {
        if (p.accounts) delete p.accounts[channel];
        p.channels = p.channels.includes(channel) ? p.channels.filter((k) => k !== channel) : [...p.channels, channel];
        s.change();
        return;
      }
      if (b.dataset.remove != null) {
        p.media_ids.splice(Number(b.dataset.remove), 1);
        s.change();
        return;
      }
      switch (cmd) {
        case 'write':
          ctx.say(
            'Help me write this post. Suggest a caption in the post creator for me to review. Ask for any facts you need. Current draft: ' +
              JSON.stringify({
                text: p.text,
                title: p.title,
                channels: p.channels,
                media: s.report?.assets.map((a) => a.type),
              }),
          );
          break;
        case 'accept':
          if (s.idea) {
            p.text = s.idea.text || p.text;
            p.title = s.idea.title || p.title;
            s.idea = null;
            s.change(true);
          }
          break;
        case 'dismiss':
          s.idea = null;
          s.update();
          break;
        case 'file':
          $('[data-files]').click();
          break;
        case 'design':
          $('[data-design]').hidden = false;
          $('[data-headline]').value = (p.title || p.text.split('\n')[0]).slice(0, 100);
          paint();
          $('[data-headline]').focus();
          break;
        case 'cancel':
          $('[data-design]').hidden = true;
          break;
        case 'attach':
          void perform(async () => {
            if (!$('[data-headline]').value.trim()) throw Error('Enter a headline for the graphic.');
            const blob = await new Promise((resolve) => $('canvas').toBlob(resolve, 'image/jpeg', 0.94));
            if (!blob) throw Error('The image could not be created.');
            await upload([new File([blob], 'social-graphic.jpg', { type: 'image/jpeg' })]);
            $('[data-design]').hidden = true;
          });
          break;
        case 'preview':
          $('[data-preview]').hidden = !$('[data-preview]').hidden;
          sync();
          break;
        case 'copy':
          void perform(async () => {
            await navigator.clipboard.writeText(p.text);
            s.message = 'Caption copied.';
          });
          break;
        case 'save':
          void perform(async () => {
            const result = await write('draft.save', { slot: s.slot, revision: s.revision, post: s.post });
            s.revision = result.revision;
            s.dirty = false;
            await s.inspect();
          });
          break;
        case 'schedule':
        case 'now':
          s.mode = cmd;
          s.consent = false;
          s.message = '';
          s.update();
          break;
        case 'deliver':
          void perform(deliver);
          break;
      }
    }
    function input(e) {
      const f = e.target;
      if (f.dataset.account) {
        (s.post.accounts ??= {})[f.dataset.account] = f.value;
        s.change();
      }
      if (f.matches('[data-caption]')) {
        s.post.text = f.value;
        s.change();
      }
      if (f.matches('[data-title]')) {
        s.post.title = f.value;
        s.change();
      }
      if (f.matches('[data-when]')) {
        s.when = f.value;
        s.consent = false;
        s.success = '';
        s.error = '';
        s.update();
      }
      if (f.matches('[data-consent]')) {
        s.consent = f.checked;
        s.update();
      }
      if (f.matches('[data-headline],[data-brand],[data-accent]')) paint();
    }
    function files(e) {
      if (e.target.matches('[data-files]')) {
        const items = Array.from(e.target.files);
        e.target.value = '';
        void perform(() => upload(items));
      }
    }
    s.ready
      .then(() => {
        if (gone) return;
        s.views.add(sync);
        render();
        suggest(ctx.render);
        el.addEventListener('click', click);
        el.addEventListener('input', input);
        el.addEventListener('change', files);
      })
      .catch((e) => {
        if (!gone) el.textContent = e.message || 'Could not open your draft.';
      });
    return {
      refresh: suggest,
      context: () => ({
        social_post: JSON.stringify({
          caption: s.post.text,
          title: s.post.title,
          channels: s.post.channels,
          accounts: s.post.accounts,
          media: s.report?.assets.map((a) => a.type),
          issues: s.report?.checks.filter((c) => s.post.channels.includes(c.channel)).map((c) => c.issues),
          delivery: s.mode,
          local_time: s.when,
          time_zone: zone,
          status: s.success,
        }),
      }),
      destroy() {
        gone = true;
        s.views.delete(sync);
        el.removeEventListener('click', click);
        el.removeEventListener('input', input);
        el.removeEventListener('change', files);
      },
    };
  }
  root.FirstMateSocialPost = { mount };
  root.FirstMateAgenticFlow.registerSource('social_post', root.FirstMateSocialPost);
})(window);

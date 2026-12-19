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
.fm-social{--line:var(--fm-border,#e4e7ec);--line-strong:var(--fm-border-strong,#d0d5dd);--sheet:var(--fm-surface,#fff);--soft:var(--fm-surface-2,#f9fafb);--ink:var(--fm-text,#101828);--quiet:var(--fm-text-3,#667085);--faint:#98a2b3;--brand:var(--primary-readable,#b42318);--ok:#067647;container:post / inline-size;color:var(--ink);font:inherit;font-size:14px;line-height:1.45;max-width:1080px;margin:0 auto;padding:0;text-align:left;display:flex;flex-direction:column;gap:0;min-height:100%}
.fm-social *{box-sizing:border-box}
.fm-social [hidden]{display:none!important}
.fm-social :is(h2,h3,p){margin:0}
.fm-social :is(input,textarea,select){font:inherit;color:inherit;max-width:100%;border-radius:10px;background:var(--sheet);border:1px solid var(--line-strong);padding:9px 12px;min-height:42px}
.fm-social :is(input,textarea,select):focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 14%,transparent)}
.fm-social :is(button,a):focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.fm-social small,.fm-social .note{color:var(--quiet);font-size:12.5px;font-weight:500;overflow-wrap:anywhere}
.fm-social .warning{color:var(--fm-danger,#b42318)}

/* Buttons */
.fm-social .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:0 13px;border:1px solid var(--line-strong);border-radius:10px;background:var(--sheet);color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:650;white-space:nowrap;cursor:pointer;text-decoration:none}
.fm-social .btn:hover:not(:disabled){background:var(--soft)}
.fm-social .btn:disabled{opacity:.5;cursor:default}
.fm-social .btn.quiet{border-color:transparent;background:transparent}
.fm-social .btn.quiet:hover:not(:disabled){background:var(--fm-surface-3,#f2f4f7)}
.fm-social .btn.link{border-color:transparent;background:transparent;color:var(--brand);padding:0 8px}
.fm-social .btn.link:hover:not(:disabled){background:color-mix(in srgb,var(--brand) 7%,transparent)}
.fm-social .btn.primary{min-height:42px;padding:0 18px;border-color:transparent;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:14px;font-weight:700}
.fm-social .btn.primary:hover:not(:disabled){background:var(--primary,#d93025);filter:brightness(.94)}
.fm-social .btn.small{min-height:30px;padding:0 10px;font-size:12.5px;border-radius:8px}
.fm-social .btn i{font-size:.95em}

/* Layout: the post on the left, where and when on the right; one column when the widget is narrow */
.fm-social .grid{display:grid;grid-template-columns:minmax(0,1fr);gap:0 36px;align-items:start}
.fm-social .side{display:flex;flex-direction:column;min-width:0}
@container post (min-width:900px){.fm-social .grid{grid-template-columns:minmax(0,1.3fr) minmax(300px,1fr)}.fm-social .side>.card:first-child{border-top:0;padding-top:6px}.fm-social .side .nets{grid-template-columns:minmax(0,1fr)}}
/* Sections are flat: a heading and its content, divided by a hairline. Only the editor and the network tiles are boxes. */
.fm-social .card{min-width:0;display:flex;flex-direction:column;gap:12px;padding:22px 0;border-top:1px solid var(--line)}
.fm-social>.card:first-child,.fm-social .grid>.card:first-child,.fm-social>.card-head+.card{border-top:0;padding-top:6px}
.fm-social .card-head{display:flex;align-items:center;gap:10px;min-height:32px}
.fm-social .card-head h3{flex:1;min-width:0;margin:0;font-size:13px;font-weight:700;letter-spacing:.02em;text-transform:uppercase;color:var(--quiet)}
.fm-social .status:empty{display:none}
.fm-social .status{padding:10px 14px;border-radius:12px;background:var(--soft);font-size:13px;font-weight:600}

/* Write / Preview */
.fm-social .tabs{display:inline-flex;gap:2px;padding:3px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7)}
.fm-social .tabs button{min-height:28px;padding:0 11px;border:0;border-radius:8px;background:transparent;color:var(--quiet);font:inherit;font-size:12.5px;font-weight:650;cursor:pointer}
.fm-social .tabs button[aria-pressed=true]{background:var(--sheet);color:var(--ink);box-shadow:0 1px 3px rgba(16,24,40,.12)}

/* The post */
.fm-social .editor{border:1px solid var(--line-strong);border-radius:14px;background:var(--sheet);overflow:hidden}
.fm-social .editor:focus-within{border-color:var(--brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 14%,transparent)}
.fm-social .editor.is-drop{border-color:var(--brand);border-style:dashed;background:color-mix(in srgb,var(--brand) 4%,var(--sheet))}
.fm-social .editor textarea{display:block;width:100%;min-height:150px;max-height:440px;padding:16px;border:0;border-radius:0;box-shadow:none;resize:none;font-size:15px;line-height:1.6;field-sizing:content}
.fm-social .editor textarea:focus{box-shadow:none}
.fm-social .tiles{display:flex;gap:10px;overflow-x:auto;padding:0 16px 14px}
.fm-social .tiles:empty{display:none}
.fm-social figure{position:relative;margin:0;flex:none}
.fm-social figure :is(img,video){display:block;width:96px;aspect-ratio:1;object-fit:cover;border-radius:10px;background:var(--soft)}
.fm-social figure button{position:absolute;top:5px;right:5px;width:24px;height:24px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;background:rgba(16,24,40,.72);color:#fff;font-size:12px;cursor:pointer}
.fm-social .tools{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:8px 10px;border-top:1px solid var(--line);background:var(--soft)}
.fm-social .tools .count{margin-left:auto;padding:0 6px;font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap}
.fm-social .yt-title{width:100%}
.fm-social .idea{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:12px;background:color-mix(in srgb,var(--brand) 5%,var(--sheet));border:1px solid color-mix(in srgb,var(--brand) 25%,var(--line))}
.fm-social .idea strong{display:flex;align-items:center;gap:7px;font-size:13px;color:var(--brand)}
.fm-social .idea-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px}
.fm-social .idea .row{display:flex;gap:8px}
.fm-social .preview{display:flex;flex-direction:column;gap:12px;min-height:200px;padding:16px;border:1px solid var(--line);border-radius:14px;background:var(--soft)}
.fm-social .preview .bubble{padding:16px;border-radius:14px;background:var(--sheet);box-shadow:0 1px 3px rgba(16,24,40,.08);white-space:pre-wrap;overflow-wrap:anywhere;font-size:14.5px;line-height:1.55}
.fm-social .preview .bubble strong{display:block;margin-bottom:6px}
.fm-social .preview :is(img,video){display:block;width:100%;max-height:340px;margin-top:12px;object-fit:contain;border-radius:10px;background:var(--soft)}
.fm-social .graphic{display:grid;grid-template-columns:minmax(120px,1fr) 1.2fr;gap:16px;align-items:start;padding:16px;border:1px solid var(--line);border-radius:14px;background:var(--soft)}
.fm-social canvas{width:100%;border-radius:10px}
.fm-social .stack{display:flex;flex-direction:column;gap:10px;min-width:0}
.fm-social .stack label{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:650}
.fm-social .stack label.inline{flex-direction:row;align-items:center;gap:10px}
.fm-social .stack input[type=color]{width:44px;min-height:34px;padding:2px}
.fm-social .stack .row{display:flex;gap:8px}

/* Where: each network with its mark and whether FirstMate posts there */
.fm-social .nets{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px}
.fm-social .net{position:relative;display:flex;align-items:center;gap:10px;width:100%;min-width:0;min-height:56px;padding:8px 30px 8px 10px;border:1px solid var(--line);border-radius:12px;background:var(--sheet);font:inherit;text-align:left;cursor:pointer;color:var(--ink)}
.fm-social .net:hover:not(:disabled){border-color:var(--line-strong);background:var(--soft)}
.fm-social .net[aria-pressed=true]{border-color:var(--brand);background:color-mix(in srgb,var(--brand) 5%,var(--sheet));box-shadow:inset 0 0 0 1px var(--brand)}
.fm-social .net .mark{flex:none;width:30px;height:30px;display:grid;place-items:center}
.fm-social .net .mark img{width:26px;height:26px;object-fit:contain}
.fm-social .net[data-channel=x] .mark img{background:#000;border-radius:6px;padding:5px}
.fm-social .net-text{flex:1;min-width:0;display:flex;flex-direction:column}
.fm-social .net-text b{font-size:14px;font-weight:650}
.fm-social .net-text small{display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fm-social .net-text small.on{color:var(--ok);font-weight:600}
.fm-social .net-text small.on::before{content:'';flex:none;width:7px;height:7px;border-radius:50%;background:var(--ok)}
.fm-social .net .check{position:absolute;top:8px;right:8px;width:18px;height:18px;display:grid;place-items:center;border:1.5px solid var(--line-strong);border-radius:50%;color:transparent;font-size:9px}
.fm-social .net[aria-pressed=true] .check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fm-social .net .connect{flex:none;padding:0;border:0;background:none;color:var(--brand);font:inherit;font-size:12px;font-weight:700;cursor:pointer}
.fm-social .net .connect:hover{text-decoration:underline}
.fm-social .issues{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:12px;background:#fffaeb;border:1px solid #fedf89;color:#93370d;font-size:12.5px}
.fm-social .issues:empty{display:none}

/* When */
.fm-social .mode{display:flex;gap:4px;padding:4px;border-radius:12px;background:var(--fm-surface-3,#f2f4f7)}
.fm-social .mode button{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;border:0;border-radius:9px;background:transparent;color:var(--quiet);font:inherit;font-size:13px;font-weight:650;cursor:pointer}
.fm-social .mode button[aria-pressed=true]{background:var(--sheet);color:var(--ink);box-shadow:0 1px 3px rgba(16,24,40,.12)}
.fm-social .when{display:flex;flex-direction:column;gap:6px}
.fm-social .when input{width:100%}
.fm-social .when small{display:flex;align-items:center;gap:6px}
.fm-social .downloads{display:flex;flex-wrap:wrap;gap:6px}

/* The bar at the bottom: what will happen, the confirmation and the one button */
/* The footer sits on the window's bottom edge: the pane's own bottom padding would leave a strip where the form shows under it. */
.fmaf-pane:has(>.fm-social),.fmaf-pane:has(>*>.fm-social){padding:10px 28px 0!important}
.fm-social .bar{position:sticky;bottom:0;z-index:2;display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;margin:auto -28px 0;padding:14px 28px 18px;background:var(--sheet);border-top:1px solid var(--line);box-shadow:0 -12px 16px -12px rgba(16,24,40,.12)}
.fm-social .summary{flex:1 1 260px;min-width:0;display:flex;flex-direction:column;gap:3px}
.fm-social .summary b{font-size:14px;font-weight:700;overflow-wrap:anywhere}
.fm-social .summary span{color:var(--quiet);font-size:12.5px;overflow-wrap:anywhere}
.fm-social .summary.warning b{color:var(--fm-danger,#b42318)}
.fm-social .bar-actions{display:flex;align-items:center;gap:8px;margin-left:auto}
.fm-social .consent{display:flex;gap:10px;align-items:flex-start;padding-top:12px;border-top:1px solid var(--line);font-size:12.5px;font-weight:500;color:var(--fm-text-2,#344054);cursor:pointer}
.fm-social .consent input{flex:none;width:17px;height:17px;min-height:0;margin:1px 0 0;padding:0;accent-color:var(--primary,#d93025)}
.fm-social .result:empty{display:none}
.fm-social .result{flex-basis:100%;font-size:13px;font-weight:600}
.fm-social .result.ok{color:var(--ok)}

/* Connecting a network without leaving the post */
.fm-social-connect{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;background:var(--fm-surface,#fff)}
.fm-social-connect>header{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--fm-border,#e4e7ec)}
.fm-social-connect>header img{width:24px;height:24px;object-fit:contain}
.fm-social-connect>header img[src$="x.svg"]{background:#000;border-radius:6px;padding:4px}
.fm-social-connect>header b{flex:1;font-size:15px}
.fm-social-connect>header button{width:34px;height:34px;display:grid;place-items:center;border:0;border-radius:9px;background:none;color:#667085;font-size:15px;cursor:pointer}
.fm-social-connect>header button:hover{background:#f2f4f7}
.fm-social-connect>div{flex:1;min-height:0;overflow:auto;padding:16px}
@container post (max-width:520px){.fm-social .card{padding:18px 0}.fm-social .graphic{grid-template-columns:1fr}.fm-social canvas{max-width:220px}.fm-social .bar-actions{flex:1 1 100%}.fm-social .bar-actions .primary{flex:1}}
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
      const save = `<small data-dirty></small>${button('save', 'Save draft', 'bookmark', 'btn quiet small')}`;
      const compose = has('compose')
        ? `<section class="card">
          <div class="card-head"><h3>${esc(section === 'compose' ? ctx.widget.label || 'Post' : 'Post')}</h3>
            <div class="tabs" role="group" aria-label="Write or preview">${button('tab-write', 'Write', null, '')}${button('tab-preview', 'Preview', null, '')}</div></div>
          <input class="yt-title" data-title maxlength="100" placeholder="YouTube video title" aria-label="YouTube video title">
          <div data-idea class="idea" hidden></div>
          <div data-write>
            <div class="editor">
              <textarea data-caption id="caption-${esc(ctx.widget.id)}" maxlength="5000" aria-label="Caption" placeholder="What would you like to share? Drop photos or a video here.">${esc(s.post.text)}</textarea>
              <div class="tiles" data-tiles></div>
              <div class="tools">
                ${button('file', 'Photo or video', 'image', 'btn quiet small')}${button('design', 'Graphic', 'palette', 'btn quiet small')}${button('write', 'Write with FirstMate', 'wand-magic-sparkles', 'btn link small')}
                <input type="file" hidden multiple accept="image/jpeg,image/png,video/mp4" data-files>
                <small class="count" data-length></small>
              </div>
            </div>
          </div>
          <div class="preview" data-preview hidden></div>
          <div class="graphic" data-design hidden><canvas aria-label="Square graphic preview"></canvas>
            <div class="stack"><label>Headline<input data-headline maxlength="100" placeholder="A new roof before the rains"></label>
              <label>Company<input data-brand maxlength="60" placeholder="Your company name"></label>
              <label class="inline">Accent<input type="color" data-accent value="#dc553b"></label>
              <div class="row">${button('attach', 'Add graphic', 'plus', 'btn primary')}${button('cancel', 'Cancel', null, 'btn quiet')}</div></div></div>
        </section>`
        : '';
      const where = has('destinations')
        ? `<section class="card">
          <div class="card-head"><h3>Where</h3><small data-count></small></div>
          <div class="nets" data-targets></div>
          <div class="issues" data-notes></div>
        </section>`
        : '';
      const when = has('delivery')
        ? `<section class="card">
          <div class="card-head"><h3>When</h3></div>
          <div class="mode">${button('schedule', 'Schedule', 'calendar-days')}${button('now', 'Post now', 'paper-plane')}</div>
          <div data-future class="when"><input type="datetime-local" step="900" data-when aria-label="Publish at"><small><i class="fas fa-globe" aria-hidden="true"></i>${esc(zone)}</small></div>
          <div data-now class="stack"><p class="note" data-now-note></p>
            <div class="downloads">${button('copy', 'Copy caption', 'copy', 'btn small')}<span data-downloads class="downloads"></span></div></div>
          <p class="note" data-future-note></p>
          <label class="consent"><input type="checkbox" data-consent>I’ve reviewed this post and have permission to share it, and the people and property in it.</label>
        </section>`
        : '';
      el.innerHTML = `<div class="fm-social">
        <div class="status" data-status role="status" aria-live="polite"></div>
        ${has('delivery') ? '' : `<div class="card-head" style="justify-content:flex-end">${save}</div>`}
        ${compose && (where || when) ? `<div class="grid">${compose}<div class="side">${where}${when}</div></div>` : compose + where + when}
        ${
          has('delivery')
            ? `<div class="bar">
          <div data-summary class="summary" role="status"></div>
          <div class="bar-actions">${save}${button('deliver', 'Schedule', 'calendar-plus', 'btn primary')}</div>
          <div class="result" role="status" data-result></div>
        </div>`
            : ''
        }</div>`;
      if ($('[data-title]')) $('[data-title]').value = s.post.title;
      if ($('[data-when]')) $('[data-when]').value = s.when;
      const editor = $('.editor');
      if (editor) {
        editor.ondragover = (e) => { e.preventDefault(); editor.classList.add('is-drop'); };
        editor.ondragleave = () => editor.classList.remove('is-drop');
        editor.ondrop = (e) => {
          e.preventDefault();
          editor.classList.remove('is-drop');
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
    const linkOf = (channel) => (s.report?.connections || []).find((l) => l.channel === channel) || null;
    const nameOf = (c) => (c.channel === 'google' ? 'Business Profile' : c.name);
    function withLink(c) {
      const link = linkOf(c.channel);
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
      const tab = s.tab || 'write';
      $('[data-status]').textContent = has('delivery') ? s.message : s.error || s.message;
      $('[data-status]').classList.toggle('warning', !has('delivery') && !!s.error);
      $('[data-dirty]').textContent = s.busy ? 'Working…' : s.dirty ? 'Unsaved changes' : s.revision ? 'Draft saved' : '';
      el.querySelectorAll('button,input,textarea').forEach((b) => (b.disabled = s.busy));
      $('[data-do=save]').disabled = s.busy || !s.dirty;
      if ($('[data-targets]')) {
        set('[data-count]', p.channels.length ? p.channels.length + ' selected' : '');
        set(
          '[data-targets]',
          checks
            .map((c) => {
              const link = linkOf(c.channel),
                on = p.channels.includes(c.channel);
              const tip = [c.note, (c.needsMedia ? (c.channel === 'youtube' ? 'Needs one video' : 'Needs a photo or video') : 'Text, photos or video') + ' · up to ' + c.limit.toLocaleString() + ' characters'].filter(Boolean).join(' · ');
              const status = link?.connected
                ? `<small class="on">${esc(link.account || 'Connected')}</small>`
                : `<small><button type="button" class="connect" data-connect="${esc(c.channel)}">${link?.reconnect ? 'Reconnect' : 'Connect'}</button></small>`;
              return `<div class="net" role="button" tabindex="0" data-channel="${esc(c.channel)}" aria-pressed="${on}" data-fm-tooltip="${esc(tip + (link?.connected ? '' : ' · Not connected: at its time you get a to-do to share it yourself.'))}"><span class="mark">${destinationMark(c.channel)}</span><span class="net-text"><b>${esc(nameOf(c))}</b>${status}</span><span class="check" aria-hidden="true"><i class="fas fa-check"></i></span></div>`;
            })
            .join(''),
        );
        set('[data-notes]', selected.flatMap((c) => c.issues.map((t) => `<div><strong>${esc(nameOf(c))}</strong> · ${esc(t)}</div>`)).join(''));
      }
      if ($('[data-caption]')) {
        if (full) {
          $('[data-caption]').value = p.text;
          $('[data-title]').value = p.title;
        }
        $('[data-title]').hidden = !p.channels.includes('youtube') || tab === 'preview';
        for (const id of ['write', 'preview']) $('[data-do=tab-' + id + ']').setAttribute('aria-pressed', String(tab === id));
        $('[data-write]').hidden = tab === 'preview';
        $('[data-preview]').hidden = tab !== 'preview';
        const limit = Math.min(5000, ...selected.map((c) => c.limit));
        const n = [...p.text].length;
        const tightest = selected.find((c) => c.limit === limit);
        $('[data-length]').textContent = n.toLocaleString() + ' / ' + limit.toLocaleString() + (tightest && selected.length > 1 ? ' (' + nameOf(tightest) + ')' : '');
        $('[data-length]').classList.toggle('warning', n > limit);
        $('[data-idea]').hidden = !s.idea;
        set(
          '[data-idea]',
          s.idea
            ? `<strong><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>FirstMate suggests</strong><div class="idea-text">${esc([s.idea.title, s.idea.text].filter(Boolean).join('\n\n'))}</div><div class="row">${button('accept', 'Use this', 'check', 'btn small')}${button('dismiss', 'Dismiss', null, 'btn quiet small')}</div>`
            : '',
        );
        set(
          '[data-tiles]',
          p.media_ids
            .map((id, i) => {
              const a = assets.find((a) => a.id === id);
              return `<figure>${a ? media(a, false) : '<small>Attachment ' + (i + 1) + '</small>'}<button aria-label="Remove attachment ${i + 1}" type="button" data-remove="${i}"><i class="fas fa-xmark" aria-hidden="true"></i></button></figure>`;
            })
            .join(''),
        );
        if (tab === 'preview')
          set(
            '[data-preview]',
            p.text || p.title || assets.length
              ? `<div class="bubble">${p.title ? `<strong>${esc(p.title)}</strong>` : ''}${esc(p.text)}${assets.map((a) => media(a, true)).join('')}</div>`
              : '<p class="note">Write something to see how it reads.</p>',
          );
      }
      const issues = selected.flatMap((c) => c.issues.map((t) => nameOf(c) + ' · ' + t));
      const valid = !s.pending && s.report?.ready;
      if (!has('delivery')) {
        if (!s.error && !s.message && issues.length && !$('[data-notes]')) $('[data-status]').textContent = issues.join(' ');
        return;
      }
      const later = s.mode === 'schedule';
      // Networks the organization connected post through FirstMate (social/publishers.ts); the rest stay manual.
      const auto = selected.filter((c) => c.delivery === 'connected'),
        // After posting, what is left to share by hand is every network that did not take the post.
        hand = selected.filter((c) => (s.shared ? !s.shared.published.some((r) => r.channel === c.channel) : c.delivery !== 'connected')),
        names = (list) => list.map((c) => nameOf(c) + (c.account ? ' (' + c.account + ')' : '')).join(', '),
        posting = !later && auto.length && !s.shared;
      set(
        '[data-future-note]',
        esc(
          !selected.length
            ? ''
            : auto.length
              ? 'FirstMate posts to ' + names(auto) + ' at this time' + (hand.length ? ' and gives you a to-do to share it to ' + hand.map(nameOf).join(', ') + ' yourself.' : '.')
              : 'At this time you get a to-do with the post, ready to share yourself.',
        ),
      );
      $('[data-future-note]').hidden = !later || !selected.length;
      set(
        '[data-now-note]',
        esc(
          posting
            ? 'FirstMate posts to ' + names(auto) + ' as soon as you confirm.' + (hand.length ? ' Then share it to ' + hand.map(nameOf).join(', ') + ' from your device.' : '')
            : 'Pick the app in your device’s share sheet, then check the account and post there. Or copy the caption and download the media.',
        ),
      );
      const date = new Date(s.when),
        future = +date > Date.now() && local(date) === s.when;
      $('[data-future]').hidden = !later;
      $('[data-now]').hidden = later;
      for (const id of ['now', 'schedule']) $('[data-do=' + id + ']').setAttribute('aria-pressed', String(s.mode === id));
      if (full) $('[data-when]').value = s.when;
      $('[data-consent]').checked = s.consent;
      const summary = $('[data-summary]');
      const problem = issues.join(' · ') || (later && !future ? 'Choose a time in the future.' : '');
      const when = date.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const [head, detail] = s.pending
        ? ['Checking the post…', '']
        : !s.report
          ? ['The post could not be checked.', 'Try again in a moment.']
          : !p.channels.length
            ? ['Choose where to post', 'Pick one or more networks.']
            : problem
              ? ['Fix this first', problem]
              : [
                  later ? when : posting ? 'Ready to post' : 'Ready to share',
                  (auto.length ? 'FirstMate posts to ' + names(auto) : '') +
                    (auto.length && hand.length ? ' · ' : '') +
                    (hand.length ? 'You share to ' + hand.map(nameOf).join(', ') : ''),
                ];
      const ask = !s.pending && s.report && p.channels.length && !problem && !s.consent && !s.success ? 'Confirm you may share it, under When.' : '';
      set('[data-summary]', `<b>${esc(head)}</b>${detail || ask ? `<span>${esc([detail, ask].filter(Boolean).join(' · '))}</span>` : ''}`);
      summary.classList.toggle('warning', !!problem && !!p.channels.length && !s.pending);
      const deliver = $('[data-do=deliver]');
      const label = later ? (auto.length ? 'Schedule post' : 'Schedule reminder') : posting ? 'Post now' : p.media_ids.length && !s.files ? 'Prepare files' : 'Open share sheet';
      const symbol = later ? 'calendar-plus' : posting ? 'paper-plane' : 'share-nodes';
      if (deliver.dataset.label !== label) {
        deliver.dataset.label = label;
        deliver.innerHTML = icon(symbol) + esc(label);
      }
      deliver.disabled = !!(
        s.busy ||
        !valid ||
        !s.consent ||
        (later && s.success) ||
        (later ? !future : !posting && (!hand.length || !navigator.share))
      );
      const result = $('[data-result]');
      result.textContent =
        s.error ||
        s.success ||
        (!later && !posting && hand.length && !navigator.share ? 'Sharing is not available on this device. Copy the caption and download the media instead.' : '');
      result.classList.toggle('warning', !!s.error);
      result.classList.toggle('ok', !s.error && !!s.success);
      $('[data-do=copy]').disabled = s.busy || !p.text;
      set(
        '[data-downloads]',
        assets
          .map((a, i) => `<a download="${esc(a.name)}" class="btn small" href="${esc(url(a.id))}"><i class="fas fa-download" aria-hidden="true"></i>Media ${i + 1}</a>`)
          .join(''),
      );
    }
    // Connecting a network in place: the connection's own panel (Settings › Connections) over the post, then a fresh check.
    async function connect(channel) {
      const check = (s.report?.checks || []).find((c) => c.channel === channel);
      const name = check ? nameOf(check) : channel;
      if (!root.FirstMateConnections)
        await new Promise((resolve, reject) => {
          const tag = document.createElement('script');
          tag.src = '/libraries/apps/settings/connections.js?v=20261219-connect8';
          tag.onload = resolve;
          tag.onerror = () => reject(Error('Could not open the connection. Try again.'));
          document.head.append(tag);
        });
      const box = el.getBoundingClientRect();
      const panel = document.createElement('div');
      panel.className = 'fm-social-connect';
      Object.assign(panel.style, { position: 'fixed', top: box.top + 'px', left: box.left + 'px', width: box.width + 'px', height: box.height + 'px', zIndex: 2147483550 });
      panel.innerHTML = `<header>${destinationMark(channel)}<b>Connect ${esc(name)}</b><button type="button" aria-label="Back to the post"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div></div>`;
      // Inside the flow's window: everything outside an open modal is inert.
      (el.closest('.fmaf-overlay, .fmaf') || document.body).append(panel);
      let handle = null;
      const done = () => {
        try {
          handle?.destroy?.();
        } catch (_) {}
        panel.remove();
        void s.inspect();
      };
      panel.querySelector('header button').onclick = done;
      try {
        handle = await root.FirstMateConnections.mountConnection(panel.lastElementChild, { orgId: s.org, connection: 'social_' + channel });
      } catch (e) {
        panel.lastElementChild.innerHTML = `<p class="note">${esc(e.message || 'Could not open the connection.')}</p>`;
      }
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
    function toggle(channel) {
      const p = s.post;
      if (s.busy) return;
      if (p.accounts) delete p.accounts[channel];
      p.channels = p.channels.includes(channel) ? p.channels.filter((k) => k !== channel) : [...p.channels, channel];
      s.change();
    }
    function key(e) {
      const net = e.target.closest?.('[data-channel]');
      if (!net || e.target !== net || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      toggle(net.dataset.channel);
    }
    function click(e) {
      const link = e.target.closest('[data-connect]');
      if (link) {
        if (!s.busy) void perform(() => connect(link.dataset.connect));
        return;
      }
      const net = e.target.closest('[data-channel]');
      if (net) return toggle(net.dataset.channel);
      const b = e.target.closest('button');
      if (!b || s.busy || b.disabled) return;
      const p = s.post,
        cmd = b.dataset.do;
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
        case 'tab-write':
        case 'tab-preview':
          s.tab = cmd.slice(4);
          sync();
          if (s.tab === 'write') $('[data-caption]')?.focus();
          break;
        case 'design':
          s.tab = 'write';
          sync();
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
        el.addEventListener('keydown', key);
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
        el.removeEventListener('keydown', key);
        el.removeEventListener('input', input);
        el.removeEventListener('change', files);
      },
    };
  }
  root.FirstMateSocialPost = { mount };
  root.FirstMateAgenticFlow.registerSource('social_post', root.FirstMateSocialPost);
})(window);

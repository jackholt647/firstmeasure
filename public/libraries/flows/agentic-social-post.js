// Shared agentic Flow source: the social post composer. The host owns navigation and chat; the agent
// writes straight into the post (set.social_caption / set.social_title). Only a human gesture can open
// the OS share sheet. Network rules and permission checks live on the server (social/publication.ts).
//
// One screen, no scrolling: the networks to post to, the post being written, how it looks on each
// chosen network, and when it goes out. Text that explains the UI lives in tooltips, never in the layout.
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
  const mark = (key, size = 22) =>
    icons[key] ? `<img alt="" width="${size}" height="${size}" src="/libraries/service-icons/${icons[key]}">` : '';
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const icon = (name) => '<i aria-hidden="true" class="fas fa-' + name + '"></i>';
  const empty = () => ({ text: '', title: '', channels: [], media_ids: [] });
  const button = (id, label, symbol, cls = '', tip = '') =>
    `<button type="button" class="${cls}" data-do="${id}"${tip ? ` aria-label="${esc(tip)}" data-fm-tooltip="${esc(tip)}"` : ''}>${symbol ? icon(symbol) : ''}${label ? `<span>${esc(label)}</span>` : ''}</button>`;

  // ---- Time: the post goes out at a wall-clock time in a zone (the company's unless changed in the picker) ----
  const deviceZone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (_) {
      return 'UTC';
    }
  })();
  const companyZone = () => root.FirstMateCompanyTime?.zone?.() || deviceZone;
  const pad = (n) => String(n).padStart(2, '0');
  function partsIn(zone, ms) {
    const p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ms))
      .forEach((x) => (p[x.type] = Number(x.value)));
    return p;
  }
  const offsetIn = (zone, ms) => {
    const p = partsIn(zone, ms);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - (ms - (ms % 1000));
  };
  /** The instant a wall clock in `zone` reads `wall` ("2026-12-24T09:00"). */
  function instant(wall, zone) {
    const guess = Date.parse(wall + ':00Z');
    if (!Number.isFinite(guess)) return NaN;
    try {
      const first = guess - offsetIn(zone, guess);
      return guess - offsetIn(zone, first);
    } catch (_) {
      return NaN;
    }
  }
  function tomorrowAtNine(zone) {
    const p = partsIn(zone, Date.now() + 86400000);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T09:00`;
  }
  const wallLabel = (wall) => {
    const ms = Date.parse(wall + ':00Z');
    return Number.isFinite(ms)
      ? new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms)
      : 'Pick a time';
  };
  const zoneLabel = (zone) => {
    try {
      return new Intl.DateTimeFormat(undefined, { timeZone: zone, timeZoneName: 'short' }).formatToParts(Date.now()).find((p) => p.type === 'timeZoneName')?.value || zone;
    } catch (_) {
      return zone;
    }
  };

  // ---- How each network shows a post: limits on what is visible before "more", and the frame around it ----
  const FOLD = { facebook: 240, instagram: 125, linkedin: 210, tiktok: 90, google: 280, youtube: 0, x: 0, threads: 0 };

  function styles() {
    if (document.getElementById('fm-social-css')) return;
    const css = document.createElement('style');
    css.id = 'fm-social-css';
    css.textContent = `
.fm-social{--line:var(--fm-border,#e4e7ec);--line-strong:var(--fm-border-strong,#d0d5dd);--sheet:var(--fm-surface,#fff);--soft:var(--fm-surface-2,#f9fafb);--ink:var(--fm-text,#101828);--quiet:var(--fm-text-3,#667085);--brand:var(--primary-readable,#b42318);--ok:#067647;--bad:var(--fm-danger,#b42318);container:post / inline-size;color:var(--ink);font:inherit;font-size:14px;line-height:1.45;text-align:left;display:flex;flex-direction:column;gap:12px;flex:1;min-height:0;height:100%}
.fm-social *{box-sizing:border-box}
.fm-social [hidden]{display:none!important}
.fm-social :is(h2,h3,p){margin:0}
.fm-social :is(button,a,[tabindex]):focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.fm-social .warning{color:var(--bad)}

/* Buttons */
.fm-social .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;padding:0 12px;border:1px solid var(--line-strong);border-radius:10px;background:var(--sheet);color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:650;white-space:nowrap;cursor:pointer;text-decoration:none}
.fm-social .btn:hover:not(:disabled){background:var(--soft)}
.fm-social .btn:disabled{opacity:.5;cursor:default}
.fm-social .btn.quiet{border-color:transparent;background:transparent}
.fm-social .btn.quiet:hover:not(:disabled){background:var(--fm-surface-3,#f2f4f7)}
.fm-social .btn.icon{width:32px;min-height:32px;padding:0;border-color:transparent;background:transparent;color:var(--quiet)}
.fm-social .btn.icon:hover:not(:disabled){background:var(--fm-surface-3,#f2f4f7);color:var(--ink)}
.fm-social .btn.primary{min-height:40px;padding:0 18px;border-color:transparent;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:14px;font-weight:700}
.fm-social .btn.primary:hover:not(:disabled){filter:brightness(.94)}

/* Networks: one logo each. Chosen ones are in colour; a green dot means FirstMate posts there itself. */
.fm-social .nets{display:flex;flex-wrap:wrap;gap:6px;flex:none}
.fm-social .net{position:relative;width:40px;height:40px;display:grid;place-items:center;padding:0;border:1px solid var(--line);border-radius:11px;background:var(--sheet);cursor:pointer}
.fm-social .net img{width:22px;height:22px;object-fit:contain;filter:grayscale(1);opacity:.45;transition:filter .12s,opacity .12s}
.fm-social .net[data-channel=x] img,.fm-social .pv-head img[data-x]{background:#000;border-radius:5px;padding:4px}
.fm-social .net:hover img{opacity:.8}
.fm-social .net[aria-pressed=true]{border-color:var(--brand);box-shadow:inset 0 0 0 1px var(--brand);background:color-mix(in srgb,var(--brand) 5%,var(--sheet))}
.fm-social .net[aria-pressed=true] img{filter:none;opacity:1}
.fm-social .net.on::after{content:'';position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 2px var(--sheet)}

/* The body: writing and the previews. Side by side when wide, stacked when not. */
.fm-social .body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);gap:12px}
@container post (min-width:620px){.fm-social .body{grid-template-columns:minmax(260px,1fr) minmax(280px,380px);grid-template-rows:minmax(0,1fr)}.fm-social .editor>textarea[data-caption]{max-height:none}.fm-social .compose,.fm-social .editor{height:100%}}
.fm-social .compose{display:flex;flex-direction:column;gap:8px;min-height:0}
.fm-social .yt-title{font:inherit;font-weight:600;border:1px solid var(--line-strong);border-radius:10px;padding:8px 12px;min-height:38px;background:var(--sheet);color:inherit;width:100%}
.fm-social .editor{display:flex;flex-direction:column;min-height:0;border:1px solid var(--line-strong);border-radius:14px;background:var(--sheet);overflow:hidden;transition:box-shadow .3s}
.fm-social .editor:focus-within{border-color:var(--brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 14%,transparent)}
.fm-social .editor.is-drop{border-color:var(--brand);border-style:dashed}
.fm-social .editor.is-written{box-shadow:0 0 0 3px color-mix(in srgb,var(--ok) 30%,transparent)}
.fm-social .editor textarea{flex:1;display:block;width:100%;min-height:96px;max-height:200px;padding:14px 16px;border:0;outline:0;resize:none;font:inherit;font-size:15px;line-height:1.55;color:inherit;background:transparent;field-sizing:content}
.fm-social .tiles{display:flex;gap:8px;overflow-x:auto;padding:0 14px 10px;flex:none}
.fm-social .tiles:empty{display:none}
.fm-social figure{position:relative;margin:0;flex:none}
.fm-social figure :is(img,video){display:block;width:64px;height:64px;object-fit:cover;border-radius:9px;background:var(--soft)}
.fm-social figure :is(button,a){position:absolute;top:3px;width:20px;height:20px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;background:rgba(16,24,40,.72);color:#fff;font-size:10px;cursor:pointer;opacity:0;transition:opacity .12s}
.fm-social figure button{right:3px}.fm-social figure a{left:3px}
.fm-social figure:hover :is(button,a),.fm-social figure :is(button,a):focus-visible{opacity:1}
.fm-social .tools{display:flex;align-items:center;gap:2px;padding:4px 6px;border-top:1px solid var(--line);flex:none}
.fm-social .tools .count{margin-left:auto;padding:0 8px;color:var(--quiet);font-size:12px;font-variant-numeric:tabular-nums;font-weight:600}

/* Previews: the post as each chosen network shows it */
.fm-social .viewer{display:flex;flex-direction:column;gap:8px;min-height:260px;min-width:0}
.fm-social .pv-tabs{flex:none;display:flex;gap:2px;padding:3px;border-radius:11px;background:var(--fm-surface-3,#f2f4f7);overflow-x:auto;scrollbar-width:none}
.fm-social .pv-tabs button{flex:1 0 auto;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--quiet);font:inherit;font-size:12.5px;font-weight:650;white-space:nowrap;cursor:pointer}
.fm-social .pv-tabs button img{width:15px;height:15px;object-fit:contain}
.fm-social .pv-tabs button[data-view=x] img{background:#000;border-radius:4px;padding:2px}
.fm-social .pv-tabs.icons button span{display:none}
.fm-social .pv-tabs.icons button img{width:18px;height:18px}
.fm-social .pv-tabs button[aria-selected=true]{background:var(--sheet);color:var(--ink);box-shadow:0 1px 3px rgba(16,24,40,.12)}
.fm-social .pv-tabs button.bad::after{content:'';width:6px;height:6px;border-radius:50%;background:var(--bad)}
.fm-social .previews{flex:1;min-height:0;display:flex;justify-content:center;align-items:flex-start;overflow:hidden}
.fm-social .pv{width:100%;max-width:380px;max-height:100%;display:flex;flex-direction:column;min-height:0;border:1px solid var(--line);border-radius:14px;background:var(--soft);overflow:hidden}
.fm-social .pv-head{flex:none;display:flex;align-items:center;gap:7px;padding:7px 10px;font-size:12px;font-weight:650;color:var(--fm-text-2,#344054);border-bottom:1px solid var(--line)}
.fm-social .pv-head img{width:16px;height:16px;object-fit:contain}
.fm-social .pv-head .who{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-social .pv-head .who.on{color:var(--ok)}
.fm-social .pv-head .len{font-variant-numeric:tabular-nums;color:var(--quiet);font-weight:600}
.fm-social .pv-head .len.over{color:var(--bad)}
.fm-social .connect{padding:0;border:0;background:none;color:var(--brand);font:inherit;font-weight:700;cursor:pointer}
.fm-social .connect:hover{text-decoration:underline}
.fm-social .pv-issue{flex:none;padding:6px 10px;background:#fef3f2;color:var(--bad);font-size:12px;font-weight:600;border-top:1px solid #fecdca}
.fm-social .post{flex:0 1 auto;min-height:0;display:flex;flex-direction:column;background:#fff;color:#050505;font:13px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;overflow:hidden}
.fm-social .post .who-row{flex:none;display:flex;align-items:center;gap:8px;padding:10px 12px 8px}
.fm-social .post .av{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-weight:700;font-size:13px}
.fm-social .post .nm{display:flex;flex-direction:column;min-width:0;line-height:1.2}
.fm-social .post .nm b{font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-social .post .nm span{color:#65676b;font-size:11.5px}
.fm-social .post .tx{flex:0 6 auto;min-height:2.9em;padding:0 12px 8px;white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden}
.fm-social .post .tx .more{color:#65676b;font-weight:600}
.fm-social .post .tx mark{background:#fecdca;color:inherit}
.fm-social .post .tx:empty{display:none}
.fm-social .post .md{flex:0 1 auto;aspect-ratio:3/2;min-height:60px;position:relative;background:#f0f2f5;overflow:hidden}
.fm-social .post .md :is(img,video){position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.fm-social .post .md .n{position:absolute;right:8px;top:8px;padding:2px 7px;border-radius:10px;background:rgba(0,0,0,.6);color:#fff;font-size:11px;font-weight:700}
.fm-social .post .md.none{display:grid;place-items:center;color:#98a2b3;font-size:22px}
.fm-social .post .md.none.need{color:var(--bad);background:#fef3f2}
.fm-social .post .bar-row{flex:none;display:flex;justify-content:space-around;gap:8px;padding:8px 12px;color:#65676b;font-size:12px;font-weight:600;border-top:1px solid #e4e6eb}
.fm-social .post .bar-row.left{justify-content:flex-start;gap:14px;font-size:16px;border:0;color:#262626}
.fm-social .post .bar-row.left .end{margin-left:auto}
.fm-social .post.ig .tx{padding-top:0}
.fm-social .post.ig .md{aspect-ratio:1}
.fm-social .post:is(.x,.th) .md{aspect-ratio:16/9}
.fm-social .post.x .tx,.fm-social .post.th .tx{padding-left:52px}
.fm-social .post.x .md,.fm-social .post.th .md{margin:0 12px 6px 52px;border-radius:14px;border:1px solid #e1e8ed}
.fm-social .post.x .bar-row,.fm-social .post.th .bar-row{border:0;padding-left:52px;justify-content:space-between;font-size:13px}
.fm-social .post.x .av{background:#0f1419;color:#fff}
.fm-social .post.yt .md{flex:0 0 auto;aspect-ratio:16/9;min-height:0}
.fm-social .post.yt .tx{padding-top:8px;font-weight:700;font-size:14px}
.fm-social .post.gb .md{aspect-ratio:4/3}
.fm-social .post.gb .cta{flex:none;margin:0 12px 10px;padding:6px 0;border:1px solid #dadce0;border-radius:18px;text-align:center;color:#1a73e8;font-weight:600}
.fm-social .pv.tt{width:auto;height:100%;aspect-ratio:9/16;max-width:100%}
.fm-social .pv.tt .post{flex:1}
.fm-social .post.tt{background:#000;color:#fff;position:relative}
.fm-social .post.tt .md{position:absolute;inset:0;aspect-ratio:auto;background:#161823}
.fm-social .post.tt .md.none.need{background:#2a0d0b}
.fm-social .post.tt .ov{position:absolute;left:0;right:34px;bottom:0;padding:10px;background:linear-gradient(transparent,rgba(0,0,0,.65))}
.fm-social .post.tt .ov b{display:block;font-size:13px;margin-bottom:3px}
.fm-social .post.tt .tx{padding:0;color:#fff;font-size:12px}
.fm-social .post.tt .tx .more{color:#ddd}
.fm-social .post.tt .rail{position:absolute;right:8px;bottom:14px;display:flex;flex-direction:column;gap:14px;font-size:18px}
.fm-social .previews .empty-post{color:#98a2b3}

/* The graphic maker sits where the previews are while it is open */
.fm-social .graphic{display:grid;grid-template-columns:minmax(120px,240px) minmax(180px,1fr);gap:14px;align-items:start;align-content:start;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--soft);min-height:0;overflow:auto}
.fm-social canvas{width:100%;border-radius:10px}
.fm-social .stack{display:flex;flex-direction:column;gap:10px;min-width:0}
.fm-social .stack label{display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:650}
.fm-social .stack label.inline{flex-direction:row;align-items:center;gap:10px}
.fm-social .stack input{font:inherit;border:1px solid var(--line-strong);border-radius:10px;padding:8px 11px;min-height:38px;background:var(--sheet);color:inherit}
.fm-social .stack input[type=color]{width:44px;min-height:34px;padding:2px}
.fm-social .stack .row{display:flex;gap:8px}

/* The bar: when, what happened, and the buttons */
.fmaf-pane:has(>.fm-social),.fmaf-pane:has(>*>.fm-social){display:flex!important;flex-direction:column;padding:12px 24px 0!important}
.fmaf-pane>:has(>.fm-social){flex:1;min-height:0;display:flex;flex-direction:column}
.fmaf-pane .fm-social .bar{margin:0 -24px;padding:12px 24px 14px}
.fm-social .bar{flex:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 0 14px;background:var(--sheet);border-top:1px solid var(--line)}
/* When: one dropdown. It opens on Now and a calendar; the choice is the button's label. */
.fm-social .when{position:relative}
.fm-social .when-btn{display:inline-flex;align-items:center;gap:8px;min-height:38px;padding:0 12px;border:1px solid var(--line-strong);border-radius:10px;background:var(--sheet);color:var(--ink);font:inherit;font-size:13.5px;font-weight:650;white-space:nowrap;cursor:pointer}
.fm-social .when-btn:hover:not(:disabled),.fm-social .when-btn[aria-expanded=true]{background:var(--soft);border-color:var(--brand)}
.fm-social .when-btn>i:first-child{color:var(--brand)}
.fm-social .when-btn>i:last-child{color:var(--quiet);font-size:11px;margin-left:2px}
.fm-social .when .tz{color:var(--quiet);font-weight:600}
.fm-social .when-menu{position:absolute;left:0;bottom:calc(100% + 8px);z-index:30;width:min(560px,calc(100cqw - 4px));display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--line);border-radius:14px;background:var(--sheet);box-shadow:0 18px 50px rgba(16,24,40,.18),0 3px 10px rgba(16,24,40,.08)}
.fm-social .when-now{display:flex;align-items:center;gap:9px;width:100%;min-height:40px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--sheet);color:var(--ink);font:inherit;font-size:14px;font-weight:650;text-align:left;cursor:pointer}
.fm-social .when-now:hover{background:var(--soft)}
.fm-social .when-now[aria-pressed=true]{border-color:var(--brand);box-shadow:inset 0 0 0 1px var(--brand);background:color-mix(in srgb,var(--brand) 5%,var(--sheet))}
.fm-social .when-now i{color:var(--brand)}
.fm-social .when-cal[data-on=true]{border-radius:10px;box-shadow:0 0 0 1px var(--brand);padding:6px}
.fm-social .when-cal input{width:100%;font:inherit;border:1px solid var(--line-strong);border-radius:10px;padding:8px 11px}
.fm-social .when-foot{display:flex;align-items:center;gap:8px}
.fm-social .when-foot select{flex:1;min-width:0;max-width:260px;height:34px;border:1px solid var(--line);border-radius:8px;padding:0 8px;font:inherit;font-size:12.5px;background:var(--sheet);color:inherit}
.fm-social .when-foot .btn{margin-left:auto}
.fm-social .result{flex:1 1 0;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12.5px;font-weight:600;color:var(--quiet);overflow-wrap:anywhere}
.fm-social .result.ok{color:var(--ok)}
.fm-social .result.warning{color:var(--bad)}
.fm-social .bar-actions{display:flex;align-items:center;gap:6px;margin-left:auto}
.fm-social .saved{font-size:12px;color:var(--quiet);white-space:nowrap}
@container post (max-width:520px){.fm-social .bar-actions{flex:1 1 100%}.fm-social .bar-actions .primary{flex:1}.fm-social .graphic{grid-template-columns:1fr}.fm-social canvas{max-width:200px}}

/* Connecting a network without leaving the post */
.fm-social-connect{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;background:var(--fm-surface,#fff)}
.fm-social-connect>header{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--fm-border,#e4e7ec)}
.fm-social-connect>header img{width:24px;height:24px;object-fit:contain}
.fm-social-connect>header img[src$="x.svg"]{background:#000;border-radius:6px;padding:4px}
.fm-social-connect>header b{flex:1;font-size:15px}
.fm-social-connect>header button{width:34px;height:34px;display:grid;place-items:center;border:0;border-radius:9px;background:none;color:#667085;font-size:15px;cursor:pointer}
.fm-social-connect>header button:hover{background:#f2f4f7}
.fm-social-connect>div{flex:1;min-height:0;overflow:auto;padding:16px}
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
    const zone = companyZone();
    const s = {
      call,
      slot,
      post: empty(),
      revision: 0,
      org,
      api,
      views: new Set(),
      zone,
      when: ctx.initialDate || tomorrowAtNine(zone),
      mode: ctx.widget.config?.timing === 'now' ? 'now' : 'schedule',
      pending: false,
      dirty: false,
      busy: false,
      attempt: null,
      seq: 0,
      success: '',
      error: '',
      message: '',
      written: '',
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
        if (seq === s.seq) s.report = report;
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
      }
      if (ctx.initialCaption?.trim()) {
        s.post.text = ctx.initialCaption;
        s.written = ctx.initialCaption;
        s.dirty = true;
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
    const has = (key) => section === 'all' || section === key;
    const url = (id) => s.api.media.fileUrl(s.org, id, 'original');
    const $ = (sel) => el.querySelector(sel);
    const company = () => String(root.__APP?.userCompany || '').trim() || 'Your company';
    let gone = false;
    el.innerHTML = '<div class="fm-social" role="status">Opening your post…</div>';

    function render() {
      if (gone) return;
      const save = `<small class="saved" data-dirty></small>${button('save', 'Save draft', 'bookmark', 'btn quiet')}`;
      const nets = has('destinations') ? `<div class="nets" data-targets role="group" aria-label="Post to"></div>` : '';
      const body = has('compose')
        ? `<div class="body">
          <div class="compose">
            <input class="yt-title" data-title maxlength="100" placeholder="YouTube title" aria-label="YouTube title">
            <div class="editor">
              <textarea data-caption maxlength="5000" aria-label="Post" placeholder="Write your post…">${esc(s.post.text)}</textarea>
              <div class="tiles" data-tiles></div>
              <div class="tools">
                ${button('file', '', 'image', 'btn icon', 'Add photos or a video')}${button('design', '', 'palette', 'btn icon', 'Make a graphic')}${button('copy', '', 'copy', 'btn icon', 'Copy text')}
                <input type="file" hidden multiple accept="image/jpeg,image/png,video/mp4" data-files>
                <small class="count" data-length></small>
              </div>
            </div>
          </div>
          <div class="viewer" data-viewer><div class="pv-tabs" role="tablist" aria-label="Preview" data-pv-tabs></div><div class="previews" data-previews></div></div>
          <div class="graphic" data-design hidden><canvas aria-label="Graphic"></canvas>
            <div class="stack"><label>Headline<input data-headline maxlength="100" placeholder="A new roof before the rains"></label>
              <label>Company<input data-brand maxlength="60"></label>
              <label class="inline">Accent<input type="color" data-accent value="#dc553b"></label>
              <div class="row">${button('attach', 'Add to post', 'plus', 'btn primary')}${button('cancel', 'Cancel', null, 'btn quiet')}</div></div></div>
        </div>`
        : '';
      const bar = has('delivery')
        ? `<div class="bar">
          <div class="when" data-when-wrap>
            <button type="button" class="when-btn" data-do="when" aria-haspopup="dialog" aria-expanded="false"><span data-when-icon></span><span data-when-label></span><span class="tz" data-tz></span>${icon('chevron-down')}</button>
            <div class="when-menu" data-when-menu role="dialog" aria-label="When to post" hidden>
              <button type="button" class="when-now" data-do="now" aria-pressed="false">${icon('bolt')}<span>Now</span></button>
              <div class="when-cal" data-when-cal><input type="datetime-local" required data-when data-future-only aria-label="Post at"></div>
              <div class="when-foot"><select data-zone aria-label="Time zone"></select>${button('when-done', 'Done', null, 'btn primary')}</div>
            </div>
          </div>
          <div class="result" role="status" aria-live="polite" data-result></div>
          <div class="bar-actions">${save}${button('deliver', 'Schedule', 'calendar-plus', 'btn primary')}</div>
        </div>`
        : `<div class="bar"><div class="result" role="status" data-result></div><div class="bar-actions">${save}</div></div>`;
      el.innerHTML = `<div class="fm-social">${nets}${body}${bar}</div>`;
      if ($('[data-title]')) $('[data-title]').value = s.post.title;
      if ($('[data-when]')) $('[data-when]').value = s.when;
      if ($('[data-brand]')) $('[data-brand]').value = root.__APP?.userCompany || '';
      const editor = $('.editor');
      if (editor) {
        editor.ondragover = (e) => {
          e.preventDefault();
          editor.classList.add('is-drop');
        };
        editor.ondragleave = () => editor.classList.remove('is-drop');
        editor.ondrop = (e) => {
          e.preventDefault();
          editor.classList.remove('is-drop');
          if (!s.busy) void perform(() => upload(Array.from(e.dataTransfer.files)));
        };
      }
      sync(true);
    }

    function mediaTag(a, controls) {
      const src = esc(url(a.id));
      return a.type === 'video/mp4'
        ? `<video ${controls ? 'controls' : 'muted'} preload="metadata" src="${src}" aria-label="${esc(a.name)}"></video>`
        : `<img alt="${esc(a.name)}" src="${src}">`;
    }
    const linkOf = (channel) => (s.report?.connections || []).find((l) => l.channel === channel) || null;
    const nameOf = (c) => (c.channel === 'google' ? 'Business Profile' : c.name);
    function withLink(c) {
      const link = linkOf(c.channel);
      return link?.connected ? { ...c, delivery: 'connected', account: link.account || '' } : { ...c, delivery: 'manual' };
    }

    // ---- The previews ----
    function caption(text, fold, limit) {
      const chars = [...text];
      if (limit && chars.length > limit) return esc(chars.slice(0, limit).join('')) + '<mark>' + esc(chars.slice(limit).join('')) + '</mark>';
      if (fold && chars.length > fold) return esc(chars.slice(0, fold).join('').trimEnd()) + '<span class="more">… more</span>';
      return esc(text);
    }
    function previewOf(c, assets) {
      const p = s.post,
        key = c.channel,
        link = linkOf(key),
        name = link?.connected && link.account ? link.account : company(),
        initial = esc([...name][0]?.toUpperCase() || 'F'),
        first = assets[0],
        video = assets.find((a) => a.type === 'video/mp4'),
        hero = key === 'youtube' ? video : first;
      const media = (cls = '') =>
        hero
          ? `<div class="md ${cls}">${mediaTag(hero, false)}${assets.length > 1 && key !== 'youtube' ? `<span class="n">1/${assets.length}</span>` : ''}</div>`
          : `<div class="md none ${c.needsMedia ? 'need' : ''} ${cls}" ${c.needsMedia ? `data-fm-tooltip="${esc(key === 'youtube' ? 'Needs a video' : 'Needs a photo or video')}"` : ''}>${icon(key === 'youtube' || key === 'tiktok' ? 'film' : 'image')}</div>`;
      const who = (sub) => `<div class="who-row"><span class="av">${initial}</span><span class="nm"><b>${esc(name)}</b><span>${sub}</span></span></div>`;
      const text = p.text;
      let post = '';
      switch (key) {
        case 'facebook':
          post = `<div class="post fb">${who('Just now · ' + icon('earth-americas'))}<div class="tx">${caption(text, FOLD.facebook)}</div>${assets.length ? media() : ''}<div class="bar-row"><span>${icon('thumbs-up')} Like</span><span>${icon('comment')} Comment</span><span>${icon('share')} Share</span></div></div>`;
          break;
        case 'instagram':
          post = `<div class="post ig">${who('')}${media()}<div class="bar-row left">${icon('heart')}${icon('comment')}${icon('paper-plane')}<span class="end">${icon('bookmark')}</span></div><div class="tx"><b>${esc(name.toLowerCase().replace(/\s+/g, ''))}</b> ${caption(text, FOLD.instagram)}</div></div>`;
          break;
        case 'tiktok':
          post = `<div class="post tt">${media()}<div class="ov"><b>@${esc(name.toLowerCase().replace(/\s+/g, ''))}</b><div class="tx">${caption(text, FOLD.tiktok)}</div></div><div class="rail">${icon('heart')}${icon('comment-dots')}${icon('share')}</div></div>`;
          break;
        case 'x':
        case 'threads':
          post = `<div class="post ${key === 'x' ? 'x' : 'th'}">${who(key === 'x' ? '@' + esc(name.toLowerCase().replace(/\s+/g, '')) + ' · now' : 'now')}<div class="tx">${caption(text, 0, c.limit)}</div>${assets.length ? media() : ''}<div class="bar-row">${icon('comment')}${icon('retweet')}${icon('heart')}${icon(key === 'x' ? 'chart-simple' : 'paper-plane')}</div></div>`;
          break;
        case 'linkedin':
          post = `<div class="post li">${who('Now · ' + icon('earth-americas'))}<div class="tx">${caption(text, FOLD.linkedin)}</div>${assets.length ? media() : ''}<div class="bar-row"><span>${icon('thumbs-up')} Like</span><span>${icon('comment')} Comment</span><span>${icon('retweet')} Repost</span></div></div>`;
          break;
        case 'google':
          post = `<div class="post gb">${who('Update · now')}${assets.length ? media() : ''}<div class="tx">${caption(text, FOLD.google)}</div><div class="cta">Learn more</div></div>`;
          break;
        case 'youtube':
          post = `<div class="post yt">${media()}<div class="tx">${esc(p.title) || '<span class="more">Title</span>'}</div><div class="who-row"><span class="av">${initial}</span><span class="nm"><b>${esc(name)}</b><span>Just now</span></span></div></div>`;
          break;
        default:
          post = `<div class="post">${who('')}<div class="tx">${esc(text)}</div></div>`;
      }
      const n = [...text].length;
      const status = link?.connected
        ? `<span class="who on" data-fm-tooltip="FirstMate posts this for you">${esc(link.account || 'Connected')}</span>`
        : `<span class="who"><button type="button" class="connect" data-connect="${esc(key)}" data-fm-tooltip="Not connected: you get a reminder to post it yourself">${link?.reconnect ? 'Reconnect' : 'Connect'}</button></span>`;
      const issues = c.issues;
      return `<article class="pv ${key === 'tiktok' ? 'tt' : ''}" data-preview="${esc(key)}"><div class="pv-head">${mark(key, 16).replace('<img', key === 'x' ? '<img data-x' : '<img')}${status}<span class="len ${n > c.limit ? 'over' : ''}">${n > c.limit * 0.8 ? n.toLocaleString() + '/' + c.limit.toLocaleString() : ''}</span></div>${post}${issues.length ? `<div class="pv-issue">${esc(issues.join(' · '))}</div>` : ''}</article>`;
    }

    function sync(full = false) {
      if (gone || !$('.fm-social .bar')) return;
      const p = s.post,
        checks = s.report?.checks || [],
        selected = checks.filter((c) => p.channels.includes(c.channel)).map((c) => withLink(c)),
        assets = s.report?.assets || [];
      const set = (sel, html) => {
        const node = $(sel);
        if (node && node._html !== html) {
          node.innerHTML = html;
          node._html = html;
        }
      };
      $('[data-dirty]').textContent = s.busy ? 'Working…' : s.dirty ? '' : s.revision ? 'Saved' : '';
      el.querySelectorAll('button,input,textarea').forEach((b) => (b.disabled = s.busy));
      $('[data-do=save]').disabled = s.busy || !s.dirty;

      if ($('[data-targets]')) {
        const list = checks.length ? checks : Object.keys(icons).map((channel) => ({ channel, name: channel }));
        set(
          '[data-targets]',
          list
            .map((c) => {
              const link = linkOf(c.channel),
                on = p.channels.includes(c.channel);
              const tip = nameOf(c) + (link?.connected ? ' · ' + (link.account || 'Connected') : ' · Not connected');
              return `<button type="button" class="net ${link?.connected ? 'on' : ''}" data-channel="${esc(c.channel)}" aria-pressed="${on}" aria-label="${esc(nameOf(c))}" data-fm-tooltip="${esc(tip)}">${mark(c.channel)}</button>`;
            })
            .join(''),
        );
      }

      if ($('[data-caption]')) {
        if (full) {
          if ($('[data-caption]').value !== p.text) $('[data-caption]').value = p.text;
          $('[data-title]').value = p.title;
        }
        $('[data-title]').hidden = !p.channels.includes('youtube');
        const limit = Math.min(5000, ...selected.map((c) => c.limit));
        const n = [...p.text].length;
        $('[data-length]').textContent = n ? n.toLocaleString() + (selected.length ? ' / ' + limit.toLocaleString() : '') : '';
        $('[data-length]').classList.toggle('warning', n > limit);
        $('[data-do=copy]').disabled = s.busy || !p.text;
        set(
          '[data-tiles]',
          p.media_ids
            .map((id, i) => {
              const a = assets.find((a) => a.id === id);
              return `<figure>${a ? mediaTag(a, false) : ''}${a ? `<a download="${esc(a.name)}" href="${esc(url(a.id))}" aria-label="Download" data-fm-tooltip="Download">${icon('download')}</a>` : ''}<button aria-label="Remove" type="button" data-remove="${i}">${icon('xmark')}</button></figure>`;
            })
            .join(''),
        );
        const designing = !$('[data-design]').hidden;
        $('[data-viewer]').hidden = designing;
        if (!selected.some((c) => c.channel === s.view)) s.view = selected[0]?.channel || '';
        // Which networks get the post is the row of logos; which one you look at is this, one at a time.
        set(
          '[data-pv-tabs]',
          selected.length > 1
            ? selected
                .map((c) => `<button type="button" role="tab" data-view="${esc(c.channel)}" aria-label="${esc(nameOf(c))}"${selected.length > 3 ? ` data-fm-tooltip="${esc(nameOf(c))}"` : ''} aria-selected="${c.channel === s.view}" class="${c.issues.length ? 'bad' : ''}">${mark(c.channel, 15)}<span>${esc(nameOf(c))}</span></button>`)
                .join('')
            : '',
        );
        $('[data-pv-tabs]').hidden = selected.length < 2;
        $('[data-pv-tabs]').classList.toggle('icons', selected.length > 3);
        const viewed = selected.find((c) => c.channel === s.view);
        set(
          '[data-previews]',
          viewed
            ? previewOf(viewed, assets)
            : `<article class="pv is-generic"><div class="post">${`<div class="who-row"><span class="av">${esc([...company()][0] || 'F')}</span><span class="nm"><b>${esc(company())}</b><span>Just now</span></span></div>`}<div class="tx">${p.text ? esc(p.text) : '<span class="empty-post">…</span>'}</div>${assets[0] ? `<div class="md">${mediaTag(assets[0], false)}</div>` : ''}</div></article>`,
        );
      }

      const result = $('[data-result]');
      if (!has('delivery')) {
        result.textContent = s.error || s.message;
        result.classList.toggle('warning', !!s.error);
        return;
      }

      const later = s.mode === 'schedule';
      const auto = selected.filter((c) => c.delivery === 'connected'),
        hand = selected.filter((c) => (s.shared ? !s.shared.published.some((r) => r.channel === c.channel) : c.delivery !== 'connected')),
        posting = !later && auto.length && !s.shared;
      const at = instant(s.when, s.zone),
        future = at > Date.now();
      $('[data-do=now]').setAttribute('aria-pressed', String(!later));
      $('[data-when-cal]').dataset.on = String(later);
      set('[data-when-icon]', icon(later ? 'calendar-days' : 'bolt'));
      $('[data-when-label]').textContent = later ? wallLabel(s.when) : 'Now';
      $('[data-tz]').textContent = later && s.zone !== companyZone() ? zoneLabel(s.zone) : '';
      if (full) $('[data-when]').value = s.when;

      const issues = selected.flatMap((c) => c.issues.map((t) => nameOf(c) + ': ' + t));
      const blocker = s.pending
        ? 'Checking the post…'
        : !s.report
          ? 'The post could not be checked. Try again in a moment.'
          : !selected.length
            ? 'Pick where to post'
            : issues.length
              ? selected.filter((c) => c.issues.length).map(nameOf).join(' · ')
              : later && !future
                ? 'Pick a time in the future'
                : !later && !posting && hand.length && !navigator.share
                  ? 'This device cannot share. Copy the text and download the media instead.'
                  : '';
      const deliver = $('[data-do=deliver]');
      const label = later ? (auto.length ? 'Schedule' : 'Schedule reminder') : posting ? 'Post now' : p.media_ids.length && !s.files ? 'Prepare to share' : 'Share';
      const symbol = later ? 'calendar-plus' : posting ? 'paper-plane' : 'share-nodes';
      const tip = blocker || (later ? (hand.length ? 'You get a reminder for ' + hand.map(nameOf).join(', ') : '') : posting && hand.length ? 'Then share to ' + hand.map(nameOf).join(', ') + ' yourself' : '');
      if (deliver.dataset.label !== label) {
        deliver.dataset.label = label;
        deliver.innerHTML = icon(symbol) + '<span>' + esc(label) + '</span>';
      }
      if (tip) deliver.setAttribute('data-fm-tooltip', tip);
      else deliver.removeAttribute('data-fm-tooltip');
      deliver.disabled = !!(s.busy || blocker || (later && s.success));
      const warn = !s.pending && s.report && selected.length && blocker ? blocker : '';
      result.innerHTML = s.error || s.success || s.message ? esc(s.error || s.success || s.message) : warn ? icon('triangle-exclamation') + ' ' + esc(warn) : '';
      result.title = result.textContent.trim();
      result.classList.toggle('warning', !!(s.error || (!s.success && !s.message && warn)));
      result.classList.toggle('ok', !s.error && !!s.success);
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
      panel.innerHTML = `<header>${mark(channel, 24)}<b>Connect ${esc(name)}</b><button type="button" aria-label="Back to the post">${icon('xmark')}</button></header><div></div>`;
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
        panel.lastElementChild.innerHTML = `<p>${esc(e.message || 'Could not open the connection.')}</p>`;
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
      if (files.some((f) => !['image/jpeg', 'image/png', 'video/mp4'].includes(f.type) || !f.size)) throw Error('Choose JPEG, PNG or MP4 files.');
      const uid = root.__APP?.userId || root.Portal?.currentUser?.id;
      if (!uid) throw Error('Sign in again to attach media.');
      try {
        for (const f of files) {
          const item = await s.api.media.upload(s.org, f, { ownerType: 'user', ownerId: uid, slot: 'social_post', scope: 'marketing' });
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
    // The agent writes into the post itself: whatever it last sent replaces the caption and title, once.
    function written(render) {
      const set = render?.set;
      if (!set) return;
      const text = typeof set.social_caption === 'string' ? set.social_caption : null,
        title = typeof set.social_title === 'string' ? set.social_title : null;
      const stamp = JSON.stringify([text, title]);
      if ((text == null && title == null) || s.written === stamp || s.written === text) return;
      s.written = stamp;
      if (text != null) s.post.text = text;
      if (title != null) s.post.title = title;
      s.change(true);
      const editor = $('.editor');
      if (editor) {
        editor.classList.add('is-written');
        setTimeout(() => editor.classList.remove('is-written'), 900);
      }
    }
    async function write(action, input) {
      const fingerprint = JSON.stringify([action, input]);
      if (s.attempt?.fingerprint !== fingerprint) s.attempt = { fingerprint, key: crypto.randomUUID() };
      return s.call(action, input, s.attempt.key);
    }
    async function deliver() {
      if (!s.report?.ready || s.pending || (s.mode === 'schedule' && s.success)) return;
      const name = (k) => {
        const c = (s.report.checks || []).find((c) => c.channel === k);
        return c ? nameOf(c) : k;
      };
      if (s.mode === 'schedule') {
        const at = instant(s.when, s.zone);
        if (!(at > Date.now())) throw Error('Pick a time in the future.');
        const result = await write('schedule', { post: s.post, start_at: new Date(at).toISOString(), time_zone: s.zone });
        if (!result?.event_id) throw Error('Could not confirm this event. Check the calendar.');
        const chosen = (s.report.checks || []).filter((c) => s.post.channels.includes(c.channel)).map(withLink),
          auto = chosen.filter((c) => c.delivery === 'connected').length;
        s.success = (auto ? 'Scheduled for ' : 'Reminder set for ') + wallLabel(s.when) + '.';
        root.dispatchEvent(new CustomEvent('fm:social-scheduled', { detail: { orgId: s.org } }));
      } else if (!s.shared && (s.report.checks || []).some((c) => s.post.channels.includes(c.channel) && withLink(c).delivery === 'connected')) {
        const outcomes = (await write('publish', { post: s.post }))?.outcomes || [];
        s.shared = {
          published: outcomes.filter((o) => o.delivery === 'published'),
          failed: outcomes.filter((o) => o.delivery === 'failed').map((o) => ({ channel: o.channel, message: o.error || 'The network refused the post.' })),
          manual: outcomes.filter((o) => o.delivery === 'manual').map((o) => o.channel),
        };
        s.success = [
          s.shared.published.length ? 'Posted to ' + s.shared.published.map((r) => name(r.channel)).join(', ') + '.' : '',
          ...s.shared.failed.map((f) => name(f.channel) + ': ' + f.message),
          s.shared.manual.length ? 'Now share to ' + s.shared.manual.map(name).join(', ') + '.' : '',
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
            if (!navigator.canShare?.({ ...data, files })) throw Error('These files cannot be shared together on this device. Download them instead.');
            s.files = files;
            return;
          }
          data.files = s.files;
        }
        await navigator.share(data);
        s.message = 'Sent to the share sheet.';
      }
    }
    function toggle(channel) {
      const p = s.post;
      if (s.busy) return;
      if (p.accounts) delete p.accounts[channel];
      p.channels = p.channels.includes(channel) ? p.channels.filter((k) => k !== channel) : [...p.channels, channel];
      s.change();
    }
    function click(e) {
      const link = e.target.closest('[data-connect]');
      if (link) {
        if (!s.busy) void perform(() => connect(link.dataset.connect));
        return;
      }
      const view = e.target.closest('[data-view]');
      if (view) {
        s.view = view.dataset.view;
        sync();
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
        case 'file':
          $('[data-files]').click();
          break;
        case 'design':
          $('[data-design]').hidden = false;
          $('[data-headline]').value = (p.title || p.text.split('\n')[0]).slice(0, 100);
          sync();
          paint();
          $('[data-headline]').focus();
          break;
        case 'cancel':
          $('[data-design]').hidden = true;
          sync();
          break;
        case 'attach':
          void perform(async () => {
            if (!$('[data-headline]').value.trim()) throw Error('Enter a headline for the graphic.');
            const blob = await new Promise((resolve) => $('canvas').toBlob(resolve, 'image/jpeg', 0.94));
            if (!blob) throw Error('The image could not be created.');
            $('[data-design]').hidden = true;
            await upload([new File([blob], 'social-graphic.jpg', { type: 'image/jpeg' })]);
          });
          break;
        case 'copy':
          void perform(async () => {
            await navigator.clipboard.writeText(p.text);
            s.message = 'Copied.';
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
        case 'when':
          if ($('[data-when-menu]').hidden) openWhen();
          else closeWhen();
          break;
        case 'when-done':
          closeWhen();
          break;
        case 'now':
          s.mode = 'now';
          s.message = '';
          s.success = s.shared ? s.success : '';
          s.update();
          closeWhen();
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
        s.when = f.value || s.when;
        s.zone = f.dataset.timeZone || s.zone;
        s.mode = 'schedule';
        s.success = s.error = '';
        s.update();
      }
      if (f.matches('[data-headline],[data-brand],[data-accent]')) paint();
    }
    // ---- The when dropdown: Now, or a day and time from the shared picker drawn inside it ----
    let picker = null;
    function zoneOptions() {
      let zones = [];
      try {
        zones = Intl.supportedValuesOf('timeZone');
      } catch (_) {}
      if (!zones.includes(s.zone)) zones = [s.zone, ...zones];
      return zones.map((z) => `<option value="${esc(z)}"${z === s.zone ? ' selected' : ''}>${esc(z.split('/').pop().replace(/_/g, ' ') + ' (' + zoneLabel(z) + ')')}</option>`).join('');
    }
    function openWhen() {
      const menu = $('[data-when-menu]'),
        field = $('[data-when]');
      if (!menu || !menu.hidden) return;
      const p = partsIn(s.zone, Date.now());
      field.min = `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour % 24)}:${pad(p.minute)}`;
      field.value = s.when;
      $('[data-zone]').innerHTML = zoneOptions();
      menu.hidden = false;
      $('[data-do=when]').setAttribute('aria-expanded', 'true');
      const lib = root.FirstMateDateTimePicker;
      if (lib?.mount) {
        field.hidden = true;
        picker = lib.mount($('[data-when-cal]'), field);
      }
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', escape, true);
    }
    function closeWhen() {
      const menu = $('[data-when-menu]');
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      try {
        picker?.destroy?.();
      } catch (_) {}
      picker = null;
      if (!menu || menu.hidden) return;
      menu.hidden = true;
      $('[data-do=when]').setAttribute('aria-expanded', 'false');
    }
    function outside(e) {
      const wrap = $('[data-when-wrap]');
      if (wrap && !e.composedPath().includes(wrap)) closeWhen();
      // A time picked from the list is a whole choice: close once it is applied.
      else if (e.composedPath().some((n) => n.dataset?.slot)) setTimeout(closeWhen, 120);
    }
    function escape(e) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeWhen();
      $('[data-do=when]')?.focus();
    }
    function zone(e) {
      if (!e.target.matches('[data-zone]')) return;
      s.zone = e.target.value;
      $('[data-when]').dataset.timeZone = s.zone;
      s.mode = 'schedule';
      s.success = s.error = '';
      s.update();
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
        written(ctx.render);
        el.addEventListener('click', click);
        el.addEventListener('input', input);
        el.addEventListener('change', files);
        el.addEventListener('change', zone);
      })
      .catch((e) => {
        if (!gone) el.textContent = e.message || 'Could not open your draft.';
      });
    return {
      refresh: written,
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
          time_zone: s.zone,
          status: s.success,
        }),
      }),
      destroy() {
        gone = true;
        s.views.delete(sync);
        el.removeEventListener('click', click);
        el.removeEventListener('input', input);
        el.removeEventListener('change', files);
        el.removeEventListener('change', zone);
        closeWhen();
      },
    };
  }
  root.FirstMateSocialPost = { mount };
  root.FirstMateAgenticFlow.registerSource('social_post', root.FirstMateSocialPost);
})(window);

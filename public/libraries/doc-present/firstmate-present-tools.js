/*
 * The presenter's tools: FMPresentTools (docs/architecture/presentation-visuals.md, "Presenting").
 *
 * The slide menu, drawing on a slide, the pointer, a black screen, notes on a second screen, and sending. The player
 * (firstmate-doc-present.js) loads this file when one of them is first needed and hands it what it may use (`inner`).
 * Everything here sits on the player and goes the way it came. Nothing here changes the presentation: a drawing belongs
 * to the sitting, and is kept as a picture only when the host saves it (`presenter.onSaveDrawing`).
 *
 *   FMPresentTools.attach(inner)          the tools of one player
 *   FMPresentTools.sendSheet(host, send)  the Send sheet on its own: { create(request), phones, emails, slide, access }
 */
(function (root) {
  'use strict';
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) => (Array.isArray(value) ? value : []);
  const STYLE_ID = 'fm-present-tools-style';
  const NS = 'http://www.w3.org/2000/svg';
  const COLORS = [['#e5484d', 'red', 'Red'], ['#ffb224', 'yellow', 'Yellow'], ['#1f6feb', 'blue', 'Blue'], ['#111827', 'black', 'Black'], ['#ffffff', 'white', 'White']];
  const svg = (inside) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inside}</svg>`;
  const ICON = {
    pen: svg('<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14 7l3 3"/>'),
    marker: svg('<path d="M9 14l-2 2v3h3l2-2M9 14l7.5-9.5 4 3.5L12 17zM3 21h6"/>'),
    erase: svg('<path d="M7 20l-4-4L13.5 5.5l6 6L11 20zM8.5 10.5l6 6M11 20h9"/>'),
    undo: svg('<path d="M8 5L4 9l4 4"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
    save: svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M4 17l5-5 4 4 3-3 4 4"/><circle cx="15.5" cy="9.5" r="1.4"/>'),
    done: svg('<path d="M5 13l4 4L19 7"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    pointer: svg('<circle cx="12" cy="12" r="3.2" fill="currentColor"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>'),
    black: svg('<rect x="3" y="4.5" width="18" height="12.5" rx="2" fill="currentColor"/><path d="M9 20.5h6"/>'),
    notes: svg('<rect x="2.5" y="4" width="13" height="10" rx="1.8"/><path d="M19 9v9.5a1.5 1.5 0 0 1-1.5 1.5H8M6 8h6M6 11h4"/>'),
    full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    restart: svg('<path d="M4 12a8 8 0 1 0 3-6.2"/><path d="M4 4v5h5"/>'),
    send: svg('<path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/>'),
    eye: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
    shut: svg('<path d="M4 4l16 16M9.5 6A9.8 9.8 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-3 3.7M6 8a17 17 0 0 0-3.5 4S6 18.5 12 18.5c1.3 0 2.5-.3 3.6-.8"/>'),
    lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
    find: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
    copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'),
    link: svg('<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17"/>'),
    text: svg('<path d="M4 5h16v11H10l-5 4v-4H4z"/>'),
    email: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M4 7l8 6 8-6"/>')
  };
  const CSS = `
.fmdp-veil{position:absolute;inset:0;z-index:40;background:rgba(6,8,13,.5)}
.fmdp-sheet{position:absolute;z-index:41;display:flex;flex-direction:column;background:#151922;color:#eef1f6;box-shadow:0 24px 70px rgba(0,0,0,.5);outline:0;font-size:13px;line-height:1.4;overflow:hidden}
.fmdp-sheet[data-at=side]{left:0;top:0;bottom:0;width:min(420px,88%)}
.fmdp-sheet[data-at=foot]{left:0;right:0;bottom:0;max-height:86%;border-radius:18px 18px 0 0;padding-bottom:env(safe-area-inset-bottom,0px)}
.fmdp-sheet[data-at=top]{left:50%;top:54px;width:264px;translate:-50% 0;border-radius:14px;max-height:calc(100% - 70px)}
.fmdp-sheet-head{display:flex;align-items:center;gap:8px;padding:12px 12px 10px 18px;flex:none}
.fmdp-sheet-head h2{margin:0;font:inherit;font-size:15.5px;font-weight:700;flex:none}
.fmdp-find{flex:1;min-width:0;display:flex;align-items:center;gap:7px;height:38px;padding:0 11px;border-radius:10px;background:rgba(255,255,255,.09);color:#b5bdcb}
.fmdp-find svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
.fmdp-find input{all:unset;flex:1;min-width:0;font-size:16px;color:#fff!important;background:none!important}
.fmdp-find input::placeholder{color:#8f98a8}
.fmdp-find:focus-within{box-shadow:0 0 0 2px var(--fm-primary,var(--primary,#6ea8fe))}
.fmdp-sheet .fmdp-btn{flex:none;margin-left:auto}
.fmdp-slides{overflow:auto;overscroll-behavior:contain;padding:2px 18px 22px;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px 12px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.25) transparent}
.fmdp-sheet[data-column] .fmdp-slides{grid-template-columns:repeat(auto-fill,minmax(98px,1fr))}
.fmdp-part{grid-column:1/-1;margin:8px 0 -4px;font-size:12px;font-weight:700;color:#aab3c2}
.fmdp-part:first-child{margin-top:0}
.fmdp-card{position:relative;min-width:0}
.fmdp-card>button:first-child{all:unset;display:block;width:100%;cursor:pointer}
.fmdp-shot{display:block;position:relative;overflow:hidden;border-radius:9px;background:#2a303c;box-shadow:0 0 0 1px rgba(255,255,255,.12);contain:strict;pointer-events:none}
.fmdp-shot [data-fmdp-hidden]{visibility:hidden!important}
.fmdp-shot>*{position:absolute!important;left:0;top:0;transform-origin:0 0}
.fmdp-card[data-now] .fmdp-shot{box-shadow:0 0 0 3px var(--fm-primary,var(--primary,#6ea8fe))}
.fmdp-card>button:first-child:hover .fmdp-shot{box-shadow:0 0 0 2px rgba(255,255,255,.55)}
.fmdp-card>button:first-child:focus-visible .fmdp-shot{box-shadow:0 0 0 3px #fff}
.fmdp-card[data-kept] .fmdp-shot{opacity:.36}
.fmdp-name{display:block;margin-top:6px;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#d6dbe5}
.fmdp-name b{color:#8f98a8;font-weight:600;margin-right:5px;font-variant-numeric:tabular-nums}
.fmdp-keep{position:absolute;right:5px;top:5px;width:34px;height:34px;display:grid;place-items:center;border:0;border-radius:9px;background:rgba(13,16,23,.72);color:#fff;cursor:pointer;opacity:0;transition:opacity .12s}
.fmdp-card:hover .fmdp-keep,.fmdp-keep:focus-visible,.fmdp-card[data-kept] .fmdp-keep{opacity:1}
.fmdp-keep:disabled{cursor:default}
.fmdp-keep svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
/* with a finger there is no pointing at a slide first: a small mark in its corner, a full-size target */
@media(hover:none){.fmdp-keep{opacity:1;right:0;top:0;width:42px;height:42px;background:none}.fmdp-keep svg{box-sizing:border-box;width:25px;height:25px;padding:4.5px;border-radius:50%;background:rgba(13,16,23,.55)}}
.fmdp-none{grid-column:1/-1;padding:26px 0;text-align:center;color:#8f98a8}
.fmdp-list{padding:6px;overflow:auto;overscroll-behavior:contain}
.fmdp-item{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:0 12px;border:0;border-radius:10px;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:550;text-align:left;cursor:pointer}
.fmdp-item:hover,.fmdp-item:focus-visible{background:rgba(255,255,255,.1);outline:0}
.fmdp-item svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;color:#aab3c2}
.fmdp-item kbd{margin-left:auto;font:inherit;font-size:11.5px;color:#7f8898}
.fmdp-list hr{height:1px;border:0;margin:5px 10px;background:rgba(255,255,255,.1)}
.fmdp-ink{position:absolute;left:0;top:0;pointer-events:none;z-index:50;overflow:visible}
.fmdp-ink path{fill:none;stroke-linecap:round;stroke-linejoin:round}
.fmdp-ink path[data-marker]{mix-blend-mode:multiply;opacity:.45}
.fmdp[data-drawing] .fmv{pointer-events:none}
.fmdp[data-drawing] .fmdp-slide,.fmdp[data-drawing] .fmdp-stage{touch-action:none;cursor:crosshair;user-select:none;-webkit-user-select:none}
.fmdp[data-pointing] .fmdp-stage,.fmdp[data-pointing] .fmdp-stage *{cursor:none!important;touch-action:none}
.fmdp-dot{position:absolute;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:radial-gradient(circle,#ff3b30 0 34%,rgba(255,59,48,.35) 36% 100%);box-shadow:0 0 18px 5px rgba(255,59,48,.45);pointer-events:none;z-index:32;opacity:0;transition:opacity .16s}
.fmdp-dot[data-on]{opacity:1}
.fmdp-draw{position:absolute;left:50%;bottom:16px;translate:-50% 0;z-index:35;display:flex;align-items:center;gap:2px;padding:6px;border-radius:16px;background:rgba(17,20,28,.96);color:#fff;box-shadow:0 10px 40px rgba(0,0,0,.4);max-width:calc(100% - 12px)}
/* held upright it takes the place of the bar under the thumb */
.fmdp[data-column] .fmdp-draw{left:0;right:0;bottom:0;translate:none;max-width:none;justify-content:center;border-radius:0;background:#11141c;box-shadow:none;padding:11px 6px calc(11px + env(safe-area-inset-bottom,0px))}
.fmdp-draw .fmdp-btn{min-width:42px;height:42px;padding:0}
.fmdp-ink-color{width:34px;height:42px;display:grid;place-items:center;border:0;background:transparent;padding:0;cursor:pointer}
.fmdp-ink-color i{width:20px;height:20px;border-radius:50%;background:var(--ink);box-shadow:0 0 0 1px rgba(255,255,255,.35);transition:box-shadow .12s}
.fmdp-ink-color[aria-checked=true] i{box-shadow:0 0 0 2.5px #151922,0 0 0 4.5px #fff}
.fmdp-ink-color:focus-visible,.fmdp-keep:focus-visible{outline:2.5px solid #fff;outline-offset:-2px;border-radius:10px}
@media(max-width:430px){.fmdp-draw .fmdp-btn{min-width:37px}.fmdp-ink-color{width:28px}.fmdp-draw .fmdp-sep{margin:0 1px}}
.fmdp-black{position:absolute;inset:0;z-index:55;background:#000;cursor:none}
.fmdp-toast{position:absolute;left:50%;top:18px;translate:-50% 0;z-index:58;padding:10px 15px;border-radius:12px;background:rgba(17,20,28,.95);color:#fff;font-size:13px;font-weight:600;box-shadow:0 8px 30px rgba(0,0,0,.35);max-width:86%;outline:1px solid rgba(255,255,255,.14)}
/* Send: a sheet of the page it is on, so it follows light and dark */
.fmpsend{position:absolute;z-index:46;right:0;top:0;bottom:0;width:min(392px,100%);display:flex;flex-direction:column;background:var(--fm-surface,#fff);color:var(--fm-text,#111827);box-shadow:-20px 0 60px rgba(0,0,0,.32);font:400 14px/1.45 Montserrat,Inter,"Segoe UI",system-ui,sans-serif;outline:0}
.fmpsend *{box-sizing:border-box}
.fmpsend[data-foot]{top:auto;left:0;width:100%;max-height:92%;border-radius:18px 18px 0 0;padding-bottom:env(safe-area-inset-bottom,0px)}
.fmpsend-head{display:flex;align-items:center;padding:14px 12px 8px 20px}
.fmpsend-head h2{margin:0;font:inherit;font-size:17px;font-weight:700}
.fmpsend-x{margin-left:auto;width:40px;height:40px;display:grid;place-items:center;border:0;border-radius:10px;background:transparent;color:var(--fm-text-2,#5b6472);cursor:pointer}
.fmpsend-x:hover{background:var(--fm-hover,rgba(127,127,127,.12))}
.fmpsend svg{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.fmpsend-x svg,.fmpsend-ways svg,.fmpsend-btn svg{width:18px;height:18px;flex:none}
.fmpsend-body{padding:6px 20px 20px;overflow:auto;display:flex;flex-direction:column;gap:14px}
.fmpsend-ways{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;padding:3px;border-radius:12px;background:var(--fm-surface-2,#f1f3f6)}
.fmpsend-ways button{display:flex;align-items:center;justify-content:center;gap:7px;height:40px;border:0;border-radius:9px;background:transparent;color:var(--fm-text-2,#5b6472);font:inherit;font-size:13.5px;font-weight:600;cursor:pointer}
.fmpsend-ways button[aria-checked=true]{background:var(--fm-surface,#fff);color:var(--fm-text,#111827);box-shadow:0 1px 4px rgba(0,0,0,.14)}
.fmpsend label.fmpsend-field{display:grid;gap:5px;font-size:12.5px;font-weight:600;color:var(--fm-text-2,#5b6472)}
.fmpsend-field input,.fmpsend-field select,.fmpsend-field textarea{width:100%;min-height:44px;border:1px solid var(--fm-border,#d9dee6);border-radius:10px;padding:0 12px;background:var(--fm-surface,#fff);color:var(--fm-text,#111827);font:inherit;font-size:16px;font-weight:400}
.fmpsend-field select{padding-right:4px;font-size:15px}
.fmpsend-field textarea{padding:10px 12px;min-height:84px;resize:vertical;line-height:1.4}
.fmpsend-field :is(input,select,textarea):focus-visible,.fmpsend button:focus-visible{outline:2.5px solid var(--primary-readable,#1f6feb);outline-offset:1px}
.fmpsend-two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.fmpsend-check{display:flex;align-items:center;gap:10px;min-height:32px;font-weight:550;cursor:pointer}
.fmpsend-check input{width:19px;height:19px;accent-color:var(--fm-primary,var(--primary,#1f6feb));margin:0}
.fmpsend-btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;border:0;border-radius:12px;background:var(--fm-primary,var(--primary,#1f6feb));color:var(--on-primary,#fff);font:inherit;font-size:15px;font-weight:700;cursor:pointer}
.fmpsend-btn[data-quiet]{background:var(--fm-surface-2,#f1f3f6);color:var(--fm-text,#111827)}
.fmpsend-btn:disabled{opacity:.55;cursor:default}
.fmpsend-qr{display:grid;place-items:center;padding:16px;border-radius:14px;background:#fff;border:1px solid var(--fm-border,#e3e7ee)}
.fmpsend-qr svg{width:min(218px,60vw);height:auto;fill:initial;stroke:none}
.fmpsend-url{font-size:12.5px;color:var(--fm-text-2,#5b6472);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center}
.fmpsend-error{color:var(--fm-danger,#c62828);font-size:13px;font-weight:600}
.fmpsend-error:empty{display:none}
.fmpsend-sent{display:grid;justify-items:center;gap:10px;padding:18px 0 4px;font-size:16px;font-weight:700}
.fmpsend-sent svg{width:46px;height:46px;padding:10px;border-radius:50%;background:var(--fm-primary,var(--primary,#1f6feb));color:var(--on-primary,#fff)}
`;
  function ensureStyles(doc = document) {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    doc.head.appendChild(style);
  }
  const words = (key, fallback, vars) => {
    let value = root.PlatformLanguage?.text?.('doc-present', key, fallback, vars) ?? fallback;
    for (const [name, replacement] of Object.entries(vars || {})) value = String(value).split(`{${name}}`).join(String(replacement));
    return value;
  };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const EASE = 'cubic-bezier(.2,.7,.2,1)';
  const still = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  /** In one way, and out the same way back. */
  function come(node, frames, duration = 240) { if (!still()) node.animate?.(frames, { duration, easing: EASE, fill: 'backwards' }); }
  function leave(node, frames, done, duration = 190) {
    node.style.pointerEvents = 'none';
    const animation = still() ? null : node.animate?.(frames.slice().reverse(), { duration, easing: EASE, fill: 'forwards' });
    if (animation) animation.finished.then(done, done); else done();
  }
  function trap(event, box) {
    const stops = Array.from(box.querySelectorAll('button,a[href],input,select,textarea')).filter((node) => !node.disabled && node.offsetParent !== null);
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement);
    if (event.shiftKey ? at <= 0 : at === stops.length - 1) { event.preventDefault(); stops[event.shiftKey ? stops.length - 1 : 0].focus(); }
  }

  // --------------------------------------------------------------------- Send
  /**
   * `send.create({ way, to, message, days, access, slide })` answers { url } or throws with what to say. Nothing is
   * written for the person: a text and an email carry their own words.
   */
  function sendSheet(host, send, back) {
    ensureStyles();
    const foot = host.clientWidth < 620, veil = document.createElement('div'), sheet = document.createElement('div');
    veil.className = 'fmdp-veil'; veil.style.zIndex = '45'; veil.dataset.fmdpTool = '';
    sheet.className = 'fmpsend'; sheet.dataset.fmdpTool = ''; sheet.dataset.fmEscape = ''; sheet.tabIndex = -1;
    sheet.toggleAttribute('data-foot', foot);
    sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', words('send', 'Send'));
    const ways = [['link', words('way_link', 'Link'), ICON.link], ['text', words('way_text', 'Text'), ICON.text], ['email', words('way_email', 'Email'), ICON.email]].filter(([id]) => !send.ways || send.ways.includes(id));
    let way = ways[0][0], link = '', busy = false, closed = false;
    const kept = { to: { text: String(arr(send.phones)[0] || ''), email: String(arr(send.emails)[0] || '') }, message: '', days: '30', access: 'choose', slide: false };
    const motion = [{ transform: foot ? 'translateY(100%)' : 'translateX(100%)' }, { transform: 'none' }];
    const read = () => { sheet.querySelectorAll('[data-send]').forEach((input) => { const name = input.dataset.send; if (name === 'to') kept.to[way] = input.value; else kept[name] = input.type === 'checkbox' ? input.checked : input.value; }); };
    function draw(done) {
      const showing = way === 'link' && link;
      sheet.innerHTML = `<div class="fmpsend-head"><h2>${esc(words('send', 'Send'))}</h2><button type="button" class="fmpsend-x" data-do="close" aria-label="${esc(words('close', 'Close'))}">${ICON.close}</button></div><div class="fmpsend-body">
        ${done ? `<div class="fmpsend-sent" role="status">${ICON.done}${esc(words('sent', 'Sent'))}</div>` : `
        ${ways.length > 1 ? `<div class="fmpsend-ways" role="radiogroup" aria-label="${esc(words('send', 'Send'))}">${ways.map(([id, name, icon]) => `<button type="button" role="radio" aria-checked="${id === way}" data-way="${id}">${icon}${esc(name)}</button>`).join('')}</div>` : ''}
        ${showing ? `<div class="fmpsend-qr" role="img" aria-label="${esc(words('qr', 'Code to scan with a phone'))}">${root.FMDocWidgets?.qr?.svg(link, { color: '#111827' }) || ''}</div><div class="fmpsend-url" title="${esc(link)}">${esc(link)}</div>
          <button type="button" class="fmpsend-btn" data-do="copy">${ICON.copy}<span>${esc(words('copy', 'Copy link'))}</span></button>` : `
        ${way === 'link' ? '' : `<label class="fmpsend-field">${esc(way === 'text' ? words('phone', 'Phone number') : words('email', 'Email address'))}<input data-send="to" type="${way === 'text' ? 'tel' : 'email'}" autocomplete="off" value="${esc(kept.to[way])}"></label>
        <label class="fmpsend-field">${esc(words('message', 'Message'))}<textarea data-send="message" rows="3">${esc(kept.message)}</textarea></label>`}
        <div class="fmpsend-two"><label class="fmpsend-field">${esc(words('ends', 'Works for'))}<select data-send="days">${[7, 14, 30, 90].map((days) => `<option value="${days}" ${String(days) === kept.days ? 'selected' : ''}>${esc(words('days', '{n} days', { n: days }))}</option>`).join('')}</select></label>
        <label class="fmpsend-field">${esc(words('they_can', 'They can'))}<select data-send="access"><option value="choose" ${kept.access === 'choose' ? 'selected' : ''}>${esc(words('can_choose', 'Choose and sign'))}</option><option value="view" ${kept.access === 'view' ? 'selected' : ''}>${esc(words('can_view', 'Only look'))}</option></select></label></div>
        ${send.slide ? `<label class="fmpsend-check"><input type="checkbox" data-send="slide" ${kept.slide ? 'checked' : ''}>${esc(words('from_here', 'Open at this slide'))}</label>` : ''}
        <button type="button" class="fmpsend-btn" data-do="send">${esc(way === 'link' ? words('make_link', 'Get the link') : words('send', 'Send'))}</button>`}
        <div class="fmpsend-error" role="alert"></div>`}</div>`;
    }
    const fail = (message) => { const box = sheet.querySelector('.fmpsend-error'); if (box) box.textContent = message; };
    async function go() {
      read();
      const to = way === 'link' ? '' : String(kept.to[way] || '').trim();
      if (way === 'text' && to.replace(/\D/g, '').length < 7) { fail(words('need_phone', 'Enter a phone number.')); sheet.querySelector('[data-send=to]').focus(); return; }
      if (way === 'email' && !/^\S+@\S+\.\S+$/.test(to)) { fail(words('need_email', 'Enter an email address.')); sheet.querySelector('[data-send=to]').focus(); return; }
      if (way === 'text' && !kept.message.trim()) { fail(words('need_message', 'Write a message. The link is added after it.')); sheet.querySelector('[data-send=message]').focus(); return; }
      busy = true;
      sheet.querySelector('[data-do=send]').disabled = true;
      try {
        const made = await send.create({ way, to, message: kept.message.trim(), days: Number(kept.days), access: kept.access, slide: kept.slide ? send.slide : '' });
        if (closed) return;
        if (way === 'link') { link = String(obj(made).url || ''); draw(); sheet.querySelector('[data-do=copy]').focus(); }
        else { draw(true); setTimeout(close, 1300); }
      } catch (error) { if (!closed) { fail(String(error?.message || words('failed', 'That did not go through. Try again.'))); sheet.querySelector('[data-do=send]').disabled = false; } }
      finally { busy = false; }
    }
    function close() {
      if (closed) return;
      closed = true;
      leave(veil, [{ opacity: 0 }, { opacity: 1 }], () => veil.remove());
      leave(sheet, motion, () => sheet.remove());
      (back?.isConnected ? back : host).focus?.({ preventScroll: true });
      send.onClose?.();
    }
    sheet.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.way) { read(); way = button.dataset.way; draw(); sheet.querySelector(`[data-way="${way}"]`)?.focus(); }
      else if (button.dataset.do === 'close') close();
      else if (button.dataset.do === 'send' && !busy) go();
      else if (button.dataset.do === 'copy') { const say = button.querySelector('span'); Promise.resolve(navigator.clipboard?.writeText(link)).then(() => { say.textContent = words('copied', 'Copied'); }, () => {}); }
    });
    sheet.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); close(); } else if (event.key === 'Tab') trap(event, sheet); else if (event.key === 'Enter' && event.target.matches('input:not([type=checkbox])')) go(); });
    veil.addEventListener('click', close);
    draw();
    host.append(veil, sheet);
    come(veil, [{ opacity: 0 }, { opacity: 1 }]);
    come(sheet, motion, 280);
    sheet.focus({ preventScroll: true });
    return { element: sheet, close };
  }

  // -------------------------------------------------------- one player's tools
  function attach(inner) {
    ensureStyles();
    const { el, stage, presenter, play, time, note } = inner, t = inner.t;
    const opts = inner.options;
    let sheet = null; // what is open over the slides: { name, box, close, key }
    /** What stands beside the player (the phone button of the editor) goes while it is covered. */
    const cover = () => el.toggleAttribute('data-covered', !!(dark || sheet));
    let gone = false;

    // ----------------------------------------------------------- slide pictures
    /** A small copy of a slide as it is drawn here, with everything on it there. */
    let pictures = Promise.resolve();
    function shot(page, width, height) {
      const holder = document.createElement('span');
      holder.className = 'fmdp-shot';
      holder.style.cssText = `width:${width}px;height:${height}px`;
      const fill = () => {
        const slide = inner.slide(page.id);
        const from = slide?.placed ? slide.host.querySelector('.fmdoc-root') : null;
        if (!from || gone) return;
        inner.lay(slide);
        const layout = inner.layout(), copy = from.cloneNode(true), end = inner.endState(page), waits = new Set();
        inner.model.walkNodes({ pages: [page] }, (node) => { if (obj(node.props).hidden === true) waits.add(String(node.id)); });
        const canvases = from.querySelectorAll('canvas'), views = Array.from(from.querySelectorAll('[data-fmdp-commands]')), frames = copy.querySelectorAll('[data-fmdp-commands]');
        views.forEach((view, index) => {
          const w = Math.min(420, view.clientWidth || 0), ask = w && typeof view.fmPicture === 'function' ? () => view.fmPicture(w, Math.max(40, Math.round(w * view.clientHeight / Math.max(1, view.clientWidth)))) : null;
          // One after the other: each is a scene of its own.
          if (ask) pictures = pictures.then(ask).then((src) => { if (!src || gone) return; const image = document.createElement('img'); image.src = src; image.alt = ''; image.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain'; frames[index].append(image); }).catch(() => {});
        });
        copy.querySelectorAll('canvas').forEach((canvas, index) => {
          const source = canvases[index];
          let url = '';
          try { url = source.toDataURL('image/webp', 0.6); } catch (e) { /* a picture from elsewhere: left blank */ }
          const image = document.createElement('img');
          image.src = url; image.alt = '';
          image.style.cssText = `${canvas.style.cssText};width:100%;height:100%`;
          canvas.replaceWith(image);
        });
        copy.querySelectorAll('iframe,video,audio,script').forEach((node) => { const poster = node.getAttribute('poster'); if (poster) { const image = document.createElement('img'); image.src = poster; image.style.cssText = 'width:100%;height:100%;object-fit:cover'; node.replaceWith(image); } else node.remove(); });
        [copy, ...copy.querySelectorAll('*')].forEach((node) => {
          const id = node.getAttribute('data-node-id');
          if (id) { const at = end[id]; const hidden = waits.has(id) || !!(at && !at.visible); node.toggleAttribute('data-fmdp-hidden', hidden); node.toggleAttribute('data-fmdp-off', hidden); }
          ['data-node-id', 'data-page-id', 'id', 'tabindex', 'role', 'data-part-action', 'data-fmdp-dim', 'data-fmdp-highlight', 'data-fmdp-wait', 'data-fmdp-commands', 'data-fmdp-on', 'aria-label', 'name'].forEach((name) => node.removeAttribute(name));
        });
        const scale = width / layout.w;
        copy.style.transform = `scale(${scale})`;
        holder.style.background = slide.host.style.background || '';
        holder.replaceChildren(copy);
      };
      holder.fill = () => { if (!holder.filled) { holder.filled = true; const slide = inner.draw(page); if (slide.placed) fill(); else slide.up.then(fill); } };
      return holder;
    }
    const shape = () => { const layout = inner.layout(); return layout.column ? 4 / 3 : layout.h / Math.max(1, layout.w); };

    // ------------------------------------------------------------ sheets
    function openSheet(name, at, label, from) {
      closeSheet();
      const veil = document.createElement('div'), box = document.createElement('div');
      veil.className = 'fmdp-veil'; veil.dataset.fmdpTool = '';
      if (at === 'top') veil.style.background = 'transparent';
      box.className = 'fmdp-sheet'; box.dataset.at = at; box.dataset.fmdpTool = ''; box.tabIndex = -1;
      box.toggleAttribute('data-column', inner.column());
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', label);
      const motion = at === 'side' ? [{ transform: 'translateX(-100%)' }, { transform: 'none' }] : at === 'foot' ? [{ transform: 'translateY(100%)' }, { transform: 'none' }] : [{ opacity: 0, transform: 'translateY(-10px) scale(.96)' }, { opacity: 1, transform: 'none' }];
      const back = from || document.activeElement;
      const mine = { name, box, from };
      mine.close = () => {
        if (sheet !== mine) return;
        sheet = null; cover();
        from?.setAttribute('aria-expanded', 'false');
        leave(veil, [{ opacity: 0 }, { opacity: 1 }], () => veil.remove());
        leave(box, motion, () => box.remove());
        if (back?.isConnected && back !== document.body && back.offsetParent !== null) back.focus({ preventScroll: true });
        // A button in a bar that has gone away takes no focus: the player has the keys then.
        if (!el.contains(document.activeElement) || box.contains(document.activeElement)) el.focus({ preventScroll: true });
      };
      veil.addEventListener('click', mine.close);
      sheet = mine; cover();
      from?.setAttribute('aria-expanded', 'true');
      el.append(veil, box);
      come(veil, [{ opacity: 0 }, { opacity: 1 }]);
      come(box, motion, 260);
      return mine;
    }
    function closeSheet() { sheet?.close(); }

    // --------------------------------------------------------- the slide menu
    const wordsOn = new Map();
    function textOf(page) {
      if (!wordsOn.has(page)) {
        const parts = [page.name, page.section];
        inner.model.walkNodes({ pages: [page] }, (node) => {
          if (node.type !== 'text') return;
          (function walk(value) { if (!value) return; if (Array.isArray(value)) value.forEach(walk); else if (typeof value === 'object') { if (typeof value.text === 'string') parts.push(value.text); Object.entries(value).forEach(([key, entry]) => { if (key !== 'text' && entry && typeof entry === 'object') walk(entry); }); } })(node.props?.blocks || node.blocks);
        });
        wordsOn.set(page, parts.filter(Boolean).join(' ').toLowerCase());
      }
      return wordsOn.get(page);
    }
    function menu(from) {
      if (sheet?.name === 'menu') { closeSheet(); return; }
      const column = inner.column(), made = openSheet('menu', column ? 'foot' : 'side', t('slides', 'Slides'), from), box = made.box;
      // A slide that only asks for a choice this estimate does not have is passed over, and is no place to go to.
      const turned = inner.pages(), all = (presenter ? inner.every() : turned).filter((page) => { const index = turned.findIndex((entry) => entry.id === page.id); return index < 0 || !inner.skipped(index); });
      box.innerHTML = `<div class="fmdp-sheet-head">${all.length > 6 ? `<label class="fmdp-find">${ICON.find}<input type="search" placeholder="${esc(t('find', 'Find a slide'))}" aria-label="${esc(t('find', 'Find a slide'))}" enterkeyhint="search"></label>` : `<h2>${esc(t('slides', 'Slides'))}</h2>`}<button type="button" class="fmdp-btn" data-close aria-label="${esc(t('close', 'Close'))}">${ICON.close}</button></div><div class="fmdp-slides"></div>`;
      const list = box.querySelector('.fmdp-slides'), find = box.querySelector('input');
      const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => entries.forEach((entry) => { if (entry.isIntersecting) { seen.unobserve(entry.target); entry.target.fill(); } }), { root: list, rootMargin: '240px 0px' }) : null;
      const sections = inner.sections();
      const width = () => { const columns = getComputedStyle(list).gridTemplateColumns.split(' '); return Math.floor(parseFloat(columns[0]) || 150); };
      const cards = new Map();
      function drawList() {
        const wanted = String(find?.value || '').trim().toLowerCase().split(/\s+/).filter(Boolean), kept = inner.keptBack(), shown = inner.pages(), now = inner.position().page_id;
        const w = width(), h = Math.round(w * shape()), held = document.activeElement;
        list.replaceChildren();
        let section = null;
        const hits = all.filter((page) => wanted.every((word) => `${textOf(page)} ${String(sections.get(page.id) || '').toLowerCase()}`.includes(word)));
        hits.forEach((page) => {
          const name = sections.get(page.id) || '';
          if (name !== section) { section = name; if (name) { const head = document.createElement('h3'); head.className = 'fmdp-part'; head.textContent = name; list.append(head); } }
          const at = shown.indexOf(page), out = at < 0;
          let card = cards.get(page.id);
          if (!card) {
            card = document.createElement('div');
            card.className = 'fmdp-card';
            const go = document.createElement('button');
            go.type = 'button'; go.dataset.go = page.id;
            const picture = shot(page, w, h), label = document.createElement('span');
            label.className = 'fmdp-name';
            go.append(picture, label);
            card.append(go);
            if (presenter && presenter.onKeepBack) { const keep = document.createElement('button'); keep.type = 'button'; keep.className = 'fmdp-keep'; keep.dataset.keep = page.id; card.append(keep); }
            cards.set(page.id, card);
            if (seen) seen.observe(picture); else picture.fill();
          }
          card.toggleAttribute('data-now', page.id === now);
          card.toggleAttribute('data-kept', out);
          const label = page.name || t('slide_n', 'Slide {n}', { n: at + 1 });
          card.querySelector('.fmdp-name').innerHTML = `${out ? '' : `<b>${at + 1}</b>`}${esc(label)}`;
          card.firstElementChild.setAttribute('aria-label', `${out ? '' : at + 1 + '. '}${label}`);
          if (page.id === now) card.firstElementChild.setAttribute('aria-current', 'true'); else card.firstElementChild.removeAttribute('aria-current');
          const keep = card.querySelector('.fmdp-keep');
          if (keep) {
            const always = page.hidden === true, locked = page.locked === true && !presenter.mayUnlock;
            keep.disabled = always || locked;
            keep.innerHTML = locked ? ICON.lock : out ? ICON.shut : ICON.eye;
            keep.title = locked ? t('locked', 'Locked: always shown') : always ? t('hidden_always', 'Hidden in the presentation') : out ? t('show_again', 'Show this slide') : t('keep_back', 'Hide for this customer');
            keep.setAttribute('aria-label', keep.title);
            keep.setAttribute('aria-pressed', String(out));
          }
          list.append(card);
        });
        if (!hits.length) { const none = document.createElement('p'); none.className = 'fmdp-none'; none.textContent = t('none_found', 'No slide has that'); list.append(none); }
        // Drawing the list again, or a button that is now off, must not let go of the keys: Escape still closes.
        if (held && held !== find && !(box.contains(document.activeElement) && !document.activeElement.disabled)) { held.focus?.({ preventScroll: true }); if (!box.contains(document.activeElement)) box.focus({ preventScroll: true }); }
      }
      drawList();
      list.querySelector('[data-now]')?.scrollIntoView({ block: 'center' });
      find?.addEventListener('input', drawList);
      made.redraw = drawList;
      box.addEventListener('click', (event) => {
        if (event.target.closest('[data-close]')) { closeSheet(); return; }
        const keep = event.target.closest('[data-keep]'), go = event.target.closest('[data-go]');
        if (keep) keepBack(keep.dataset.keep).then(drawList);
        else if (go) {
          // A slide kept back can still be shown when the rep means it: it is back from then on.
          const id = go.dataset.go, open = () => { closeSheet(); inner.showPage(id); el.focus({ preventScroll: true }); };
          if (inner.pages().some((page) => page.id === id)) open();
          else if (presenter?.onKeepBack && inner.keptBack().has(id)) keepBack(id).then(open);
        }
      });
      box.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); closeSheet(); return; }
        if (event.key === 'Tab') { trap(event, box); return; }
        if (event.key === 'Enter' && event.target === find) { event.preventDefault(); list.querySelector('[data-go]')?.click(); return; }
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: Math.max(1, getComputedStyle(list).gridTemplateColumns.split(' ').length), ArrowUp: -Math.max(1, getComputedStyle(list).gridTemplateColumns.split(' ').length) }[event.key];
        if (!step || (event.target === find && event.key !== 'ArrowDown')) return;
        const all = Array.from(list.querySelectorAll('[data-go]')), at = all.indexOf(document.activeElement);
        event.preventDefault();
        all[Math.max(0, Math.min(all.length - 1, at < 0 ? 0 : at + step))]?.focus();
      });
      (matchMedia('(hover: hover)').matches && find ? find : list.querySelector('[data-now]>button') || box).focus({ preventScroll: true });
    }
    async function keepBack(id) {
      const before = Array.from(inner.keptBack()), now = before.includes(id) ? before.filter((entry) => entry !== id) : [...before, id];
      inner.keep(now);
      try { const answer = await presenter.onKeepBack(now, id); if (Array.isArray(answer)) inner.keep(answer); } catch (error) { inner.keep(before); toast(String(error?.message || t('not_saved', 'That could not be saved.'))); }
    }

    // --------------------------------------------------------------- the menu
    const mouse = () => matchMedia('(pointer: fine)').matches;
    function more(from) {
      if (sheet?.name === 'more') { closeSheet(); return; }
      const own = [
        presenter && ['draw', ICON.pen, t('draw', 'Draw'), 'D', draw],
        presenter && ['pointer', ICON.pointer, t('pointer', 'Pointer'), 'L', pointer],
        presenter && ['black', ICON.black, t('black', 'Black screen'), 'B', black],
        presenter && mouse() && ['notes', ICON.notes, t('notes', 'Notes and next slide'), '', notes],
        presenter?.send && ['send', ICON.send, t('send_menu', 'Send…'), '', send],
        document.fullscreenEnabled && ['full', ICON.full, document.fullscreenElement ? t('full_leave', 'Leave full screen') : t('full', 'Full screen'), 'F', inner.fullscreen],
        ['restart', ICON.restart, t('restart', 'Start over'), 'Home', () => inner.goTo(0, 0)]
      ].filter(Boolean);
      const host = arr(opts().actions).map((action, index) => [`host-${index}`, action.icon || '', String(action.label || ''), '', () => action.run?.(inner.position())]);
      const list = [...own, ...(host.length ? [null, ...host] : []), ...(inner.canLeave() ? [null, ['close', ICON.close, t('close', 'Close'), 'Esc', inner.exit]] : [])];
      const made = openSheet('more', inner.column() ? 'foot' : 'top', t('more', 'More'), from), box = made.box;
      box.setAttribute('role', 'menu');
      box.innerHTML = `<div class="fmdp-list">${list.map((item) => (item ? `<button type="button" class="fmdp-item" role="menuitem" data-item="${item[0]}">${item[1]}<span>${esc(item[2])}</span>${item[3] && mouse() ? `<kbd>${esc(item[3])}</kbd>` : ''}</button>` : '<hr>')).join('')}</div>`;
      box.addEventListener('click', (event) => { const item = list.find((entry) => entry && entry[0] === event.target.closest('[data-item]')?.dataset.item); if (!item) return; closeSheet(); item[4](); });
      box.addEventListener('keydown', (event) => {
        event.stopPropagation();
        const all = Array.from(box.querySelectorAll('.fmdp-item')), at = all.indexOf(document.activeElement);
        if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); closeSheet(); }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); all[(at + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus(); }
      });
      box.querySelector('.fmdp-item')?.focus({ preventScroll: true });
    }
    function send() { if (presenter?.send) sender = sendSheet(el, Object.assign({}, presenter.send, { slide: inner.position().page_id, onClose: () => { sender = null; } }), el); }
    let sender = null;
    function toast(message) {
      const box = document.createElement('div');
      box.className = 'fmdp-toast'; box.setAttribute('role', 'status'); box.textContent = message;
      const motion = [{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }];
      el.append(box);
      come(box, motion);
      setTimeout(() => leave(box, motion, () => box.remove()), 2600);
    }

    // ---------------------------------------------------------------- drawing
    /** What was drawn, per slide and per layout: the column is another picture than the slide. */
    const ink = new Map();
    let drawing = null; // { bar, tool, color, erasing }
    let stroke = null;
    const fingers = new Map();
    const inkKey = (slide) => `${slide.id}|${inner.column() ? 'column' : 'slide'}`;
    function inkOf(slide) {
      const key = inkKey(slide);
      if (!ink.has(key)) ink.set(key, { strokes: [], undo: [] });
      return ink.get(key);
    }
    /** The sheet of glass over a slide, in the units the slide is laid out in. */
    function glass(slide) {
      const layout = inner.layout(), scale = layout.column ? layout.zoom : layout.scale;
      let layer = slide.host.querySelector(':scope > .fmdp-ink');
      if (!layer) { layer = document.createElementNS(NS, 'svg'); layer.setAttribute('class', 'fmdp-ink'); layer.setAttribute('aria-hidden', 'true'); slide.host.append(layer); }
      const w = layout.w, h = layout.column ? Math.max(layout.h, slide.host.querySelector('.fmdoc-root')?.offsetHeight || 0) : layout.h;
      layer.style.width = `${w}px`; layer.style.height = `${h}px`;
      layer.setAttribute('viewBox', `0 0 ${(w / scale).toFixed(2)} ${(h / scale).toFixed(2)}`);
      return layer;
    }
    function line(points) {
      if (points.length < 3) { const [a, b = a] = points; return `M${a[0]} ${a[1]}L${b[0] + (a === b ? 0.1 : 0)} ${b[1]}`; }
      let d = `M${points[0][0]} ${points[0][1]}`;
      for (let index = 1; index < points.length - 1; index += 1) { const [x, y] = points[index], [nx, ny] = points[index + 1]; d += `Q${x} ${y} ${((x + nx) / 2).toFixed(1)} ${((y + ny) / 2).toFixed(1)}`; }
      const last = points[points.length - 1];
      return `${d}L${last[0]} ${last[1]}`;
    }
    function pathOf(entry) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', line(entry.points)); path.setAttribute('stroke', entry.color); path.setAttribute('stroke-width', String(entry.width));
      if (entry.tool === 'marker') path.setAttribute('data-marker', '');
      return path;
    }
    function drawInk(slide) {
      const has = ink.get(inkKey(slide));
      if (!has?.strokes.length && !slide.host.querySelector(':scope > .fmdp-ink')) return;
      glass(slide).replaceChildren(...arr(has?.strokes).map(pathOf));
      drawBar();
    }
    function pointAt(event, layer) {
      const box = layer.getBoundingClientRect(), view = layer.viewBox.baseVal;
      return [Number(((event.clientX - box.left) / box.width * view.width).toFixed(1)), Number(((event.clientY - box.top) / box.height * view.height).toFixed(1))];
    }
    function eraseAt(slide, point, reach) {
      const has = inkOf(slide), hit = has.strokes.find((entry) => entry.points.some(([x, y], index) => {
        const [px, py] = entry.points[index - 1] || [x, y], dx = x - px, dy = y - py, long = dx * dx + dy * dy, at = long ? Math.max(0, Math.min(1, ((point[0] - px) * dx + (point[1] - py) * dy) / long)) : 0;
        return Math.hypot(point[0] - px - dx * at, point[1] - py - dy * at) <= reach + entry.width / 2;
      }));
      if (!hit) return;
      const index = has.strokes.indexOf(hit);
      has.strokes.splice(index, 1);
      has.undo.push(() => has.strokes.splice(index, 0, hit));
      drawInk(slide);
    }
    function undo() { const slide = inner.current(), step = slide && inkOf(slide).undo.pop(); if (step) { step(); drawInk(slide); } }
    function draw() {
      if (drawing) { stopDrawing(); return; }
      if (inner.popupOpen()) return;
      stopPointing();
      const bar = document.createElement('div');
      bar.className = 'fmdp-draw'; bar.dataset.fmdpTool = '';
      bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', t('draw', 'Draw'));
      const tool = (id, icon, name) => `<button type="button" class="fmdp-btn" data-ink="${id}" title="${esc(name)}" aria-label="${esc(name)}">${icon}</button>`;
      bar.innerHTML = `${tool('pen', ICON.pen, t('pen', 'Pen'))}${tool('marker', ICON.marker, t('marker', 'Highlighter'))}${tool('erase', ICON.erase, t('erase', 'Eraser'))}<span class="fmdp-sep"></span>${COLORS.slice(0, inner.column() && el.clientWidth < 460 ? 4 : 5).map(([color, id, name]) => `<button type="button" class="fmdp-ink-color" role="radio" data-color="${color}" style="--ink:${color}" title="${esc(t(`color_${id}`, name))}" aria-label="${esc(t(`color_${id}`, name))}"><i></i></button>`).join('')}<span class="fmdp-sep"></span>${tool('undo', ICON.undo, t('undo', 'Undo'))}${presenter?.onSaveDrawing ? tool('save', ICON.save, t('save_picture', 'Save to the project')) : ''}${tool('done', ICON.done, t('done', 'Done'))}`;
      drawing = { bar, tool: 'pen', color: COLORS[0][0] };
      el.setAttribute('data-drawing', '');
      el.removeAttribute('data-controls');
      el.append(bar);
      come(bar, [{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }]);
      bar.addEventListener('click', (event) => {
        const color = event.target.closest('[data-color]')?.dataset.color, id = event.target.closest('[data-ink]')?.dataset.ink;
        if (color) { drawing.color = color; if (drawing.tool === 'erase') drawing.tool = 'pen'; }
        else if (id === 'undo') undo();
        else if (id === 'done') { stopDrawing(); return; }
        else if (id === 'save') save();
        else if (id) drawing.tool = id;
        drawBar();
      });
      drawBar();
    }
    function drawBar() {
      if (!drawing) return;
      const slide = inner.current(), has = slide ? inkOf(slide) : { strokes: [], undo: [] };
      drawing.bar.querySelectorAll('[data-ink]').forEach((button) => {
        const id = button.dataset.ink;
        if (['pen', 'marker', 'erase'].includes(id)) button.setAttribute('aria-pressed', String(drawing.tool === id));
        if (id === 'undo') button.disabled = !has.undo.length;
        if (id === 'save') button.disabled = !has.strokes.length || drawing.saving === true;
      });
      drawing.bar.querySelectorAll('[data-color]').forEach((button) => button.setAttribute('aria-checked', String(button.dataset.color === drawing.color)));
    }
    async function save() {
      const slide = inner.current(), has = inkOf(slide), layout = inner.layout(), layer = glass(slide), view = layer.viewBox.baseVal;
      if (!has.strokes.length || drawing?.saving) return;
      const mine = drawing;
      mine.saving = true; drawBar();
      try {
        const answer = await presenter.onSaveDrawing({ page_id: slide.id, layout: layout.column ? 'column' : 'slide', width: Math.round(view.width), height: Math.round(view.height), strokes: has.strokes.map(({ tool, color, width, points }) => ({ tool, color, width, points })) });
        toast(obj(answer).waiting ? t('saved_later', 'Saved. It goes to the project when there is a connection.') : t('saved_picture', 'Saved to the project'));
      } catch (error) { toast(String(error?.message || t('not_saved', 'That could not be saved.'))); }
      mine.saving = false; drawBar();
    }
    function stopDrawing() {
      if (!drawing) return false;
      const { bar } = drawing;
      drawing = null; stroke = null; fingers.clear();
      el.removeAttribute('data-drawing');
      leave(bar, [{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], () => bar.remove());
      el.focus({ preventScroll: true });
      return true;
    }

    // ---------------------------------------------------------------- pointer
    let pointing = null;
    function pointer() {
      if (pointing) { stopPointing(); return; }
      stopDrawing();
      const dot = document.createElement('div');
      dot.className = 'fmdp-dot';
      el.append(dot);
      pointing = { dot };
      el.setAttribute('data-pointing', '');
      el.removeAttribute('data-controls');
    }
    function movePointer(event) { const box = el.getBoundingClientRect(); pointing.dot.style.transform = `translate(${event.clientX - box.left}px,${event.clientY - box.top}px)`; pointing.dot.setAttribute('data-on', ''); }
    function stopPointing() {
      if (!pointing) return false;
      const { dot } = pointing;
      pointing = null;
      el.removeAttribute('data-pointing');
      dot.removeAttribute('data-on');
      setTimeout(() => dot.remove(), 180);
      return true;
    }

    // ------------------------------------------------------------ black screen
    let dark = null;
    function black() {
      if (dark) {
        const layer = dark;
        dark = null; cover();
        leave(layer, [{ opacity: 0 }, { opacity: 1 }], () => layer.remove(), 260);
        return;
      }
      dark = document.createElement('div');
      dark.className = 'fmdp-black'; dark.dataset.fmdpTool = ''; cover();
      dark.setAttribute('role', 'button'); dark.setAttribute('aria-label', t('black_off', 'Show the slide again'));
      dark.addEventListener('click', black);
      el.append(dark);
      come(dark, [{ opacity: 0 }, { opacity: 1 }], 260);
    }

    // ----------------------------------------------- notes on the rep's screen
    let desk = null;
    async function notes() {
      if (desk && !desk.win.closed) { desk.win.focus(); return; }
      let screens = null;
      try { if (root.screen?.isExtended && root.getScreenDetails) screens = await root.getScreenDetails(); } catch (e) { /* not allowed: one window as usual */ }
      const here = screens?.currentScreen, other = screens?.screens.find((screen) => screen !== here);
      const win = root.open('', 'fmdp-notes', here ? `left=${here.availLeft + 40},top=${here.availTop + 40},width=${Math.min(1100, here.availWidth - 80)},height=${Math.min(720, here.availHeight - 80)}` : 'width=1000,height=660');
      if (!win) { toast(t('notes_blocked', 'The browser blocked the notes window.')); return; }
      const doc = win.document;
      doc.open(); doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'); doc.close();
      doc.title = t('notes', 'Notes and next slide');
      document.querySelectorAll('style,link[rel=stylesheet]').forEach((node) => { const copy = node.cloneNode(true); if (copy.href) copy.href = node.href; doc.head.append(copy); });
      const style = doc.createElement('style');
      style.textContent = 'html,body{margin:0;height:100%;overflow:hidden}body{background:#10131a!important;color:#eef1f6;font:15px/1.5 Montserrat,"Segoe UI",system-ui,sans-serif}.n{position:relative;display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;gap:16px 20px;height:100%;padding:18px;box-sizing:border-box}.n small{display:block;margin-bottom:7px;font-size:12px;font-weight:700;color:#98a2b3}.n .t{white-space:pre-wrap;overflow:auto;font-size:19px;line-height:1.55}.n footer{grid-column:1/-1;display:flex;align-items:center;gap:10px;font-variant-numeric:tabular-nums}.n footer .c{margin-left:auto;font-size:22px;font-weight:700}.n footer button{min-width:64px;height:48px;border:0;border-radius:12px;background:#252b37;color:#fff;font:inherit;font-weight:700;cursor:pointer}.n footer button:hover{background:#323a49}.n svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;vertical-align:middle}';
      doc.head.append(style);
      const body = doc.createElement('div');
      body.className = 'n fmdp';
      body.style.cssText = 'background:transparent;overflow:visible';
      body.innerHTML = `<div data-now></div><div data-next></div><div class="t" data-notes style="grid-column:1/-1"></div><footer><button type="button" data-do="back" aria-label="${esc(t('back', 'Back'))}">${inner.ICON.back}</button><span data-at></span><button type="button" data-do="next" aria-label="${esc(t('next', 'Next'))}">${inner.ICON.next}</button><span class="c" data-clock></span></footer>`;
      doc.body.append(body);
      const began = Date.now();
      // The clock is the notes window's own: it rests when that window cannot be seen, and goes with it.
      const clock = body.querySelector('[data-clock]');
      const tick = () => { const s = Math.floor((Date.now() - began) / 1000); clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; win.setTimeout(tick, 1000 - (Date.now() - began) % 1000); };
      tick();
      win.addEventListener('pagehide', () => { if (desk?.win === win) desk = null; });
      desk = { win, body };
      body.addEventListener('click', (event) => { const what = event.target.closest('[data-do]')?.dataset.do; if (what) inner[what](); });
      doc.addEventListener('keydown', (event) => { const key = event.key; if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(key)) { event.preventDefault(); inner.next(); } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(key)) { event.preventDefault(); inner.back(); } else if (key === 'b' || key === 'B' || key === '.') black(); else if (key === 'Escape') win.close(); });
      if (other && !document.fullscreenElement) (opts().fullscreenEl || el).requestFullscreen?.({ screen: other }).catch(() => {});
      drawDesk();
    }
    function drawDesk() {
      if (!desk || desk.win.closed) return;
      const pages = inner.pages(), at = inner.position(), W = desk.win.innerWidth || 1000;
      const put = (name, page, width, label) => {
        const host = desk.body.querySelector(`[data-${name}]`);
        host.innerHTML = `<small>${esc(label)}</small>`;
        if (!page) return;
        const picture = shot(page, Math.round(width), Math.round(width * shape()));
        host.append(picture);
        picture.fill();
      };
      put('now', pages[at.page], Math.min((W - 56) * 0.6, (desk.win.innerHeight * 0.5) / shape()), pages[at.page]?.name || '');
      const next = pages[at.page + 1];
      put('next', next, Math.min((W - 56) * 0.39, (desk.win.innerHeight * 0.36) / shape()), next ? t('next_is', 'Next: {name}', { name: next.name || at.page + 2 }) : t('last_slide', 'Last slide'));
      desk.body.querySelector('[data-notes]').textContent = String(pages[at.page]?.notes || '');
      desk.body.querySelector('[data-at]').textContent = `${at.page + 1} / ${at.pages}`;
    }

    // ------------------------------------------------------ what the player asks
    const inStage = (event) => stage.contains(event.target) && !event.target.closest?.('[data-fmdp-tool],.fmdp-top,.fmdp-thumb');
    const drawn = new Set();
    return {
      menu, more, draw, pointer, black, notes, send,
      busy: () => !!sheet || !!drawing,
      down(event) {
        if (dark || !inStage(event)) return false;
        if (pointing && event.pointerType !== 'mouse') { movePointer(event); return true; }
        if (!drawing) return false;
        if (event.pointerType !== 'mouse') fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (fingers.size > 1) { // two fingers move the slide, they do not draw
          if (stroke) { stroke.path?.remove(); stroke = null; }
          if (inner.column()) return true;
          return false;
        }
        const slide = inner.current();
        if (!slide) return true;
        const layer = glass(slide), point = pointAt(event, layer);
        try { el.setPointerCapture(event.pointerId); } catch (e) { /* the pointer is already gone */ }
        if (drawing.tool === 'erase') { stroke = { id: event.pointerId, slide, layer, erase: true }; eraseAt(slide, point, 10); return true; }
        const entry = { tool: drawing.tool, color: drawing.color, width: drawing.tool === 'marker' ? 22 : 4.5, points: [point] };
        const path = pathOf(entry);
        layer.append(path);
        stroke = { id: event.pointerId, slide, layer, entry, path };
        return true;
      },
      move(event) {
        if (pointing && (event.pointerType === 'mouse' || event.buttons || event.pressure)) { movePointer(event); return event.pointerType !== 'mouse'; }
        if (!drawing) return false;
        if (fingers.has(event.pointerId)) {
          const before = fingers.get(event.pointerId);
          fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (fingers.size > 1) { if (!inner.column()) return false; const slide = inner.current(); if (slide) slide.host.scrollTop -= (event.clientY - before.y) / fingers.size; return true; }
        }
        if (!stroke || stroke.id !== event.pointerId) return !!stroke;
        const events = event.getCoalescedEvents?.() || [];
        (events.length ? events : [event]).forEach((one) => {
          const point = pointAt(one, stroke.layer);
          if (stroke.erase) { eraseAt(stroke.slide, point, 10); return; }
          const last = stroke.entry.points[stroke.entry.points.length - 1];
          if (Math.hypot(point[0] - last[0], point[1] - last[1]) >= 1.5) stroke.entry.points.push(point);
        });
        if (!stroke.erase) stroke.path.setAttribute('d', line(stroke.entry.points));
        return true;
      },
      up(event) {
        const many = fingers.size > 1;
        fingers.delete(event.pointerId);
        if (pointing) { if (event.pointerType !== 'mouse') { pointing.dot.removeAttribute('data-on'); return true; } return false; }
        if (!drawing) return false;
        if (many) return inner.column();
        if (!stroke || stroke.id !== event.pointerId) return true;
        const done = stroke;
        stroke = null;
        if (!done.erase) {
          const has = inkOf(done.slide);
          has.strokes.push(done.entry);
          has.undo.push(() => { const at = has.strokes.indexOf(done.entry); if (at >= 0) has.strokes.splice(at, 1); });
          if (!drawn.has(done.slide.id)) { drawn.add(done.slide.id); note('draw'); }
        }
        drawBar();
        return true;
      },
      key(event) {
        if (event.target.closest?.('[data-fmdp-tool]') && !drawing) return false;
        if (dark) { event.preventDefault(); black(); return true; }
        if (drawing) {
          if (event.key === 'Escape') { event.preventDefault(); stopDrawing(); return true; }
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return true; }
          if (event.target.closest?.('.fmdp-draw') && ['Enter', ' ', 'Tab'].includes(event.key)) return true;
          if (event.key.toLowerCase() === 'e') { drawing.tool = 'erase'; drawBar(); return true; }
        }
        if (pointing && event.key === 'Escape') { event.preventDefault(); stopPointing(); return true; }
        return false;
      },
      /** The slide on the screen changed. */
      navigated() { const slide = inner.current(); if (slide?.placed) drawInk(slide); drawBar(); if (sheet?.name === 'menu') sheet.redraw?.(); drawDesk(); },
      laid(slide) { drawInk(slide); },
      /** The screen was turned or resized, or the slide zoomed. */
      moved() { if (sheet && sheet.box.hasAttribute('data-column') !== inner.column()) closeSheet(); if (drawing && drawing.column !== undefined && drawing.column !== inner.column()) stopDrawing(); if (drawing) drawing.column = inner.column(); },
      toast,
      over: () => !!(dark || sender || sheet || drawing || pointing),
      /** Put away the one thing that is on top. */
      dismiss() {
        if (dark) black(); else if (sender) sender.close(); else if (sheet) closeSheet(); else if (drawing) stopDrawing(); else if (pointing) stopPointing(); else return false;
        return true;
      },
      closeAll() { closeSheet(); stopDrawing(); stopPointing(); if (dark) black(); sender?.close(); },
      destroy() { gone = true; try { desk?.win.close(); } catch (e) { /* already closed */ } sheet = null; }
    };
  }

  root.FMPresentTools = { attach, sendSheet };
})(typeof window !== 'undefined' ? window : globalThis);

/**
 * Team (docs/architecture/feed-views.md, "Team"): the posts people write for each other and the few made by themselves,
 * pinned ones first. The same page in Views, the Photos app, a project, a contact, a widget and the assistant.
 *
 * Beside what every host gives (view-kinds.js), this reads: `host.post`, a post to show first with its comments open;
 * `host.draft` ({ text, project_id, media_ids, mention_user_ids }), what the box starts with; `host.only: 'composer'`,
 * the box alone, for a draft the person sends; `host.settings: false`, no gear.
 *
 * A post and a comment are one thing drawn in parts: a change redraws the part that changed and nothing else, so what
 * someone is reading, typing or playing stays. Writing is team-compose.js, loaded with the first press.
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || V.has('team')) return;
  const { esc, text, arr, el, L, reduced } = V;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const files = (...list) => window.FirstMateEmbeddableApps?.ensureFiles?.(list) || Promise.resolve();
  const need = (ready, ...list) => ready() ? Promise.resolve() : files(...list);
  const feed = () => window.ChannelsAPI.feed;
  const fa = (icon) => `<i class="fas ${icon}" aria-hidden="true"></i>`;
  const say = (words, ok = true) => window.PlatformUI?.showToast?.(words, '', ok);
  const EASE = 'cubic-bezier(.2,.8,.2,1)';
  const QUICK = ['👍', '❤️', '🎉', '😂', '👏', '🙏'];

  const STYLES = `
.fmvk-team .fmvk-scroll{overflow-anchor:none}
.vkt-page{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;width:min(640px,100%);margin:0 auto;padding-top:14px}
.vkt-list{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0}
.vkt-post,.vkt-write{min-width:0;border:1px solid var(--vk-line);border-radius:16px;background:var(--vk-surface)}
.vkt-post{padding:14px 16px 10px}
.vkt-write{padding:10px 12px}
.vkt-open{display:flex;align-items:center;gap:10px;min-width:0}
.vkt-line{flex:1;min-width:0;height:38px;padding:0 6px;border:0;border-radius:10px;background:none;color:var(--vk-muted);font:inherit;font-size:15px;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:text}
.vkt-line.has{color:inherit}
.vkt-face{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:50%;overflow:hidden;color:#fff;font-size:13px;font-weight:700;letter-spacing:.02em}
.vkt-face img{width:100%;height:100%;object-fit:cover}
.vkt-face.is-auto{background:color-mix(in srgb,var(--primary,#d93025) 11%,var(--vk-surface));color:var(--primary-readable,var(--primary,#d93025));font-size:15px}
.vkt-head{display:flex;align-items:center;gap:10px;min-width:0}
.vkt-who{flex:1;min-width:0;line-height:1.3}
.vkt-who b{font-weight:700;overflow-wrap:anywhere}
.vkt-who small{display:block;color:var(--vk-muted);font-size:12.5px;overflow-wrap:anywhere}
.vkt-link{border-radius:4px;overflow-wrap:anywhere;cursor:pointer}
.vkt-link:hover{text-decoration:underline;color:var(--vk-text)}
b .vkt-link,.vkt-said .vkt-link{font-weight:700}
.vkt-said{overflow-wrap:anywhere}
.vkt-pinned{flex:none;color:var(--primary-readable,var(--primary,#d93025));font-size:12px;font-weight:700;display:inline-flex;gap:5px;align-items:center}
.vkt-btn{display:grid;place-items:center;flex:none;width:34px;height:34px;padding:0;border:0;border-radius:10px;background:none;color:var(--vk-muted,var(--fm-text-3,#667085));font-size:15px;cursor:pointer;transition:background .14s,color .14s}
.vkt-btn:hover,.vkt-btn[aria-expanded=true]{background:var(--vk-hover,var(--fm-hover,#f2f4f7));color:var(--vk-text,var(--fm-text,#101828))}
.vkt-head .vkt-btn{margin:-4px -7px -4px -4px}
.vkt-text{margin-top:9px;font-size:15px;line-height:1.5;overflow-wrap:anywhere}
.vkt-text:empty,[data-part]:empty{display:none}
.vkt-text>div{min-height:1em}
.vkt-text a{color:var(--primary-readable,var(--primary,#d93025))}
.vkt-text :is(ul,ol){margin:4px 0;padding-left:22px}
.vkt-text blockquote{margin:6px 0;padding-left:12px;border-left:3px solid var(--vk-line);color:var(--vk-muted)}
.vkt-text pre{margin:6px 0;padding:10px;border-radius:8px;background:var(--fm-surface-3,#f2f4f7);overflow:auto}
.vkt-text table{display:block;max-width:100%;overflow:auto;border-collapse:collapse}.vkt-text :is(td,th){padding:4px 8px;border:1px solid var(--vk-line)}
.vkt-text.is-long{max-height:15em;overflow:hidden;-webkit-mask:linear-gradient(#000 70%,transparent);mask:linear-gradient(#000 70%,transparent)}
.vkt-more{margin-top:4px;padding:4px 0;border:0;background:none;color:var(--vk-muted);font:inherit;font-weight:600;cursor:pointer}
.vkt-more:hover{color:var(--vk-text)}
.vkt-mosaic{display:grid;gap:4px;margin-top:10px;border-radius:12px;overflow:hidden;aspect-ratio:3/2;grid-template-columns:repeat(6,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr))}
.vkt-mosaic[data-n="1"]{display:block;aspect-ratio:var(--shape,4/3);max-height:min(560px,70vh);width:100%}
.vkt-mosaic[data-n="2"]{aspect-ratio:2/1}
.vkt-tile{position:relative;display:block;min-width:0;min-height:0;width:100%;height:100%;padding:0;border:0;background:var(--fm-surface-3,#e4e7ec);color:#fff;cursor:pointer;overflow:hidden}
.vkt-tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s ${EASE}}
.vkt-tile video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
@media (hover:hover){.vkt-tile:hover img{transform:scale(1.02)}}
.vkt-tile:focus-visible{outline:3px solid var(--primary,#d93025);outline-offset:-3px}
[data-n="2"] .vkt-tile{grid-column:span 3;grid-row:1/-1}
[data-n="3"] .vkt-tile:first-child{grid-column:span 4;grid-row:1/-1}[data-n="3"] .vkt-tile{grid-column:span 2}
[data-n="4"] .vkt-tile{grid-column:span 3}
[data-n="5"] .vkt-tile{grid-column:span 2}[data-n="5"] .vkt-tile:nth-child(-n+2){grid-column:span 3}
.vkt-play{position:absolute;left:50%;top:50%;display:grid;place-items:center;width:46px;height:46px;margin:-23px;border-radius:50%;background:rgba(16,24,40,.55);font-size:16px;padding-left:3px}
.vkt-over{position:absolute;inset:0;display:grid;place-items:center;background:rgba(16,24,40,.5);font-size:22px;font-weight:700}
.vkt-files{display:grid;gap:4px;margin-top:8px}
.vkt-files a{display:flex;align-items:center;gap:9px;min-width:0;padding:7px 10px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7);color:inherit;font-size:13.5px;text-decoration:none}
.vkt-files a:hover{background:var(--vk-hover)}
.vkt-files span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
vkt-gif,vkt-audio{display:block;margin-top:10px;max-width:360px}
.vkt-stars{display:flex;gap:3px;margin-top:9px;color:#f59e0b;font-size:16px}
.vkt-stars .off{color:var(--vk-line)}
.vkt-quote{margin:7px 0 0;font-size:15px;line-height:1.5;overflow-wrap:anywhere}
.vkt-foot{display:flex;align-items:center;gap:2px;min-width:0;margin:6px -7px 0 0}
.vkt-foot [data-part=react]{display:flex;flex:1;flex-wrap:wrap;align-items:center;gap:5px;min-width:0}
.vkt-foot [data-part=react]:empty{display:block}
.vkt-foot [data-add-react]:first-child{margin-left:-9px}
.vkt-pill{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:1px solid transparent;border-radius:14px;background:var(--fm-surface-3,#f2f4f7);color:inherit;font:inherit;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer;transition:background .14s,border-color .14s}
.vkt-pill[aria-pressed=true]{border-color:color-mix(in srgb,var(--primary,#d93025) 55%,transparent);background:color-mix(in srgb,var(--primary,#d93025) 10%,var(--vk-surface))}
.vkt-pill:disabled{cursor:default}
.vkt-reply{display:inline-flex;align-items:center;gap:7px;flex:none;height:34px;padding:0 9px;border:0;border-radius:10px;background:none;color:var(--vk-muted);font:inherit;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer}
.vkt-reply:hover,.vkt-reply[aria-expanded=true]{background:var(--vk-hover);color:var(--vk-text)}
.vkt-reply i{font-size:15px}
.vkt-fold{display:grid;grid-template-rows:0fr;visibility:hidden;opacity:0;transition:grid-template-rows .26s ${EASE},opacity .18s,visibility 0s .26s}
.vkt-fold.open{grid-template-rows:1fr;visibility:visible;opacity:1;transition:grid-template-rows .26s ${EASE},opacity .22s,visibility 0s}
.vkt-fold>div{min-height:0;min-width:0;overflow:hidden}
.vkt-talk{display:grid;grid-template-columns:minmax(0,1fr);gap:4px;padding:8px 0 4px}
.vkt-comments{display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
.vkt-comment{display:grid;grid-template-columns:28px minmax(0,1fr) auto;column-gap:9px;padding:5px 0}
.vkt-comment .vkt-face{width:28px;height:28px;font-size:10px;margin-top:2px}
.vkt-comment .vkt-body{min-width:0}
.vkt-comment .vkt-who small{display:inline;margin-left:6px;font-size:12px}
.vkt-comment .vkt-who{font-size:13.5px}
.vkt-comment .vkt-text{margin-top:1px;font-size:14px;line-height:1.45}
.vkt-comment .vkt-mosaic{max-width:320px;border-radius:10px}
.vkt-comment [data-part=react]{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.vkt-comment .vkt-pill{height:24px;padding:0 7px;font-size:12px}
.vkt-comment .vkt-btn{width:28px;height:28px;font-size:13px;opacity:0}
.vkt-comment:is(:hover,:focus-within) .vkt-btn,.vkt-comment .vkt-btn[aria-expanded=true]{opacity:1}
@media (hover:none){.vkt-comment .vkt-btn{opacity:.75}}
.vkt-state{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;margin-top:8px;color:var(--vk-muted);font-size:13px}
.vkt-state.failed{color:var(--fm-danger,#b42318)}
.vkt-state button{padding:4px 0;border:0;background:none;color:inherit;font:inherit;font-weight:700;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.is-sending>:not(.vkt-state,.vkt-body),.is-sending>.vkt-body>:not(.vkt-state){opacity:.72}
.is-sending .vkt-foot{visibility:hidden}
.is-failed .vkt-foot{display:none}
.vkt-post.is-spot{animation:vktSpot 1.8s ease-out}
@keyframes vktSpot{0%,45%{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#d93025) 18%,transparent)}}
.vkt-new{position:sticky;top:10px;z-index:3;display:grid;place-items:center;height:0;overflow:visible}
.vkt-new button{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 14px;border:0;border-radius:16px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:13px;font-weight:700;box-shadow:0 4px 14px rgba(16,24,40,.22);cursor:pointer;transform:translateY(10px);animation:vktNew .24s ${EASE}}
@keyframes vktNew{from{opacity:0;transform:translateY(-14px)}}
.fmvk-team .fmvk-empty button{margin-top:2px}
.vkt-again{height:34px;padding:0 14px;border:1px solid var(--vk-line);border-radius:10px;background:var(--vk-surface);color:inherit;font:inherit;font-weight:600;cursor:pointer}
.fmvk-team :is(.vkt-btn,.vkt-reply,.vkt-pill,.vkt-line,.vkt-link,.vkt-more):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
.fmvk-team[data-surface=widget] .fmvk-scroll{padding:0 2px 8px}
.fmvk-team[data-surface=widget] .vkt-page{width:100%;padding-top:0;gap:0}
.fmvk-team[data-surface=widget] .vkt-list{gap:0}
.fmvk-team[data-surface=widget] :is(.vkt-post,.vkt-write){border-width:0 0 1px;border-radius:0;background:none;padding-inline:4px}
.fmvk-team[data-surface=widget] .vkt-list>.vkt-post:last-child,.fmvk-team[data-only] .vkt-write{border-bottom:0}
@container vk (max-width:430px){.vkt-post{padding:12px 12px 8px;border-radius:14px}.vkt-write{padding:8px 10px}.vkt-page,.vkt-list{gap:9px}.vkt-page{padding-top:9px}.vkt-text{font-size:15px}}
@container vk (max-width:340px){.vkt-post .vkt-face{width:32px;height:32px}.vkt-pinned span{display:none}}
@media (pointer:coarse){.vkt-btn{width:40px;height:40px}.vkt-reply{height:40px}.vkt-pill{height:32px}.vkt-line{height:42px}.vkt-comment .vkt-btn{width:36px;height:36px}}
@media (prefers-reduced-motion:reduce){.vkt-fold,.vkt-post{transition:none!important;animation:none!important}}
`;

  // ---- Small things ---------------------------------------------------------------------------------------------------
  const locale = () => globalThis.PlatformLanguage?.locale?.() || undefined;
  const whole = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(locale(), { dateStyle:'full', timeStyle:'short' }); };
  /** "9:42", "Yesterday 9:42", "Mon 9:42", then the date. */
  function when(at){
    const d = new Date(at), key = V.dayKey(at), now = new Date(); if (!key) return '';
    if (key === V.dayKey(now)) return V.clock(at);
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    if (days === 1) return `${V.dayLabel(key)} ${V.clock(at)}`;
    if (days > 1 && days < 7) return `${d.toLocaleDateString(locale(), { weekday:'short' })} ${V.clock(at)}`;
    return d.toLocaleDateString(locale(), { month:'short', day:'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year:'numeric' }) });
  }
  function face(person){
    const name = text(person?.name), words = name.split(/\s+/).filter(Boolean), hue = [...(name || '?')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
    return person?.avatar ? `<span class="vkt-face"><img src="${esc(person.avatar)}" alt="" loading="lazy"></span>` : `<span class="vkt-face" style="background:hsl(${hue},45%,42%)" aria-hidden="true">${esc(((words[0]?.[0] || '?') + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase())}</span>`;
  }
  const bodyHtml = (message) => window.FirstMateChannels?.composerWidgets?.renderBody({ text:message.text, mention_users:message.mention_users, metadata:{} }) ?? `<div style="white-space:pre-wrap">${esc(message.text)}</div>`;
  const isLong = (words) => words.length > 900 || words.split('\n').length > 14;
  const media = () => window.PlatformAPI.media;
  /** The pictures and videos of a post: the project's, then what came with it. */
  const shownIn = (message) => [...arr(message.photos), ...arr(message.attachments).filter((one) => /^(image|video)\//.test(text(one.content_type))).map((one) => ({ ...one, id:one.media_id }))];
  const papers = (message) => arr(message.attachments).filter((one) => !/^(image|video)\//.test(text(one.content_type)) && !(message.metadata?.audio_note && /^audio\//.test(text(one.content_type))));
  const soundOf = (message) => message.metadata?.audio_note ? arr(message.attachments).find((one) => /^audio\//.test(text(one.content_type))) : null;
  const slide = (node, from, to, after) => {
    if (!node.animate || reduced()) { after?.(); return; }
    node.style.overflow = 'hidden';
    const done = () => { node.style.overflow = ''; after?.(); };
    node.animate([from, to], { duration:220, easing:EASE }).finished.then(done, done);
  };
  /** Changes a box and lets its height follow. */
  function grow(node, change){
    const before = node.offsetHeight; change();
    const after = node.offsetHeight; if (before !== after) slide(node, { height:`${before}px` }, { height:`${after}px` });
  }

  // ---- What was sent and has not arrived. It outlives the page it was written on ------------------------------------------
  const outbox = new Map(), listeners = new Set();
  const tell = (item, answer) => { for (const run of [...listeners]) run(item, answer); };
  async function deliver(item){
    item.state = 'sending'; item.error = ''; outbox.set(item.id, item); tell(item);
    try {
      const T = window.FirstMateTeamCompose, answer = await (item.postId ? T.sendComment(item.orgId, item.postId, item) : T.sendPost(item.orgId, item));
      outbox.delete(item.id); T.drafts.clear(item.key, item.id); tell(item, answer);
    } catch (error) { /* without a connection "Not sent" says it all */ item.state = 'failed'; item.error = Number(error?.status) >= 400 && Number(error.status) < 500 ? text(error.message) : ''; tell(item); }
  }

  // ---- The page --------------------------------------------------------------------------------------------------------------
  function mount(root, host){
    const orgId = host.orgId, only = host.only === 'composer', widget = host.surface === 'widget', scope = obj(host.scope);
    const pager = V.pager(host, { limit: 20 });
    root.innerHTML = `<div class="fmvk-scroll" tabindex="-1"><div class="vkt-new" data-new hidden></div><div class="vkt-page"><div data-top></div><div class="vkt-list" data-list></div></div><div class="fmvk-wait" data-wait>${fa('fa-circle-notch fa-spin')}</div><div class="fmvk-end" data-end></div></div>`;
    if (only) root.dataset.only = '';
    const $ = (selector) => root.querySelector(selector), scroll = $('.fmvk-scroll'), list = $('[data-list]'), top = $('[data-top]'), wait = $('[data-wait]'), fresh = $('[data-new]');
    const cards = new Map(), draftKey = [orgId, text(scope.project_id || scope.contact_id)].filter(Boolean).join(':');
    let access = null, asked = '', dead = false, writer = null, unseen = 0, stale = false, spot = null, empty = null, project = null;

    // ---- One post or one comment ----
    
    function part(card, name, key, html, then){
      if (card.keys[name] === key) return; card.keys[name] = key;
      const node = card.parts[name]; node.innerHTML = html; then?.(node);
    }
    const projectLink = (about) => about?.id ? `<span role="link" tabindex="0" class="vkt-link" data-project="${esc(about.id)}">${esc(about.title)}</span>` : '';
    function saidHtml(message){
      const { auto, about } = message, words = L(auto.said.key, auto.said.text);
      return words.split(/(\{person\}|\{project\})/).map((bit) => bit === '{person}' ? `<b>${esc(auto.person?.name)}</b>` : bit === '{project}' ? (about?.id !== scope.project_id && projectLink(about)) || `<b>${esc(about?.title || L('team_a_project', 'a project'))}</b>` : esc(bit)).join('');
    }
    function mosaic(message){
      const all = shownIn(message), five = all.slice(0, 5); if (!five.length) return '';
      const one = five[0], r = Number(one.width) / Number(one.height), shape = five.length === 1 && r > 0 ? ` style="--shape:${Math.min(2.2, Math.max(.8, r)).toFixed(3)}"` : '';
      return `<div class="vkt-mosaic" data-n="${five.length}"${shape}>${five.map((item, i) => {
        const video = /^video\//.test(text(item.content_type)), src = item.src || media().imageUrl(orgId, item.id, five.length < 3 && !widget ? 'display' : 'thumb_640');
        return `<button type="button" class="vkt-tile" data-photo="${esc(item.id)}" aria-label="${esc(video ? L('team_video', 'Video') : L('team_photo', 'Photo'))}">${video && item.src ? `<video src="${esc(src)}#t=0.1" muted playsinline preload="metadata"></video>` : `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`}${video ? `<span class="vkt-play">${fa('fa-play')}</span>` : ''}${i === 4 && all.length > 5 ? `<span class="vkt-over">+${all.length - 5}</span>` : ''}</button>`;
      }).join('')}</div>`;
    }
    /** GIFs and voice notes are drawn by the pieces Channels has, once their files are here. */
    function sounds(node){
      for (const place of node.querySelectorAll('vkt-gif')) need(() => window.FirstMateGifWidgets, '/libraries/platform-widgets/gifs.js').then(() => { const gif = window.FirstMateGifWidgets?.createCard(JSON.parse(place.dataset.gif)); if (gif) place.replaceChildren(gif); }).catch(() => null);
      for (const place of node.querySelectorAll('vkt-audio')) need(() => window.FirstMateAudioNotes && window.FirstMateAudioPlayer, '/libraries/audio-player/audio-player.js', '/libraries/audio-notes/audio-notes.js').then(() => { const { url, note } = JSON.parse(place.dataset.audio); place.replaceChildren(window.FirstMateAudioNotes.createPlayer({ url, duration:note.duration_seconds, peaks:note.peaks })); }).catch(() => null);
      for (const img of node.querySelectorAll('.vkt-tile img')) img.onerror = () => { if (img.dataset.whole) { img.remove(); return; } img.dataset.whole = '1'; img.src = media().fileUrl(orgId, img.closest('.vkt-tile').dataset.photo, 'thumb_640'); };
    }
    function extras(message){
      const gif = message.metadata?.giphy, sound = soundOf(message), facts = obj(message.auto?.facts), stars = message.auto?.shows === 'rating' && facts.rating;
      const scale = Math.min(10, Number(facts.scale) || 5);
      return `${stars ? `<div class="vkt-stars" role="img" aria-label="${esc(L('team_rating', '{rating} out of {scale}', { rating:facts.rating, scale }))}">${Array.from({ length:scale }, (_, i) => `<i class="fas fa-star${i < Math.round(facts.rating) ? '' : ' off'}" aria-hidden="true"></i>`).join('')}</div>${facts.words ? `<p class="vkt-quote">“${esc(facts.words)}”</p>` : ''}` : ''}${
        gif ? `<vkt-gif data-gif="${esc(JSON.stringify(gif))}"></vkt-gif>` : ''}${sound ? `<vkt-audio data-audio="${esc(JSON.stringify({ url:sound.src || media().fileUrl(orgId, sound.media_id), note:message.metadata.audio_note }))}"></vkt-audio>` : ''}${
        papers(message).length ? `<div class="vkt-files">${papers(message).map((one) => `<a href="${esc(one.src || media().fileUrl(orgId, one.media_id))}" target="_blank" rel="noopener">${fa('fa-file')}<span>${esc(one.file_name)}</span></a>`).join('')}</div>` : ''}`;
    }
    const canReact = () => access?.can_react !== false;
    function reactHtml(message, add){
      const pills = arr(message.reactions).map((one) => `<button type="button" class="vkt-pill" data-react="${esc(one.emoji)}" aria-pressed="${!!one.reacted}" title="${esc(arr(one.users).map((user) => user.name).slice(0, 12).join(', '))}"${canReact() ? '' : ' disabled'}><span>${esc(one.emoji)}</span>${one.count}</button>`).join('');
      return `${pills}${add && canReact() ? `<button type="button" class="vkt-btn" data-add-react title="${esc(L('team_react', 'React'))}" aria-label="${esc(L('team_react', 'React'))}"><i class="far fa-face-smile" aria-hidden="true"></i></button>` : ''}`;
    }
    const mine = (message) => !!access?.me?.id && message.author?.id === access.me.id;
    function actionsOf(card){
      const { message, row } = card; if (card.sending) return [];
      const edit = row ? row.post.can_edit : message.can_edit && mine(message), gone = row ? row.post.can_delete : mine(message) || access?.can_manage;
      return [
        ...(!row && canReact() ? [{ icon:'fa-face-smile', label:L('team_react', 'React'), run:(anchor) => react(card, anchor) }] : []),
        ...(edit && text(message.text) ? [{ icon:'fa-pen', label:L('team_edit', 'Edit'), run:() => void write(card) }] : []),
        ...(row?.post.can_pin ? [{ icon:'fa-thumbtack', label:row.pinned ? L('team_unpin', 'Unpin') : L('team_pin', 'Pin'), run:() => pin(card) }] : []),
        ...(gone ? [{ icon:'fa-trash', label:L('team_delete', 'Delete'), danger:true, run:() => remove(card) }] : [])
      ];
    }
    function make(id, comment, parent = null){
      const node = el(comment ? `<div class="vkt-comment" data-key="${esc(id)}"><span data-part="face"></span><div class="vkt-body"><div class="vkt-who" data-part="who"></div><div class="vkt-text" data-part="text"></div><div data-part="edit"></div><div data-part="media"></div><div data-part="extra"></div><div data-part="react"></div><div class="vkt-state" data-part="state"></div></div><button type="button" class="vkt-btn" data-menu title="${esc(L('team_more', 'More'))}" aria-label="${esc(L('team_more', 'More'))}">${fa('fa-ellipsis')}</button></div>`
        : `<article class="vkt-post" data-key="${esc(id)}"><header class="vkt-head"><span data-part="face"></span><div class="vkt-who" data-part="who"></div><span class="vkt-pinned" data-part="pin"></span><button type="button" class="vkt-btn" data-menu title="${esc(L('team_more', 'More'))}" aria-label="${esc(L('team_more', 'More'))}">${fa('fa-ellipsis')}</button></header><div class="vkt-text" data-part="text"></div><div data-part="edit"></div><div data-part="extra"></div><div data-part="media"></div><div class="vkt-state" data-part="state"></div>
          <footer class="vkt-foot"><span data-part="react"></span><button type="button" class="vkt-reply" data-talk aria-expanded="false" title="${esc(L('team_comments', 'Comments'))}"><i class="far fa-comment" aria-hidden="true"></i><span data-part="count"></span></button></footer><div class="vkt-fold" data-fold inert><div><div class="vkt-talk"><div class="vkt-comments" data-comments></div><div data-answer></div></div></div></div></article>`);
      const card = { id, node, parent, comment, keys:{}, parts:Object.fromEntries([...node.querySelectorAll('[data-part]')].map((one) => [one.dataset.part, one])), replies:new Map(), open:false, editing:null, long:null, message:{} };
      node.__card = card; return card;
    }
    /** Brings one post or comment up to what the server said last, part by part. */
    function show(card, message, row = null){
      card.message = message; card.row = row;
      const { auto } = message, person = auto ? auto.person : message.author, at = row?.at || message.created_at;
      part(card, 'face', JSON.stringify([auto?.icon, person?.name, person?.avatar?.split?.('?')[0]]), auto ? `<span class="vkt-face is-auto">${fa(esc(auto.icon))}</span>` : face(person));
      const about = !auto && message.about?.id !== scope.project_id ? projectLink(message.about) : '', time = `<time datetime="${esc(at)}" title="${esc(whole(at))}">${esc(when(at))}</time>`, edited = message.edited_at ? ` ·\u00a0${esc(L('team_edited', 'edited'))}` : '';
      const line = card.comment ? `<b>${esc(person?.name)}</b><small>${time}${edited}</small>` : `${auto ? `<span class="vkt-said">${saidHtml(message)}</span>` : `<b>${esc(person?.name)}</b>`}<small>${about ? `${about} · ` : ''}${time}${edited}</small>`;
      part(card, 'who', line, line);
      const words = text(message.text), long = isLong(words) && card.long !== false;
      part(card, 'text', JSON.stringify([words, message.mention_users, !!window.FirstMateChannels]), words ? bodyHtml(message) : '');
      card.parts.text.classList.toggle('is-long', long);
      if (long !== !!card.moreNode) { card.moreNode?.remove(); card.moreNode = long ? el(`<button type="button" class="vkt-more" data-more>${esc(L('team_read_more', 'Read more'))}</button>`) : null; if (card.moreNode) card.parts.text.after(card.moreNode); }
      part(card, 'media', JSON.stringify(shownIn(message).map((one) => one.id)), mosaic(message), sounds);
      part(card, 'extra', JSON.stringify([message.metadata, auto?.facts, papers(message).map((one) => one.id), soundOf(message)?.id]), extras(message), sounds);
      part(card, 'react', JSON.stringify([message.reactions, canReact(), card.sending]), card.sending ? '' : reactHtml(message, !card.comment));
      if (!card.comment) {
        part(card, 'pin', String(!!row?.pinned), row?.pinned ? `${fa('fa-thumbtack')}<span>${esc(L('team_pinned', 'Pinned'))}</span>` : '');
        const count = Number(message.reply_count) || 0; part(card, 'count', String(count), count ? String(count) : '');
        card.node.querySelector('[data-talk]').hidden = !count && access?.can_comment === false;
      }
      const item = card.sending;
      part(card, 'state', JSON.stringify([item?.state, item?.error]), !item ? '' : item.state === 'failed' ? `<span>${fa('fa-triangle-exclamation')} ${esc(L('team_not_sent', 'Not sent'))}${item.error ? `. ${esc(item.error)}` : ''}</span><button type="button" data-again>${esc(L('try_again', 'Try again'))}</button><button type="button" data-drop>${esc(L('team_discard', 'Discard'))}</button>` : '');
      card.node.classList.toggle('is-sending', item?.state === 'sending'); card.node.classList.toggle('is-failed', item?.state === 'failed'); card.parts.state.classList.toggle('failed', item?.state === 'failed');
      card.node.querySelector('[data-menu]').hidden = !actionsOf(card).length;
    }

    // ---- The list ----
    const waiting = (postId = '') => [...outbox.values()].filter((item) => item.orgId === orgId && text(item.postId) === postId && (postId || item.scope === draftKey || !scope.project_id && !scope.contact_id));
    /** Already on the server, while the page still waits for the answer: what is on its way stands for it. */
    const onWay = (message) => !!message?.client_msg_id && outbox.has(message.client_msg_id);
    /** A thing on its way, looking like what it will be. */
    function shadow(item){
      const { message } = item, src = (one) => (one.url ||= URL.createObjectURL(one.blob));
      const files = [...message.files, ...(message.audio ? [message.audio] : [])].map((one) => ({ id:one.key, media_id:one.key, file_name:one.name, content_type:one.type, src:src(one) }));
      return { id:item.id, author:access?.me || { id:'', name:'' }, text:message.text, mention_users:message.mentions, created_at:item.at, reactions:[], reply_count:0, photos:message.media.map((one) => ({ id:one.id, content_type:one.type })), attachments:files, metadata:{ ...(message.gif ? { giphy:message.gif } : {}), ...(message.audio ? { audio_note:message.audio.note } : {}) }, about:message.project };
    }
    function ordered(){
      const items = pager.items.filter((row) => row.id !== spot?.id && !onWay(row.post)), late = (a, b) => text(b.at).localeCompare(text(a.at));
      return [...(spot ? [spot] : []), ...items.filter((row) => row.pinned).sort(late), ...waiting().reverse().map((item) => ({ item })), ...items.filter((row) => !row.pinned).sort(late)];
    }
    /** Puts the cards of a list in order: nothing that stands right is touched. `first` is what the reader looks at. */
    function settle(place, held, wanted, comment, parent, animate){
      const keep = new Set(), ids = wanted.map((one) => one.item ? one.item.id : one.id);
      let at = place.firstElementChild; const come = [];
      wanted.forEach((one, i) => {
        const id = ids[i]; keep.add(id);
        let card = held.get(id);
        if (!card) { card = make(id, comment, parent); held.set(id, card); come.push(card); }
        card.sending = one.item || null;
        if (one.item) show(card, shadow(one.item)); else if (comment) show(card, one); else show(card, one.post, one);
        while (at?.dataset.gone !== undefined) at = at.nextElementSibling;
        if (card.node === at) at = at.nextElementSibling; else place.insertBefore(card.node, at);
      });
      for (const [id, card] of held) if (!keep.has(id)) { held.delete(id); goAway(card, animate); }
      if (animate) for (const card of come) slide(card.node, { height:'0px', opacity:0, paddingTop:'0px', paddingBottom:'0px' }, { height:`${card.node.offsetHeight}px`, opacity:1 });
      return come;
    }
    function goAway(card, animate){
      card.editing?.destroy(); card.answer?.destroy(); for (const one of card.replies.values()) one.editing?.destroy();
      if (!animate || !card.node.isConnected) { card.node.remove(); return; }
      card.node.dataset.gone = ''; card.node.inert = true;
      slide(card.node, { height:`${card.node.offsetHeight}px`, opacity:1 }, { height:'0px', opacity:0, paddingTop:'0px', paddingBottom:'0px', marginBottom:'-10px' }, () => card.node.remove());
    }
    const reading = () => scroll.scrollHeight > scroll.clientHeight + 4 && scroll.scrollTop > 40;
    /** Draws the posts. What someone looks at stays where it is on the screen, however much came in above it. */
    function draw({ animate = false } = {}){
      if (dead || only) return;
      const down = reading(), edge = scroll.getBoundingClientRect().top;
      const anchor = down ? [...list.children].find((node) => node.dataset.gone === undefined && node.getBoundingClientRect().bottom > edge + 8) : null, before = anchor?.getBoundingClientRect().top;
      settle(list, cards, ordered(), false, null, animate && !down);
      if (anchor?.isConnected) { const moved = anchor.getBoundingClientRect().top - before; if (moved) scroll.scrollTop += moved; }
      wait.hidden = !pager.loading && (pager.done || !!pager.error);
      const none = !list.querySelector('.vkt-post:not([data-gone])') && !pager.loading, filtered = !!(host.definition().filter?.rules?.length || host.search());
      const state = !none ? '' : pager.error ? 'error' : filtered ? 'filtered' : access?.can_post ? 'first' : 'nothing';
      if (state !== (empty?.dataset.state || '')) {
        empty?.remove(); empty = null;
        if (state) {
          const [icon, words] = { error:['fa-triangle-exclamation', L('load_failed', 'This could not be loaded.')], filtered:['fa-users', L('team_none_found', 'No posts')], first:['fa-hand-sparkles', L('team_first', 'Say hello to the team')], nothing:['fa-users', L('team_none', 'No posts yet')] }[state];
          empty = el(`<div class="fmvk-empty" data-state="${state}">${fa(icon)}<span>${esc(words)}</span>${state === 'error' ? `<button type="button" class="vkt-again" data-reload>${esc(L('try_again', 'Try again'))}</button>` : ''}</div>`); list.after(empty);
        }
      }
    }
    function note(count){
      unseen = count; if (!count) { fresh.hidden = true; fresh.replaceChildren(); return; }
      const words = count === 1 ? L('team_new_one', '1 new post') : L('team_new_many', '{count} new posts', { count }); fresh.hidden = false;
      if (fresh.firstElementChild) fresh.querySelector('span').textContent = words; else fresh.append(el(`<button type="button" data-top-of-page>${fa('fa-arrow-up')}<span>${esc(words)}</span></button>`));
    }
    scroll.addEventListener('scroll', () => { if (unseen && scroll.scrollTop < 40) note(0); }, { passive:true });

    // ---- Writing a post ----
    const canPost = () => access?.can_post && host.write !== false;
    function drawTop(){
      if (writer || only) return;
      if (!canPost()) { top.replaceChildren(); return; }
      const kept = peek(), words = text(kept?.text) || (kept ? L('team_draft', 'Draft') : '');
      top.innerHTML = `<div class="vkt-write"><div class="vkt-open">${face(access.me)}<button type="button" class="vkt-line${words ? ' has' : ''}" data-write>${esc(words || L('team_prompt', 'Share something with the team'))}</button><button type="button" class="vkt-btn" data-write-photo title="${esc(L('team_photos', 'Photos or video'))}" aria-label="${esc(L('team_photos', 'Photos or video'))}">${fa('fa-image')}</button></div></div>`;
    }
    /** The kept words, before the composer's file is here (team-compose.js `spot`). */
    function peek(){ try { const kept = JSON.parse(localStorage.getItem(`fm-team-draft:${text(window.__APP?.userId)}:${draftKey}`) || 'null'); return outbox.has(kept?.id) ? null : kept; } catch { return null; } }
    const composer = async () => { await need(() => window.FirstMateTeamCompose, '/libraries/view-kinds/team-compose.js'); if (!window.FirstMateTeamCompose) throw new Error(L('load_failed', 'This could not be loaded.')); await window.FirstMateTeamCompose.ready(); return window.FirstMateTeamCompose; };
    async function projectNamed(id){
      if (!id) return null; if (project?.id === id) return project;
      const found = await window.PlatformAPI?.projects?.get?.(orgId, id).catch(() => null), data = obj(found?.document?.data);
      return { id, title:text(data.title || data.project_title || data.customer_name || data.address) || L('team_project', 'Project') };
    }
    let opening = false;
    async function openWriter({ photos = false, draft = null } = {}){
      if (writer || opening || !canPost()) return; opening = true;
      try {
        const T = await composer(), kept = draft || !peek() ? null : await T.drafts.read(draftKey), fixed = scope.project_id ? project = await projectNamed(text(scope.project_id)) : null;
        const message = kept || T.blank();
        if (draft) {
          message.text = text(draft.text); message.media = arr(draft.media_ids).map((id) => ({ id:text(id), type:'image/jpeg' })); message.project = await projectNamed(text(draft.project_id));
          const ids = arr(draft.mention_user_ids).map(text); if (ids.length) message.mentions = arr(await need(() => window.FirstMateTags, '/libraries/platform-tags/platform-tags.js').then(() => window.FirstMateTags.listUsers(orgId)).catch(() => [])).filter((one) => ids.includes(one.id)).map(({ id, name }) => ({ id, name }));
        }
        if (dead) return;
        const card = top.querySelector('.vkt-write') || top.appendChild(el('<div class="vkt-write"></div>'));
        const build = () => { card.replaceChildren(el('<div></div>')); writer = T.mount(card.firstElementChild, { orgId, kind:'post', key:draft ? '' : draftKey, message, project:fixed, surface:host.surface, onSend:sent, onClose:() => { if (!only) closeWriter(); } }); };
        if (only) build(); else grow(card, build);
        if (!only) { writer.focus(); if (photos) writer.photos(); }
      } catch (error) { say(text(error?.message), false); }
      finally { opening = false; }
    }
    function closeWriter(){
      if (!writer) return;
      const card = top.querySelector('.vkt-write'), had = writer.node.contains(document.activeElement);
      grow(card, () => { writer.destroy(); writer = null; drawTop(); const line = top.querySelector('.vkt-write'); if (line) { card.replaceChildren(...line.childNodes); top.replaceChildren(card); } });
      if (had) top.querySelector('[data-write]')?.focus({ preventScroll:true });
    }
    // An empty box closes when the person goes on with something else.
    const elsewhere = (event) => { if (writer && !only && writer.empty() && !top.contains(event.target) && !event.target.closest?.('.fmvk-pop,.fm-mention-menu,[role=dialog]')) closeWriter(); };
    document.addEventListener('pointerdown', elsewhere, true);
    function sent({ id, message, key }){
      const item = { id, message, key, orgId, scope:draftKey, at:new Date().toISOString(), postId:'' };
      if (only) { writer.node.inert = true; writer.node.style.opacity = '.6'; only_ = item; }
      else { outbox.set(id, item); closeWriter(); scroll.scrollTo({ top:0, behavior:reduced() ? 'auto' : 'smooth' }); }
      void deliver(item);
    }
    let only_ = null;
    /** Everything on its way tells every open page here. */
    const heard = (item, answer) => {
      if (dead || item.orgId !== orgId) return;
      if (item.postId) { const card = [...cards.values()].find((one) => one.id === item.postId); if (card) { if (answer?.message) arrived(card, item, answer.message); else drawReplies(card, { animate:true }); } return; }
      if (only) {
        if (item !== only_) return;
        if (answer) { writer.destroy(); writer = null; top.replaceChildren(); const card = make(answer.row.id, false); cards.set(card.id, card); list.append(card.node); show(card, answer.row.post, answer.row); host.sent?.(answer.row); untold(answer); }
        else if (item.state === 'failed') { writer.node.inert = false; writer.node.style.opacity = ''; writer.fail(item.error || L('team_not_sent', 'Not sent')); }
        return;
      }
      if (answer) {
        // The card that was on its way becomes the post: nothing blinks.
        const card = cards.get(item.id), row = answer.row;
        if (card && row && !cards.has(row.id)) { cards.delete(item.id); card.id = row.id; card.node.dataset.key = row.id; cards.set(row.id, card); keepPictures(card, row.post); }
        if (row && fits(row)) put(row);
        untold(answer); if (!writer) drawTop();
      }
      draw({ animate:!answer });
    };
    /** The pictures just sent are already on screen; reading them again would blink. */
    function keepPictures(card, message){ card.keys.media = JSON.stringify(shownIn(message).map((one) => one.id)); [...card.parts.media.querySelectorAll('.vkt-tile')].forEach((tile, i) => { const own = shownIn(message)[i]; if (own) tile.dataset.photo = own.id; }); }
    function untold(answer){ const names = arr(answer.untold).map((one) => one.name).filter(Boolean); if (names.length) say(L('team_untold', '{names} cannot see this project and was not told.', { names:names.join(', ') }), 'info'); }
    listeners.add(heard);

    // ---- What a press does ----
    function put(row){ const at = pager.items.findIndex((one) => one.id === row.id); if (at >= 0) pager.items = pager.items.with ? pager.items.with(at, row) : pager.items.map((one, i) => i === at ? row : one); else pager.items = [row, ...pager.items]; if (spot?.id === row.id) spot = row; }
    const rowOf = (card) => pager.items.find((one) => one.id === card.id) || (spot?.id === card.id ? spot : card.row);
    function redraw(card){ if (card.comment) show(card, card.message); else show(card, card.message, rowOf(card) ? { ...rowOf(card), post:card.message } : null); }
    async function toggle(card, emoji){
      const { message } = card, held = arr(message.reactions), one = held.find((each) => each.emoji === emoji), on = !one?.reacted, me = access?.me || {};
      const next = one ? held.map((each) => each !== one ? each : { ...each, reacted:on, count:each.count + (on ? 1 : -1), users:on ? [...arr(each.users), { id:me.id, name:me.name }] : arr(each.users).filter((user) => user.id !== me.id) }).filter((each) => each.count > 0) : [...held, { emoji, count:1, reacted:true, users:[{ id:me.id, name:me.name }] }];
      const set = (reactions) => { card.message = { ...card.message, reactions }; const row = !card.comment && rowOf(card); if (row) put({ ...row, post:card.message }); redraw(card); };
      set(next);
      try { set((await feed().react(orgId, message.id, emoji, on)).message.reactions); } catch (error) { set(held); say(text(error?.message), false); }
    }
    function react(card, anchor){
      V.popover(anchor, { label:L('team_react', 'React'), className:'is-form', build(pop, close){
        pop.style.width = 'auto';
        const row = el(`<div class="vkt-quick">${QUICK.map((one) => `<button type="button" data-emoji="${one}">${one}</button>`).join('')}<button type="button" data-all title="${esc(L('team_more', 'More'))}" aria-label="${esc(L('team_more', 'More'))}">${fa('fa-plus')}</button></div>`); pop.append(row);
        row.addEventListener('click', async (event) => {
          const hit = event.target.closest('button'); if (!hit) return;
          if (hit.dataset.emoji) { close(false); void toggle(card, hit.dataset.emoji); return; }
          await composer().catch(() => null); if (!window.FirstMateChannels) return;
          const place = el('<div class="vkt-emoji"></div>'); row.replaceWith(place); window.FirstMateChannels.mountEmojiPicker(place, (value) => { close(false); const emoji = typeof value === 'string' ? value : value?.native || value?.emoji; if (emoji) void toggle(card, emoji); });
        });
      } });
    }
    async function pin(card){
      const row = rowOf(card), to = !row.pinned; put({ ...row, pinned:to }); draw();
      try { put((await feed().pin(orgId, row.id, to)).row); if (to && !reading()) scroll.scrollTop = 0; } catch (error) { put(row); say(text(error?.message), false); }
      draw();
    }
    async function remove(card){
      const { comment } = card;
      const sure = await window.PlatformUI.confirm('', { title:comment ? L('team_delete_comment', 'Delete this comment?') : L('team_delete_post', 'Delete this post?'), okLabel:L('team_delete', 'Delete'), danger:true });
      if (!sure) return;
      try {
        await feed().remove(orgId, card.message.id);
        if (comment) { card.parent.thread = arr(card.parent.thread).filter((one) => one.id !== card.id); count(card.parent, -1); drawReplies(card.parent, { animate:true }); return; }
        if (spot?.id === card.id) spot = null; pager.drop([card.id]); draw({ animate:true });
      } catch (error) { say(text(error?.message), false); }
    }
    async function write(card){
      if (card.editing) return;
      const T = await composer().catch((error) => { say(text(error?.message), false); return null; }); if (!T || card.editing) return;
      const { message } = card, place = card.parts.edit;
      const close = () => grow(card.node, () => { card.editing?.destroy(); card.editing = null; place.replaceChildren(); card.parts.text.hidden = false; if (card.moreNode) card.moreNode.hidden = false; });
      grow(card.node, () => { card.parts.text.hidden = true; if (card.moreNode) card.moreNode.hidden = true; place.append(document.createElement('div')); card.editing = T.mount(place.firstElementChild, { orgId, kind:'edit', message:{ text:message.text, mentions:arr(message.mention_users) }, placeholder:' ', onClose:close, onSend:async ({ message:next }) => {
        card.editing.node.inert = true;
        try {
          const saved = (await feed().edit(orgId, message.id, { text:next.text, mention_users:next.mentions })).message;
          card.message = { ...card.message, text:saved.text, mention_users:saved.mention_users, edited_at:saved.edited_at };
          if (card.comment) card.parent.thread = arr(card.parent.thread).map((one) => one.id === card.id ? card.message : one); else if (rowOf(card)) put({ ...rowOf(card), post:card.message });
          close(); redraw(card);
        } catch (error) { if (card.editing) { card.editing.node.inert = false; card.editing.fail(error); } }
      } }); });
      card.editing.focus();
    }
    function openPhoto(card, id){
      const items = shownIn(card.message), from = (one) => card.node.querySelector(`[data-photo="${CSS.escape(one)}"]`), about = card.message.about;
      // Moving and sharing are for photos of a project; what came with a post stays with it.
      window.FirstMatePhotoViewer?.open({ orgId, id, tile:from, route:false, ...(items.length > arr(card.message.photos).length ? { actions:false } : {}), openProject:host.open.project ? (one) => host.open.project(text(one?.id || one)) : undefined, items:items.map((one) => ({ id:one.id, media_id:one.id, content_type:one.content_type, at:card.row?.at || card.message.created_at, person_id:card.message.author?.id, person_name:card.message.author?.name, ...(about && one.direct_urls ? { project_id:about.id, project_title:about.title } : {}) })), changed:() => void refresh() });
    }

    // ---- Comments, in place ----
    function count(card, by){ const row = rowOf(card), n = Math.max(0, (Number(card.message.reply_count) || 0) + by); card.message = { ...card.message, reply_count:n }; if (row) put({ ...row, post:card.message }); redraw(card); }
    function drawReplies(card, { animate = false } = {}){
      if (!card.open) return;
      settle(card.node.querySelector('[data-comments]'), card.replies, [...arr(card.thread).filter((one) => !onWay(one)), ...waiting(card.id).map((item) => ({ item }))], true, card, animate);
    }
    function arrived(card, item, message){
      const held = card.replies.get(item.id); card.thread = [...arr(card.thread).filter((one) => one.id !== message.id), message];
      if (held && !card.replies.has(message.id)) { card.replies.delete(item.id); held.id = message.id; held.node.dataset.key = message.id; card.replies.set(message.id, held); keepPictures(held, message); }
      drawReplies(card); count(card, card.thread.length < 200 ? card.thread.length - (Number(card.message.reply_count) || 0) : 1);
    }
    async function readThread(card){
      const answer = await feed().thread(orgId, card.id); if (dead || !card.open) return;
      card.thread = arr(answer.replies).filter((one) => !one.deleted_at); drawReplies(card, { animate:!!card.read }); card.read = true;
    }
    async function talk(card, { focus = true } = {}){
      const fold = card.node.querySelector('[data-fold]'), button = card.node.querySelector('[data-talk]');
      card.open = !card.open; button.setAttribute('aria-expanded', String(card.open));
      if (!card.open) { fold.classList.remove('open'); fold.inert = true; return; }
      if (!card.read && Number(card.message.reply_count)) card.node.querySelector('[data-comments]').innerHTML = `<div class="fmvk-wait">${fa('fa-circle-notch fa-spin')}</div>`;
      fold.classList.add('open'); fold.inert = false;
      const [T] = await Promise.all([access?.can_comment !== false ? composer().catch(() => null) : null, readThread(card).then(() => card.node.querySelector('[data-comments]>.fmvk-wait')?.remove(), (error) => { card.node.querySelector('[data-comments]').innerHTML = ''; say(text(error?.message), false); })]);
      if (T && !card.answer && !dead) await answer(card, T);
      if (focus && card.open && !window.matchMedia?.('(pointer:coarse)').matches) card.answer?.focus();
    }
    /** The box under the comments; a new one after each that was sent. */
    async function answer(card, T, again = false){
      const key = `${orgId}:c:${card.id}`, kept = again ? null : await T.drafts.read(key); if (dead || card.answer) return;
      const place = card.node.querySelector('[data-answer]'); place.replaceChildren(document.createElement('div'));
      card.answer = T.mount(place.firstElementChild, { orgId, kind:'comment', key, message:outbox.has(kept?.id) ? null : kept, placeholder:L('team_comment', 'Comment'), onClose:() => { if (card.answer.empty()) void talk(card); }, onSend:({ id, message }) => {
        card.answer.destroy(); card.answer = null;
        void deliver({ id, message, key, orgId, postId:card.id, at:new Date().toISOString() }); void answer(card, T, true);
      } });
      if (again) card.answer.focus();
    }

    root.addEventListener('click', (event) => {
      const hit = event.target.closest('button,[data-project]'); if (!hit || !root.contains(hit)) return;
      const card = hit.closest('.vkt-comment,.vkt-post')?.__card, data = hit.dataset;
      if (data.write !== undefined) return void openWriter();
      if (data.writePhoto !== undefined) return void openWriter({ photos:true });
      if (data.reload !== undefined) return void load();
      if (data.topOfPage !== undefined) { note(0); scroll.scrollTo({ top:0, behavior:reduced() ? 'auto' : 'smooth' }); return; }
      if (!card) return;
      if (data.photo) return openPhoto(card, data.photo);
      if (data.project) return void host.open.project?.(data.project);
      if (data.react) return void toggle(card, data.react);
      if (data.addReact !== undefined) return react(card, hit);
      if (data.talk !== undefined) return void talk(card);
      if (data.more !== undefined) { card.long = false; grow(card.node, () => redraw(card)); return; }
      if (data.again !== undefined) return void deliver(card.sending);
      if (data.drop !== undefined) { const item = card.sending; outbox.delete(item.id); window.FirstMateTeamCompose?.drafts.clear(item.key, item.id); if (item.made) void feed().remove(orgId, item.made.row.id).catch(() => null); if (card.comment) drawReplies(card.parent, { animate:true }); else { draw({ animate:true }); drawTop(); } return; }
      if (data.menu !== undefined) V.menu(hit, actionsOf(card).map((one) => ({ ...one, run:() => one.run(hit) })), { label:L('team_more', 'More') });
    });

    root.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.matches?.('[data-project]')) event.target.click(); });

    // ---- Reading, and what others do ----
    const question = () => JSON.stringify([host.definition().filter || null, host.search(), host.scope]);
    const plain = () => !host.definition().filter?.rules?.length && !host.search() && !scope.contact_id;
    const fits = (row) => plain() && (!scope.project_id || row.project_id === scope.project_id);
    async function load(){
      asked = question(); wait.hidden = false; note(0);
      const [read, may] = await Promise.all([pager.load(), access || feed().team(orgId).catch(() => null)]);
      if (dead) return; access ||= may;
      if (read) { for (const row of pager.items) media().noteDirect?.(orgId, arr(row.post?.photos)); scroll.scrollTop = 0; drawTop(); gear(); draw(); near.again(); }
    }
    const near = V.whenNear(scroll, $('[data-end]'), async () => {
      // In a box as tall as what is in it (a chat message) the end is always in sight: the first page is enough.
      if (only || (widget && scroll.scrollHeight - scroll.clientHeight < 2 && pager.items.length)) return;
      const more = await pager.more(); if (dead) return; if (more.length) { for (const row of more) media().noteDirect?.(orgId, arr(row.post?.photos)); near.again(); } draw();
    });
    async function refresh(){
      stale = false; if (only) return;
      const change = await pager.refresh(); if (!change || dead) return;
      const others = change.added.filter((row) => row.author_id !== access?.me?.id).length, down = reading();
      draw({ animate:true }); if (down && others) note(unseen + others);
      for (const card of cards.values()) if (card.open) void readThread(card).catch(() => null);
    }
    /** One post changed somewhere: only that one is read. The message never says what is in it. */
    const pending = new Set(); let timer = 0;
    function changed(id){ if (hidden()) { stale = true; return; } if (id) pending.add(id); clearTimeout(timer); timer = setTimeout(read, 120); }
    async function read(){
      const ids = [...pending]; pending.clear();
      if (!ids.length || ids.length > 6 || !plain()) return refresh();
      for (const id of ids) {
        const held = cards.get(id), row = await feed().row(orgId, id).then((answer) => answer.row, (error) => /40[34]/.test(String(error?.status || error?.statusCode || '')) || /missing|off|denied/.test(text(error?.code)) ? null : undefined);
        if (dead) return; if (row === undefined) { stale = true; continue; }
        if (!row) { if (spot?.id === id) spot = null; pager.drop([id]); draw({ animate:true }); continue; }
        const last = pager.items.at(-1);
        if (onWay(row.post) || !held && !only && (!fits(row) || !pager.done && last && !row.pinned && row.at < last.at)) continue;
        media().noteDirect?.(orgId, arr(row.post?.photos));
        if (only) { if (held) show(held, row.post, row); continue; }
        const down = reading(); put(row); draw({ animate:true });
        if (!held && down && row.author_id !== access?.me?.id) note(unseen + 1);
        if (held?.open) await readThread(held).catch(() => null);
      }
    }
    const hidden = () => document.hidden || !root.getClientRects().length;
    const back = () => { if (stale && !hidden() && !dead) void refresh(); };
    const seen = new IntersectionObserver(back); seen.observe(root); document.addEventListener('visibilitychange', back);
    async function rules(){ const may = await feed().team(orgId).catch(() => null); if (dead || !may) return; const was = access?.enabled; access = may;
      if (writer && !canPost() && !only) closeWriter(); if (!writer) drawTop(); gear();
      // Turned off, nothing stays on a page that was open; turned on, it is all there again.
      if (may.enabled === false) { pager.drop(pager.items.map((row) => row.id)); spot = null; pager.done = true; draw(); return; }
      if (was === false) { await load(); return; }
      for (const card of cards.values()) redraw(card); }
    let stop = null;
    need(() => window.PlatformRealtime?.subscribe, '/libraries/platform-realtime/platform-realtime.js').then(() => { if (!dead) stop = window.PlatformRealtime?.subscribe(orgId, 'feed.', (event) => { if (event?.topic === 'feed.settings.changed') void rules(); else if (event?.topic === 'feed.post.changed') changed(text(event?.payload?.post_id)); }, { onResync:() => changed('') }); }).catch(() => null);
    /** The gear, for who manages the page. The Views app has its own at the end of that row, so there Team has none. */
    function gear(){
      if (!host.tools || host.settings === false || host.surface === 'view' || widget || only || !access?.can_manage) { host.tools?.querySelector('[data-team-gear]')?.remove(); return; }
      if (host.tools.querySelector('[data-team-gear]')) return;
      const button = el(`<button type="button" class="vkt-btn" data-team-gear title="${esc(L('team_settings', 'Team posts'))}" aria-label="${esc(L('team_settings', 'Team posts'))}">${fa('fa-gear')}</button>`);
      button.onclick = () => openSettings().catch((error) => say(text(error?.message), false)); host.tools.append(button);
    }
    /** A post asked for from outside: a notification, a link. */
    async function showPost(id){
      let card = cards.get(id);
      if (!card) {
        const row = await feed().row(orgId, id).then((answer) => answer.row, () => null); if (dead) return;
        if (!row) { say(L('team_post_gone', 'This post is not available.'), false); return; }
        media().noteDirect?.(orgId, arr(row.post?.photos)); spot = row; draw(); card = cards.get(id);
      }
      if (!card) return;
      const top = card.node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12; scroll.scrollTo({ top:scroll.scrollTop + top, behavior:reduced() ? 'auto' : 'smooth' });
      card.node.classList.remove('is-spot'); void card.node.offsetWidth; card.node.classList.add('is-spot');
      if (!card.open && Number(card.message.reply_count)) void talk(card, { focus:false });
    }

    async function start(){
      await need(() => window.ChannelsAPI?.feed, '/libraries/channels-api/channels-api.js');
      // Formatting is Channels' own (renderBody): asked for beside the posts, so words are drawn once.
      const words = need(() => window.FirstMateChannels, '/libraries/channels-ui/channels-ui.js').catch(() => null);
      if (only) { access = await feed().team(orgId).catch(() => null); if (dead) return; wait.hidden = true; if (canPost()) await openWriter({ draft:host.draft || {} }); else list.append(el(`<div class="fmvk-empty">${fa('fa-users')}<span>${esc(L('team_cannot_post', 'You cannot post here.'))}</span></div>`)); return; }
      const first = load(); await Promise.race([words, first]); await words; if (dead) return; for (const card of cards.values()) redraw(card);
      await first; if (dead) return;
      if (host.post) await showPost(text(host.post));
      if (host.draft) await openWriter({ draft:host.draft });
    }
    start().catch((error) => { if (dead) return; pager.error = error; wait.hidden = true; draw(); });

    return {
      update(){ if (question() !== asked && asked) void load(); },
      refresh:() => refresh(), focus:() => scroll.focus({ preventScroll:true }),
      destroy(){ if (dead) return; dead = true; clearTimeout(timer); listeners.delete(heard); near.stop(); seen.disconnect(); stop?.(); document.removeEventListener('visibilitychange', back); document.removeEventListener('pointerdown', elsewhere, true); writer?.destroy(); for (const card of cards.values()) { card.editing?.destroy(); card.answer?.destroy(); for (const one of card.replies.values()) one.editing?.destroy(); } }
    };
  }

  /** The settings page, the same one as Settings › Team posts (apps/settings/feed.js). */
  async function openSettings(){
    await files('/libraries/settings-kit/kit.js', '/libraries/channels-api/channels-api.js');
    await Promise.all([window.FirstMateSettingsKit.styled(), files('/libraries/apps/settings/feed.js')]);
    return window.FirstMateTeamSettings.open();
  }
  /** A post pressed where a host draws the rows itself. */
  const open = (row) => window.Portal?.navigation?.navigate?.({ tab:'photos_feed', feedPost:row.id }, { source:'team-row', ownedKeys:['feedPost'] });

  V.addStyles('team-pop', '.vkt-quick{display:flex;gap:2px}.vkt-quick button{display:grid;place-items:center;flex:1;min-width:38px;height:40px;padding:0;border:0;border-radius:10px;background:none;color:var(--fm-text-3,#667085);font-size:21px;cursor:pointer;transition:transform .12s,background .12s}.vkt-quick button:hover,.vkt-quick button:focus-visible{background:var(--fm-hover,#f2f4f7);transform:scale(1.12);outline:none}.vkt-quick [data-all]{font-size:14px}.vkt-emoji{width:min(340px,calc(100vw - 40px));min-height:300px}');
  V.register('team', { styles: STYLES, mount, open });
})();

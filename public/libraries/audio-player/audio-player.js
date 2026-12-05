/* libraries/audio-player/audio-player.js
 * The one audio player: audio notes, call recordings, voicemail, the `audio` custom field and Google LSA
 * call recordings all play through it. Recording and transcription stay in libraries/audio-notes.
 *
 * Built for long recordings:
 * - `preload="none"`: nothing is fetched until the person presses play.
 * - Seeking only sets `currentTime`, so the browser asks the media route for a byte range (every FirstMate
 *   media route answers ranges); the file is never downloaded or decoded whole.
 * - The waveform is drawn only from peaks stored with the recording (audio notes keep them in
 *   metadata.audio_note.peaks). Without stored peaks the player shows a plain progress bar.
 * - A speed control (0.75x to 2x).
 *
 * The markup from `html()` works as soon as it is in the page: one set of listeners on the document drives
 * every player, so string-rendered hosts need no hydrate step and a list patched in place keeps its players
 * (`data-patch-opaque`). The `fm-an-*` class names are the ones the audio-note player always had; hosts
 * style against them.
 *
 *   FirstMateAudioPlayer.html({ url, duration, peaks, speed, download, label }) -> string
 *   FirstMateAudioPlayer.create(options) -> HTMLElement
 *   FirstMateAudioPlayer.hydrate(container) -> draws older `[data-fm-audio-player]` mounts
 *   FirstMateAudioPlayer.formatTime(seconds) -> "m:ss"
 */
(function(){
  const root = window;
  if (root.FirstMateAudioPlayer) return;

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[char]);
  const clean = (value) => String(value ?? '').trim();
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
  const text = (key, fallback) => globalThis.PlatformLanguage?.text('audio-notes', key, fallback) ?? fallback;
  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
  const MAX_BARS = 120;

  function formatTime(seconds){
    const numeric = Number(seconds);
    const value = Math.max(0, Math.round(Number.isFinite(numeric) ? numeric : 0));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const rest = String(value % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
  }

  function ensureStyles(){
    if (document.getElementById('fm-audio-player-styles')) return;
    const style = document.createElement('style');
    style.id = 'fm-audio-player-styles';
    style.textContent = `
.fm-an-player{display:flex;align-items:center;gap:7px;width:min(100%,520px);min-height:30px;padding:3px 5px;border:1px solid rgba(15,23,42,.09);border-radius:9px;background:#f8fafc;color:#344054;box-sizing:border-box}
.fm-an-play{flex:0 0 auto;width:24px;height:24px;border:0;border-radius:999px;background:var(--primary-readable,var(--primary,#d93025));color:#fff;display:grid;place-items:center;cursor:pointer}
.fm-an-play i{font-size:8px;margin-left:1px}.fm-an-play.playing i{margin-left:0}
.fm-an-wave{position:relative;display:flex;align-items:center;justify-content:space-between;gap:1px;flex:1;min-width:80px;height:22px;overflow:hidden;cursor:pointer;touch-action:pan-y}
.fm-an-bar{flex:1 1 0;min-width:1px;max-width:4px;height:var(--h);border-radius:999px;background:#d0d5dd;transition:background .08s linear}
.fm-an-bar.played{background:var(--primary-readable,var(--primary,#d93025))}
.fm-an-wave.track::before{content:"";position:absolute;left:0;right:0;top:50%;height:4px;margin-top:-2px;border-radius:999px;background:#d0d5dd}
.fm-an-fill{position:absolute;left:0;top:50%;height:4px;margin-top:-2px;width:0;border-radius:999px;background:var(--primary-readable,var(--primary,#d93025))}
.fm-an-time{flex:0 0 auto;min-width:60px;white-space:nowrap;text-align:right;font-size:9px;font-weight:800;color:#667085;font-variant-numeric:tabular-nums}
.fm-an-speed{flex:0 0 auto;height:22px;border:1px solid #d0d5dd;border-radius:6px;background:#fff;color:#475467;font:inherit;font-size:9px;font-weight:800;padding:0 2px;cursor:pointer}
.fm-an-download{flex:0 0 auto;width:22px;height:22px;display:grid;place-items:center;border-radius:6px;color:#667085;text-decoration:none;font-size:10px}.fm-an-download:hover{background:#eaecf0;color:#344054}
.fm-an-player.failed .fm-an-time{color:#b42318}
.fm-an-player audio{display:none!important}`;
    document.head.appendChild(style);
  }

  function peakList(peaks){
    const list = Array.isArray(peaks) ? peaks.map(Number).filter(Number.isFinite) : [];
    if (list.length <= MAX_BARS) return list.map((value) => clamp(value, .06, 1));
    // Keep the loudest value of each slice so a long recording still shows its shape in MAX_BARS bars.
    const step = list.length / MAX_BARS;
    return Array.from({ length:MAX_BARS }, (_, index) => {
      const slice = list.slice(Math.floor(index * step), Math.max(Math.floor(index * step) + 1, Math.floor((index + 1) * step)));
      return clamp(Math.max(...slice), .06, 1);
    });
  }

  function html(options = {}){
    ensureStyles();
    const url = clean(options.url);
    const duration = Number.isFinite(Number(options.duration)) ? Math.max(0, Number(options.duration)) : 0;
    const peaks = peakList(options.peaks);
    const label = clean(options.label) || text('m_927f9140952c71', 'Audio progress');
    const track = peaks.length
      ? peaks.map((value) => `<span class="fm-an-bar" style="--h:${Math.round(16 + value * 78)}%"></span>`).join('')
      : '<span class="fm-an-fill"></span>';
    const speed = options.speed === false ? '' : `<select class="fm-an-speed" data-fm-audio-speed aria-label="${esc(text('m_ap_speed', 'Playback speed'))}">${SPEEDS.map((value) => `<option value="${value}"${value === 1 ? ' selected' : ''}>${value}x</option>`).join('')}</select>`;
    const download = options.download
      ? `<a class="fm-an-download" href="${esc(url)}" download="${esc(typeof options.download === 'string' ? options.download : '')}" aria-label="${esc(text('m_ap_download', 'Download recording'))}" title="${esc(text('m_ap_download', 'Download recording'))}"><i class="fas fa-download"></i></a>`
      : '';
    return `<div class="fm-an-player" data-fm-audio data-patch-opaque data-duration="${esc(duration)}">`
      + `<button type="button" class="fm-an-play" data-fm-audio-play aria-label="${esc(text('m_ee4f1bcb190626', 'Play audio note'))}"><i class="fas fa-play"></i></button>`
      + `<div class="fm-an-wave${peaks.length ? '' : ' track'}" data-fm-audio-seek role="slider" tabindex="0" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">${track}</div>`
      + `<span class="fm-an-time">0:00 / ${formatTime(duration)}</span>${speed}${download}`
      + `<audio preload="none" hidden src="${esc(url)}"></audio></div>`;
  }

  function create(options = {}){
    const holder = document.createElement('div');
    holder.innerHTML = html(options);
    return holder.firstElementChild;
  }

  const playerOf = (node) => node?.closest?.('[data-fm-audio]') || null;
  const audioOf = (player) => player?.querySelector('audio') || null;

  function totalOf(player, audio){
    const raw = Number(audio?.duration);
    return Number.isFinite(raw) && raw > 0 ? raw : Number(player?.dataset.duration) || 0;
  }

  function render(player){
    const audio = audioOf(player);
    if (!audio) return;
    const rawCurrent = Number(audio.currentTime);
    const current = Number.isFinite(rawCurrent) ? Math.max(0, rawCurrent) : 0;
    const total = totalOf(player, audio);
    const progress = total > 0 ? clamp(current / total, 0, 1) : 0;
    const bars = player.querySelectorAll('.fm-an-bar');
    bars.forEach((bar, index) => {
      const played = index / bars.length <= progress && progress > 0;
      if (bar.classList.contains('played') !== played) bar.classList.toggle('played', played);
    });
    const fill = player.querySelector('.fm-an-fill');
    if (fill) fill.style.width = `${(progress * 100).toFixed(2)}%`;
    const time = player.querySelector('.fm-an-time');
    const label = `${formatTime(current)} / ${formatTime(total)}`;
    if (time && time.textContent !== label) time.textContent = label;
    const wave = player.querySelector('[data-fm-audio-seek]');
    const now = String(Math.round(progress * 100));
    if (wave && wave.getAttribute('aria-valuenow') !== now) wave.setAttribute('aria-valuenow', now);
  }

  function setPlaying(player, playing){
    const button = player.querySelector('[data-fm-audio-play]');
    if (!button) return;
    button.classList.toggle('playing', playing);
    button.innerHTML = playing ? '<i class="fas fa-pause"></i>' : '<i class="fas fa-play"></i>';
    button.setAttribute('aria-label', playing ? text('m_ap_pause', 'Pause') : text('m_ee4f1bcb190626', 'Play audio note'));
  }

  function seek(player, seconds){
    const audio = audioOf(player);
    const total = totalOf(player, audio);
    if (!audio || !(total > 0)) return;
    // Before metadata has loaded this sets where playback will start; the browser then asks for that byte range.
    audio.currentTime = clamp(seconds, 0, total);
    render(player);
  }

  function onClick(event){
    const play = event.target.closest?.('[data-fm-audio-play]');
    if (play) {
      const audio = audioOf(playerOf(play));
      if (!audio) return;
      if (audio.paused) {
        playerOf(play).classList.remove('failed');
        audio.play().catch(() => {});
      } else audio.pause();
      return;
    }
    const wave = event.target.closest?.('[data-fm-audio-seek]');
    if (wave) {
      const player = playerOf(wave);
      const rect = wave.getBoundingClientRect();
      seek(player, ((event.clientX - rect.left) / Math.max(1, rect.width)) * totalOf(player, audioOf(player)));
    }
  }

  function onKeydown(event){
    const wave = event.target.closest?.('[data-fm-audio-seek]');
    if (!wave || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const player = playerOf(wave);
    const audio = audioOf(player);
    const current = Number.isFinite(Number(audio?.currentTime)) ? Number(audio.currentTime) : 0;
    const total = totalOf(player, audio);
    const step = total > 600 ? 15 : 5;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? total : current + (event.key === 'ArrowRight' ? step : -step);
    seek(player, next);
  }

  function onChange(event){
    const select = event.target.closest?.('[data-fm-audio-speed]');
    const audio = audioOf(playerOf(select));
    if (!audio) return;
    const rate = clamp(select.value, .5, 3) || 1;
    // load() resets playbackRate to defaultPlaybackRate, so set both.
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  }

  // Media events do not bubble; listening in the capture phase on the document reaches every player's <audio>.
  function onMedia(event){
    const audio = event.target;
    if (!(audio instanceof HTMLMediaElement)) return;
    const player = playerOf(audio);
    if (!player || audioOf(player) !== audio) return;
    if (event.type === 'play') {
      // One player at a time.
      document.querySelectorAll('[data-fm-audio] audio').forEach((other) => { if (other !== audio && !other.paused) other.pause(); });
      setPlaying(player, true);
    } else if (event.type === 'pause') setPlaying(player, false);
    else if (event.type === 'ended') { setPlaying(player, false); audio.currentTime = 0; }
    else if (event.type === 'error') { setPlaying(player, false); player.classList.add('failed'); }
    else if (event.type === 'durationchange') {
      const duration = Number(audio.duration);
      if (Number.isFinite(duration) && duration > 0) player.dataset.duration = String(duration);
    }
    render(player);
  }

  function hydrate(container = document){
    container.querySelectorAll?.('[data-fm-audio-player]').forEach((mount) => {
      if (mount.fmAudioHydrated) return;
      mount.fmAudioHydrated = true;
      const peaks = clean(mount.dataset.peaks).split(',').filter(Boolean).map(Number).filter(Number.isFinite);
      mount.appendChild(create({ url:mount.dataset.url, duration:Number(mount.dataset.duration), peaks }));
    });
  }

  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('change', onChange);
  ['play', 'pause', 'ended', 'error', 'timeupdate', 'durationchange', 'seeked'].forEach((type) => document.addEventListener(type, onMedia, true));

  root.FirstMateAudioPlayer = { html, create, hydrate, formatTime };
})();

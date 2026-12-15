/* Sounds (GP-606): play every sound the app makes, to hear what people hear. There are no sound files: the
 * notification sounds and celebrations are drawn in the browser by PlatformCelebrations (named sounds from
 * PlatformCelebrations.sounds(), played with its own sound()/celebrate(), so this is exactly what plays). The few
 * other tones are written inline where they play; their rows here are copies, each naming its source, so keep them in
 * step when one changes. The candidates at the end are possible new-lead dings for Jack to compare: nothing uses them.
 * A link opens this section: /portal/?dev-console=sounds. */

let context = null;
function audio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!context || context.state === 'closed') context = new AudioCtx();
  if (context.state === 'suspended') context.resume().catch(() => {});
  return context;
}

/* notes: { freq, at, len, gain, type?, to? (frequency it glides to over len), hold? (flat level, no decay) }. */
function tones(notes, volume = 0.22) {
  const ctx = audio();
  if (!ctx) return;
  const now = ctx.currentTime + 0.02;
  for (const note of notes) {
    const osc = ctx.createOscillator(), gain = ctx.createGain(), start = now + note.at, end = start + note.len;
    osc.type = note.type || 'sine';
    osc.frequency.setValueAtTime(note.freq, start);
    if (note.to) osc.frequency.exponentialRampToValueAtTime(note.to, end);
    const level = volume * (note.gain ?? 1);
    if (note.hold) { gain.gain.setValueAtTime(level, start); gain.gain.setValueAtTime(level, end - 0.015); gain.gain.linearRampToValueAtTime(0, end); }
    else { gain.gain.setValueAtTime(0.0001, start); gain.gain.exponentialRampToValueAtTime(level, start + 0.015); gain.gain.exponentialRampToValueAtTime(0.0001, end); }
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(start); osc.stop(end + 0.03);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }
}

// platform-assistant.js voiceCue(): frequencies glide down to 82 % over each note.
const cue = (notes, volume) => () => tones(notes.map(([freq, at, len]) => ({ freq, at, len, to: freq * 0.82 })), volume);

export function mount(root, { T, esc, toast }) {
  const celebrations = () => window.PlatformCelebrations;
  const NAMED = {
    ding: [T('dc_snd_ding', 'Ding: new lead'), T('dc_snd_ding_when', 'When a new lead arrives (the default new-lead rules set Sound to ding), and any notification a rule sets to ding. Uses the same two notes as the general notification indicator.')],
    indicator: [T('dc_snd_indicator', 'Indicator: every other notification'), T('dc_snd_indicator_when', 'When any other notification arrives, for people who have sound on for it. Two notes, 659 then 880 Hz, half a second.')],
    chime: [T('dc_snd_chime', 'Chime'), T('dc_snd_chime_when', 'A notification a rule sets to chime. It is also the small celebration\'s sound. Four rising notes, C5 E5 G5 C6.')]
  };
  const sample = T('dc_snd_celebration_text', 'Sound preview');
  const groups = [
    [T('dc_snd_notifications', 'Notifications'), () => (celebrations()?.sounds?.() || Object.keys(NAMED)).map((name) => ({
      id: `named:${name}`, label: NAMED[name]?.[0] || name, when: NAMED[name]?.[1] || '', play: () => celebrations()?.sound?.(name), needs: true
    }))],
    [T('dc_snd_celebrations', 'Celebrations'), () => [
      { id: 'celebrate:small', label: T('dc_snd_small', 'Small celebration'), when: T('dc_snd_small_when', 'A small win (a celebration notification or a rule). The chime plus a message at the top. Plays even when the organization has celebrations off here.'), play: () => celebrations()?.celebrate?.('small', { force: true, text: sample }), needs: true },
      { id: 'celebrate:large', label: T('dc_snd_large', 'Large celebration'), when: T('dc_snd_large_when', 'A big win (a signed contract, for example). An eight-note fanfare with confetti.'), play: () => celebrations()?.celebrate?.('large', { force: true, text: sample }), needs: true }
    ]],
    [T('dc_snd_elsewhere', 'Elsewhere in the app'), () => [
      { id: 'pop', label: T('dc_snd_pop', 'Assistant message pop'), when: T('dc_snd_pop_when', 'A quiet pop when the assistant pops a message in (platform-assistant.js playPop).'), play: () => tones([{ freq: 540, to: 1150, at: 0, len: 0.16 }], 0.12) },
      { id: 'voice:start', label: T('dc_snd_voice_start', 'Assistant voice: calling'), when: T('dc_snd_voice_start_when', 'Starting a voice conversation with the assistant (voiceCue start). A faint low pulse repeats until it connects.'), play: cue([[380, 0, 0.16], [560, 0.1, 0.22]], 0.035) },
      { id: 'voice:connected', label: T('dc_snd_voice_connected', 'Assistant voice: connected'), when: T('dc_snd_voice_connected_when', 'The voice conversation connected (voiceCue connected).'), play: cue([[480, 0, 0.15], [720, 0.1, 0.2], [960, 0.22, 0.25]], 0.025) },
      { id: 'voice:end', label: T('dc_snd_voice_end', 'Assistant voice: ended'), when: T('dc_snd_voice_end_when', 'The voice conversation ended (voiceCue).'), play: cue([[540, 0, 0.19], [320, 0.14, 0.28]], 0.025) },
      { id: 'dtmf', label: T('dc_snd_dtmf', 'Phone keypad key'), when: T('dc_snd_dtmf_when', 'Each key pressed on the phone tray keypad: the real telephone tone for that key (here, 1: 697 + 1209 Hz).'), play: () => tones([{ freq: 697, at: 0, len: 0.13, hold: true }, { freq: 1209, at: 0, len: 0.13, hold: true }], 0.08) },
      { id: 'test-tone', label: T('dc_snd_test_tone', 'Speaker test tone'), when: T('dc_snd_test_tone_when', 'Only when someone taps Tone in the phone tray\'s Test audio, or tests their speaker in a Messages huddle. A plain 440 Hz beep.'), play: () => tones([{ freq: 440, at: 0, len: 0.4, hold: true }], 0.12) },
      { id: 'queue-ding', label: T('dc_snd_queue_ding', 'Measure queue ding (staff only)'), when: T('dc_snd_queue_ding_when', 'FirstMeasure staff editor only: the Next in queue button becoming available. The one real sound file, /measure/internal/audio/ding.mp3. Customers never hear it.'), play: () => { const a = new Audio('/measure/internal/audio/ding.mp3'); a.volume = 0.85; a.play().catch(() => {}); } }
    ]],
    [T('dc_snd_candidates', 'Possible new-lead dings (not used)'), () => [
      { id: 'cand:lower', label: T('dc_snd_cand_lower', 'Lower bell'), when: T('dc_snd_cand_lower_when', 'The original bell an octave down (659 Hz, E5) with softer overtones.'), play: () => tones([{ freq: 659.25, at: 0, len: 1.5, gain: 0.95 }, { freq: 1318.51, at: 0, len: 0.6, gain: 0.18 }, { freq: 1977.53, at: 0, len: 0.25, gain: 0.06 }], 0.26) },
      { id: 'cand:two', label: T('dc_snd_cand_two', 'Warm two-note'), when: T('dc_snd_cand_two_when', 'G4 then C5, soft and rounded, like a doorbell.'), play: () => tones([{ freq: 392, at: 0, len: 0.7, gain: 0.9, type: 'triangle' }, { freq: 523.25, at: 0.16, len: 1.1, gain: 1, type: 'triangle' }, { freq: 1046.5, at: 0.16, len: 0.4, gain: 0.08 }], 0.3) },
      { id: 'cand:marimba', label: T('dc_snd_cand_marimba', 'Marimba'), when: T('dc_snd_cand_marimba_when', 'Three short wooden notes rising, C5 E5 A5.'), play: () => tones([0, 0.11, 0.22].map((at, i) => ({ freq: [523.25, 659.25, 880][i], at, len: i === 2 ? 0.55 : 0.28, gain: 0.9 })).concat([0, 0.11, 0.22].map((at, i) => ({ freq: [523.25, 659.25, 880][i] * 4, at, len: 0.05, gain: 0.12 }))), 0.28) }
    ]]
  ];
  const link = `${location.origin}/portal/?dev-console=sounds`;
  const rows = [];
  root.innerHTML = `<p class="fm-dc-intro">${esc(T('dc_snd_intro', 'Every sound the app plays, made in the browser. Tap one to hear it on this device. Link to this list:'))} <a class="fm-dc-link" href="${esc(link)}" style="display:inline;width:auto">${esc(link)}</a></p>`
    + groups.map(([heading], g) => `<h3 class="fm-dc-h">${esc(heading)}</h3><div data-dc-snd-group="${g}"></div>`).join('');
  groups.forEach(([, list], g) => {
    const box = root.querySelector(`[data-dc-snd-group="${g}"]`);
    for (const sound of list()) {
      rows.push(sound);
      const row = document.createElement('div'); row.className = 'fm-dc-row';
      row.innerHTML = `<button type="button" class="fm-dc-btn" data-dc-snd="${esc(sound.id)}" aria-label="${esc(T('dc_snd_play', 'Play'))}: ${esc(sound.label)}" style="flex:none"><i class="fas fa-play" aria-hidden="true"></i></button><span>${esc(sound.label)}<small>${esc(sound.when)}</small></span>`;
      box.append(row);
    }
  });
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-dc-snd]');
    const sound = button && rows.find((s) => s.id === button.dataset.dcSnd);
    if (!sound) return;
    if (sound.needs && !celebrations()) { toast(T('dc_snd_missing', 'The notification sounds are not on this page.')); return; }
    try { sound.play(); } catch (_) {}
  });
}

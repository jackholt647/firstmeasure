/* public/libraries/apps/comms/settings.js
 *
 * Communications' settings (docs/architecture/communications-app.md, "Settings"), on the settings kit every app uses
 * (libraries/settings-kit/kit.js, docs/architecture/settings.md): one set of pages for the window behind the gear and
 * for Settings › Communications. The pages are registered with `define` by settings-phone.js and settings-messages.js;
 * here is what they share: how they read and write, and the controls only calls have.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || root.FirstMateCommsSettings?.define) return;
  const { esc, clean, object, array, fa, menu, phoneText, phoneValue, initials, grow } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('comms', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };

  const PARTS = {
    /* Where a call goes: options.kinds in order. The value is a routing target: { kind, id, number, message }. */
    target(host, at, ctx){
      const kinds = at.options.kinds || ['voicemail', 'forward', 'announcement', 'user', 'group'];
      const icons = { ring:'fa-bell', voicemail:'fa-voicemail', forward:'fa-share', announcement:'fa-bullhorn', user:'fa-user', group:'fa-users' };
      const name = (one) => one.kind === 'user' ? ctx.personName(one.id) : one.kind === 'group' ? ctx.teamName(one.id) : { ring:t('set_to_ring', 'Whoever answers this number'), voicemail:t('set_to_voicemail', 'Voicemail'), forward:t('set_to_number', 'Another number'), announcement:t('set_to_message', 'Say something and hang up') }[one.kind];
      let draft = null;
      const now = () => draft || { kind:'voicemail', id:'', number:'', message:'', ...object(at.get()) };
      const draw = () => {
        const one = now();
        host.innerHTML = `<button type="button" class="fmst-pick" data-pick>${fa(icons[one.kind] || 'fa-voicemail')}<span>${esc(name(one))}</span>${fa('fa-chevron-down')}</button>${one.kind === 'forward' ? `<span class="fmst-input" style="width:180px"><input type="tel" data-number value="${esc(one.number ? phoneText(one.number) : '')}" placeholder="(555) 555-0123" aria-label="${esc(t('set_to_number', 'Another number'))}"></span>` : ''}${one.kind === 'announcement' ? `<textarea class="fmst-words" rows="2" data-message maxlength="1500" aria-label="${esc(t('set_what_we_say', 'What callers hear'))}" placeholder="${esc(t('set_what_we_say', 'What callers hear'))}">${esc(one.message)}</textarea>` : ''}`;
      };
      const give = (one) => { const ready = one.kind === 'forward' ? !!one.number : one.kind === 'announcement' ? !!clean(one.message) : true; draft = ready ? null : one; if (ready) at.set(one); };
      draw();
      at.redraw(() => { if (!host.contains(document.activeElement)) draw(); });
      host.addEventListener('click', (event) => {
        const pick = event.target.closest('[data-pick]');
        if (!pick) return;
        const teams = ctx.teams().filter((team) => team.id !== at.options.not), items = kinds.filter((kind) => !['user', 'group'].includes(kind)).map((kind) => ({ id:kind, kind, label:name({ kind }), icon:icons[kind] }));
        if (kinds.includes('group') && teams.length) items.push({ head:t('set_teams', 'Teams') }, ...teams.map((team) => ({ id:team.id, kind:'group', label:team.label, icon:'fa-users' })));
        if (kinds.includes('user')) items.push({ head:t('set_people', 'People') }, ...ctx.people().map((one) => ({ id:one.id, kind:'user', label:one.name, avatar:true })));
        for (const item of items) item.on = item.kind === now().kind && (!['user', 'group'].includes(item.kind) || item.id === now().id);
        menu(pick, items, (item) => { give({ kind:item.kind, id:['user', 'group'].includes(item.kind) ? item.id : '', number:item.kind === 'forward' ? now().number : '', message:item.kind === 'announcement' ? now().message : '' }); draw(); requestAnimationFrame(() => host.querySelector('[data-number],[data-message]')?.focus()); });
      });
      host.addEventListener('change', (event) => {
        event.stopPropagation();
        if (event.target.dataset.number !== undefined) { const number = phoneValue(event.target.value); if (!number) { ctx.say('wait', t('set_number_wrong', 'Enter the whole phone number.')); return; } event.target.value = phoneText(number); give({ ...now(), kind:'forward', number }); }
        if (event.target.dataset.message !== undefined) give({ ...now(), kind:'announcement', message:clean(event.target.value) });
      });
    },

    /* What a caller hears before the tone: words we read out, or a recording. options: { media, only: 'recording' } */
    greeting(host, at, ctx){
      const { media, only = '', placeholder = '' } = at.options;
      let recording = null, kind = only || at.doc.get(media) ? 'recording' : 'words', busy = false, url = '', heard = '';
      const id = () => clean(at.doc.get(media));
      const draw = () => {
        const has = id();
        host.innerHTML = `${only ? '' : `<span class="fmst-seg" role="radiogroup"><button type="button" role="radio" data-kind="words" aria-checked="${kind === 'words'}">${esc(t('set_read_out', 'Read out'))}</button><button type="button" role="radio" data-kind="recording" aria-checked="${kind === 'recording'}">${esc(t('set_recording', 'Recording'))}</button></span>`}
          ${kind === 'words' ? `<textarea class="fmst-words" rows="2" data-words maxlength="1500" aria-label="${esc(t('set_what_we_say', 'What callers hear'))}" placeholder="${esc(placeholder)}">${esc(at.get() || '')}</textarea>` : `<div class="fmst-record">${has ? '<span class="fmst-player" data-player></span>' : ''}<button type="button" class="fmst-btn ${recording ? 'live' : ''}" data-record ${busy ? 'disabled' : ''}>${fa(busy ? 'fa-circle-notch fa-spin' : recording ? 'fa-stop' : 'fa-microphone')}<span>${esc(recording ? t('set_stop', 'Stop') : has ? t('set_record_again', 'Record again') : t('set_record', 'Record'))}</span></button>${recording ? '' : `<label class="fmst-btn">${fa('fa-arrow-up-from-bracket')}${esc(t('set_upload', 'Upload'))}<input type="file" accept="audio/mpeg,audio/wav,.mp3,.wav" data-upload hidden></label>`}</div>`}`;
        if (kind === 'recording' && has) void player(has);
      };
      async function player(greeting){
        try { if (heard !== greeting) { url = (await ctx.phone(`/greetings/${encodeURIComponent(greeting)}`)).url; heard = greeting; } } catch (_) { url = ''; }
        const place = host.querySelector('[data-player]');
        if (place && id() === greeting) { if (url && root.FirstMateAudioPlayer) place.innerHTML = root.FirstMateAudioPlayer.html({ url, label:t('set_recording', 'Recording') }); else place.remove(); }
      }
      async function keep(blob, name){
        busy = true; draw();
        try { const saved = await ctx.phone('/greetings', { name, file:await base64(blob) }); heard = ''; at.doc.set(media, saved.greeting.id); kind = 'recording'; }
        catch (error) { ctx.say('failed', error.message); }
        busy = false; if (host.isConnected) draw();
      }
      async function record(){
        if (recording) { recording.stop(); return; }
        if (!root.navigator.mediaDevices?.getUserMedia || !root.MediaRecorder) { ctx.say('failed', t('set_cannot_record', 'This browser cannot record. Upload an MP3 or WAV instead.')); return; }
        try {
          const stream = await (root.FirstMateMicAccess?.getStream({ audio:true }, { purpose:'record your greeting' }) ?? root.navigator.mediaDevices.getUserMedia({ audio:true }));
          const parts = [], recorder = new MediaRecorder(stream), timer = setTimeout(() => recorder.state === 'recording' && recorder.stop(), 60000);
          recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
          recorder.onstop = async () => { clearTimeout(timer); stream.getTrafmst().forEach((track) => track.stop()); recording = null; if (!host.isConnected) return; try { await keep(await wav(new Blob(parts, { type:recorder.mimeType })), 'Recorded greeting.wav'); } catch (error) { ctx.say('failed', error.message); draw(); } };
          recording = recorder; recorder.start(); draw();
        } catch (error) { ctx.say('failed', clean(error?.message) || t('set_no_microphone', 'The microphone could not be used.')); }
      }
      draw();
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        if (hit.dataset.kind) { if (hit.dataset.kind === kind) return; kind = hit.dataset.kind; if (kind === 'words' && id()) at.doc.set(media, ''); draw(); return; }
        if (hit.dataset.record !== undefined) void record();
      });
      host.addEventListener('input', (event) => { event.stopPropagation(); if (event.target.dataset.words !== undefined) { grow(event.target); at.set(event.target.value, { soon:true }); } });
      host.addEventListener('change', (event) => { event.stopPropagation(); const file = event.target.dataset.upload !== undefined && event.target.files?.[0]; if (!file) return; if (file.size > 4 * 1024 * 1024) { ctx.say('failed', t('set_too_large', 'Choose a recording up to 4 MB.')); return; } void keep(file, file.name); });
      return () => { if (recording) { recording.onstop = null; recording.stream.getTrafmst().forEach((track) => track.stop()); recording = null; } };
    }

  };
  const base64 = (blob) => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('The file could not be read.')); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(blob); });
  /** Phone lines play 16 kHz mono WAV. */
  async function wav(blob){
    const context = new AudioContext();
    let audio;
    try { audio = await context.decodeAudioData(await blob.arrayBuffer()); } finally { await context.close(); }
    const offline = new OfflineAudioContext(1, Math.ceil(Math.min(audio.duration, 60) * 16000), 16000), source = offline.createBufferSource();
    source.buffer = audio; source.connect(offline.destination); source.start();
    const samples = (await offline.startRendering()).getChannelData(0), buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer), ascii = (at, say) => [...say].forEach((ch, index) => view.setUint8(at + index, ch.charCodeAt(0)));
    ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true));
    return new Blob([buffer], { type:'audio/wav' });
  }

  // What older links and buttons called these pages.
  const OLD = { setup:'me', personal:'me', general:'inbox', email:'inbox', call_workflows:'lists', numbers:'numbers', groups:'numbers', ports:'numbers', messaging:'texts', registration:'texts', service:'calls', sms:'texts', live_chat:'chat', widget:'chat', hours:'chat', routing:'chat', team:'chat', ai:'chat' };
  const S = root.FirstMateCommsSettings = K.create({
    id:'communications', title:() => t('app_title', 'Communications'), icon:'fa-tower-broadcast', old:OLD, kept:['comms', 'project', 'chat', 'work'], parts:PARTS,
    context(ctx){
      ctx.request = (path, body, method) => root.CommsAPI.customer(ctx.org, path, body, method);
      ctx.phone = (path = '', body, method) => ctx.request(`phone${path}`, body, method);
      /** Reads or writes another part of the API: v1('chat/organizations/…'). */
      ctx.v1 = (path, body, method) => root.PlatformAPI.request(`${root.CommsAPI.baseUrl().replace(/\/comms\/?$/, '')}/${path}`, { method:method || (body === undefined ? 'GET' : 'POST'), ...(body === undefined ? {} : { body }) });
      ctx.people = () => array(ctx.data.phone?.people).length ? ctx.data.phone.people : array(ctx.data.everyone);
      ctx.teams = () => array(ctx.data.phone?.groups);
      ctx.personName = (id) => [...array(ctx.data.phone?.people), ...array(ctx.data.everyone)].find((one) => one.id === id)?.name || t('set_gone_person', 'Former user');
    }
  });
  S.kit = { ...S.kit, t };
})(window);

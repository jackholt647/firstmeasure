/* public/libraries/apps/comms/kit-composer.js
 * The one reply box of Communications (GP-745, docs/architecture/communications-app.md): the same in the
 * Communications tab, a project's Comms tab, a widget and a phone, for email, texts and chat.
 *
 *   CommsComposer.mount(host, { channel, draft, placeholder, voice, notice, note, waiting(), onSend(message), onTyping(), onChange() })
 *     -> { element, draft, focus(), setText(text), sync(), notice(text), destroy() }
 *
 * `draft` ({ body, files, note, buttons }) belongs to the caller, so moving between conversations or drawing again never
 * loses what was typed. Email: the editor's Markdown is the text part and, rendered, the HTML part; files go as the
 * sender's own media (slot email_attachment). Texts: plain text, one image or one audio note. Chat: plain text and an
 * audio note. The box never sends by itself: onSend gets what to send and the caller shows it at once.
 */
(function(){
  'use strict';
  const root = window;
  if (root.CommsComposer) return;

  const EMAIL_BYTES = 10 * 1024 * 1024;
  const EMAIL_FILES = 10;
  const SMS_LIMIT = 1600;
  const SMS_FORMATS = ['Bulleted list', 'Numbered list', 'Link'];

  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const t = (key, english, vars) => {
    const words = globalThis.PlatformLanguage?.text?.('comms', key, english, vars) ?? english;
    return vars ? String(words).replace(/\{(\w+)\}/g, (whole, name) => vars[name] ?? whole) : String(words);
  };
  const orgId = () => clean(root.__APP?.userOrgId || root.__APP?.orgId);
  const userId = () => clean(root.__APP?.userId || root.Portal?.currentUser?.id);
  const widgets = () => root.FirstMateChannels?.composerWidgets || null;
  const fileKey = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const fileSize = (bytes) => { const value = Number(bytes) || 0; return value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`; };
  const voiceIcon = (mode) => `<span class="ck-voice-icon" data-voice="${mode}" aria-hidden="true"></span>`;
  const coarse = () => !!root.matchMedia?.('(pointer:coarse)').matches;

  // ---- What is sent -----------------------------------------------------------------------------------------------

  const withoutTableWidths = (markdown) => String(markdown || '').replace(/^<!--fm-table-widths:[\d.,]+-->$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  // GP-243: a link the draft names in `buttons` is drawn and sent as a button.
  const BUTTON_STYLE = 'display:inline-block;margin:6px 0;padding:10px 18px;border-radius:6px;background:#155eef;color:#ffffff;font-weight:600;text-decoration:none';
  function styleButtons(scope, buttons){
    if (!Array.isArray(buttons) || !buttons.length) return;
    scope.querySelectorAll('a[href]').forEach((link) => { if (buttons.includes(link.getAttribute('href'))) link.setAttribute('style', BUTTON_STYLE); });
  }

  /** An email's two bodies: Markdown without the editor's table notes, and the same words as inline-styled HTML. */
  function emailBodies(markdown, buttons){
    const text = withoutTableWidths(markdown);
    const render = widgets()?.renderBody;
    if (!render || !text) return { text, html:'' };
    const box = document.createElement('div');
    box.innerHTML = render({ text:markdown });
    const styles = {
      TABLE:'border-collapse:collapse;margin:8px 0', TH:'border:1px solid #d0d5dd;padding:6px 10px;background:#f8fafc;text-align:left', TD:'border:1px solid #d0d5dd;padding:6px 10px;vertical-align:top',
      BLOCKQUOTE:'margin:8px 0;padding:0 0 0 12px;border-left:3px solid #d0d5dd;color:#475467', PRE:'margin:8px 0;padding:10px 12px;border-radius:6px;background:#f2f4f7;white-space:pre-wrap',
      CODE:'font-family:Menlo,Consolas,monospace;font-size:90%', UL:'margin:6px 0;padding-left:24px', OL:'margin:6px 0;padding-left:24px'
    };
    box.querySelectorAll('*').forEach((node) => {
      [...node.attributes].forEach((attribute) => { if (!['href', 'target', 'rel', 'style'].includes(attribute.name)) node.removeAttribute(attribute.name); });
      if (styles[node.tagName]) node.setAttribute('style', [node.getAttribute('style'), styles[node.tagName]].filter(Boolean).join(';'));
    });
    styleButtons(box, buttons);
    return { text, html:`<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#101828">${box.innerHTML}</div>` };
  }

  /** Plain words: lists stay as typed, a link becomes "label (url)", emphasis marks are dropped. */
  function plainText(markdown){
    return withoutTableWidths(markdown)
      .replace(/\[((?:\\.|[^\]\\\n])+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => { const text = label.replace(/\\([\[\]\\])/g, '$1'); const href = url.replace(/%28/g, '(').replace(/%29/g, ')'); return text === href ? href : `${text} (${href})`; })
      .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/~~([^~\n]+)~~/g, '$1').replace(/(^|[\s(])_([^_\n]+)_/g, '$1$2')
      .replace(/^```.*$/gm, '').replace(/`([^`\n]+)`/g, '$1').replace(/\\\|/g, '|').trim();
  }

  async function upload(file, slot){
    const media = root.PlatformAPI?.media;
    const failed = () => new Error(t('kit_upload_failed', 'Could not upload this file.'));
    if (!media?.upload) throw failed();
    const result = await media.upload(orgId(), file, { ownerType:'user', ownerId:userId(), slot, scope:'communications' });
    const stored = object(result?.media || result);
    if (!clean(stored.id)) throw failed();
    return stored;
  }

  // The phone tray's preparation (comms/phone-tray.js): JPG, PNG, GIF or WebP, made a JPEG under the MMS limit.
  async function prepareImage(file){
    const prepare = root.Portal?.PhoneTexting?.prepareImage;
    if (prepare) return prepare(file);
    if (!['image/jpeg', 'image/png', 'image/gif'].includes(file.type) || file.size > 900 * 1024) throw new Error(t('kit_image_limit', 'Attach a JPG, PNG, or GIF image under 900 KB.'));
    return file;
  }

  // ---- The box ----------------------------------------------------------------------------------------------------

  const emptyDraft = () => ({ body:'', files:[], note:false, format:false });

  function mount(host, options = {}){
    const channel = options.channel === 'email' ? 'email' : options.channel === 'sms' ? 'sms' : 'webchat';
    const email = channel === 'email', sms = channel === 'sms';
    const draft = Object.assign(options.draft || {}, { ...emptyDraft(), ...(options.draft || {}) });
    const voice = clean(options.voice) !== 'off' && !!root.FirstMateAudioNotes;
    const attachLabel = sms ? t('kit_attach_image', 'Attach an image') : t('kit_attach', 'Attach files');
    const tool = (name, icon, label, extra = '') => `<button type="button" class="ck-tool" data-tool="${name}" title="${esc(label)}" aria-label="${esc(label)}" ${extra}>${icon}</button>`;
    const fa = (icon) => `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
    let editor = null, picker = null, destroyed = false, typingAt = 0;

    const box = document.createElement('div');
    box.className = 'ck-composer';
    box.dataset.channel = channel;
    box.innerHTML = `
      <div class="ck-composer-format" data-format><div></div></div>
      <div class="ck-composer-edit" data-edit></div>
      <div class="ck-composer-notice" data-notice><div><span></span></div></div>
      <div class="ck-composer-files" data-files></div>
      <div class="ck-composer-voice" data-voice-mount></div>
      <div class="ck-composer-error" data-error role="alert"><div></div></div>
      <div class="ck-composer-tools">
        <span class="ck-composer-more">${tool('more', fa('fa-plus'), t('kit_add', 'Add'), 'aria-expanded="false"')}</span>
        <span class="ck-composer-extras" data-extras>
          ${email ? tool('format', '<span class="ck-aa" aria-hidden="true">Aa</span>', t('kit_formatting', 'Formatting'), 'aria-pressed="false"') : ''}
          ${email || sms ? `${tool('attach', fa(sms ? 'fa-image' : 'fa-paperclip'), attachLabel)}<input type="file" ${sms ? 'accept="image/jpeg,image/png,image/gif,image/webp"' : 'multiple'} hidden data-file>` : ''}
          ${root.FirstMateChannels?.mountEmojiPicker ? tool('emoji', fa('fa-face-smile'), t('kit_emoji', 'Emoji'), 'aria-expanded="false"') : ''}
          ${voice ? `${tool('dictation', voiceIcon('dictation'), t('kit_dictate', 'Dictate'), 'aria-pressed="false"')}${tool('record', voiceIcon('record'), t('kit_audio', 'Record audio'), 'aria-pressed="false"')}` : ''}
          ${options.note ? tool('note', fa('fa-note-sticky'), t('kit_note', 'Team note'), 'aria-pressed="false"') : ''}
        </span>
        <button type="button" class="ck-send" data-send title="${esc(t('kit_send', 'Send'))}" aria-label="${esc(t('kit_send', 'Send'))}">${fa('fa-paper-plane')}</button>
      </div>
      <div class="ck-emoji" data-emoji hidden></div>`;
    host.appendChild(box);
    const $ = (selector) => box.querySelector(selector);
    const usable = () => draft.files.filter((file) => file.status !== 'failed');
    const bytes = () => usable().reduce((sum, file) => sum + file.size, 0);

    // The editor. Email writes with formatting (its bar folds away behind Aa); a text or a chat message is plain.
    function placeholder(){ return draft.note ? t('kit_note_placeholder', 'Only your team sees this') : options.placeholder || (sms ? t('kit_text_placeholder', 'Text message') : email ? t('kit_email_placeholder', 'Write an email') : t('kit_chat_placeholder', 'Message')); }
    const rich = widgets()?.createEditor && (email || sms);
    editor = rich ? widgets().createEditor(placeholder()) : Object.assign(document.createElement('textarea'), { rows:1, spellcheck:true });
    editor.classList.add('ck-editor');
    editor.dataset.composerInput = '';
    if (rich && widgets()?.formatBar && email) $('[data-format] > div').append(widgets().formatBar(editor));
    $('[data-edit]').append(editor);
    if (draft.body) editor.value = draft.body;
    styleButtons(editor, draft.buttons);
    const grow = () => { if (editor.tagName !== 'TEXTAREA') return; editor.style.height = 'auto'; editor.style.height = `${Math.min(180, editor.scrollHeight)}px`; };
    editor.addEventListener('input', () => {
      draft.body = editor.value;
      grow(); sync(); options.onChange?.(draft);
      if (options.onTyping && draft.body && !draft.note && Date.now() - typingAt > 3000) { typingAt = Date.now(); options.onTyping(); }
    });
    editor.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      const command = event.ctrlKey || event.metaKey;
      // Enter sends a text or a chat message on a keyboard; an email needs Ctrl or Cmd, and a phone's Enter is a new line.
      if (event.key === 'Enter' && !event.shiftKey && (command || (!email && !coarse()))) { event.preventDefault(); void send(); return; }
      if (sms && command && !event.altKey && ['b', 'i', 'u'].includes(event.key.toLowerCase())) event.preventDefault();
    });
    editor.addEventListener('paste', (event) => {
      const files = [...(event.clipboardData?.files || [])];
      if (files.length && (email || sms)) { event.preventDefault(); files.forEach(attach); }
    });
    if (email || sms) {
      const dragged = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
      box.addEventListener('dragover', (event) => { if (dragged(event)) { event.preventDefault(); box.classList.add('is-drop'); } });
      box.addEventListener('dragleave', (event) => { if (!box.contains(event.relatedTarget)) box.classList.remove('is-drop'); });
      box.addEventListener('drop', (event) => { box.classList.remove('is-drop'); if (!dragged(event)) return; event.preventDefault(); [...event.dataTransfer.files].forEach(attach); });
    }

    // ---- files, audio, emoji
    async function attach(file){
      const kept = usable();
      const item = { key:fileKey(), name:clean(file.name) || t('kit_attachment', 'Attachment'), size:Number(file.size) || 0, status:'uploading', media_id:'', error:'' };
      const refuse = sms && kept.length ? t('kit_one_attachment', 'A text can carry one image or one audio note.')
        : kept.length >= EMAIL_FILES ? t('kit_ten_files', 'Attach up to 10 files to one email.')
          : !sms && bytes() + item.size > EMAIL_BYTES ? t('kit_ten_megabytes', 'Attachments can add up to 10 MB per email.') : '';
      if (refuse) { fail(refuse); return; }
      draft.files.push(item);
      paintFiles();
      try {
        let ready = file;
        if (sms) {
          ready = await prepareImage(file);
          Object.assign(item, { image:true, name:clean(ready.name) || item.name, size:Number(ready.size) || item.size, preview:URL.createObjectURL(ready) });
        }
        item.media_id = clean((await upload(ready, sms ? 'sms_image' : 'email_attachment')).id);
        item.status = 'ready';
      } catch (error) { Object.assign(item, { status:'failed', error:error?.message || t('kit_upload_failed', 'Could not upload this file.') }); }
      paintFiles();
    }
    function removeFile(key, gone){
      const chip = gone ? null : $(`[data-file-key="${CSS.escape(key)}"]`);
      // It goes the way it came before the row closes up.
      if (chip?.animate && !root.matchMedia?.('(prefers-reduced-motion:reduce)').matches) {
        const finish = () => removeFile(key, true);
        chip.style.pointerEvents = 'none';
        chip.animate([{ opacity:1, transform:'none' }, { opacity:0, transform:'scale(.92)' }], { duration:120, easing:'ease-in', fill:'forwards' }).finished.then(finish, finish);
        return;
      }
      const removed = draft.files.find((file) => file.key === key);
      draft.files = draft.files.filter((file) => file.key !== key);
      if (removed?.audio) $('[data-voice-mount]')?.replaceChildren();
      if (removed?.preview) URL.revokeObjectURL(removed.preview);
      paintFiles();
    }
    function paintFiles(){
      if (destroyed) return;
      const list = $('[data-files]');
      const html = draft.files.filter((file) => !file.audio).map((file) => `<span class="ck-file${file.status === 'failed' ? ' failed' : ''}" data-file-key="${esc(file.key)}" title="${esc(file.error || file.name)}">${file.preview && file.status !== 'failed' ? `<img src="${esc(file.preview)}" alt="">` : fa(file.status === 'uploading' ? 'fa-circle-notch fa-spin' : file.status === 'failed' ? 'fa-triangle-exclamation' : 'fa-paperclip')}<span>${esc(file.name)}</span><small>${file.status === 'uploading' ? '' : file.status === 'failed' ? esc(file.error) : fileSize(file.size)}</small><button type="button" data-remove="${esc(file.key)}" aria-label="${esc(t('kit_remove', 'Remove'))}">${fa('fa-xmark')}</button></span>`).join('');
      const patch = root.PlatformUI?.patchChildren;
      if (patch) patch(list, html, { key:(node) => node.dataset?.fileKey || null }); else list.innerHTML = html;
      const audio = draft.files.find((file) => file.audio), place = $('[data-voice-mount]');
      if (audio && place && !place.firstChild && !draft.recording) root.FirstMateAudioNotes?.mountPrepared?.(place, { url:audio.url, duration:audio.duration, peaks:audio.peaks, onRemove:() => removeFile(audio.key) });
      sync();
      options.onChange?.(draft);
    }

    // Dictation types into the editor. An email's audio note is a WAV any mail client plays, attached as a file; a
    // text's is a short 8 kHz WAV sent as MMS media; a chat's plays in the conversation.
    async function record(mode){
      const library = root.FirstMateAudioNotes, place = $('[data-voice-mount]');
      if (draft.recording) { if (draft.recording === mode) draft.recorder?.stop?.(); return; }
      if (!library?.prepareInline || !place) return;
      const key = fileKey();
      const name = `${t('kit_audio_note', 'Audio note')} ${new Date().toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }).replace(/[/:]/g, '-')}.wav`;
      let size = 0, url = '';
      draft.recording = mode;
      sync();
      try {
        const prepared = await library.prepareInline(orgId(), '', {
          mount:place, mode:mode === 'record' && channel === 'webchat' ? 'attachment' : mode, maxSeconds:sms ? 30 : 120,
          onRecordingState:(control) => { draft.recorder = control; },
          ...(mode === 'record' && sms ? { format:'wav', sampleRate:8000 } : {}),
          ...(mode === 'record' && email ? {
            format:'wav', sampleRate:16000,
            upload:async (recorded) => {
              const file = new File([recorded], name, { type:'audio/wav' });
              size = file.size;
              if (bytes() + size > EMAIL_BYTES) throw new Error(t('kit_ten_megabytes', 'Attachments can add up to 10 MB per email.'));
              const stored = await upload(file, 'email_attachment');
              url = URL.createObjectURL(file);
              return { media_id:clean(stored.id), file_name:name, content_type:'audio/wav', url };
            }
          } : {}),
          onRemove:() => removeFile(key)
        });
        if (mode === 'dictation') {
          draft.body = [clean(editor.value), clean(prepared.text)].filter(Boolean).join(' ');
          editor.value = draft.body; grow(); focus();
        } else if (prepared.attachment?.media_id) {
          draft.files.push({ key, audio:true, status:'ready', name, size, media_id:prepared.attachment.media_id, url:url || clean(prepared.attachment.public_url || prepared.attachment.url), duration:prepared.metadata?.duration_seconds, peaks:prepared.metadata?.peaks, voice:email ? null : { ...prepared.metadata, ...prepared.attachment } });
        }
      } catch (error) { if (!/cancelled/i.test(clean(error?.message))) fail(error?.message || t('kit_audio_failed', 'Recording failed.')); }
      draft.recording = '';
      draft.recorder = null;
      sync();
    }

    function closeEmoji(){
      const pop = $('[data-emoji]');
      if (pop.hidden) return;
      picker?.destroy?.(); picker = null;
      pop.classList.add('is-leaving');
      setTimeout(() => { pop.hidden = true; pop.classList.remove('is-leaving'); pop.replaceChildren(); }, 130);
      $('[data-tool="emoji"]')?.setAttribute('aria-expanded', 'false');
    }
    function toggleEmoji(){
      const pop = $('[data-emoji]'), button = $('[data-tool="emoji"]');
      if (!pop.hidden) { closeEmoji(); return; }
      // Open on the side of the box with more room.
      const panel = (box.closest('.ck-pane') || document.documentElement).getBoundingClientRect(), rect = box.getBoundingClientRect();
      pop.classList.toggle('below', panel.bottom - rect.bottom > rect.top - panel.top);
      pop.hidden = false;
      // Over its own button, kept inside the box.
      const at = button.getBoundingClientRect(), wide = pop.offsetWidth;
      pop.style.left = `${Math.round(Math.max(0, Math.min(at.left + at.width / 2 - wide / 2, rect.right - wide) - rect.left))}px`;
      button.setAttribute('aria-expanded', 'true');
      picker = root.FirstMateChannels.mountEmojiPicker(pop, (emoji) => {
        if (editor.insertText) editor.insertText(emoji); else editor.setRangeText(emoji, editor.selectionStart, editor.selectionEnd, 'end');
        editor.dispatchEvent(new Event('input', { bubbles:true }));
        closeEmoji(); editor.focus();
      });
      picker?.focus?.();
    }
    const outside = (event) => {
      if (!$('[data-emoji]').hidden && !$('[data-emoji]').contains(event.target) && !event.target.closest?.('[data-tool="emoji"]')) closeEmoji();
      if (box.dataset.extras === 'open' && !box.contains(event.target)) extras(false);
    };
    document.addEventListener('pointerdown', outside, true);
    // Escape closes the emoji before the window this is in hears it.
    const escape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || $('[data-emoji]').hidden || !box.contains(event.target)) return;
      event.preventDefault(); event.stopImmediatePropagation(); closeEmoji(); editor.focus();
    };
    root.addEventListener('keydown', escape, true);

    function extras(open){ box.dataset.extras = open ? 'open' : ''; $('[data-tool="more"]').setAttribute('aria-expanded', String(!!open)); }
    function setNote(on){ draft.note = !!on; box.classList.toggle('is-note', draft.note); editor.placeholder = placeholder(); editor.dataset.placeholder = placeholder(); editor.setAttribute('aria-label', placeholder()); $('[data-tool="note"]')?.setAttribute('aria-pressed', String(draft.note)); notice(options.notice); }
    function setFormat(on){ draft.format = !!on; box.classList.toggle('is-format', draft.format); $('[data-tool="format"]')?.setAttribute('aria-pressed', String(draft.format)); $('[data-format]').inert = !draft.format; }

    box.addEventListener('mousedown', (event) => { if (event.target.closest('[data-tool="emoji"]')) editor.saveSelection?.(); });
    box.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-remove]');
      if (remove) { removeFile(remove.dataset.remove); return; }
      if (event.target.closest('[data-send]')) { void send(); return; }
      const name = event.target.closest('[data-tool]')?.dataset.tool;
      if (name === 'more') extras(box.dataset.extras !== 'open');
      else if (name === 'attach') $('[data-file]').click();
      else if (name === 'emoji') toggleEmoji();
      else if (name === 'format') { setFormat(!draft.format); editor.focus(); }
      else if (name === 'note') { setNote(!draft.note); editor.focus(); }
      else if (name === 'dictation' || name === 'record') void record(name);
      else if (event.target === box || event.target.closest('[data-edit]') === event.target) editor.focus();
    });
    $('[data-file]')?.addEventListener('change', (event) => { const files = [...event.target.files]; event.target.value = ''; files.forEach(attach); });

    // ---- state
    let errorTimer = 0;
    function fail(message){
      const line = $('[data-error]');
      if (!line) return;
      clearTimeout(errorTimer);
      line.firstElementChild.textContent = message;
      box.classList.add('has-error');
      errorTimer = setTimeout(() => box.classList.remove('has-error'), 6000);
    }
    function notice(text){
      options.notice = clean(text);
      const shown = options.notice && !draft.note;
      if (shown) $('[data-notice] span').textContent = options.notice;
      box.classList.toggle('has-notice', !!shown);
    }
    function empty(){ return !clean(draft.body) && !draft.files.length; }
    function sync(){
      if (destroyed) return;
      const waiting = !!options.waiting?.();
      const busy = !!draft.recording || draft.files.some((file) => file.status !== 'ready');
      // A background read comes through here every few seconds: only what changed is written.
      const block = (node, off) => { if (node && node.disabled !== !!off) node.disabled = !!off; };
      block($('[data-send]'), waiting || busy || empty());
      block($('[data-tool="attach"]'), sms && usable().length > 0);
      for (const mode of ['dictation', 'record']) {
        const button = $(`[data-tool="${mode}"]`);
        if (!button) continue;
        const active = draft.recording === mode;
        if (button.getAttribute('aria-pressed') !== String(active)) button.setAttribute('aria-pressed', String(active));
        block(button, (!!draft.recording && !active) || (mode === 'record' && !draft.recording && (sms ? usable().length > 0 : draft.files.some((file) => file.audio))));
      }
    }
    function focus(){
      if (destroyed) return;
      editor.focus({ preventScroll:true });
      try {
        if (editor.isContentEditable) { const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
        else editor.setSelectionRange(editor.value.length, editor.value.length);
      } catch (_) {}
    }
    function setText(text){ draft.body = String(text || ''); editor.value = draft.body; styleButtons(editor, draft.buttons); grow(); sync(); }
    function clear(){
      draft.body = ''; draft.files = []; draft.buttons = []; draft.fromAssistant = '';
      box.classList.remove('is-drafted');
      editor.value = '';
      $('[data-voice-mount]').replaceChildren();
      grow(); paintFiles();
    }

    /** What the draft would send, or why it cannot be sent yet. */
    function message(){
      const image = draft.files.find((file) => file.image), audio = draft.files.find((file) => file.audio);
      if (email) {
        const { text, html } = emailBodies(draft.body, draft.buttons);
        const names = draft.files.map((file) => file.name).join('\n');
        return { text:text || names, html, attachments:draft.files.map((file) => ({ media_id:file.media_id })), files:draft.files };
      }
      const text = plainText(draft.body);
      if (sms && text.length > SMS_LIMIT) throw new Error(t('kit_text_limit', 'Texts can be up to 1600 characters.'));
      return { text, image:image ? { media_id:image.media_id } : null, preview:image?.preview || '', audio:audio ? audio.voice || { media_id:audio.media_id } : null, files:draft.files, note:!!draft.note };
    }
    async function send(){
      sync();
      if ($('[data-send]').disabled) { if (!draft.recording) editor.focus(); return; }
      draft.body = editor.value;
      let ready;
      try { ready = message(); } catch (error) { fail(error.message); return; }
      if (!ready.text && !ready.image && !ready.audio && !ready.attachments?.length) { editor.focus(); return; }
      const kept = { body:draft.body, files:draft.files, note:draft.note, buttons:draft.buttons };
      if (options.onSend?.({ ...ready, draft:kept }) === false) return;
      const button = $('[data-send]');
      button.classList.remove('is-sending'); void button.offsetWidth; button.classList.add('is-sending');
      clear();
      if (!coarse()) editor.focus({ preventScroll:true });
    }

    setNote(draft.note && options.note);
    setFormat(draft.format && email);
    paintFiles();
    notice(options.notice);
    requestAnimationFrame(grow);
    return {
      element:box, draft, focus, setText, sync, notice, fail, clear, empty,
      destroy(){ destroyed = true; draft.recorder?.stop?.(); picker?.destroy?.(); document.removeEventListener('pointerdown', outside, true); root.removeEventListener('keydown', escape, true); clearTimeout(errorTimer); box.remove(); }
    };
  }

  root.CommsComposer = { mount, emptyDraft, emailBodies, plainText };
})();

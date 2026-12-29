/*
 * The editor frame (docs/architecture/visual-editors.md): what every visual editor has around the thing it edits.
 *
 *   kind(id)        what an editor of this kind is, as data (config library kind `editor_kind`)
 *   head(options)   its one row: name, note, state, then the editor's own tools and its last buttons
 *   workspace(host, options)  the shared assistant beside it, or the editor alone where there is none
 *   retrier(save)   a save that failed for want of a connection tries again by itself
 *   saver(options)  save a moment after the last change, one at a time, with the retrier
 *   menu(anchor, items)       the frame's small menu
 *
 * An editor brings a source: what is edited and where it saves. A template and one document differ only there.
 *   { name, rename(name)?, state() -> { id, text?, version? }, subscribe(fn) -> off, settle(mine)?, retry()? }
 * State ids: loading, saved, unsaved, saving, retrying, error, conflict, draft, published.
 */
(function (root) {
  'use strict';
  if (root.FirstMateEditorFrame) return;
  const doc = root.document;
  const NS = 'editor-frame';
  const lt = (key, text, values) => root.PlatformLanguage?.text?.(NS, key, text, values) ?? text.replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = (value) => typeof value === 'string' ? value.trim() : '';
  const isPhone = () => !!root.matchMedia?.('(max-width: 900px)').matches;

  // ------------------------------------------------------------------ words
  // One set of words for every editor. The long form is the tooltip, and what a phone says on a tap.
  const WORDS = {
    loading: () => ['', ''],
    saved: () => [lt('saved', 'Saved'), lt('saved_tip', 'Every change is saved')],
    unsaved: () => [lt('saving', 'Saving…'), lt('saving', 'Saving…')],
    saving: () => [lt('saving', 'Saving…'), lt('saving', 'Saving…')],
    retrying: () => [lt('retrying', 'Not saved yet'), lt('retrying_tip', 'No connection. Trying again by itself; your changes are kept here.')],
    error: (s) => [lt('not_saved', 'Not saved'), text(s.text) || lt('not_saved', 'Not saved')],
    conflict: () => [lt('conflict', 'Changed elsewhere'), lt('conflict_tip', 'Someone else changed this at the same time')],
    draft: (s) => [lt('draft', 'Draft'), text(s.text) ? s.text : s.version ? lt('draft_tip', 'Saved, not published. Version {v} is in use.', { v: s.version }) : lt('draft_new_tip', 'Saved, never published')],
    published: (s) => [lt('published', 'Published'), text(s.text) ? s.text : s.version ? lt('published_tip', 'Version {v} is in use', { v: s.version }) : lt('published', 'Published')]
  };
  function words(state) {
    const s = obj(state), [short, long] = (WORDS[s.id] || WORDS.saved)(s);
    return { id: WORDS[s.id] ? s.id : 'saved', short, long: long || short, version: Number(s.version) || 0 };
  }

  // ----------------------------------------------------------------- styles
  const EASE = 'cubic-bezier(.2,.8,.25,1)';
  function styles() {
    if (doc.getElementById('efr-styles')) return;
    const style = doc.createElement('style');
    style.id = 'efr-styles';
    style.textContent = `
.efr-bar{container:efr/inline-size}
.efr-wrap{box-sizing:border-box;min-width:0;width:100%;padding-left:var(--fmaf-lead-room,0px)}
.efr-head{display:flex;align-items:center;gap:8px;min-width:0;min-height:44px;color:var(--fm-app-text,var(--fm-text,#101828))}
.efr-start{display:flex;align-items:center;gap:8px;flex:none;min-width:0}.efr-start:empty{display:none}
.efr-icon{flex:none;width:18px;text-align:center;font-size:14px;color:var(--fm-text-3,#667085)}
.efr-name{flex:0 1 auto;width:auto;field-sizing:content;min-width:60px;max-width:100%;box-sizing:border-box;font:inherit;font-size:15px;font-weight:750;line-height:1.25;color:inherit;border:1px solid transparent;border-radius:9px;padding:6px 8px;background:transparent;text-overflow:ellipsis;transition:background .15s,border-color .15s}
.efr-name:not([readonly]):is(:hover,:focus){border-color:var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);outline:none}.efr-name[readonly]{cursor:default;outline:none}
html[data-fm-theme="dark"] .efr-head input.efr-name:not(:hover,:focus),html[data-fm-theme="dark"] .efr-head input.efr-name[readonly]{background-color:transparent!important;border-color:transparent!important}
.efr-note[hidden]{display:none}.efr-note{flex:none;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap;background:color-mix(in srgb,var(--primary,#1570ef) 12%,transparent);color:var(--primary-readable,#1570ef)}
.efr-state{position:relative;flex:none;display:inline-flex;align-items:center;gap:6px;min-width:0;font-size:11.5px;font-weight:650;color:var(--fm-text-3,#667085);white-space:nowrap}
.efr-chip{appearance:none;border:0;display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;font:inherit;color:inherit;background:transparent;cursor:default;transition:background .2s,color .2s}
.efr-chip[hidden]{display:none}.efr-chip:focus-visible,.efr-state button:focus-visible{outline:2px solid var(--primary-readable,#1570ef);outline-offset:1px}
.efr-dot{width:7px;height:7px;border-radius:50%;background:#98a2b3;flex:none;transition:background .2s}
.efr-state:is([data-state=saved],[data-state=published]) .efr-dot{background:#12b76a}.efr-state[data-state=draft] .efr-dot{background:#f79009}
.efr-state:is([data-state=saving],[data-state=unsaved],[data-state=retrying]) .efr-dot{animation:efr-pulse 1s ease-in-out infinite alternate}
.efr-state:is([data-state=error],[data-state=conflict],[data-state=retrying]){color:var(--fm-danger,#d92d20)}.efr-state:is([data-state=error],[data-state=conflict],[data-state=retrying]) .efr-dot{background:currentColor}
.efr-state .efr-act{appearance:none;border:0;background:transparent;padding:2px 4px;font:inherit;font-weight:700;color:var(--primary-readable,#1570ef);text-decoration:underline;cursor:pointer}
@keyframes efr-pulse{to{opacity:.35}}
.efr-actions{display:flex;align-items:center;gap:6px;flex:none}
.efr-btn{appearance:none;box-sizing:border-box;height:32px;padding:0 13px;border-radius:10px;border:1px solid var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:700;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;white-space:nowrap;transition:background .15s,filter .15s,opacity .15s,transform .1s}
.efr-btn:hover:not([disabled]){background:var(--fm-hover,#f9fafb)}.efr-btn:active:not([disabled]){transform:scale(.97)}.efr-btn[disabled]{opacity:.45;cursor:default}.efr-btn[hidden]{display:none}
.efr-btn.is-primary{border-color:transparent;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}.efr-btn.is-primary:hover:not([disabled]){background:var(--primary,#1570ef);filter:brightness(.94)}
.efr-btn:focus-visible,.efr-mode:focus-visible,.efr-pop button:focus-visible{outline:2px solid var(--primary-readable,#1570ef);outline-offset:1px}
.efr-btn.is-icon{width:32px;padding:0}.efr-btn.is-icon span{display:none}
/* Less room: buttons are icons, then only the main one stays and the rest are in the menu. */
@container efr (max-width:1180px){.efr-btn span{display:none}.efr-btn{width:34px;padding:0}.efr-btn.is-primary:only-child span{display:inline}.efr-btn.is-primary:only-child{width:auto;padding:0 13px}}
@container efr (max-width:900px){.efr-icon{display:none}.efr-btn.is-primary:only-child span{display:none}.efr-btn.is-primary:only-child{width:34px;padding:0}.efr-note span{display:none}}
.efr-btn.is-narrow{display:none}@container efr (max-width:560px){.efr-actions .efr-btn:not(.is-primary){display:none}.efr-btn.is-narrow{display:inline-flex}}
@container efr (max-width:460px){.efr-state:not([data-state=error],[data-state=conflict],[data-state=retrying]) .efr-word{display:none}.efr-chip{padding:0 5px}}
/* An editor that draws its own row (no document editor under it): the same row, its tools in one floating strip. */
.efr-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;flex:none;min-width:0;position:relative;z-index:31}
.efr-row>.efr-wrap{flex:1 1 150px;width:auto}
.efr-tools{display:flex;align-items:center;gap:6px;height:44px;box-sizing:border-box;padding:0 5px;margin-left:auto;max-width:100%;overflow-x:auto;scrollbar-width:none;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.08)}
@media(max-width:900px){.fmaf.is-phone :is(.efr-tools,.fmde-shell-open .fmde-toolbar){margin-inline:auto!important;max-width:calc(100% - 16px)}}
.efr-tools::-webkit-scrollbar{display:none}.efr-tools:empty{display:none}
.efr-modes{display:flex;align-items:center;gap:2px;flex:none}
.efr-mode{appearance:none;border:0;height:32px;padding:0 11px;border-radius:10px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12.5px;font-weight:700;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;cursor:pointer;transition:background .18s,color .18s}
.efr-mode:hover{background:var(--fm-hover,#f2f4f7)}.efr-mode[aria-pressed=true]{background:color-mix(in srgb,var(--primary,#1570ef) 14%,transparent);color:var(--primary-readable,#1570ef)}
@container efr (max-width:1180px){.efr-modes:not(.is-few) .efr-mode span{display:none}}
@container efr (max-width:760px){.efr-mode span{display:none}.efr-mode{width:34px;padding:0;justify-content:center}}
/* A phone: the row is the workspace's title. */
.efr-head.is-compact{min-height:0;gap:2px;flex:1}.efr-head.is-compact .efr-name{min-width:40px;font-size:16px;font-weight:700;padding:4px 6px}
.efr-head.is-compact :is(.efr-icon,.efr-word){display:none}.efr-head.is-compact .efr-chip{cursor:pointer;font-size:12px;font-weight:750;background:var(--fm-surface-3,#f2f4f7)}
.efr-head.is-compact [data-state=draft] .efr-chip{background:color-mix(in srgb,#f79009 18%,transparent);color:color-mix(in srgb,#b54708 80%,var(--fm-text,#101828))}.efr-head.is-compact [data-state=published] .efr-chip{background:color-mix(in srgb,#12b76a 18%,transparent);color:color-mix(in srgb,#067647 80%,var(--fm-text,#101828))}.efr-head.is-compact .efr-dot{display:none}.efr-head.is-compact .efr-v{display:inline}.efr-v{display:none}
.efr-head.is-compact .efr-note i{display:none}
.efr-head.is-compact [data-efr-settle]{display:none}
/* A narrow phone: a save that is well is its dot, so the name has the room. */
@media (max-width:480px){.efr-head.is-compact .efr-state:is([data-state=saved],[data-state=saving],[data-state=unsaved]) .efr-chip{background:transparent;font-size:0;padding:0 7px;gap:0}.efr-head.is-compact .efr-state:is([data-state=saved],[data-state=saving],[data-state=unsaved]) .efr-dot{display:block}}
.efr-title{flex:1;min-width:0;display:flex}.efr-titled>:not(.efr-title){display:none!important}
.efr-pop{max-height:calc(100dvh - 24px);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;position:fixed;z-index:2147483320;box-sizing:border-box;min-width:180px;max-width:min(300px,calc(100vw - 24px));padding:6px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 12px 32px rgba(16,24,40,.18);font-size:13px;opacity:0;transform:translateY(-6px) scale(.98);transform-origin:var(--efr-origin,top right);transition:opacity .16s ease,transform .2s ${EASE};pointer-events:none}
.efr-pop.is-open{opacity:1;transform:none;pointer-events:auto}
.efr-pop button{appearance:none;width:100%;box-sizing:border-box;min-height:36px;padding:0 10px;border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;font-weight:600;text-align:left;display:flex;align-items:center;gap:10px;cursor:pointer}
.efr-pop button:hover:not([disabled]){background:var(--fm-hover,#f2f4f7)}.efr-pop button[disabled]{opacity:.45;cursor:default}.efr-pop button.is-danger{color:var(--fm-danger,#d92d20)}
.efr-pop button i{width:16px;text-align:center;color:var(--fm-text-3,#667085)}.efr-pop button.is-danger i{color:inherit}.efr-pop hr{border:0;border-top:1px solid var(--fm-border,#eef0f3);margin:5px 4px}
.efr-pop.is-text{padding:10px 12px;font-weight:600;line-height:1.4}
/* Beside the assistant only what is under the row makes room for it, at once; the document glides there by itself. An
   item's full view is the same shape. */
.fmaf.is-canvas .fmde-shell-open>.fmde-body,.efr-under{margin-left:var(--fmaf-chat-room,0px)}
.efr-under{transition:margin-left .28s ${EASE}}.fma-ws-resizing :is(.efr-under,.fmde-full-body){transition:none}
.fmaf.is-canvas .fmde-full>.fmde-full-top{padding-left:var(--fmaf-lead-room,0px)}
.fmaf.is-canvas .fmde-full>.fmde-full-body{margin-left:var(--fmaf-chat-room,0px);transition:margin-left .28s ${EASE}}
.fmaf.is-phone :is(.fmde-shell-open>.fmde-body,.efr-under,.fmde-full>.fmde-full-body){margin-left:0}
/* The workspace's own places: the editor fills it, and what opens in it comes in and goes out. */
.fmaf-pane.efr-fill{overflow:clip}
.fmaf.is-canvas.is-tight .fmaf-ws{--fmaf-chat-room:0px}
.fmaf.is-canvas.is-tight .fmaf-ws>.fma-ws-chat{grid-area:1/1/2/-1;z-index:35;width:auto!important;background:var(--fm-bg,#f2f4f7);box-shadow:0 -10px 0 var(--fm-bg,#f2f4f7)}
.fmaf.is-canvas.is-tight .fmaf-ws>.fma-split{display:none}
.efr-fill{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column}
.efr-solo{height:100%;box-sizing:border-box;padding:10px 14px 12px;display:flex;flex-direction:column;min-height:0}
.efr-enter{animation:efr-in .28s ${EASE} both}@keyframes efr-in{from{opacity:0;transform:translateY(8px)}}
.efr-leave{animation:efr-out .16s ease both}@keyframes efr-out{to{opacity:0;transform:translateY(6px)}}
.efr-wait{margin:auto;width:26px;height:26px;border-radius:50%;border:3px solid var(--fm-border,#e4e7ec);border-top-color:var(--primary,#1570ef);animation:efr-spin .8s linear infinite}@keyframes efr-spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.efr-pop,.efr-enter,.efr-leave,.efr-btn,.efr-mode,.efr-under,.fmde-full-body{animation:none!important;transition:none!important}}
`;
    doc.head.append(style);
  }

  // ------------------------------------------------------------------- menu
  let openPop = null;
  /** The frame's one small popover: a menu ({ label, icon, run, disabled, danger } or '-'), or one line of text. */
  function menu(anchor, items) {
    const was = openPop?.anchor;
    openPop?.close();
    if (was === anchor) return null;
    styles();
    const pop = doc.createElement('div'), isText = typeof items === 'string';
    pop.className = `efr-pop${isText ? ' is-text' : ''}`;
    pop.setAttribute('role', isText ? 'status' : 'menu');
    if (isText) pop.textContent = items;
    else items.forEach((item) => {
      if (item === '-') { pop.append(doc.createElement('hr')); return; }
      const button = doc.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.disabled = item.disabled === true;
      if (item.danger) button.className = 'is-danger';
      button.innerHTML = `${item.icon ? `<i class="fas ${esc(item.icon)}" aria-hidden="true"></i>` : ''}<span>${esc(item.label)}</span>`;
      button.addEventListener('click', () => { handle.close(); item.run?.(); });
      pop.append(button);
    });
    doc.body.append(pop);
    const place = () => {
      const at = anchor.getBoundingClientRect(), up = at.bottom + pop.offsetHeight + 12 > root.innerHeight && at.top > pop.offsetHeight + 12;
      const left = Math.max(12, Math.min(isText ? at.left : at.right - pop.offsetWidth, root.innerWidth - pop.offsetWidth - 12));
      pop.style.left = `${Math.round(left)}px`;
      // A long list stays on the screen and scrolls in itself.
      pop.style.top = `${Math.round(Math.max(12, Math.min(up ? at.top - pop.offsetHeight - 6 : at.bottom + 6, root.innerHeight - pop.offsetHeight - 12)))}px`;
      pop.style.setProperty('--efr-origin', `${up ? 'bottom' : 'top'} ${isText ? 'left' : 'right'}`);
    };
    place();
    pop.getBoundingClientRect();
    pop.classList.add('is-open');
    anchor.setAttribute('aria-expanded', 'true');
    const away = (event) => { if (!pop.contains(event.target) && !anchor.contains(event.target)) handle.close(); };
    const key = (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); handle.close(); anchor.focus?.(); }
      if (isText || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const list = [...pop.querySelectorAll('button:not([disabled])')], at = list.indexOf(doc.activeElement);
      list.at(event.key === 'ArrowDown' ? (at + 1) % list.length : at <= 0 ? -1 : at - 1)?.focus();
    };
    const off = () => handle.close();
    doc.addEventListener('pointerdown', away, true);
    doc.addEventListener('keydown', key, true);
    root.addEventListener('resize', off);
    const handle = { anchor, element: pop, close() {
      if (openPop !== handle) return;
      openPop = null;
      doc.removeEventListener('pointerdown', away, true);
      doc.removeEventListener('keydown', key, true);
      root.removeEventListener('resize', off);
      anchor.setAttribute('aria-expanded', 'false');
      pop.classList.remove('is-open');
      setTimeout(() => pop.remove(), 220);
    } };
    openPop = handle;
    return handle;
  }

  // ------------------------------------------------------------------- head
  /**
   * The row every editor has. options: source, icon, note ({ label, tip }: what a change here reaches, such as "This
   * document only"), start (an element before the name: the way back), actions() ([{ id, label, icon, tip, primary,
   * disabled, hidden, run }], the last buttons, the main one last), menu() (more items for the menu), onHead(height).
   *
   * Over the document editor use shell(extra): the options its open layout takes. An editor without one uses row(host).
   */
  function head(options = {}) {
    styles();
    const source = options.source || {}, actions = () => (options.actions?.() || []).filter((action) => action && !action.hidden);
    const icon = known.get(options.kind)?.icon || options.icon, note = () => obj(typeof options.note === 'function' ? options.note() : options.note);
    const wrap = doc.createElement('div'), trail = doc.createElement('div');
    let compact = false, off = () => {}, watch = null, wasConflict = false, destroyed = false, drawnActions = '';
    wrap.className = 'efr-wrap';
    trail.className = 'efr-actions';
    wrap.innerHTML = `<div class="efr-head"><span class="efr-start"></span>${icon ? `<i class="fas ${esc(icon)} efr-icon" aria-hidden="true"></i>` : ''}
      <input class="efr-name" spellcheck="false" maxlength="160" data-editor-name aria-label="${esc(options.nameLabel || lt('name', 'Name'))}">
      ${options.note ? '<span class="efr-note"><i aria-hidden="true"></i><span></span></span>' : ''}
      <span class="efr-state" data-editor-state role="status"><button type="button" class="efr-chip" hidden><i class="efr-dot"></i><span class="efr-word"></span><span class="efr-v"></span></button><span data-efr-settle></span></span></div>`;
    const line = wrap.firstElementChild, name = wrap.querySelector('.efr-name'), stateEl = wrap.querySelector('.efr-state');
    const chip = wrap.querySelector('.efr-chip'), settle = wrap.querySelector('[data-efr-settle]'), noteEl = wrap.querySelector('.efr-note');
    if (options.start) wrap.querySelector('.efr-start').append(options.start);
    name.readOnly = typeof source.rename !== 'function';

    function draw() {
      if (destroyed) return;
      const now = words(source.state?.());
      if (doc.activeElement !== name) name.value = text(source.name) || (now.id === 'loading' ? '' : options.untitled || lt('untitled', 'Untitled'));
      name.title = name.value;
      if (stateEl.dataset.state !== now.id) stateEl.dataset.state = now.id;
      if (noteEl) {
        const { label, tip, icon: mark } = note();
        noteEl.hidden = !text(label);
        noteEl.title = tip || label || '';
        noteEl.firstElementChild.className = `fas ${mark || 'fa-file'}`;
        noteEl.lastElementChild.textContent = label || '';
      }
      chip.hidden = !now.short;
      chip.title = now.long;
      chip.setAttribute('aria-label', now.long);
      chip.querySelector('.efr-word').textContent = now.short;
      chip.querySelector('.efr-v').textContent = now.version ? `V${now.version}` : now.short;
      const conflict = now.id === 'conflict' && typeof source.settle === 'function', retry = ['retrying', 'error'].includes(now.id) && typeof source.retry === 'function';
      const answers = conflict ? `<button type="button" class="efr-act" data-efr="theirs">${esc(lt('use_theirs', 'Load theirs'))}</button><button type="button" class="efr-act" data-efr="mine">${esc(lt('keep_mine', 'Keep mine'))}</button>`
        : retry ? `<button type="button" class="efr-act" data-efr="retry">${esc(lt('retry', 'Retry'))}</button>` : '';
      if (settle.innerHTML !== answers) settle.innerHTML = answers;
      wasConflict = conflict;
      drawActions();
    }
    function drawActions() {
      const list = actions(), key = JSON.stringify(list.map(({ run, ...rest }) => rest));
      if (key === drawnActions) return;
      drawnActions = key;
      const same = list.map((action) => action.id).join() === [...trail.children].map((el) => el.dataset.editorAction).join();
      if (!same) trail.replaceChildren(...list.map((action) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.dataset.editorAction = action.id;
        button.innerHTML = '<i aria-hidden="true"></i><span></span>';
        button.addEventListener('click', () => { const live = actions().find((entry) => entry.id === action.id); if (live && !live.disabled) live.run?.(button); });
        return button;
      }));
      list.forEach((action, at) => {
        const button = trail.children[at];
        button.className = `efr-btn${action.primary ? ' is-primary' : ''}`;
        button.disabled = action.disabled === true;
        button.title = action.tip || action.label;
        button.setAttribute('aria-label', action.label);
        button.firstElementChild.className = `fas ${action.busy ? 'fa-circle-notch fa-spin' : action.icon}`;
        button.lastElementChild.textContent = action.label;
      });
    }
    chip.addEventListener('click', () => {
      // A phone's row has no room for the two answers beside the name: they are the word's own menu.
      const asks = [...settle.querySelectorAll('[data-efr]')];
      if (compact && asks.length) menu(chip, asks.map((button) => ({ label: button.textContent, run: () => button.click() })));
      else if (compact || chip.offsetWidth < 40) menu(chip, words(source.state?.()).long);
    });
    settle.addEventListener('click', (event) => {
      const what = event.target.closest('[data-efr]')?.dataset.efr;
      if (what === 'retry') void source.retry(); else if (what) void source.settle(what === 'mine');
    });
    name.addEventListener('keydown', (event) => { if (event.key === 'Enter') name.blur(); if (event.key === 'Escape') { name.value = text(source.name); name.blur(); } });
    name.addEventListener('change', async () => {
      const value = text(name.value) || options.untitled || lt('untitled', 'Untitled');
      name.value = value;
      try { await source.rename(value); }
      catch (error) { name.value = text(source.name); toast(text(error?.message) || lt('rename_failed', 'Could not rename it.'), false); }
      draw();
    });
    /** The menu every editor has: the host's own, then the buttons that show no name at this width. */
    const named = (id) => !!trail.querySelector(`[data-editor-action="${id}"]>span`)?.offsetWidth;
    const menuItems = () => {
      const own = (options.menu?.() || []).map((item) => item === '-' ? '-' : { ...item, onClick: item.onClick || item.run });
      const rest = actions().filter((action) => !named(action.id)).map((action) => ({ label: action.label, icon: action.icon, disabled: action.disabled === true, onClick: () => action.run?.() }));
      // What removes the thing stays last, on its own.
      const last = own.at(-1)?.danger && own.at(-2) === '-' ? own.splice(-2) : [];
      return [...own, ...rest, ...last];
    };
    function watchHeight(bar) {
      if (!options.onHead || !root.ResizeObserver) return;
      watch?.disconnect();
      watch = new root.ResizeObserver(() => { if (bar.offsetHeight) options.onHead(bar.offsetHeight + 12); });
      watch.observe(bar);
    }
    /** A phone: the name, note and state take over the workspace's title (`title`, its element). */
    function asTitle(title) {
      compact = true;
      line.classList.add('is-compact');
      wrap.classList.add('efr-title');
      title.append(wrap);
      title.classList.add('efr-titled');
    }
    off = source.subscribe?.(draw) || off;
    draw();
    const api = {
      element: wrap, trail, draw, menu: menuItems,
      /** What the document editor's open layout takes (opts.shell). extra wins: panel, panelLabel, tools. */
      shell(extra = {}) {
        return {
          layout: 'open', ...extra,
          lead(lead) {
            lead.parentElement?.classList.add('efr-bar');
            if (options.title) { asTitle(options.title); return; }
            lead.append(wrap);
            if (lead.parentElement) watchHeight(lead.parentElement);
          },
          trail: (host) => { host.append(trail); },
          menu: () => [...(extra.menu?.() || []), ...menuItems()]
        };
      },
      /** The same row for an editor that is not a document. modes: [{ id, label, icon }], mode(), onMode(id), tools(host). */
      row(host, extra = {}) {
        const row = doc.createElement('div'), tools = doc.createElement('div'), bar = doc.createElement('div');
        bar.className = 'efr-bar'; row.className = 'efr-row'; tools.className = 'efr-tools';
        bar.append(row);
        if (options.title) asTitle(options.title); else row.append(wrap);
        const modes = extra.modes || [], group = doc.createElement('div');
        group.className = `efr-modes${modes.length < 4 ? ' is-few' : ''}`;
        group.setAttribute('role', 'group');
        const drawModes = () => { for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.editorMode === extra.mode?.())); };
        for (const mode of modes) {
          const button = doc.createElement('button');
          button.type = 'button'; button.className = 'efr-mode'; button.dataset.editorMode = mode.id; button.title = mode.tip || mode.label; button.setAttribute('aria-label', mode.label);
          button.innerHTML = `<i class="fas ${esc(mode.icon)}" aria-hidden="true"></i><span>${esc(mode.label)}</span>`;
          button.addEventListener('click', () => { extra.onMode?.(mode.id); drawModes(); });
          group.append(button);
        }
        if (modes.length > 1) tools.append(group);
        extra.tools?.(tools);
        const more = doc.createElement('button');
        more.type = 'button'; more.className = 'efr-btn is-icon is-more'; more.title = lt('more', 'More'); more.setAttribute('aria-label', more.title); more.setAttribute('aria-haspopup', 'menu');
        more.innerHTML = '<i class="fas fa-ellipsis" aria-hidden="true"></i>';
        more.addEventListener('click', () => menu(more, menuItems().map((item) => item === '-' ? '-' : { ...item, run: item.onClick })));
        // Without a menu of its own, only where the row is too narrow for its buttons: they are in it there.
        if (!options.menu) more.classList.add('is-narrow');
        if (options.menu || actions().some((action) => !action.primary)) tools.append(more);
        tools.append(trail);
        row.append(tools);
        host.prepend(bar);
        watchHeight(row);
        drawModes();
        api.drawModes = drawModes;
        return bar;
      },
      destroy() {
        destroyed = true;
        off(); watch?.disconnect(); openPop?.close();
        const title = wrap.parentElement;
        wrap.remove(); trail.remove();
        title?.classList.remove('efr-titled');
      },
      get conflict() { return wasConflict; }
    };
    return api;
  }

  function toast(message, ok) {
    try { (root.Portal?.ui?.showToast || root.parent?.Portal?.ui?.showToast)?.(lt('editor', 'Editor'), message, ok !== false); } catch (_) { /* no toast here */ }
  }

  // ------------------------------------------------------------------- save
  const WAITS = [2000, 4000, 8000, 15000, 30000];
  /** Not reached the server, or the server could not answer just now. A refusal (400, 403, 409, 413, 422) is not. */
  const passing = (error) => { const status = Number(error?.status) || 0; return !status || status === 408 || status === 425 || status === 429 || status >= 500; };
  /**
   * Tries a failed save again by itself: after 2 s, 4 s, up to every 30 s, and at once when the connection is back.
   * failed(error) -> true when it will (say `retrying`), false when trying again cannot help. ok() after a save worked.
   */
  function retrier(save) {
    let timer = 0, tries = 0, waiting = false;
    const again = () => { if (!waiting) return; clearTimeout(timer); waiting = false; void save(); };
    root.addEventListener('online', again);
    return {
      failed(error) {
        clearTimeout(timer);
        waiting = passing(error);
        if (waiting) timer = setTimeout(again, WAITS[Math.min(tries++, WAITS.length - 1)]);
        return waiting;
      },
      ok() { clearTimeout(timer); waiting = false; tries = 0; },
      now: again,
      get waiting() { return waiting; },
      destroy() { clearTimeout(timer); waiting = false; root.removeEventListener('online', again); }
    };
  }
  /** Saves `after` ms after the last touch(), never two at once. save() throws when it did not work. */
  function saver({ save, after = 900, onState = () => {} }) {
    let timer = 0, busy = null, dirty = false, destroyed = false;
    const retry = retrier(() => run());
    const set = (id, error) => { api.state = id; api.error = error || null; onState(id, error); };
    async function run() {
      clearTimeout(timer);
      if (busy) return busy.then(() => dirty ? run() : undefined);
      if (!dirty) return undefined;
      dirty = false;
      set('saving');
      busy = (async () => {
        try { await save(); retry.ok(); set(dirty ? 'unsaved' : 'saved'); }
        catch (error) {
          dirty = true;
          set(Number(error?.status) === 409 ? 'conflict' : !destroyed && retry.failed(error) ? 'retrying' : 'error', error);
        } finally { busy = null; }
      })();
      return busy;
    }
    const api = {
      state: 'saved', error: null,
      get dirty() { return dirty; },
      touch() { dirty = true; if (api.state === 'conflict') return; if (api.state !== 'saving') set('unsaved'); clearTimeout(timer); timer = setTimeout(run, after); },
      flush() { return api.state === 'conflict' ? Promise.resolve() : dirty ? run() : busy || Promise.resolve(); },
      retry() { retry.ok(); return run(); },
      /** After a conflict: forget what is here, or save it over theirs. */
      settle(mine) { dirty = !!mine; set(mine ? 'unsaved' : 'saved'); return mine ? run() : Promise.resolve(); },
      destroy() { destroyed = true; clearTimeout(timer); const last = dirty && api.state !== 'conflict' ? run() : busy; retry.destroy(); return last || Promise.resolve(); }
    };
    return api;
  }

  // ------------------------------------------------------------------- data
  let kindsRead = null, known = new Map();
  /** What each editor is, from the config library (kind `editor_kind`): icon, agent flow, chat width, where the palette sits. */
  function kinds() {
    kindsRead ||= fetch('/v1/config-library/read/editor_kind', { signal: root.AbortSignal?.timeout?.(3000) }).then((response) => { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
      .then((body) => (known = new Map((body.entries || []).map((entry) => [entry.id, obj(entry.data)]))))
      .catch(() => { kindsRead = null; return new Map(); });
    return kindsRead;
  }
  const kind = async (id) => ({ id, ...(await kinds()).get(id) });
  /** Where the palette sits now: the kind's own place, or the one every editor has. */
  const palette = (id) => obj(known.get(id)?.palette)[isPhone() ? 'phone' : 'desktop'] || (isPhone() ? 'bottom' : 'right');

  // -------------------------------------------------------------- workspace
  const FLOW_SCRIPT = '/libraries/flows/agentic.js';
  let flowScript = null;
  /** The shared assistant's flow player for this flow, or null where the assistant or the flow is not there. */
  async function player(orgId, flowId) {
    if (!orgId || !flowId) return null;
    try {
      const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
      if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return null;
      if (!root.PlatformAssistant?.workspace) await root.FirstMateEmbeddableApps?.need?.('PlatformAssistant');
      if (!root.PlatformAssistant?.workspace) return null;
      if (!root.FirstMateAgenticFlow?.open) {
        flowScript ||= new Promise((resolve, reject) => {
          const tag = doc.createElement('script');
          tag.src = `${FLOW_SCRIPT}?v=20261229-gp746j`;
          tag.onload = resolve;
          tag.onerror = () => { flowScript = null; reject(new Error('agentic.js')); };
          doc.head.append(tag);
        });
        await flowScript;
      }
      const base = (text(root.PlatformAPI?.baseUrl?.()) || `${root.location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows');
      const url = `${base}/organizations/${encodeURIComponent(orgId)}/flows/${flowId}`;
      const answer = root.PlatformAPI?.request ? await root.PlatformAPI.request(url) : await fetch(url, { credentials: 'include' }).then((response) => response.ok ? response.json() : null);
      return answer?.flow?.definition?.kind === 'agentic' ? root.FirstMateAgenticFlow : null;
    } catch (_) { return null; }
  }
  /**
   * An editor with the shared assistant beside it: the assistant opens into the page, the top bar's button opens and
   * closes it, a phone shows one at a time. Where there is no assistant the editor stands alone with its way back.
   *
   * options: orgId, flowId, subject, agent (false: never), chatWidth, thread, brief (said once it is open), back
   *   ({ label, run }), widget ({ id, label, mount(el, frame) -> { refresh(set)?, destroy()? } }), context(), onTurn(phase),
   *   onReply(), redraw() (the window crossed a phone's width), title, tab (the portal tab it fills: a phone has no room
   *   for that tab's search row over an open editor).
   * frame, what mount gets: title (a phone's title element), start (the way back, when alone), onHead(height),
   *   agent (null, or { ask(task) }).
   */
  /**
   * What the person already said they want, for the editor about to open (Templates' New): said there as `brief` is, so
   * nobody is asked twice. Taken by the next workspace, or gone after a minute.
   */
  let carried = null;
  const carry = (words) => { carried = text(words) ? { words: text(words), until: Date.now() + 60000 } : null; };
  /**
   * The request the assistant is working on, '' when it is on none. What it saves for one is one step to undo, so an
   * editor's history joins changes of the same turn. It lasts a moment past the reply: the last save may still be read.
   */
  let turns = 0, turnNow = '', turnOver = 0;
  const turn = () => turnNow;
  function countTurn(phase) {
    if (phase !== 'sent' && phase !== 'done') return;
    clearTimeout(turnOver);
    if (phase === 'sent') turnNow = `turn:${turns += 1}`; else turnOver = setTimeout(() => { turnNow = ''; }, 6000);
  }
  async function workspace(host, options = {}) {
    styles();
    const brief = text(options.brief) || (options.kind && carried && Date.now() < carried.until ? carried.words : '');
    if (options.kind) carried = null;
    let closed = false, flow = null, widget = null, releaseDock = null, releaseWidth = null, tightWatch = null;
    const releaseSearch = options.tab ? root.Portal?.topbar?.hidePhoneSearch?.(options.tab) || null : null;
    const back = () => { if (!closed) options.back?.run?.(); };
    const handle = {
      get flow() { return flow; },
      get widget() { return widget; },
      get solo() { return !flow; },
      setHeadHeight: (height) => flow?.setHeadHeight?.(height),
      /** Opens the conversation; with a task, says it there. */
      ask(task) { if (!flow) return false; flow.setChatHidden(false); if (text(task)) flow.say(text(task)); return true; },
      close() {
        if (closed) return;
        closed = true;
        tightWatch?.disconnect(); releaseWidth?.(); releaseDock?.(); releaseSearch?.();
        try { flow?.close?.(); } catch (_) { /* gone */ }
        if (!flow) { try { widget?.destroy?.(); } catch (_) { /* gone */ } }
        root.PlatformAssistant?.dock?.syncButton?.();
      }
    };
    host.innerHTML = '<div class="efr-wait" role="status"></div>';
    const about = options.kind ? await kind(options.kind) : {}, flowId = about.flow || options.flowId;
    const play = options.agent === false || !flowId ? null : await player(options.orgId, flowId);
    if (closed || !host.isConnected) return handle;
    const narrow = root.matchMedia?.('(max-width: 900px)');
    if (options.redraw && narrow?.addEventListener) {
      const redraw = () => { if (!closed) options.redraw(); };
      narrow.addEventListener('change', redraw);
      releaseWidth = () => narrow.removeEventListener('change', redraw);
    }
    const agent = { ask: handle.ask };
    if (play) {
      host.innerHTML = '';
      const view = options.widget;
      try {
        flow = play.open(host, {
          orgId: options.orgId, flowId, subject: obj(options.subject), open: view.id,
          card: true, canvas: true, paneFirst: true, ownHead: true, tabs: [view.id],
          ...(options.thread ? { thread: options.thread } : {}), ...(options.title ? { title: options.title } : {}),
          style: { chat_side: 'left', chat_width: Number(about.chat_width || options.chatWidth) || 26 },
          back: { label: options.back?.label || lt('back', 'Back'), run: back },
          // `widgets`: others the flow may show, each a widget of its own ({ mount }).
          widgets: { ...obj(options.widgets), [view.id]: {
            label: () => typeof view.label === 'function' ? view.label() : view.label || '',
            layout: view.layout || 'padded', phone: 'pane',
            mount(el) {
              el.classList.add('efr-fill');
              widget = view.mount(el, { title: el.closest('.fmaf.is-phone')?.querySelector(':scope>.fmaf-head .fmaf-titles') || undefined, onHead: handle.setHeadHeight, agent }) || {};
              return { refresh: (shown) => widget.refresh?.(obj(shown?.set)), destroy: () => { widget?.destroy?.(); widget = null; } };
            }
          } },
          getContext: () => obj(options.context?.()),
          onTurn: (phase) => { countTurn(phase); return options.onTurn?.(phase); },
          onReply: () => options.onReply?.(),
          onClose: () => { if (!closed) back(); }
        });
        // A narrow place in a wide window (a widget, a small window): one at a time. The page first, the agent one press
        // away and over it; made wide again, the agent is back beside it.
        let tight = false, put = false;
        const fit = () => {
          const now = !isPhone() && host.clientWidth > 0 && host.clientWidth < 760;
          if (now === tight || !flow) return;
          tight = now;
          flow.element?.classList.toggle('is-tight', tight);
          if (tight) { put = !flow.chatHidden; flow.setChatHidden(true); } else if (put && flow.chatHidden) flow.setChatHidden(false);
        };
        fit();
        if (root.ResizeObserver) { tightWatch = new root.ResizeObserver(fit); tightWatch.observe(host); }
        releaseDock = root.PlatformAssistant?.dock?.host?.(flow.element, { tray: true, isOpen: () => !flow.chatHidden, toggle: () => flow.setChatHidden(!flow.chatHidden) }) || null;
        if (brief) Promise.resolve(options.ready).then(() => { if (!closed) flow.say(brief); }, () => {});
        return handle;
      } catch (error) {
        console.warn('[editor-frame] the assistant could not open; the editor without it', error);
        try { flow?.close?.(); } catch (_) { /* never opened */ }
        flow = null;
      }
    }
    host.innerHTML = '<div class="efr-solo efr-enter"></div>';
    const start = doc.createElement('button');
    start.type = 'button'; start.className = 'efr-btn is-icon'; start.dataset.editorBack = '';
    start.title = options.back?.label || lt('back', 'Back'); start.setAttribute('aria-label', start.title);
    start.innerHTML = '<i class="fas fa-arrow-left" aria-hidden="true"></i>';
    start.addEventListener('click', back);
    widget = options.widget.mount(host.firstElementChild, { start: options.back ? start : undefined, onHead: () => {}, agent: null }) || {};
    if (brief) toast(lt('no_assistant', 'The assistant is not available, so your description was not used.'), false);
    return handle;
  }

  root.FirstMateEditorFrame = { version: 1, head, workspace, turn, carry, player, retrier, saver, menu, words, kind, kinds, palette, isPhone, toast };
})(window);

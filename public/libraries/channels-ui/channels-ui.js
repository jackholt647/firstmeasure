/* libraries/channels-ui/channels-ui.js
 * FirstMateChannels — the reusable Slack-style messaging UI.
 *
 * One library, many surfaces: the Channels portal tab mounts it in `full`
 * mode (sidebar, DMs, search, pins, saved); the project-notes surfaces mount
 * it in `embedded` mode pointed at a project channel with a trimmed feature
 * set. Every capability is a constructor option so a surface can switch any
 * of it off without forking the UI.
 *
 *   const instance = FirstMateChannels.create(containerEl, {
 *     orgId, currentUser: { id, name, email },
 *     mode: 'full' | 'conversation' | 'embedded' | 'list', // conversation = full channel without its own rail
 *                                           // channel calls onOpenChannel(id, opts)
 *                                           // instead of loading messages
 *     context: { kind: 'channel'|'project', channelId?, projectId?, projectTitle? },
 *     features: { threads, reactions, dms, attachments, pins, saved, editHistory,
 *                 deleteRestore, typing, search, channelCreate, channelSettings,
 *                 audienceSelector, tagOptions: [] },
 *     defaults: { audience: [], tags: [] },
 *     realtime: true, density: 'comfortable'|'compact',
 *     composerPlaceholder, emptyStateText,
 *     onNavigate(route){}
 *   });
 *   instance -> { destroy, setChannel, revealMessage, refresh, setFeatures, update }
 *
 * Depends on: window.ChannelsAPI, window.PlatformRealtime (optional),
 * window.FirstMateTags (optional, mention autocomplete).
 */
(function(){
  const root = window;
  if (root.FirstMateChannels) return;

  const DEFAULT_FEATURES = {
    threads: true,
    reactions: true,
    dms: true,
    attachments: true,
    audioNotes: true,
    pins: true,
    saved: true,
    editHistory: true,
    deleteRestore: true,
    typing: true,
    search: true,
    channelCreate: true,
    channelSettings: true,
    attention: true,
    richMessages: true,
    resources: true,
    clips: true,
    workflows: true,
    ai: true,
    huddles: true,
    recording: false,
    recordVideo: true,
    audienceSelector: false,
    tagOptions: []
  };

  const AUDIENCE_GROUPS = [
    { id: 'office', label: (globalThis.PlatformLanguage?.text("channels-ui","m_aa20efe27f3230","Office") ?? "Office") },
    { id: 'crew', label: (globalThis.PlatformLanguage?.text("channels-ui","m_5b8ee9e9110e54","Crew") ?? "Crew") },
    { id: 'sales', label: (globalThis.PlatformLanguage?.text("channels-ui","m_2680c31facb03d","Sales") ?? "Sales") }
  ];

  // --- tiny DOM + format helpers ---------------------------------------------

  function cleanText(value){
    return String(value ?? '').trim();
  }

  function esc(value){
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  }

  function el(tag, className, html){
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  // GP-402: background refreshes reconcile, never clear (docs/architecture/incremental-refresh.md). A drawn node keeps
  // the key of what it drew in _rowKey; a key compares data without URL signatures.
  const unsignedKey = (value) => JSON.stringify(value, (key, item) => key === '_auto_translation_requested' ? undefined
    : typeof item === 'string' && /^https?:\/\/[^?]*\?.*(signature|expires|token|x-amz-)/i.test(item) ? item.split('?')[0] : item);
  function keptNode(existing, key, build){
    const node = existing.get(key);
    if (node) return node;
    const fresh = build(); fresh._rowKey = key; return fresh;
  }
  // Bring target's children to nodes in place: nodes already there stay where they are (media keeps playing, menus
  // stay open), the rest is inserted or removed.
  function reconcileChildren(target, nodes){
    const wanted = new Set(nodes);
    let cursor = target.firstChild;
    for (const node of nodes) {
      while (cursor && cursor !== node && !wanted.has(cursor)) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
      if (cursor === node) { cursor = cursor.nextSibling; continue; }
      target.insertBefore(node, cursor);
    }
    while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
  }
  // The keyed children already drawn: message rows by message id, everything else by its key.
  function existingRows(target){
    const rows = new Map();
    for (const node of target.children) {
      if (node.dataset.messageId && node._rowKey) rows.set(node.dataset.messageId, node);
      else if (node._rowKey) rows.set(node._rowKey, node);
    }
    return rows;
  }

  function fmtTime(iso){
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function fmtDay(iso){
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const today = new Date();
    const yesterday = new Date(Date.now() - 86_400_000);
    const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (sameDay(date, today)) return 'Today';
    if (sameDay(date, yesterday)) return 'Yesterday';
    return date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  }

  function fmtDateTime(iso){
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return `${fmtDay(iso)} at ${fmtTime(iso)}`;
  }

  function dayDivider(iso){
    const date = new Date(iso);
    const label = fmtDay(iso);
    const fullDate = date.toLocaleDateString([], {year:'numeric',month:'long',day:'numeric'});
    const node = el('div', 'fm-ch-day', `<span class="fm-ch-day-label">${esc(label === 'Today' || label === 'Yesterday' ? label + ' · ' + fullDate : label)}</span>`);
    node.setAttribute('role','separator'); node.setAttribute('aria-label',fullDate);
    return node;
  }

  function dayKey(iso){
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  function initials(name){
    return cleanText(name).split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase() || '?';
  }

  function avatarHtml(user, size){
    const cls = `fm-ch-avatar${size === 'sm' ? ' fm-ch-avatar--sm' : ''}`;
    // AI agents wear the colorized square FirstMate mark, like the app logo.
    if (String(user?.id || '').startsWith('agent_')) {
      return `<span class="${cls} fm-ch-avatar--agent" title="${esc(user?.name || 'AI agent')}"></span>`;
    }
    if (user?.avatar) return `<span class="${cls}"><img src="${esc(user.avatar)}" alt=""></span>`;
    const hue = [...cleanText(user?.name || '?')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
    return `<span class="${cls}" style="background:hsl(${hue},45%,42%)">${esc(initials(user?.name))}</span>`;
  }

  function renderBody(message, textValue, quoteDepth = 0){
    const source = String(textValue == null ? message.text || '' : textValue);
    if(!source.trim())return '';
    const inline = (value) => {
      const tokens = [];
      const keep = html => `\u0000${tokens.push(html) - 1}\u0000`;
      const html = esc(value.replace(/\\\|/g, '|')).replace(/&lt;br\s*\/?&gt;/gi, '<br>')
      .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`))
      .replace(/\[((?:\\.|[^\]\\\n])+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label.replace(/\\([\[\]\\])/g, '$1')}</a>`))
      .replace(/\b(?:https?:\/\/|www\.)[^\s<>\u0000]+/gi, value => {
        const url = value.replace(/(?:[.,!?:;]|&quot;|&#39;)+$/g, '').replace(/\)+$/, suffix => (value.match(/\(/g)||[]).length < (value.match(/\)/g)||[]).length ? '' : suffix);
        return keep(`<a href="${/^www\./i.test(url) ? 'https://' : ''}${url}" target="_blank" rel="noopener noreferrer">${url}</a>`) + value.slice(url.length);
      })
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
      return html.replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)] || '');
    };
    const lines = source.split('\n');
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('```')) {
        const code = [];
        while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
        blocks.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      } else if (line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] || '')) {
        const cells = (row, tag) => '<tr>' + row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => `<${tag}>${inline(cell.trim())}</${tag}>`).join('') + '</tr>';
        let table = '<table><thead>' + cells(line, 'th') + '</thead><tbody>';
        i++;
        while (i + 1 < lines.length && lines[i + 1].includes('|')) table += cells(lines[++i], 'td');
        table += '</tbody></table>';
        const widths = /^<!--fm-table-widths:([\d.,]+)-->$/.exec(lines[i + 1] || '');
        if (widths) {
          const values = widths[1].split(',').slice(0, 200).map(value => Math.max(48, Math.min(2000, Number(value) || 100)));
          table = table.replace('<table>', `<table style="width:${values.reduce((a,b) => a+b, 0)}px"><colgroup>${values.map(value => `<col style="width:${value}px">`).join('')}</colgroup>`);
          i++;
        }
        blocks.push(table);
      } else if (/^[ \t]*([-*] |\d+\. )/.test(line)) {
        const listLine = value => {
          const match = /^([ \t]*)([-*]|\d+\.) (.*)$/.exec(value || '');
          return match && { indent:match[1].replace(/\t/g, '  ').length, tag:/\d/.test(match[2]) ? 'ol' : 'ul', text:match[3] };
        };
        let cursor = i;
        const listHtml = (indent, tag, depth = 0) => {
          let html = `<${tag}>`;
          while (cursor < lines.length) {
            const item = listLine(lines[cursor]);
            if (!item || item.indent !== indent || item.tag !== tag) break;
            html += `<li>${inline(item.text)}`; cursor++;
            while (cursor < lines.length) {
              const next = listLine(lines[cursor]);
              if (next && next.indent > indent && depth < 16) { html += listHtml(next.indent, next.tag, depth + 1); continue; }
              if (!next && lines[cursor].trim() && /^[ \t]+/.test(lines[cursor]) && lines[cursor].match(/^[ \t]*/)[0].replace(/\t/g, '  ').length > indent) {
                html += '<br>' + inline(lines[cursor].trimStart()); cursor++; continue;
              }
              break;
            }
            html += '</li>';
          }
          return html + `</${tag}>`;
        };
        const first = listLine(line);
        blocks.push(listHtml(first.indent, first.tag));
        i = cursor - 1;
      } else if (/^>(?: |$)/.test(line)) {
        const quoted = [line.replace(/^> ?/, '')];
        while (i + 1 < lines.length && /^>(?: |$)/.test(lines[i + 1])) quoted.push(lines[++i].replace(/^> ?/, ''));
        const contents = quoteDepth < 16
          ? renderBody({ text:quoted.join('\n'), mention_users:message.mention_users }, undefined, quoteDepth + 1)
          : quoted.map(value => `<div>${inline(value) || '<br>'}</div>`).join('');
        blocks.push(`<blockquote>${contents}</blockquote>`);
      }
      else blocks.push(`<div>${inline(line) || '<br>'}</div>`);
    }
    let html = blocks.join('');
    const broadcastLabels=Array.isArray(message.metadata?.mention_broadcasts) ? message.metadata.mention_broadcasts.filter(name=>['channel','here'].includes(name)) : ((message.mention_users || []).length ? ['channel','here'] : []);
    const labels = [...new Set([...broadcastLabels,...(message.mention_users || []).map(user=>cleanText(user.name)).filter(Boolean)])].sort((a,b)=>b.length-a.length);
    const mentionedUsers = new Map();
    for (const user of message.mention_users || []) {
      const name = cleanText(user.name).toLowerCase(), id = user.id || user.user_id;
      if (!name || !id || name === 'channel' || name === 'here') continue;
      if (mentionedUsers.has(name) && mentionedUsers.get(name) !== id) mentionedUsers.set(name, null);
      else if (!mentionedUsers.has(name)) mentionedUsers.set(name, id);
    }
    const escaped = labels.map(label=>label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
    if(!escaped.length)return html;
    const expression = new RegExp(`(^|[\\s([{])(@(?:${escaped.join('|')}))(?=$|[\\s.,!?;:)\\]}])`, 'gi');
    const container = document.createElement('div'); container.innerHTML = html;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes = []; let node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (const textNode of nodes) {
      const value = textNode.textContent, fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const match of value.matchAll(expression)) {
        const start = match.index + match[1].length;
        fragment.append(document.createTextNode(value.slice(cursor,start)));
        const token = document.createElement('span'); token.className = 'fm-ch-mention'; token.textContent = match[2];
        const mentionedId = mentionedUsers.get(match[2].slice(1).toLowerCase());
        if (mentionedId) { token.dataset.fmSummaryUserId = mentionedId; token.tabIndex = 0; token.setAttribute('aria-label', `Preview ${match[2]}`); }
        fragment.append(token);
        cursor = start + match[2].length;
      }
      if (!cursor) continue;
      fragment.append(document.createTextNode(value.slice(cursor))); textNode.replaceWith(fragment);
    }
    return container.innerHTML;
  }

  // The wire format remains Markdown, so drafts, search, edits, scheduled sends,
  // and agent context use the same portable representation as older messages.
  function tableMarkup(rows){
    return '<table>' + rows.map((row, index) => '<tr>' + row.map(value => `<${index ? 'td' : 'th'}>${esc(value).replace(/\r?\n/g, '<br>') || '<br>'}</${index ? 'td' : 'th'}>`).join('') + '</tr>').join('') + '</table>';
  }

  function clipboardTable(data){
    // Extract cell text only: clipboard HTML must never become executable DOM.
    const html = data.getData('text/html');
    const source = html ? new DOMParser().parseFromString(html, 'text/html').querySelector('table') : null;
    if (source) return tableMarkup([...source.rows].map(row => [...row.cells].map(cell => cell.textContent || '')));
    const text = data.getData('text/plain');
    if (!text.includes('\t')) return null;
    // Quoted TSV supports tabs and newlines inside spreadsheet cells.
    const rows = [[]]; let cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"' && (quoted || !cell)) {
        if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = !quoted;
      } else if (!quoted && (ch === '\t' || ch === '\n' || ch === '\r')) {
        rows.at(-1).push(cell); cell = '';
        if (ch !== '\t') { rows.push([]); if (ch === '\r' && text[i + 1] === '\n') i++; }
      } else cell += ch;
    }
    rows.at(-1).push(cell);
    if (rows.length > 1 && rows.at(-1).length === 1 && !rows.at(-1)[0]) rows.pop();
    const columns = Math.max(...rows.map(row => row.length));
    return tableMarkup(rows.map(row => Array.from({length:columns}, (_, i) => row[i] || '')));
  }

  // Compatibility adapters: GIF DOM, styles and attribution belong to Platform Widgets.
  function gifMessageCard(gif){return root.FirstMateGifWidgets?.createCard(gif) || null;}
  function renderGifDraft(host,gif,onRemove){return root.FirstMateGifWidgets?.renderDraft(host,gif,onRemove);}

  function mountLinkInput(container, values = {}){
    ensureStyles();container.innerHTML='<div class="fm-ch-link-form"><label>Link text<input type="text" data-link-text placeholder="Text people will see"></label><label>Web address<input type="text" data-url placeholder="example.com" inputmode="url"></label><p class="fm-ch-link-error" role="alert"></p></div>';const text=container.querySelector('[data-link-text]'),url=container.querySelector('[data-url]'),error=container.querySelector('.fm-ch-link-error');text.value=values.text||'';url.value=values.url||'';
    url.addEventListener('input',()=>error.textContent='');
    return {read(){const address=url.value.trim();let href;try{if(!address)throw Error();const hasScheme=/^[a-z][a-z\d+.-]*:/i.test(address),hostWithPort=/^[^/?#:\s]+:\d+(?:[/?#]|$)/.test(address);const candidate=address.startsWith('//')?'https:'+address:(!hasScheme || hostWithPort ? 'https://'+address : address);const parsed=new URL(candidate);if(!['https:','http:'].includes(parsed.protocol) || !parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname!=='localhost' && !parsed.hostname.startsWith('[')))throw Error();href=parsed.href;}catch{error.textContent='Enter a valid web address, such as example.com.';url.focus();throw Error(error.textContent);}error.textContent='';return {url:href,text:text.value.trim() || address};},destroy(){container.replaceChildren();}};
  }
  // Picker implementations belong to Platform Widgets. Keep a small adapter for
  // existing composer/Feed callers; Channels owns only message delivery.
  let pickerWidgetsLoading;
  function loadPickerWidgets(){
    if(root.FirstMatePickerWidgets)return Promise.resolve(root.FirstMatePickerWidgets);
    if(!pickerWidgetsLoading)pickerWidgetsLoading=import('/libraries/platform-widgets/pickers.js?v=20261125-gp268-menu-anchor').then(()=>root.FirstMatePickerWidgets).catch(error=>{pickerWidgetsLoading=null;throw error;});
    return pickerWidgetsLoading;
  }
  // Compatibility for Feed callers; rendering and state stay in Platform Widgets.
  function mountEmojiPicker(container,onPick){
    let picker,destroyed=false;
    const ready=loadPickerWidgets().then(widgets=>{if(!destroyed)picker=widgets.mountEmojiPicker(container,onPick);}).catch(showPickerError);
    return {focus:()=>ready.then(()=>picker?.focus()),destroy(){destroyed=true;picker?.destroy();}};
  }
  function createGifPickerButton(options){
    ensureStyles();
    const button=el('button','fm-ch-icon-btn','<span style="font-size:10px;font-weight:800;border:1.5px solid currentColor;border-radius:3px;padding:1px">GIF</span>');
    button.type='button';button.title='Attach a GIF';button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');
    let destroyed=false,loading=false;
    button.onclick=async()=>{
      if(loading||destroyed)return;loading=true;
      // Feed invokes a temporary button from its own focused toolbar trigger.
      const anchor=button.isConnected?button:(options.anchor||document.activeElement);
      try{const widgets=await loadPickerWidgets();if(!destroyed&&anchor?.isConnected){closePopover();widgets.openGifPicker(anchor,options);}}
      catch(error){(options.onError||showPickerError)(error);}
      finally{loading=false;}
    };
    button.destroy=()=>{destroyed=true;root.FirstMatePickerWidgets?.closeFor(button);};
    return button;
  }
  function showPickerError(error){root.alert(error.message||'The picker is unavailable.');}

  function clipboardRichHtml(data){
    const html = data.getData('text/html');
    if (!html) return clipboardTable(data) || renderBody({text:data.getData('text/plain')});
    const source = new DOMParser().parseFromString(html, 'text/html');
    const allowed = new Set(['P','DIV','BR','STRONG','B','EM','I','S','STRIKE','UL','OL','LI','BLOCKQUOTE','PRE','CODE','A','TABLE','THEAD','TBODY','TFOOT','TR','TH','TD']);
    const clean = node => {
      if (node.nodeType === 3) return esc(node.textContent);
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|IFRAME|OBJECT|SVG|MATH|NOSCRIPT|TEMPLATE)$/.test(node.tagName)) return '';
      let inside = [...node.childNodes].map(clean).join('');
      const tag = node.tagName;
      // Office and browser copies often express bold/italic as inline styles.
      if (!['B','STRONG'].includes(tag) && (/bold/i.test(node.style.fontWeight) || Number(node.style.fontWeight) >= 600)) inside = `<strong>${inside}</strong>`;
      if (!['I','EM'].includes(tag) && node.style.fontStyle === 'italic') inside = `<em>${inside}</em>`;
      if (!['S','STRIKE'].includes(tag) && node.style.textDecoration.includes('line-through')) inside = `<s>${inside}</s>`;
      if (!allowed.has(tag)) return inside;
      if (tag === 'BR') return '<br>';
      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        return /^https?:\/\//i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inside}</a>` : inside;
      }
      const start = tag === 'OL' && /^\d+$/.test(node.getAttribute('start') || '') ? ` start="${node.getAttribute('start')}"` : '';
      return `<${tag.toLowerCase()}${start}>${inside}</${tag.toLowerCase()}>`;
    };
    return [...source.body.childNodes].map(clean).join('');
  }

  function downloadTable(table){
    const text = [...table.rows].map(row => [...row.cells].map(cell => {
      const value = cell.innerText ?? cell.textContent;
      return /[\t\r\n"]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
    }).join('\t')).join('\r\n');
    const url = URL.createObjectURL(new Blob([text], {type:'text/tab-separated-values;charset=utf-8'}));
    const link = el('a'); link.href = url; link.download = 'table.tsv'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openTable(table, editor){
    const clone = table.cloneNode(true);
    clone.querySelectorAll('[data-preview-hidden]').forEach(row => row.removeAttribute('data-preview-hidden'));
    const editable = editor ? createMessageEditor('Edit table', true) : el('div', 'fm-ch-table-view');
    editable.append(clone);
    showModal('Table', body => {
      body.closest('.fm-ch-modal').classList.add('fm-ch-table-modal');
      if (editor) body.append(messageFormatBar(editable, true));
      body.append(editable);
    }, [
      {label:'Download TSV', onClick:() => downloadTable(clone)},
      ...(editor ? [{label:'Save table', primary:true, onClick:close => {
        if (editable.contains(clone)) table.replaceWith(clone.cloneNode(true));
        else (table.closest('.fm-ch-table-card') || table).remove();
        editor.dispatchEvent(new Event('input', {bubbles:true})); close();
      }}] : [])
    ]);
  }

  function decorateTables(host, editor = null){
    for (const table of host.querySelectorAll('table')) {
      const hidden = Math.max(0, table.rows.length - 10);
      const label = hidden ? `${hidden} other ${hidden === 1 ? 'row has' : 'rows have'} been hidden · Click to expand` : (editor ? 'Open / edit table' : 'Click to expand table');
      const existing = table.closest('.fm-ch-table-card');
      if (existing) {
        [...table.rows].forEach((row, index) => row.toggleAttribute('data-preview-hidden', index >= 10));
        existing.querySelector('button').textContent = label;
        continue;
      }
      if (editor && table.rows.length <= 10) continue;
      const card = el('div', 'fm-ch-table-card');
      if (editor) card.contentEditable = 'false';
      const button = el('button', 'fm-ch-table-open');
      button.type = 'button'; button.dataset.tableUi = 'true';
      button.textContent = label;
      button.onclick = event => { event.stopPropagation(); openTable(card.querySelector('table'), editor); };
      table.replaceWith(card); card.append(table, button);
      [...table.rows].forEach((row, index) => row.toggleAttribute('data-preview-hidden', index >= 10));
      card.addEventListener('click', event => { if (!event.target.closest('button,a')) button.click(); });
    }
  }

  function tableSizePicker(onChoose){
    // Matches Documents' expanding size grid: one spare row/column, up to 20.
    const picker = el('div', 'fm-ch-table-picker');
    picker.setAttribute('role', 'group'); picker.setAttribute('aria-label', 'Choose table size');
    const grid = el('div', 'fm-ch-table-picker-grid'), label = el('div', 'fm-ch-table-picker-label');
    let rows = 3, columns = 3, gridRows = 4, gridColumns = 4;
    const cells = new Map();
    const draw = () => {
      gridRows = Math.max(gridRows, Math.min(20, rows + 1)); gridColumns = Math.max(gridColumns, Math.min(20, columns + 1));
      grid.style.gridTemplateColumns = `repeat(${gridColumns}, 19px)`;
      const nodes = [];
      for (let r = 1; r <= gridRows; r++) for (let c = 1; c <= gridColumns; c++) {
        const key = `${r}:${c}`;
        const cell = cells.get(key) || el('button', 'fm-ch-table-picker-cell');
        cells.set(key, cell); cell.classList.toggle('active', r <= rows && c <= columns);
        cell.type = 'button'; cell.dataset.row = r; cell.dataset.column = c;
        cell.setAttribute('aria-label', `${r} rows by ${c} columns`);
        cell.onmousedown = event => event.preventDefault();
        cell.onclick = () => onChoose(r, c);
        nodes.push(cell);
      }
      // Retain the hovered button so pointer movement cannot destroy its click.
      if (nodes.length !== grid.children.length) grid.replaceChildren(...nodes);
      label.textContent = `${columns} × ${rows} table`;
    };
    grid.onpointermove = event => {
      const cell = event.target.closest('[data-row]'); if (!cell) return;
      const r = Number(cell.dataset.row), c = Number(cell.dataset.column);
      if (r !== rows || c !== columns) { rows = r; columns = c; draw(); }
    };
    picker.append(grid, label); draw(); return picker;
  }

  function createMessageEditor(placeholder, expandTables = false){
    const editor = el('div', 'fm-ch-rich-editor');
    editor.contentEditable = 'true';
    editor.setAttribute('role', 'textbox');
    editor.setAttribute('aria-multiline', 'true');
    editor.setAttribute('aria-label', placeholder);
    editor.dataset.placeholder = placeholder;
    editor.mentionUsers = [];
    const blockTags = new Set(['DIV', 'P', 'BLOCKQUOTE', 'UL', 'OL', 'PRE', 'TABLE']);
    const serializeChildren = parent => [...parent.childNodes].reduce((text, child) => {
      const next = serialize(child);
      // Block elements start on a new line even after an unwrapped text node.
      return text + (blockTags.has(child.tagName) && text && !text.endsWith('\n') && !next.startsWith('\n') ? '\n' : '') + next;
    }, '');
    const serialize = node => {
      if (node.nodeType === 3) return node.textContent;
      if (node.dataset?.tableUi) return '';
      const tag = node.tagName;
      const children = () => serializeChildren(node);
      // A final BR is the editor's caret placeholder, not another blank line.
      if (tag === 'BR') return !node.nextSibling && (node.parentNode === editor || blockTags.has(node.parentElement?.tagName)) ? '' : '\n';
      if (tag === 'B' || tag === 'STRONG') return `**${children()}**`;
      if (tag === 'I' || tag === 'EM') return `_${children()}_`;
      if (tag === 'S' || tag === 'STRIKE') return `~~${children()}~~`;
      if (tag === 'PRE') return '\n```\n' + node.textContent + '\n```\n';
      if (tag === 'CODE') return '`' + children() + '`';
      if (tag === 'A') return /^https?:\/\//i.test(node.getAttribute('href') || '') ? `[${children().replace(/([\[\]\\])/g, '\\$1')}](${node.getAttribute('href').replace(/\(/g, '%28').replace(/\)/g, '%29')})` : children();
      if (tag === 'TABLE') {
        const rows = [...node.rows].map(row => '| ' + [...row.cells].map(cell => [...cell.childNodes].map(serialize).join('').replace(/\|/g, '\\|').replace(/\n/g, '<br>')).join(' | ') + ' |');
        if (rows.length) rows.splice(1, 0, '| ' + [...node.rows[0].cells].map(() => '---').join(' | ') + ' |');
        const widths = [...node.rows[0]?.cells || []].map((cell, index) => parseFloat(cell.style.width || node.querySelectorAll('col')[index]?.style.width) || 0);
        return '\n' + rows.join('\n') + (widths.length && widths.every(Boolean) ? '\n<!--fm-table-widths:' + widths.join(',') + '-->' : '') + '\n';
      }
      if (tag === 'UL' || tag === 'OL') {
        const listText = (list, depth = 0) => {
          let text = '', number = Number(list.getAttribute('start')) || 1;
          const indent = '  '.repeat(depth);
          for (const item of list.children) {
            if (item.matches('ul,ol')) { text += listText(item, depth + 1); continue; }
            if (item.tagName !== 'LI') continue;
            const content = [...item.childNodes].filter(child => !['UL','OL'].includes(child.tagName)).map(serialize).join('').trim();
            text += indent + (list.tagName === 'OL' ? `${number++}. ` : '- ') + content.replace(/\n/g, '\n' + indent + '  ') + '\n';
            for (const nested of item.children) if (nested.matches('ul,ol')) text += listText(nested, depth + 1);
          }
          return text;
        };
        return listText(node);
      }
      if (tag === 'BLOCKQUOTE') {
        let content = children();
        if (blockTags.has(node.lastChild?.tagName) && content.endsWith('\n')) content = content.slice(0, -1);
        return content.split('\n').map(line => '> ' + line).join('\n') + '\n';
      }
      const content = children();
      return content + (['DIV', 'P', 'UL', 'OL'].includes(tag) && !content.endsWith('\n') ? '\n' : '');
    };
    Object.defineProperty(editor, 'value', {
      get: () => !editor.textContent.trim() && !editor.querySelector('table') ? '' : serializeChildren(editor).trim(),
      set: value => { savedSelection = null; editor.innerHTML = value ? renderBody({ text:String(value) }) : ''; if (!expandTables) decorateTables(editor, editor); editor.dispatchEvent(new Event('fm:formatting-change')); }
    });
    // Pickers move focus outside the editor. Keep the last actual caret/range,
    // rather than trusting the selection created when the editor regains focus.
    let savedSelection = null;
    editor.saveSelection = () => {
      const selection = root.getSelection();
      if (selection?.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) savedSelection = selection.getRangeAt(0).cloneRange();
      return savedSelection?.cloneRange();
    };
    editor.restoreSelection = (range = savedSelection) => {
      const selected = range?.cloneRange();
      editor.focus();
      const selection = root.getSelection();
      const restored = selected && editor.contains(selected.startContainer) && editor.contains(selected.endContainer) ? selected : document.createRange();
      if (restored !== selected) { restored.selectNodeContents(editor); restored.collapse(false); }
      selection.removeAllRanges(); selection.addRange(restored);
    };
    for (const event of ['input', 'keyup', 'mouseup', 'blur']) editor.addEventListener(event, editor.saveSelection);
    editor.insertText = text => { editor.restoreSelection(); document.execCommand('insertText', false, text); editor.saveSelection(); };
    editor.setRangeText = text => editor.insertText(text);
    editor.addEventListener('paste', event => {
      const files = [...(event.clipboardData?.files || [])];
      if (files.length && editor.pasteFiles) { event.preventDefault(); void editor.pasteFiles(files); return; }
      event.preventDefault();
      document.execCommand('insertHTML', false, clipboardRichHtml(event.clipboardData) + '<div><br></div>');
      editor.dispatchEvent(new Event('input', {bubbles:true}));
    });
    editor.addEventListener('input', () => { if (!expandTables) decorateTables(editor, editor); editor.dispatchEvent(new Event('fm:formatting-change')); });
    // Drag a cell's right edge to resize its column, as in Documents.
    editor.addEventListener('pointerdown', event => {
      const cell = event.target.closest('td,th');
      if (!cell || cell.closest('[contenteditable=false]')) return;
      const rect = cell.getBoundingClientRect();
      if (Math.abs(event.clientX - rect.right) > 7) return;
      event.preventDefault();
      const table = cell.closest('table'), index = cell.cellIndex, startX = event.clientX;
      const widths = [...table.rows[0].cells].map(item => item.getBoundingClientRect().width);
      const move = e => {
        widths[index] = Math.max(48, rect.width + e.clientX - startX);
        table.querySelectorAll('col').forEach((col, i) => { col.style.width = `${widths[i]}px`; });
        for (const row of table.rows) [...row.cells].forEach((item, i) => { item.style.width = `${widths[i]}px`; });
        table.style.width = `${widths.reduce((a,b) => a+b, 0)}px`;
      };
      const end = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', end); editor.dispatchEvent(new Event('input', {bubbles:true})); };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
    });
    let listAutoCorrection = null;
    function convertTypedList(selection, anchor) {
      // A soft line break may be a newline text node rather than a new paragraph.
      // Convert only the caret's marker line, preserving the surrounding rich text.
      if (selection.isCollapsed && !anchor.closest('pre,blockquote,td,th,code,a')) {
        const block = anchor.closest('p,div');
        const paragraph = block && editor.contains(block) ? block : editor;
        const beforeCaret = selection.getRangeAt(0).cloneRange(); beforeCaret.setStart(paragraph, 0);
        const preceding = beforeCaret.toString(), text = paragraph.textContent;
        const lineStart = preceding.lastIndexOf('\n') + 1;
        const lineEnd = text.indexOf('\n', lineStart) < 0 ? text.length : text.indexOf('\n', lineStart);
        const marker = preceding.slice(lineStart).match(/^(\d{1,6}[.)]|[-*])(?:[ \t]+|$)/);
        if (marker && /^(?:\d{1,6}[.)]|[-*])(?:[ \t]+|$)/.test(text.slice(lineStart, lineEnd)) && !paragraph.querySelector('br,ul,ol,table')) {
          const position = offset => {
            const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT); let node;
            while ((node = walker.nextNode())) {
              if (offset <= node.textContent.length) return [node, offset];
              offset -= node.textContent.length;
            }
            return [paragraph, paragraph.childNodes.length];
          };
          const contents = document.createRange(); contents.setStart(...position(lineStart + marker[0].length)); contents.setEnd(...position(lineEnd));
          const before = document.createRange(); before.selectNodeContents(paragraph); before.setEnd(...position(Math.max(0, lineStart - 1)));
          const after = document.createRange(); after.selectNodeContents(paragraph); after.setStart(...position(Math.min(text.length, lineEnd + 1)));
          const beforeFragment = lineStart > 0 ? before.cloneContents() : document.createDocumentFragment();
          const afterFragment = lineEnd < text.length ? after.cloneContents() : document.createDocumentFragment();
          // A boundary newline still represents an empty visual line beside the list.
          for (const [fragment, exists] of [[beforeFragment, lineStart > 0], [afterFragment, lineEnd < text.length]]) {
            if (exists && !fragment.textContent && !fragment.querySelector('br')) { const blank = el('div'); blank.append(el('br')); fragment.replaceChildren(blank); }
          }
          const original = paragraph.cloneNode(true), replacements = [];
          const numbered = /^\d/.test(marker[1]);
          const list = el(numbered ? 'ol' : 'ul'); if (numbered) list.setAttribute('start', String(parseInt(marker[1], 10)));
          const item = el('li'); item.append(contents.cloneContents()); if (!item.hasChildNodes()) item.append(el('br')); list.append(item);
          if (paragraph === editor) paragraph.replaceChildren(beforeFragment, list, afterFragment);
          else {
            const nodes = [];
            if (beforeFragment.hasChildNodes()) { const previous = paragraph.cloneNode(false); previous.append(beforeFragment); nodes.push(previous); }
            nodes.push(list);
            if (afterFragment.hasChildNodes()) { const next = paragraph.cloneNode(false); next.append(afterFragment); nodes.push(next); }
            replacements.push(...nodes); paragraph.replaceWith(...nodes);
          }
          const caret = document.createRange(), walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
          let offset = preceding.length - lineStart - marker[0].length, node;
          while ((node = walker.nextNode())) { if (offset <= node.textContent.length) { caret.setStart(node, offset); break; } offset -= node.textContent.length; }
          if (!node) caret.setStart(item, item.childNodes.length);
          caret.collapse(true); selection.removeAllRanges(); selection.addRange(caret);
          return {item, undo: () => {
            const restored = paragraph === editor ? editor : original;
            if (paragraph === editor) editor.replaceChildren(...original.childNodes);
            else { replacements[0].replaceWith(original); for (const node of replacements.slice(1)) node.remove(); }
            const range = document.createRange(), walker = document.createTreeWalker(restored, NodeFilter.SHOW_TEXT);
            let offset = preceding.length, node;
            while ((node = walker.nextNode())) { if (offset <= node.textContent.length) { range.setStart(node, offset); break; } offset -= node.textContent.length; }
            if (!node) range.setStart(restored, restored.childNodes.length);
            range.collapse(true); selection.removeAllRanges(); selection.addRange(range);
            document.execCommand('insertText', false, ' ');
          }};
        }
      }
      return null;
    }
    editor.addEventListener('keydown', event => {
      const selection = root.getSelection();
      if (event.defaultPrevented || event.isComposing) return;
      const anchor = selection?.anchorNode?.nodeType === 1 ? selection.anchorNode : selection?.anchorNode?.parentElement;
      if (listAutoCorrection && !['Control','Meta','Shift','Alt'].includes(event.key)) {
        const correction = listAutoCorrection; listAutoCorrection = null;
        const reverse = (event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey) || (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey);
        if (reverse && selection.isCollapsed && !correction.item.textContent.trim() && (correction.item === anchor || correction.item.contains(selection.anchorNode))) {
          event.preventDefault(); event.stopPropagation(); correction.undo(); editor.dispatchEvent(new Event('input', {bubbles:true})); return;
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && editor.contains(anchor) && ['Digit7','Digit8'].includes(event.code)) {
        event.preventDefault(); event.stopPropagation(); document.execCommand(event.code === 'Digit7' ? 'insertOrderedList' : 'insertUnorderedList'); editor.dispatchEvent(new Event('input', {bubbles:true})); return;
      }
      if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && selection.isCollapsed && editor.contains(anchor) && !anchor.closest('li,pre,blockquote,td,th,code,a')) {
        const before = selection.getRangeAt(0).cloneRange(); before.setStart(anchor.closest('p,div') || editor, 0);
        if (/^(?:\d{1,6}[.)]|[-*])$/.test(before.toString().split('\n').at(-1))) {
          const conversion = convertTypedList(selection, anchor);
          if (conversion) { event.preventDefault(); event.stopPropagation(); listAutoCorrection = conversion; editor.dispatchEvent(new Event('input', {bubbles:true})); return; }
        }
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && editor.contains(anchor)) {
        let item = anchor?.closest('li');
        // An empty toolbar list can leave the native caret at the editor boundary.
        if (!item && selection.isCollapsed && selection.anchorNode.nodeType === 1) {
          const container = selection.anchorNode, offset = selection.anchorOffset;
          const next = container.childNodes[offset], previous = container.childNodes[offset - 1];
          const list = container.matches?.('ol,ul') ? container : [next, previous].find(node => node?.matches?.('ol,ul'));
          if (list && !list.textContent.trim() && !list.querySelector('table,img,video,audio')) {
            item = container === list && next?.matches?.('li') ? next : list.querySelector('li:last-child');
          }
        }
        const conversion = !item ? convertTypedList(selection, anchor) : null;
        item ||= conversion?.item;
        if (item) {
          event.preventDefault(); event.stopPropagation();
          if ((event.shiftKey || conversion) && !item.textContent.trim()) {
            // Shift+Enter always continues a list, even when the current item is empty.
            const next = el('li'); next.append(document.createElement('br')); item.after(next);
            const range = document.createRange(); range.setStart(next, 0); range.collapse(true);
            selection.removeAllRanges(); selection.addRange(range);
          } else document.execCommand('insertParagraph');
          editor.dispatchEvent(new Event('input', {bubbles:true}));
          return;
        }
      }
      if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && anchor?.closest('li') && editor.contains(anchor)) {
        // Mention completion gets first refusal before changing list depth.
        const mentions = document.getElementById('fmMentionMenu');
        if (mentions?.classList.contains('visible') && mentions._mentionOwner === editor) return;
        event.preventDefault();
        document.execCommand(event.shiftKey ? 'outdent' : 'indent', false);
        editor.dispatchEvent(new Event('input', {bubbles:true}));
        return;
      }
      const quote = selection?.anchorNode?.parentElement?.closest('blockquote');
      if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.isComposing && quote && editor.contains(quote)) {
        event.preventDefault();
        const range = selection.getRangeAt(0); range.deleteContents();
        const remainder = range.cloneRange(); remainder.setEnd(quote, quote.childNodes.length);
        const paragraph = el('div'); paragraph.append(remainder.extractContents());
        if (!paragraph.textContent) paragraph.innerHTML = '<br>';
        quote.after(paragraph); if (!quote.textContent.trim()) quote.remove();
        range.setStart(paragraph, 0); range.collapse(true); selection.removeAllRanges(); selection.addRange(range);
        editor.dispatchEvent(new Event('input', {bubbles:true})); return;
      }
      if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && anchor?.closest('td,th') && editor.contains(anchor)) {
        const cell = anchor.closest('td,th');
        const cells = [...editor.querySelectorAll('td,th')];
        const next = cells[cells.indexOf(cell) + (event.shiftKey ? -1 : 1)];
        if (next) { event.preventDefault(); const range = document.createRange(); range.selectNodeContents(next); selection.removeAllRanges(); selection.addRange(range); }
      }
    });
    return editor;
  }

  function mountMentionButton(editor, box, options = {}){
      const button = el('button', '', '@'); button.type = 'button'; button.title = (globalThis.PlatformLanguage?.text("channels-ui","m_c5226e930e6ce6","Mention a teammate") ?? "Mention a teammate"); button.setAttribute('aria-label', button.title);
      button.dataset.mentionButton = 'true';
      button.onmousedown = event => { editor.saveSelection?.(); event.preventDefault(); };
      button.onclick = async () => {
        if(openPopover?._anchor===button){closePopover();return;}
        const isCurrent = options.isCurrent || (() => editor.isConnected);
        const range = root.getSelection()?.rangeCount && editor.contains(root.getSelection().anchorNode) ? root.getSelection().getRangeAt(0).cloneRange() : null;
        const textRange = [editor.selectionStart, editor.selectionEnd];
        try {
          await editor._mentionApi?.ready;
          if (!isCurrent()) return;
          const users = editor._mentionApi?.mentionCandidates?.() || await options.candidates?.() || [];
          if (!isCurrent()) return;
          showPopover(button, pop => {
            const search = el('input', 'fm-ch-emoji-search'); search.placeholder = (globalThis.PlatformLanguage?.text("channels-ui","m_2263d8ccee3221","Find a teammate…") ?? "Find a teammate…"); search.setAttribute('aria-label', search.placeholder);
            const results = el('div', 'fm-ch-message-menu'); pop.append(search, results);
            const render = () => {
              results.innerHTML = '';
              for (const user of users.filter(user => `${user.name} ${user.email || ''}`.toLowerCase().includes(search.value.toLowerCase()))) {
                const label = user.id === 'broadcast:channel' ? 'Everyone in this conversation · @channel' : user.id === 'broadcast:here' ? 'Online members · @here' : user.name;
                const item = el('button', '', esc(label)); item.dataset.mentionUser = user.id; item.onclick = () => {
                  if (!isCurrent()) { closePopover(); return; }
                  editor.focus(); if (range) { root.getSelection().removeAllRanges(); root.getSelection().addRange(range); }
                  if (editor.insertText) editor.insertText(`@${user.name} `);
                  else { editor.setRangeText(`@${user.name} `, ...textRange, 'end'); editor.dispatchEvent(new Event('input', {bubbles:true})); }
                  editor.mentionUsers ||= [];
                  if (!editor.mentionUsers.some(person => person.id === user.id)) editor.mentionUsers.push(user);
                  editor._mentionApi?.setSelectedMentions?.([...(editor._mentionApi.confirmedMentions?.() || []),user]);
                  options.onSelect?.(user);
                  closePopover();
                }; results.append(item);
              }
              if(!results.children.length)results.append(el('div','fm-ch-popover-head','No teammates match.'));
            }; search.oninput = render; render(); search.focus();
          });
        } catch (error) { options.onError?.(error); }
      };
      const toolbar=options.mount || (box.matches('.fm-ch-formatbar') ? box : box.querySelector('.fm-ch-formatbar'));
      toolbar?.insertBefore(button,toolbar.querySelector(':scope > .fm-ch-table-controls,:scope > .fm-ch-send-pair,:scope > .fm-ch-send,:scope > button[type=submit]'));
      return button;
    }


  const formattingUpdates=new WeakMap();
  document.addEventListener('selectionchange',()=>{const node=root.getSelection()?.anchorNode,editor=(node?.nodeType===1 ? node : node?.parentElement)?.closest('.fm-ch-rich-editor');if(editor)formattingUpdates.get(editor)?.();});
  function messageFormatBar(editor, tableOnly = false, allowedCommands = null){
    const bar = el('div', 'fm-ch-formatbar');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("channels-ui","m_f4dce57ac0bb0e","Message formatting") ?? "Message formatting"));
    const commands = [['Bold', '<b>B</b>', 'bold'], ['Italic', '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M10 4h9M5 20h9M15 4L9 20"/></svg>', 'italic'], ['Strikethrough', '<s>S</s>', 'strikeThrough'], ['Bulleted list', '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/><path d="M9 6h12M9 12h12M9 18h12"/></svg>', 'insertUnorderedList'], ['Numbered list', '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4l1.5-1v6M3 9h3M2.5 15c0-3 4-3 4-.5 0 1.5-4 3-4 5.5h4M10 6h11M10 12h11M10 18h11"/></svg>', 'insertOrderedList'], ['Link', '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.1l-3 3a5 5 0 0 0 7 7l2-2"/></svg>', 'link'], ['Clear formatting', 'Tx', 'removeFormat'], ['Table', '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>', 'table'], ['Quote', '❞', 'formatBlock', 'blockquote'], ['Code block', '&lt;/&gt;', 'formatBlock', 'pre']];
    const toggles=[];
    function blockActive(value){const selection=root.getSelection(),node=selection?.anchorNode;const parent=node?.nodeType===1?node:node?.parentElement;if(parent?.closest(value) && editor.contains(parent.closest(value)))return true;if(selection?.rangeCount && !selection.isCollapsed){const range=selection.getRangeAt(0);if([...editor.querySelectorAll(value)].some(block=>range.intersectsNode(block)))return true;}return String(document.queryCommandValue('formatBlock')).toLowerCase().replace(/[<>]/g,'')===value;}
    function updateFormatting(){const selection=root.getSelection(),inside=!!selection?.anchorNode && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode);if(!inside && editor.firstChild)return;for(const {button,command,value} of toggles){const active=inside && (command==='formatBlock' ? blockActive(value) : document.queryCommandState(command));button.setAttribute('aria-pressed',String(!!active));}}
    formattingUpdates.set(editor,updateFormatting);
    for(const event of ['input','keyup','mouseup','focus','fm:formatting-change'])editor.addEventListener(event,updateFormatting);
    editor.addEventListener('keydown',()=>setTimeout(updateFormatting,0));
    for (const [title, icon, command, value] of commands) {
      if (allowedCommands && !allowedCommands.includes(title)) continue;
      if (tableOnly && command === 'table') continue;
      const button = el('button', '', icon);
      button.type = 'button'; button.title = title; button.setAttribute('aria-label', title);
      if (['bold','italic','strikeThrough','insertUnorderedList','insertOrderedList','formatBlock'].includes(command)) {
        if(command==='insertUnorderedList' || command==='insertOrderedList')button.classList.add('fm-ch-list-format');
        button.dataset.formatToggle=command;
        button.setAttribute('aria-pressed', 'false');
        toggles.push({button,command,value});
      }
      button.addEventListener('mousedown', event => { editor.saveSelection(); event.preventDefault(); });
      button.addEventListener('click', () => {
        const currentSelection=root.getSelection();
        // Replacing an unchanged empty caret discards the browser's pending bold/italic state.
        if(document.activeElement!==editor || !editor.contains(currentSelection?.anchorNode) || !editor.contains(currentSelection?.focusNode))editor.restoreSelection();
        if (command === 'table') {
          const range = root.getSelection()?.rangeCount ? root.getSelection().getRangeAt(0).cloneRange() : null;
          showPopover(button, pop => {
            pop.append(tableSizePicker((rows, columns) => {
              editor.focus(); if (range) { root.getSelection().removeAllRanges(); root.getSelection().addRange(range); }
              document.execCommand('insertHTML', false, tableMarkup(Array.from({length:rows}, (_, r) => Array.from({length:columns}, () => r ? '' : 'Heading'))) + '<div><br></div>');
              editor.dispatchEvent(new Event('input', {bubbles:true})); closePopover();
            }));
          });
        } else if (command === 'link') {
          const range = root.getSelection()?.rangeCount ? root.getSelection().getRangeAt(0).cloneRange() : null;
          const existing = root.getSelection()?.anchorNode?.parentElement?.closest('a');
          const selectedText = root.getSelection()?.toString() || existing?.textContent || '';
          let linkInput;
          const modal = showModal(existing ? 'Edit link' : 'Insert link', body => {
            linkInput=mountLinkInput(body,{text:selectedText,url:existing?.getAttribute('href')||''});
          }, [{label:'Cancel', onClick:close => close()}, {label:existing ? 'Save link' : 'Insert link', primary:true, onClick:(close, body) => {
            let picked;try{picked=linkInput.read();}catch{return;}const url=picked.url,label=picked.text;
            editor.focus();
            if (existing && editor.contains(existing)) { const selected = document.createRange(); selected.selectNode(existing); root.getSelection().removeAllRanges(); root.getSelection().addRange(selected); }
            else if (range) { root.getSelection().removeAllRanges(); root.getSelection().addRange(range); }
            document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(label)}</a>`);
            editor.dispatchEvent(new Event('input', {bubbles:true})); close();
          }}]);
          modal.body.querySelector(selectedText ? '[data-url]' : '[data-link-text]').focus();
        } else {
          if (command === 'removeFormat') {
            const selection = root.getSelection();
            // With no selected text, clear the whole draft. The browser's
            // removeFormat otherwise only changes the next typed character.
            if (selection.isCollapsed) { const range = document.createRange(); range.selectNodeContents(editor); selection.removeAllRanges(); selection.addRange(range); }
            document.execCommand('removeFormat'); document.execCommand('unlink');
            document.execCommand('formatBlock', false, 'div');
            const range=selection.getRangeAt(0);
            const listItems=new Set([...editor.querySelectorAll('li')].filter(item=>range.intersectsNode(item)));
            // Mixed selections make queryCommandState report false. Unwrap
            // selected list items explicitly, retaining unselected list runs.
            for(const list of [...editor.querySelectorAll('ul,ol')].reverse()){
              if(![...list.children].some(item=>listItems.has(item)))continue;
              const fragment=document.createDocumentFragment();let retained=null;
              for(const item of [...list.children]){
                if(listItems.has(item)){
                  const paragraph=el('div');paragraph.append(...item.childNodes);fragment.append(paragraph);retained=null;
                }else{
                  if(!retained){retained=list.cloneNode(false);fragment.append(retained);}retained.append(item);
                }
              }
              list.replaceWith(fragment);
            }
          } else if(command==='formatBlock'){if(blockActive(value) && value==='blockquote')document.execCommand('outdent');else document.execCommand(command,false,blockActive(value)?'div':value);}
          else document.execCommand(command, false, value);
          editor.saveSelection(); editor.dispatchEvent(new Event('input', {bubbles:true}));
        }
      });
      bar.append(button);
    }
    const tableControls = el('span', 'fm-ch-table-controls');
    let selectedCell = null;
    editor.addEventListener('click', event => { selectedCell = event.target.closest('td,th'); tableControls.hidden = !selectedCell; });
    editor.addEventListener('keyup', () => { selectedCell = root.getSelection()?.anchorNode?.parentElement?.closest('td,th'); tableControls.hidden = !selectedCell || !editor.contains(selectedCell); });
    tableControls.hidden = true;
    const insert=el('button','','Insert ▾');insert.type='button';insert.setAttribute('aria-label','Insert');insert.setAttribute('aria-haspopup','menu');
    insert.onmousedown=event=>event.preventDefault();
    tableControls.append(insert);
    const insertActions=[];
    for (const [label, operation] of [['Row above', 'row-before'], ['Row below', 'row-after'], ['Column left', 'col-before'], ['Column right', 'col-after'], ['Delete row', 'delete-row'], ['Delete column', 'delete-col'], ['Delete table', 'delete-table']]) {
      const control = el('button', '', esc(label)); control.type = 'button'; control.title = label;
      control.onmousedown = event => event.preventDefault();
      control.onclick = () => {
        if (!selectedCell || !editor.contains(selectedCell)) return;
        closePopover();
        const table = selectedCell.closest('table'), row = selectedCell.parentElement, column = selectedCell.cellIndex;
        let nextCell = selectedCell;
        if (operation === 'delete-table') table.remove();
        else if (operation === 'delete-row') row.remove();
        else if (operation === 'delete-col') { for (const r of table.rows) r.cells[column]?.remove(); table.querySelectorAll('col')[column]?.remove(); }
        else if (operation.startsWith('row')) {
          const added = el('tr');
          for (const cell of row.cells) { const item = el('td', '', '<br>'); item.style.width = cell.style.width; added.append(item); }
          row.insertAdjacentElement(operation === 'row-before' ? 'beforebegin' : 'afterend', added);
          nextCell = added.cells[column] || added.cells[0];
        } else {
          for (const r of table.rows) { const cell = el(r.cells[column]?.tagName.toLowerCase() || 'td', '', '<br>'); r.cells[column]?.insertAdjacentElement(operation === 'col-before' ? 'beforebegin' : 'afterend', cell); if(r === row)nextCell = cell; }
          // A structural change resets widths so every column remains reachable.
          table.querySelector('colgroup')?.remove(); table.style.width = '';
          table.querySelectorAll('td,th').forEach(cell => cell.style.width = '');
        }
        if (!table.rows.length || !table.rows[0].cells.length) table.remove();
        selectedCell = nextCell && editor.contains(nextCell) ? nextCell : null;
        tableControls.hidden = !selectedCell;
        if(selectedCell){
          editor.focus();
          const range=document.createRange();range.selectNodeContents(selectedCell);range.collapse(true);
          const selection=root.getSelection();selection.removeAllRanges();selection.addRange(range);
          editor.saveSelection();
        }
        editor.dispatchEvent(new Event('input', {bubbles:true}));
      };
      if(operation.startsWith('row') || operation.startsWith('col'))insertActions.push(control);
      else tableControls.append(control);
    }
    // Table operations share one compact menu instead of creating a second row.
    const tableActions=[...insertActions,...tableControls.querySelectorAll('button')].filter(action=>action!==insert);
    const tableMenu=el('button','','<i class="fas fa-table" aria-hidden="true"></i>');tableMenu.type='button';tableMenu.title='Table options';tableMenu.setAttribute('aria-label','Table options');tableMenu.setAttribute('aria-haspopup','menu');
    tableMenu.onmousedown=event=>{editor.saveSelection();event.preventDefault();};
    tableMenu.onclick=()=>showPopover(tableMenu,pop=>{const menu=el('div','fm-ch-message-menu');menu.setAttribute('role','menu');for(const action of tableActions){const proxy=actionProxy(action);proxy.setAttribute('role','menuitem');menu.append(proxy);}pop.append(menu);});
    tableControls.replaceChildren(tableMenu);bar.append(tableControls);
    responsiveFormatBar(bar,editor);
    return bar;
  }

  function debounce(fn, ms){
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  // --- shared styles -----------------------------------------------------------

  function ensureStyles(){
    if (document.getElementById('fm-channels-ui-styles')) return;
    const style = document.createElement('style');
    style.id = 'fm-channels-ui-styles';
    style.textContent = `
.fm-ch,.fm-ch-popover,.fm-ch-modal-backdrop,.fm-channels-overlay-tabs{--ch-bg:#fff;--ch-border:#e4e7ec;--ch-muted:#667085;--ch-text:#101828;--ch-accent:var(--primary-readable,var(--primary,#d93025));--ch-accent-soft:rgba(var(--primary-rgb,217,48,37),.08);--ch-danger:#d92d20;--ch-hover:#f7f8fa;--ch-sidebar:#f9fafb}
.fm-ch{display:flex;height:100%;min-height:0;background:var(--ch-bg);color:var(--ch-text);font-size:13.5px;line-height:1.45;border:1px solid var(--ch-border);border-radius:12px;overflow:hidden}
.fm-ch *,.fm-ch-popover *,.fm-ch-modal-backdrop *{box-sizing:border-box}
.fm-ch--embedded{border:none;border-radius:0}
.fm-ch--conversation{border:none;border-radius:0}
.fm-ch--list{border:none;border-radius:0;background:transparent}
.fm-ch--list .fm-ch-sidebar{width:100%;min-width:0;border-right:none;background:transparent;padding:0}
:where(.fm-ch,.fm-ch-popover,.fm-ch-modal-backdrop,.fm-channels-overlay-tabs) button{font:inherit;cursor:pointer;border:none;background:none;color:inherit;padding:0}
.fm-ch-sidebar{width:240px;min-width:200px;background:var(--ch-sidebar);border-right:1px solid var(--ch-border);display:flex;flex-direction:column;overflow-y:auto;padding:10px 0;flex-shrink:0}
.fm-ch-side-section{padding:8px 10px 2px}
.fm-ch-side-head{display:flex;align-items:center;gap:2px;padding:2px 8px;color:var(--ch-muted);font-size:10px;font-weight:950;text-transform:uppercase;letter-spacing:.06em;cursor:pointer}
.fm-ch-side-head button{color:var(--ch-muted);font-size:11px;line-height:1;padding:4px 7px;border-radius:7px}
.fm-ch-side-head button:hover{background:#eef1f5;color:var(--ch-accent)}
.fm-ch-side-title{min-width:0;flex:1;text-align:left}
.fm-ch-side-toggle{display:grid;place-items:center;flex:0 0 auto}
.fm-ch-side-toggle i{width:8px;font-size:8px;transition:transform .16s ease}
.fm-ch-side-section.collapsed .fm-ch-side-toggle i{transform:rotate(-90deg)}
.fm-ch-side-head>.fm-ch-group-badge{margin:0 3px 0 6px}
.fm-ch-group-badge{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 5px;border-radius:999px;background:var(--ch-accent);color:#fff;font-size:9px;font-weight:950;letter-spacing:0}
.fm-ch-side-items[hidden]{display:none}
.fm-ch-side-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:5px 10px;border-radius:9px;color:#344054;min-height:30px;font-size:12px;font-weight:500}
.fm-ch-side-item:hover{background:#eef1f5}
.fm-ch-side-row{display:flex;align-items:center;border-radius:9px;min-width:0}.fm-ch-side-row:hover,.fm-ch-side-row:focus-within{background:#eef1f5}.fm-ch-side-row>.fm-ch-side-item{flex:1;min-width:0;width:auto}.fm-ch-side-actions{display:none;gap:2px;padding-right:4px;flex:none}.fm-ch-side-row:hover .fm-ch-side-actions,.fm-ch-side-row:focus-within .fm-ch-side-actions{display:flex}.fm-ch-side-actions button{display:grid;place-items:center;width:26px;height:26px;border-radius:5px;color:var(--ch-muted)}.fm-ch-side-actions button:hover{background:#dfe4eb;color:var(--ch-text)}.fm-ch-side-actions svg{width:15px;height:15px}.fm-ch-side-row.muted .fm-ch-side-label{color:var(--ch-muted)}
@media(hover:none){.fm-ch-side-actions{display:flex}}
.fm-ch-side-item.active{background:var(--ch-accent-soft);color:var(--ch-accent);font-weight:650}
.fm-ch-side-item .fm-ch-side-label{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-ch-side-item.unread .fm-ch-side-label{font-weight:750;color:var(--ch-text)}
.fm-ch-side-item .fm-ch-hash{color:var(--ch-muted);width:16px;text-align:center;flex-shrink:0;font-size:11px}
.fm-ch-side-item.active .fm-ch-hash{color:var(--ch-accent)}
.fm-ch-badge{background:var(--ch-accent);color:#fff;font-size:10px;font-weight:900;border-radius:999px;min-width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;padding:0 5px;flex-shrink:0}
.fm-ch-main{position:relative;flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.fm-ch-header{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid var(--ch-border);min-height:52px}
.fm-ch-header-title{font-weight:900;font-size:14.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-flex;align-items:center;gap:8px}
.fm-ch-header-title i{color:var(--ch-muted);font-size:12px}
.fm-ch-header-topic{color:var(--ch-muted);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:40px}
.fm-ch-header-actions{display:flex;gap:4px;margin-left:auto;flex-shrink:0}
.fm-ch-tabs{display:flex;align-items:center;gap:4px;padding:0 14px;border-bottom:1px solid var(--ch-border);min-height:38px;overflow-x:auto}
.fm-ch-tabs[hidden]{display:none}
.fm-ch-tab{align-self:stretch;padding:0 10px!important;border-bottom:2px solid transparent!important;color:var(--ch-muted)!important;font-size:11.5px!important;font-weight:750!important;white-space:nowrap}
.fm-ch-tab:hover{color:var(--ch-text)!important}.fm-ch-tab.active{border-bottom-color:var(--ch-accent)!important;color:var(--ch-accent)!important}
.fm-ch-quick{padding:4px 10px 8px;display:flex;flex-direction:column;gap:2px}
.fm-ch-resource-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;padding:14px}
.fm-ch-resource{display:flex;align-items:center;gap:10px;border:1px solid var(--ch-border);border-radius:10px;padding:10px;background:#fff;min-width:0}
.fm-ch-resource-icon{width:36px;height:36px;border-radius:8px;background:var(--ch-accent-soft);color:var(--ch-accent);display:grid;place-items:center;flex:0 0 auto}
.fm-ch-resource-copy{min-width:0;flex:1}.fm-ch-resource-copy strong,.fm-ch-resource-copy span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-ch-resource-copy span{font-size:10.5px;color:var(--ch-muted)}
.fm-ch-workflow-list{display:flex;flex-direction:column;gap:10px}
.fm-ch-workflow-list .fm-ch-resource{width:100%;align-items:flex-start;gap:14px;padding:12px 14px;text-align:left}
.fm-ch-workflow-list .fm-ch-resource:hover{border-color:#cfd6e1;background:var(--ch-hover)}
.fm-ch-workflow-list .fm-ch-resource:disabled{cursor:default;opacity:.5}
.fm-ch-workflow-list .fm-ch-resource-icon{margin-top:1px}
.fm-ch-workflow-list .fm-ch-resource-copy{text-align:left}
.fm-ch-workflow-list .fm-ch-resource-copy strong{margin-bottom:3px;font-size:13px;font-weight:750;line-height:1.3}
.fm-ch-workflow-list .fm-ch-resource-copy span{font-size:11.5px;line-height:1.45;white-space:normal}
.fm-ch-formatbar button[data-format-toggle][aria-pressed=true]{color:#d93025!important;background:rgba(217,48,37,.1)!important}
.fm-ch-formatbar{display:flex;align-items:center;gap:2px;padding-bottom:5px;border-bottom:1px solid #f0f2f5;margin-bottom:5px}.fm-ch-formatbar button{width:26px;height:24px;border-radius:6px;color:var(--ch-muted)}.fm-ch-formatbar button:hover{background:var(--ch-hover);color:var(--ch-accent)}
.fm-ch-huddle{position:relative;min-width:0;min-height:0;overflow:auto;background:#111827;color:#fff;padding:14px;display:flex;flex-direction:column;gap:8px}

.fm-ch-huddle-head,.fm-ch-huddle-actions{display:flex;align-items:center;gap:8px}
.fm-ch-huddle-head{min-height:20px}.fm-ch-huddle-head strong{flex:1}
.fm-ch-huddle-head>span{font-size:11px;color:#d0d5dd;white-space:nowrap}
.fm-ch-huddle-head button{width:28px;height:28px;border-radius:8px;color:#d0d5dd;display:grid;place-items:center;flex:0 0 auto}.fm-ch-huddle-head button:hover{background:#344054;color:#fff}
.fm-ch-huddle-recording{display:inline-flex;align-items:center;gap:5px;color:#fda29b!important;font-weight:750}.fm-ch-huddle-recording i{font-size:7px;color:#f04438;animation:fm-ch-rec-pulse 1.4s ease-in-out infinite}
@keyframes fm-ch-rec-pulse{50%{opacity:.35}}
.fm-ch-huddle-actions{margin-top:10px;justify-content:center}.fm-ch-huddle-actions button{width:36px;height:36px;border-radius:999px;background:#344054;color:#fff;display:grid;place-items:center}.fm-ch-huddle-actions button:hover{background:#475467}.fm-ch-huddle-actions button.danger{background:#d92d20}.fm-ch-huddle-actions button:disabled{opacity:.55;cursor:default}
.fm-ch-huddle video{display:block;width:100%;max-height:220px;object-fit:contain;border-radius:9px;background:#000;margin-top:9px}


.fm-ch-huddle-remotes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.fm-ch-huddle-remotes:empty{display:none}.fm-ch-huddle-remotes video{height:118px;object-fit:cover}
.fm-ch-huddle-roster{display:flex;flex-direction:column;gap:5px;margin-top:9px;padding:8px;border-radius:9px;background:#1d2939}
.fm-ch-huddle-person{display:flex;align-items:center;gap:8px;min-width:0;font-size:11px;color:#eaecf0}
.fm-ch-huddle-person .fm-ch-avatar{width:25px;height:25px;font-size:9px}
.fm-ch-huddle-person-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:700}
.fm-ch-huddle-person-media{display:flex;gap:7px;color:#98a2b3;font-size:10px}.fm-ch-huddle-person-media .on{color:#75e0a7}.fm-ch-huddle-person-media .off{color:#fda29b}
.fm-ch-huddle-status{display:flex;align-items:center;gap:7px;margin-top:8px;font-size:10px;color:#98a2b3}.fm-ch-huddle-status i{font-size:7px;color:#12b76a}


.fm-ch-huddle [hidden]{display:none!important}

.fm-ch-call-stage{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;flex:1;min-height:160px;overflow:auto}
.fm-ch-call-tile{position:relative;background:linear-gradient(145deg,#293347,#182233);border:1px solid #344054;border-radius:12px;min-height:180px;overflow:hidden;display:grid;place-items:center}
.fm-ch-call-tile.screen{grid-column:1/-1;min-height:240px}
.fm-ch-call-tile video{margin:0;width:100%;height:100%;max-height:none;object-fit:cover;border-radius:0}
.fm-ch-call-tile.screen video{object-fit:contain}
.fm-ch-call-identity{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:30px 15px}
.fm-ch-call-identity .fm-ch-avatar{width:64px;height:64px;font-size:24px;border-radius:18px}
.fm-ch-call-identity small{color:#98a2b3}
.fm-ch-call-name{position:absolute;bottom:9px;left:9px;max-width:calc(100% - 18px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#101828cc;border-radius:5px;padding:4px 7px;font-size:11px}

.fm-ch-huddle-actions{flex-wrap:wrap;flex-shrink:0}
.fm-ch-call-reaction{position:absolute;left:var(--reaction-x);bottom:78px;display:flex;flex-direction:column;align-items:center;pointer-events:none;background:none;z-index:5;opacity:0;animation:fm-ch-call-reaction 3.3s ease-out forwards}.fm-ch-call-reaction span{font-size:var(--reaction-size);line-height:1.2}.fm-ch-call-reaction small{background:#8ab4f8;color:#17243b;border-radius:10px;padding:1px 5px;font-size:10px;max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@keyframes fm-ch-call-reaction{0%{opacity:0;transform:translate(0,15px) scale(.6)}12%,70%{opacity:1}100%{opacity:0;transform:translate(var(--reaction-drift),-230px) scale(1.05)}}
@media(prefers-reduced-motion:reduce){.fm-ch-call-reaction{animation:none;opacity:1}}
.fm-ch-mic-test{padding:14px;background:#f8fafc;border:1px solid #e4e7ec;border-radius:10px;margin:12px 0}.fm-ch-mic-test meter{display:block;width:100%;height:24px;margin-top:8px;accent-color:#12b76a}.fm-ch-mic-test small{display:block;color:#667085;margin-top:6px}
.fm-ch-link-form{display:grid;gap:14px}.fm-ch-link-form label{display:grid;gap:6px;margin:0;font-size:12px;font-weight:650}.fm-ch-link-form input{width:100%;padding:10px 12px;border:1px solid #d0d5dd;border-radius:8px;font:inherit}.fm-ch-link-error{color:#b42318;margin:0;font-size:12px}
.fm-ch-call-settings-tabs{display:flex;gap:4px;border-bottom:1px solid #e4e7ec;margin-bottom:16px}.fm-ch-call-settings-tabs button{padding:10px 8px;color:#667085}.fm-ch-call-settings-tabs button[aria-selected=true]{color:var(--ch-accent);border-bottom:2px solid currentColor;font-weight:700}
.fm-ch-call-settings-panel>label{display:block;margin-top:12px}.fm-ch-call-settings-panel>.fm-ch-btn{margin:6px 6px 0 0}.fm-ch-call-settings-panel p{line-height:1.5;color:#667085}
.fm-ch-huddle-actions button{width:52px;height:50px;border-radius:12px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;font-size:15px}.fm-ch-huddle-actions button small{font-size:10px;font-weight:500}
.fm-ch-huddle-actions button[aria-pressed=false]{background:#293347;color:#d0d5dd}.fm-ch-huddle-actions button[aria-pressed=true]{background:#475467;color:#fff}
.fm-ch-huddle-roster>button{padding:8px;background:#d92d20;border-radius:6px;margin-top:8px}
.fm-ch-shortcut{font-size:9px;color:#98a2b3;margin-left:auto}
.fm-ch-icon-btn{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;color:var(--ch-muted);font-size:12.5px}
.fm-ch-icon-btn:hover{background:var(--ch-hover);color:var(--ch-accent)}
.fm-ch-icon-btn.on{background:var(--ch-accent-soft);color:var(--ch-accent)}
.fm-ch-body{flex:1;display:flex;min-height:0}
.fm-ch-list-wrap{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.fm-ch-list{flex:1;overflow-y:auto;padding:10px 0 4px}
.fm-ch-day{display:flex;align-items:center;gap:12px;margin:22px 16px 12px;color:var(--ch-text);font-size:12px;font-weight:600}
.fm-ch-day-label{border:1px solid var(--ch-border);border-radius:999px;padding:5px 14px;background:var(--ch-surface,#fff)}
.fm-ch-day::before,.fm-ch-day::after{content:'';flex:1;height:1px;background:var(--ch-border)}
.fm-ch-new-divider{display:flex;align-items:center;gap:8px;margin:8px 16px;color:var(--ch-danger);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
.fm-ch-new-divider::after{content:'';flex:1;height:1px;background:var(--ch-danger)}
.fm-ch-msg{position:relative;display:flex;gap:10px;padding:3px 16px}
.fm-ch-msg:hover{background:var(--ch-hover)}
.fm-ch-msg.fm-ch-msg-pinned{background:#fffbef;box-shadow:inset 3px 0 #e9bb59;padding-top:10px;padding-bottom:10px;margin-block:4px}
.fm-ch-msg.fm-ch-msg-pinned:hover{background:#fff6dd}
.fm-ch-msg-pinned>.fm-ch-msg-gutter{padding-top:23px}
.fm-ch-pin-label{display:flex;align-items:center;gap:7px;color:#896016;font-size:11px;font-weight:600;line-height:17px;margin-bottom:6px}
.fm-ch-pin-label i{font-size:10px;transform:rotate(-25deg)}
.fm-ch-pins-list{display:grid;gap:12px;padding:16px}.fm-ch-pins-list .fm-ch-msg{border:1px solid #eddfbf;border-radius:12px;margin:0;min-width:0}
.fm-ch-result.fm-ch-pinned-result{background:#fffbef;border-color:#eddfbf;box-shadow:inset 3px 0 #e9bb59}.fm-ch-result.fm-ch-pinned-result:hover{background:#fff6dd}
.fm-ch-pins-empty{max-width:440px;margin:48px auto;padding:32px 24px;text-align:center;color:var(--ch-muted);line-height:1.6}
.fm-ch-pins-empty-icon{display:grid;place-items:center;width:52px;height:52px;margin:0 auto 18px;border-radius:16px;background:#fff5d9;color:#896016;font-size:20px}
.fm-ch-pins-empty h3{margin:0 0 8px;font-size:16px;color:var(--ch-text);font-weight:650}.fm-ch-pins-empty p{margin:0;font-size:13px}
.fm-ch-scheduled-message{margin:12px 16px;padding:12px 14px;border:1px dashed #98a2b3;border-radius:10px;background:#f8fafc}.fm-ch-scheduled-label{font-size:12px;font-weight:650;color:#475467;display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}.fm-ch-scheduled-label span{margin-left:auto;font-size:11px;font-weight:400}.fm-ch-scheduled-message>.fm-ch-btn{margin-top:10px}
.fm-ch-msg.highlight{background:#fef4e6;animation:fm-ch-flash 2.4s ease forwards}
@keyframes fm-ch-flash{0%,60%{background:#fef4e6}100%{background:transparent}}
.fm-ch-msg-gutter{width:36px;flex-shrink:0;display:flex;justify-content:center;align-items:flex-start}
.fm-ch-msg-time-hover{visibility:hidden;color:var(--ch-muted);font-size:11px;align-self:center}
.fm-ch-msg:hover .fm-ch-msg-time-hover{visibility:visible}
.fm-ch-avatar{width:34px;height:34px;border-radius:8px;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:700;flex-shrink:0}
.fm-ch-avatar--agent{background:var(--primary-readable,var(--primary,#d93025));-webkit-mask:url('/images/logo_square.png') center / 82% no-repeat;mask:url('/images/logo_square.png') center / 82% no-repeat;border-radius:0}
.fm-ch-avatar img{width:100%;height:100%;object-fit:cover}
.fm-ch-avatar--sm{width:22px;height:22px;font-size:10px;border-radius:6px}
.fm-ch-msg-content{flex:1;min-width:0}
.fm-ch-msg-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.fm-ch-msg-author.fm-ch-summary-trigger{font-weight:850}
.fm-ch-msg-time{color:var(--ch-muted);font-size:11px}
.fm-ch-msg-edited{color:var(--ch-muted);font-size:11px;cursor:pointer;text-decoration:none}
.fm-ch-msg-edited:hover{text-decoration:underline}
.fm-ch-msg-body{word-wrap:break-word;overflow-wrap:break-word;white-space:normal}
.fm-ch-msg.fm-ch-system-line{display:block;padding:8px 16px 8px 62px;color:var(--ch-muted);font-size:12px;line-height:1.5;background:transparent;overflow-wrap:anywhere}.fm-ch-system-line:hover{background:transparent}
.fm-ch-msg-body a{color:var(--ch-accent)}
.fm-ch-translate{width:22px;height:20px;margin-left:-2px;border-radius:6px!important;display:inline-flex;align-items:center;justify-content:center;color:var(--ch-muted)!important;font-size:10px!important;align-self:center}
.fm-ch-translate:hover,.fm-ch-translate.on{background:var(--ch-accent-soft)!important;color:var(--ch-accent)!important}
.fm-ch-translate.loading i{animation:fm-ch-spin .75s linear infinite}
@keyframes fm-ch-spin{to{transform:rotate(360deg)}}
.fm-ch-translation-note{display:inline-flex;align-items:center;gap:5px;margin-top:2px;color:var(--ch-muted);font-size:9.5px;font-weight:700}
.fm-ch-translation-note i{font-size:9px}
.fm-ch-mention{background:rgba(217,48,37,.08);color:#d93025;border-radius:4px;padding:0 3px;font-weight:600}.fm-ch-mention[data-fm-summary-type]{cursor:pointer}.fm-ch-mention:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
.fm-ch-formatbar button[data-mention-button]{color:#d93025}
.fm-ch-msg-deleted{color:var(--ch-muted);font-style:italic;display:flex;align-items:center;gap:8px}
.fm-ch-restore-link{color:var(--ch-muted);font-size:12px;font-style:normal;text-decoration:underline;opacity:.7}
.fm-ch-restore-link:hover{color:var(--ch-accent);opacity:1}
.fm-ch-tags{display:inline-flex;gap:4px;margin-left:2px}
.fm-ch-tag{display:inline-flex;align-items:center;gap:4px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;padding:1px 7px;font-size:9px;font-weight:800;letter-spacing:.03em;text-transform:uppercase}
.fm-ch-audience-note{color:var(--ch-muted);font-size:10px;border:1px solid var(--ch-border);padding:0 6px;border-radius:999px}
.fm-ch-presence-avatar{position:relative;display:inline-flex;flex:none}.fm-ch-presence-dot{display:inline-block;width:8px;height:8px;margin-left:6px;border-radius:50%;vertical-align:middle}.fm-ch-presence-dot.corner{position:absolute;right:-2px;bottom:-1px;width:10px;height:10px;border:2px solid var(--ch-bg,#fff);margin:0}.fm-ch-icon-btn.voice-active{background:var(--ch-accent-soft,#fee4e2);color:var(--ch-accent,#b42318);box-shadow:inset 0 0 0 1px currentColor}
.fm-ch-reactions{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.fm-ch-quick-like{opacity:0;color:var(--ch-muted);transition:opacity .15s;background:transparent}
.fm-ch-msg:hover .fm-ch-quick-like,.fm-ch-msg:focus-within .fm-ch-quick-like{opacity:.65}
.fm-ch-quick-like:hover,.fm-ch-quick-like:focus-visible{opacity:1!important}
.fm-ch-msg-body>.fm-ch-msg-edited{margin-left:6px}

.fm-ch-member-row[hidden]{display:none}
@media(hover:none){.fm-ch-quick-like{opacity:.65}}
.fm-ch-reaction{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--ch-border);background:#fff;border-radius:999px;padding:1px 8px;font-size:12px}
.fm-ch-reaction:hover{border-color:var(--ch-accent)}
.fm-ch-reaction.mine{background:var(--ch-accent-soft);border-color:var(--ch-accent);color:var(--ch-accent)}
.fm-ch-thread-link{display:inline-flex;align-items:center;gap:6px;margin-top:4px;color:var(--ch-accent);font-size:12px;font-weight:600;border-radius:6px;padding:2px 6px}
.fm-ch-thread-link:hover{background:var(--ch-accent-soft)}
.fm-ch-thread-link .fm-ch-reply-people{display:inline-flex;gap:3px;flex:none}
.fm-ch-thread-link .fm-ch-reply-people .fm-ch-avatar{width:24px;height:24px;min-width:24px;font-size:10px;border-radius:6px}
.fm-ch-thread-link .fm-ch-last-reply{color:var(--ch-muted);font-weight:400}
.fm-ch-thread-link{flex-wrap:wrap;text-align:left}
.fm-ch-attachments{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}
.fm-ch-attachment{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ch-border);border-radius:8px;padding:6px 10px;font-size:12px;color:#344054;text-decoration:none;max-width:260px}
.fm-ch-attachment:hover{background:var(--ch-hover)}
.fm-ch-attachment-img{max-width:260px;max-height:180px;border-radius:8px;border:1px solid var(--ch-border);display:block}
.fm-ch-toolbar{position:absolute;top:-14px;right:14px;display:none;background:#fff;border:1px solid var(--ch-border);border-radius:8px;box-shadow:0 2px 8px rgba(15,23,42,.1);z-index:6}
.fm-ch-msg:hover .fm-ch-toolbar,.fm-ch-msg:focus-within .fm-ch-toolbar{display:inline-flex}
.fm-ch-toolbar button{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;font-size:11.5px;color:var(--ch-muted)}
.fm-ch-toolbar button:hover{background:var(--ch-hover);color:var(--ch-accent)}
.fm-ch-toolbar button.danger:hover{color:var(--ch-danger)}
.fm-ch-toolbar button.on{color:var(--ch-accent)}
.fm-ch-side-typing{display:none;width:24px;flex:none;align-items:center;justify-content:center;gap:3px}.fm-ch-side-typing>span{width:4px;height:4px;border-radius:50%;background:currentColor;animation:fm-ch-typing-pulse 1s infinite}.fm-ch-side-typing>span:nth-child(2){animation-delay:.15s}.fm-ch-side-typing>span:nth-child(3){animation-delay:.3s}.fm-ch-side-row.is-typing .fm-ch-side-typing{display:inline-flex}.fm-ch-side-row.is-typing .fm-ch-side-item>.fm-ch-avatar,.fm-ch-side-row.is-typing .fm-ch-side-item>.fm-ch-hash{display:none}
@keyframes fm-ch-typing-pulse{0%,60%,100%{opacity:.4;transform:translateY(0)}30%{opacity:1;transform:translateY(-2px)}}
@media(prefers-reduced-motion:reduce){.fm-ch-side-typing>span{animation:none}}
.fm-ch-typing{min-height:20px;color:var(--ch-muted);font-size:11px;padding:0 16px 4px;font-style:italic}
.fm-ch-composer{border-top:1px solid var(--ch-border);padding:10px 16px 12px}
.fm-ch-composer-box{border:1px solid var(--ch-border);border-radius:10px;padding:8px 10px 9px;background:#fff}
.fm-ch-composer-box:focus-within{border-color:var(--ch-accent)}
.fm-ch-composer-hint{font-size:11px;color:var(--ch-muted);text-align:right;margin-top:4px}
.fm-ch-composer textarea{width:100%;border:none;outline:none;resize:none;font:inherit;background:transparent;max-height:180px;min-height:22px;color:var(--ch-text)}
.fm-ch-composer-box .fm-ch-composer-row{display:flex;align-items:center;gap:6px;margin-top:8px;min-height:32px;flex-wrap:wrap}
.fm-ch-reply-broadcast{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--ch-muted);margin-right:auto;cursor:pointer}.fm-ch-reply-broadcast[hidden]{display:none}.fm-ch-reply-broadcast input{width:15px;height:15px;margin:0;accent-color:var(--ch-accent)}.fm-ch-thread-broadcast{display:block;margin:0 0 6px;color:var(--ch-muted);font-size:11px;text-align:left}.fm-ch-thread-broadcast:hover{color:var(--ch-accent);text-decoration:underline}
.fm-ch-audio-mount:not(:empty){width:100%;animation:fm-ch-audio-in .18s ease-out}.fm-ch-audio-mount .fm-an-inline{margin-top:7px}
@keyframes fm-ch-audio-in{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:none}}
.fm-ch-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--ch-border);border-radius:999px;padding:2px 10px;font-size:11px;font-weight:600;color:var(--ch-muted);background:#fff}
.fm-ch-chip.on{border-color:var(--ch-accent);color:var(--ch-accent);background:var(--ch-accent-soft)}
.fm-ch-send{margin-left:auto;background:var(--ch-accent);color:#fff;border-radius:9px;padding:6px 15px;font-weight:850;font-size:12.5px}
.fm-ch-send:hover{filter:brightness(1.06)}
.fm-ch-send:disabled{opacity:.45;cursor:default}
.fm-ch-rich-editor{min-height:64px;max-height:220px;overflow:auto;outline:none;white-space:pre-wrap;overflow-wrap:anywhere;padding:8px 2px;font-size:14px;line-height:1.5}
.fm-ch-composer-box .fm-ch-rich-editor{min-height:72px}
.fm-ch-rich-editor:empty:before{content:attr(data-placeholder);color:var(--ch-muted);pointer-events:none}
.fm-ch-rich-editor table,.fm-ch-msg-body table{border-collapse:collapse;margin:8px 0;width:100%;table-layout:fixed}
.fm-ch-table-card{border:1px solid var(--ch-border);border-radius:8px;margin:8px 0;overflow:auto;cursor:pointer;background:var(--ch-bg)}
.fm-ch-table-card tr[data-preview-hidden]{display:none}
.fm-ch-table-open{display:block!important;width:100%;padding:9px!important;text-align:left;color:var(--ch-accent)!important;background:var(--ch-hover)!important;border-top:1px solid var(--ch-border)!important}
.fm-ch-table-card table{margin:0!important;min-width:100%}
.fm-ch-table-picker{display:grid;gap:8px;padding:7px;max-width:calc(100vw - 40px);overflow:auto}
.fm-ch-table-picker-grid{display:grid;gap:3px}.fm-ch-table-picker-cell{width:19px;height:19px;border:1px solid #cfd5dd!important;border-radius:2px;background:#fff!important}
.fm-ch-table-picker-cell.active{border-color:var(--ch-accent)!important;background:var(--ch-accent-soft)!important}
.fm-ch-table-picker-label{text-align:center;font-size:12px;font-weight:700}
.fm-ch-formatbar{flex-wrap:wrap}.fm-ch-table-controls{display:flex;gap:4px;flex-wrap:wrap;width:100%}.fm-ch-table-controls[hidden]{display:none}.fm-ch-table-controls button{width:auto;padding:3px 6px;font-size:11px}
.fm-ch-modal.fm-ch-table-modal{width:min(1720px,96vw);max-width:calc(100vw - 24px);height:min(1180px,92dvh);max-height:calc(100dvh - 24px);display:flex;flex-direction:column}
.fm-ch-table-modal .fm-ch-modal-body{flex:1;min-height:0;overflow:auto}.fm-ch-table-modal .fm-ch-rich-editor{max-height:none;min-height:100%;overflow:visible}
.fm-ch-table-view table{border-collapse:collapse;min-width:100%;table-layout:fixed}.fm-ch-table-view td,.fm-ch-table-view th{border:1px solid var(--ch-border);padding:8px;min-width:80px;overflow-wrap:anywhere;vertical-align:top}
.fm-ch-rich-editor td,.fm-ch-rich-editor th,.fm-ch-msg-body td,.fm-ch-msg-body th{border:1px solid var(--ch-border,#e4e7ec);padding:7px;min-width:60px;text-align:left;white-space:pre-wrap}
.fm-ch-rich-editor th,.fm-ch-msg-body th{background:var(--ch-hover);font-weight:700}
.fm-ch-rich-editor blockquote,.fm-ch-msg-body blockquote{border-left:3px solid #98a2b3;margin:6px 0;padding:4px 12px;color:var(--ch-muted)}
.fm-ch-rich-editor pre,.fm-ch-msg-body pre{padding:10px;background:#f2f4f7;border-radius:6px;white-space:pre-wrap}
.fm-ch-formatbar{flex-wrap:wrap}.fm-ch-formatbar button{width:auto;min-width:28px;white-space:nowrap;padding:4px 7px!important}
.fm-ch-send-pair{margin-left:auto;display:flex;align-items:center;gap:4px;border-left:1px solid var(--ch-border);padding-left:8px}
.fm-ch-send-pair .fm-ch-send{margin-left:0}
.fm-ch-message-menu{min-width:210px;padding:5px;display:flex;flex-direction:column}
.fm-ch-message-menu button{text-align:left;padding:8px 10px;border-radius:6px;display:flex;gap:10px;align-items:center}
.fm-ch-message-menu button:hover,.fm-ch-message-menu button:focus{background:var(--ch-hover)}
.fm-ch-toolbar:focus-within{opacity:1;pointer-events:auto}
.fm-ch-msg:focus-within .fm-ch-toolbar{display:inline-flex}
.fm-ch-edit-note{color:var(--ch-muted);font-size:11px;display:flex;gap:8px;align-items:center;margin-bottom:4px}
.fm-ch-edit-note button{color:var(--ch-accent);text-decoration:underline;font-size:11px}
.fm-ch-pending-files{display:flex;gap:6px;flex-wrap:wrap}
.fm-ch-panel{width:340px;min-width:280px;border-left:1px solid var(--ch-border);display:flex;flex-direction:column;min-height:0;background:#fff;flex-shrink:0}
.fm-ch-panel-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--ch-border);font-weight:900;font-size:13px}
.fm-ch-panel-head i{color:var(--ch-muted);font-size:11px;margin-right:5px}
.fm-ch-panel-body{flex:1;overflow-y:auto;padding:8px 0}
.fm-ch-panel .fm-ch-composer{padding:8px 12px 10px}
.fm-ch-empty{color:var(--ch-muted);text-align:center;padding:32px 20px;font-size:13px}
.fm-ch-popover{position:fixed;z-index:1601;background:#fff;border:1px solid var(--ch-border);border-radius:10px;box-shadow:0 8px 28px rgba(15,23,42,.16);max-width:360px;min-width:240px;max-height:340px;overflow-y:auto}
.fm-ch-popover.fm-ch-emoji-popover{z-index:2147483400}
.fm-ch-popover-head{padding:8px 12px;border-bottom:1px solid var(--ch-border);font-weight:700;font-size:12px;color:var(--ch-muted)}
.fm-ch-revision{padding:8px 12px;border-bottom:1px solid var(--ch-border)}
.fm-ch-revision:last-child{border-bottom:none}
.fm-ch-revision-meta{color:var(--ch-muted);font-size:11px;margin-bottom:2px}
.fm-ch-revision.current .fm-ch-revision-meta{color:var(--ch-accent);font-weight:700}
.fm-ch-emoji-search{width:calc(100% - 16px);margin:8px;padding:5px 8px;border:1px solid var(--ch-border);border-radius:8px;font:inherit;font-size:12px;outline:none}
.fm-ch-modal-backdrop{position:fixed;inset:0;background:rgba(16,24,40,.4);z-index:1600;display:flex;align-items:center;justify-content:center}
.fm-ch-modal,.fm-ch-popover{color:var(--ch-text);font-family:inherit;font-size:13.5px;line-height:1.45;box-sizing:border-box}.fm-ch-summary-trigger{border:0;background:none;padding:0;cursor:pointer;color:inherit;font:inherit;text-align:left}.fm-ch-summary-trigger:focus-visible{outline:2px solid #2563eb;outline-offset:3px}.fm-ch-modal{background:#fff;border-radius:12px;box-shadow:0 12px 40px rgba(15,23,42,.24);width:420px;max-width:calc(100vw - 32px);max-height:80vh;display:flex;flex-direction:column}
.fm-ch-modal-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--ch-border);font-weight:900;font-size:14.5px}
.fm-ch-modal-body{padding:20px 24px;overflow-y:auto;min-height:0;overscroll-behavior:contain}
.fm-ch-modal-body label{display:block;font-size:12px;font-weight:600;color:#344054;margin:18px 0 7px}
.fm-ch-modal-body>label:first-child{margin-top:0}
.fm-ch-modal-body :is(input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]),select,textarea){width:100%;min-height:40px;padding:10px 12px;border:1px solid var(--ch-border);border-radius:10px;background:#fff;color:var(--ch-text);font:inherit;outline:none;transition:border-color .16s ease,box-shadow .16s ease}
.fm-ch-modal-body textarea{resize:vertical;line-height:1.5;min-height:96px}
.fm-ch-modal-body :is(input,select,textarea):focus-visible{border-color:var(--ch-accent);box-shadow:0 0 0 3px var(--ch-accent-soft)}
.fm-ch-modal-body p{line-height:1.55;margin:0 0 16px;color:var(--ch-muted)}
.fm-ch-modal-body p:last-child{margin-bottom:0}
.fm-ch-modal{width:480px;border-radius:16px;overflow:hidden;max-height:calc(100dvh - 40px);animation:fm-ch-dialog-in .2s cubic-bezier(.2,.8,.2,1) both}
.fm-ch-modal-head{padding:18px 24px;font-size:16px;font-weight:700;gap:16px;flex-shrink:0}
.fm-ch-modal-head .fm-ch-icon-btn{width:32px;height:32px;border-radius:8px;flex-shrink:0}
.fm-ch-modal-backdrop{padding:20px;animation:fm-ch-fade-in .16s ease both}
.fm-ch-modal-backdrop.closing{animation:fm-ch-fade-out .14s ease both;pointer-events:none}
.fm-ch-modal-backdrop.closing .fm-ch-modal{animation:fm-ch-dialog-out .14s ease both}
@keyframes fm-ch-fade-in{from{opacity:0}to{opacity:1}}
@keyframes fm-ch-fade-out{to{opacity:0}}
@keyframes fm-ch-dialog-in{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
@keyframes fm-ch-dialog-out{to{opacity:0;transform:translateY(6px) scale(.99)}}
@media(prefers-reduced-motion:reduce){.fm-ch-modal-backdrop,.fm-ch-modal-backdrop .fm-ch-modal{animation:none!important;transition:none!important}}
@media(max-width:520px){.fm-ch-modal-backdrop{padding:12px}.fm-ch-modal{max-width:100%;max-height:calc(100dvh - 24px)}.fm-ch-modal-head,.fm-ch-modal-body{padding:16px}}
.fm-ch-choice-list{display:grid;gap:10px}.fm-ch-choice{display:flex;align-items:center;gap:12px;width:100%;padding:14px;border:1px solid var(--ch-border)!important;border-radius:10px;text-align:left;transition:background .15s,border-color .15s}
.fm-ch-choice strong,.fm-ch-choice small{display:block}.fm-ch-choice small{margin-top:4px;color:var(--ch-muted);font-size:12px;line-height:1.4}.fm-ch-choice>i{width:20px;text-align:center;color:var(--ch-muted)}
.fm-ch-choice[aria-checked=true]{background:var(--ch-accent-soft);border-color:var(--ch-accent)!important}.fm-ch-choice[aria-checked=true]>i{color:var(--ch-accent)}
:is(.fm-ch-modal,.fm-ch,.fm-ch-popover) button:focus-visible{outline:2px solid var(--ch-accent);outline-offset:3px}
.fm-ch-forward-card{border:1px solid var(--ch-border);border-left:3px solid #cbd5e1;border-radius:10px;padding:14px 16px;margin-top:10px;background:#fff;min-width:0;overflow-wrap:anywhere}
.fm-ch-forward-heading{display:flex;align-items:center;gap:9px;margin-bottom:10px}.fm-ch-forward-heading small{display:block;color:var(--ch-muted);font-size:11px;margin-top:2px}.fm-ch-forward-card .fm-ch-msg-body{margin:0}.fm-ch-forward-origin{margin-top:12px!important;color:var(--ch-accent)!important;font-size:12px!important}
.fm-ch-forward-preview{max-height:260px;overflow:auto;margin-top:18px}.fm-ch-forward-destinations{max-height:180px;overflow:auto;margin-top:8px;display:grid;gap:5px}.fm-ch-forward-destinations .fm-ch-member-choice{margin:0}
.fm-ch-forward-hint{font-size:12px;color:var(--ch-muted);margin:10px 0!important}
.fm-ch-setting-group{margin-top:16px;padding:13px;border:1px solid var(--ch-border);border-radius:10px;background:#f9fafb}
.fm-ch-setting-group>strong{display:block;font-size:12.5px;color:var(--ch-text)}
.fm-ch-setting-group>p{margin:4px 0 8px;color:var(--ch-muted);font-size:11px;line-height:1.45}
.fm-ch-modal-body .fm-ch-check-row{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0;padding:9px 0;border-top:1px solid #eaecf0;cursor:pointer}
.fm-ch-check-row>span{min-width:0}.fm-ch-check-row strong,.fm-ch-check-row small{display:block}.fm-ch-check-row strong{font-size:12px;color:#344054}.fm-ch-check-row small{margin-top:2px;color:var(--ch-muted);font-size:10.5px;font-weight:500;line-height:1.35}
.fm-ch-check-row input[type=checkbox]{width:17px;height:17px;flex:0 0 auto;accent-color:var(--ch-accent)}
.fm-ch-check-row:has(>input:disabled){cursor:default;opacity:.55}
.fm-ch-modal-body .fm-ch-visibility-row{justify-content:flex-start;align-items:flex-start;gap:12px}.fm-ch-visibility-row input[type=radio]{width:17px;height:17px;flex:0 0 17px;margin:2px 0 0;accent-color:var(--ch-accent)}
.fm-ch-modal-foot{display:flex;justify-content:flex-end;gap:10px;padding:16px 24px;border-top:1px solid var(--ch-border);flex-shrink:0;background:#fafbfc;flex-wrap:wrap}.fm-ch-modal-foot:empty{display:none}.fm-ch-modal-foot .fm-ch-btn{min-height:38px;font-weight:600}.fm-ch-btn:disabled{opacity:.5;cursor:not-allowed}
.fm-ch-btn{border-radius:9px;padding:8px 15px;font-weight:850;font-size:12.5px;border:1px solid #d8dee8;color:#344054;background:#fff}
.fm-ch-btn:hover{background:var(--ch-hover)}
.fm-ch-btn.primary{background:var(--ch-accent);border-color:var(--ch-accent);color:#fff}
.fm-ch-btn.primary:hover{filter:brightness(1.06)}
.fm-ch-formatbar .fm-ch-list-format{display:inline-flex;align-items:center;justify-content:center;width:30px;height:28px;padding:4px!important}.fm-ch-formatbar .fm-ch-list-format[aria-pressed=true]{background:var(--ch-accent-soft);color:var(--ch-accent)}
.fm-ch-member-row{display:flex;align-items:center;gap:8px;padding:6px 4px;border-radius:8px}
.fm-ch-member-row:hover{background:var(--ch-hover)}
.fm-ch-member-row .name{flex:1}
.fm-ch-directory-row{align-items:flex-start;padding:8px 4px}.fm-ch-directory-row .name{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-width:0;line-height:1.35}.fm-ch-directory-row .name strong{font-weight:700;overflow-wrap:anywhere}.fm-ch-directory-row .name small{font-size:12px;color:var(--ch-muted);overflow-wrap:anywhere}.fm-ch-directory-row .name small:empty{display:none}.fm-ch-directory-row .fm-ch-btn{flex:0 0 auto}
.fm-ch-modal-body .fm-ch-section-conversation{display:flex;align-items:center;gap:10px;margin:0;padding:10px 8px;border-radius:8px;cursor:pointer}.fm-ch-section-conversation:hover{background:var(--ch-hover)}.fm-ch-section-conversation input[type=checkbox]{width:17px;height:17px;flex:0 0 17px;margin:0;accent-color:var(--ch-accent)}.fm-ch-section-conversation .name{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.4;overflow-wrap:anywhere}
.fm-ch-member-choice{width:100%;min-height:46px;padding:7px 9px;border:1px solid transparent;text-align:left;transition:background .14s ease,border-color .14s ease,color .14s ease}
.fm-ch-member-choice+.fm-ch-member-choice{margin-top:5px}
.fm-ch-member-choice:hover{border-color:var(--ch-border)}
.fm-ch-member-choice.selected{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:var(--ch-accent-soft);color:var(--ch-accent)}
.fm-ch-member-choice .name{color:#344054;font-weight:800}
.fm-ch-member-choice .fm-ch-member-check{width:22px;height:22px;border:1px solid #cbd3dd;border-radius:7px;background:#fff;color:#fff;display:grid;place-items:center;flex:0 0 auto;font-size:10px;transition:.14s ease}
.fm-ch-member-choice .fm-ch-member-check i{opacity:0;transform:scale(.7);transition:.14s ease}
.fm-ch-member-choice.selected .fm-ch-member-check{border-color:var(--ch-accent);background:var(--ch-accent)}
.fm-ch-member-choice.selected .fm-ch-member-check i{opacity:1;transform:scale(1)}
.fm-ch-people-picker{display:grid;gap:8px}.fm-ch-people-summary{font-size:12px;color:var(--ch-muted);padding:4px 0}.fm-ch-people-results{max-height:250px;overflow:auto;overscroll-behavior:contain}.fm-ch-current-members{max-height:140px;overflow:auto;overscroll-behavior:contain}.fm-ch-people-choice.fm-ch-member-choice{box-sizing:border-box;min-height:40px;padding:3px 7px;margin:0;border-radius:7px;gap:8px}.fm-ch-people-choice .name{min-width:0;line-height:16px}.fm-ch-people-choice .name strong,.fm-ch-people-choice .name small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-ch-people-choice .name strong{font-size:12px;font-weight:600}.fm-ch-people-choice .name small{font-size:11px;font-weight:400;color:var(--ch-muted)}.fm-ch-people-choice .fm-ch-member-check{width:18px;height:18px;border-radius:5px;font-size:11px}.fm-ch-people-selected{display:flex;flex-wrap:wrap;gap:5px;max-height:80px;overflow:auto}.fm-ch-people-selected[hidden]{display:none}.fm-ch-people-selected button{background:var(--ch-accent-soft);color:var(--ch-accent);padding:4px 7px;border-radius:6px;font-size:11px;max-width:100%;overflow-wrap:anywhere}.fm-ch-people-empty{padding:18px 8px;text-align:center;color:var(--ch-muted)}
.fm-ch-dm-help{margin:0 0 9px;color:var(--ch-muted);font-size:11.5px;line-height:1.45}
.fm-ch-result{padding:16px 18px;margin:10px 16px;border:1px solid var(--ch-border);border-radius:12px;background:#fff;cursor:pointer;line-height:1.55;overflow-wrap:anywhere;transition:background .15s,border-color .15s}
.fm-ch-result:hover{background:var(--ch-hover)}
.fm-ch-result-meta{color:var(--ch-muted);font-size:12px;margin-bottom:8px}.fm-ch-later-heading{margin:20px 18px 6px;font-size:13px;font-weight:700}.fm-ch-result-actions{display:flex;gap:8px;margin-top:12px}.fm-ch-resource-grid{gap:14px;padding:18px}.fm-ch-resource{padding:14px;border-radius:12px}.fm-ch-empty{padding:48px 24px;line-height:1.6}
.fm-ch-view-toolbar{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:6px;padding:9px 14px;background:rgba(255,255,255,.96);border-bottom:1px solid var(--ch-border);backdrop-filter:blur(8px);flex-wrap:wrap}
.fm-ch-filter{padding:5px 9px!important;border:1px solid var(--ch-border)!important;border-radius:999px!important;color:var(--ch-muted)!important;font-size:11px!important;font-weight:700!important}.fm-ch-filter:hover{background:var(--ch-hover)!important}.fm-ch-filter.on{border-color:var(--ch-accent)!important;background:var(--ch-accent-soft)!important;color:var(--ch-accent)!important}
.fm-ch-view-summary{margin-left:auto;color:var(--ch-muted);font-size:10.5px}
.fm-ch-attention-row{display:grid;grid-template-columns:32px minmax(0,1fr) 54px;gap:12px;align-items:center;padding:11px 14px;border-bottom:1px solid var(--ch-border);cursor:pointer}.fm-ch-attention-row:hover{background:var(--ch-hover)}.fm-ch-attention-row.unread{background:#fffaf5}.fm-ch-attention-row.unread:hover{background:#fef6ed}
.fm-ch-attention-icon{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;background:var(--ch-accent-soft);color:var(--ch-accent)}
.fm-ch-attention-main{display:block;min-width:0}.fm-ch-attention-heading{display:flex;align-items:baseline;gap:10px;min-width:0;flex-wrap:wrap}.fm-ch-attention-title{font-size:12px;font-weight:750;color:var(--ch-text);line-height:1.35}.fm-ch-attention-heading .fm-ch-result-meta{margin:0;white-space:nowrap;line-height:1.35}.fm-ch-attention-copy{display:block;margin-top:4px;font-size:12px;line-height:1.45;color:#344054;overflow:hidden;text-overflow:ellipsis}
.fm-ch-attention-actions{display:flex;align-items:center;justify-content:flex-end;gap:7px;align-self:center;min-height:30px}.fm-ch-attention-actions .fm-ch-icon-btn{width:28px;height:28px;border:1px solid #b8c7d9;background:#e2ebf5;color:#244f78;border-radius:8px}.fm-ch-attention-actions .fm-ch-icon-btn:hover{border-color:#91a9c2;background:#cfdeed;color:#153a5b}.fm-ch-attention-dot{width:8px;height:8px;flex:0 0 auto;border-radius:50%;background:#3478a9;box-shadow:0 0 0 2px #fff;transform:translateY(1px)}
.fm-ch-unread-group{border-bottom:1px solid var(--ch-border)}.fm-ch-unread-head{display:flex;align-items:center;gap:8px;padding:10px 14px;background:#f9fafb;position:sticky;top:47px;z-index:2}.fm-ch-unread-head strong{flex:1;font-size:12px}.fm-ch-unread-count{font-size:10px;color:var(--ch-muted)}
.fm-ch-thread-card{margin:10px 14px;border:1px solid var(--ch-border);border-radius:11px;overflow:hidden;background:#fff;cursor:pointer}.fm-ch-thread-card:hover{border-color:#cfd6e1;box-shadow:0 3px 10px rgba(16,24,40,.05)}.fm-ch-thread-card.unread{border-left:3px solid var(--ch-accent)}.fm-ch-thread-card-head{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#f9fafb;border-bottom:1px solid var(--ch-border);font-size:10.5px;color:var(--ch-muted)}.fm-ch-thread-card-head strong{color:var(--ch-text);font-size:11.5px}.fm-ch-thread-card-body{padding:6px 0}.fm-ch-thread-latest{padding:8px 12px;border-top:1px solid #f0f2f5;color:#344054;font-size:12px}
.fm-ch--compact .fm-ch-msg{padding:2px 12px}
.fm-ch--compact .fm-ch-list{padding:6px 0 2px}
.fm-ch--compact .fm-ch-composer{padding:8px 12px 10px}
.fm-ch--compact .fm-ch-header{min-height:42px;padding:6px 12px}
.fm-ch-mobile-back{display:none;align-items:center;justify-content:center;width:34px;height:34px;flex:none;border-radius:9px;color:var(--ch-muted);font-size:15px}
.fm-ch-mobile-back:hover{background:#eef1f5;color:var(--ch-accent)}
.fm-ch-header-actions--menu-wrap{position:relative;margin-left:auto}
.fm-ch-header-menu{position:absolute;top:40px;right:0;z-index:40;display:none;flex-direction:column;min-width:224px;background:var(--ch-bg);border:1px solid var(--ch-border);border-radius:12px;box-shadow:0 16px 40px rgba(15,23,42,.16);padding:6px}
.fm-ch-header-menu.open{display:flex}
.fm-ch-header-menu-item{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:9px;font-size:13px;font-weight:650;text-align:left;color:var(--ch-text)}
.fm-ch-header-menu-item:hover{background:var(--ch-hover)}
.fm-ch-header-menu-item i{width:18px;text-align:center;color:var(--ch-muted)}
/* Slack-style mobile navigation for the full workspace: the channel rail and
   the conversation are alternating full-width screens. fm-ch--mobile-list
   shows the rail; selecting anything navigates to the conversation, whose
   header gains a back button. */
@media (max-width:760px){
.fm-ch--full{position:relative;border:none;border-radius:0}
.fm-ch--full .fm-ch-sidebar{position:absolute;inset:0;width:100%;min-width:0;z-index:5;display:none;border-right:none;background:var(--ch-sidebar)}
.fm-ch--full.fm-ch--mobile-list .fm-ch-sidebar{display:flex}
.fm-ch--full .fm-ch-mobile-back{display:inline-flex}
.fm-ch--full .fm-ch-header{padding:10px 12px}
.fm-ch-panel{position:absolute;inset:0;width:100%;min-width:0;z-index:6}
.fm-ch-huddle{min-width:0;width:min(440px,calc(100vw - 20px))}
.fm-ch-popover{max-width:min(360px,calc(100vw - 16px))}
}
`;
    style.textContent += `.fm-ch{position:relative}`;
    style.textContent += `
:where(.fm-call-window) button{font:inherit;cursor:pointer;border:0}
.fm-call-window .fm-ch-huddle{width:100%;height:100%;flex:1}
.fm-call-window .fm-ch-call-stage{flex:1;min-height:120px}.fm-call-window .fm-ch-huddle-head{flex:none;min-height:20px}.fm-call-window .fm-ch-huddle-head>span{margin-left:0}.fm-call-window .fm-ch-huddle-actions{flex:none;flex-wrap:wrap}
`;
    style.textContent += `
.fm-call-window-body{container-type:size;min-height:0;overflow:hidden!important;display:flex}
.fm-call-window .fm-ch-huddle{box-sizing:border-box;overflow:hidden;min-height:0;padding:8px;gap:6px}
.fm-call-window .fm-ch-call-stage{min-height:0;grid-auto-rows:minmax(0,1fr);overflow:hidden}
.fm-call-window .fm-ch-call-tile{min-height:0;min-width:0}
.fm-call-window .fm-ch-call-tile.speaking{outline:3px solid #75e0a7;outline-offset:-3px}
.fm-call-window .fm-ch-huddle-actions{margin:0;gap:5px;flex-wrap:nowrap;min-width:0}
.fm-call-window .fm-ch-huddle-actions button{width:clamp(26px,8cqw,52px);height:38px;min-width:0;flex:1;max-width:54px;font-size:14px}
.fm-call-window .fm-ch-huddle-actions small{display:none}
.fm-call-window .fm-ch-huddle-roster{position:absolute;right:8px;bottom:52px;max-height:70%;overflow:auto;z-index:9;max-width:calc(100% - 16px)}
.fm-call-window .fm-ch-huddle-head{position:absolute;top:12px;left:12px;z-index:3;background:#101828b3;border-radius:20px;padding:4px 7px;min-height:0;pointer-events:none}
.fm-call-window .fm-ch-huddle-recording i{font-size:9px}
.fm-call-window .fm-ch-huddle-status{margin:0;font-size:10px;flex:none}
@container (max-width:560px){
 .fm-call-window .fm-ch-call-stage{display:flex;flex-wrap:wrap;align-content:stretch;gap:4px}
 .fm-call-window .fm-ch-call-tile{height:48px;flex:1 0 64px;max-width:96px;order:1}
 .fm-call-window .fm-ch-call-tile.primary{flex:1 0 100%;max-width:none;height:calc(100% - 52px);order:0}
 .fm-call-window .fm-ch-call-tile:only-child{height:100%}
 .fm-call-window .fm-ch-call-tile:not(.primary) .fm-ch-call-name{font-size:9px;padding:1px 3px;bottom:2px;left:2px}
 .fm-call-window .fm-ch-call-tile:not(.primary) .fm-ch-call-identity{padding:4px}
 .fm-call-window .fm-ch-call-tile:not(.primary) .fm-ch-call-identity .fm-ch-avatar{width:24px;height:24px;font-size:10px}
 .fm-call-window .fm-ch-call-tile:not(.primary) .fm-ch-call-identity strong,.fm-call-window .fm-ch-call-tile:not(.primary) .fm-ch-call-identity small{display:none}
 .fm-call-window .fm-ch-huddle-head>span:not(.fm-ch-huddle-recording){display:none}
}
@container (max-height:340px){.fm-call-window .fm-ch-huddle-status{display:none}.fm-call-window .fm-ch-call-identity{padding:4px}.fm-call-window .fm-ch-call-identity strong,.fm-call-window .fm-ch-call-identity small{display:none}.fm-call-window .fm-ch-call-identity .fm-ch-avatar{width:42px;height:42px;font-size:18px}}
.fm-call-window .fm-ch-call-stage.compact{display:flex;flex-direction:column;flex-wrap:nowrap;align-content:normal}
.fm-call-window .fm-ch-call-stage.compact>.fm-ch-call-tile.primary{height:auto;min-height:0;flex:1 1 0;width:100%;max-width:none;order:0}
.fm-call-window .fm-ch-call-filmstrip{display:flex;gap:4px;overflow-x:auto;overflow-y:hidden;flex:0 0 48px;order:1;min-height:0;scrollbar-width:thin}
.fm-call-window .fm-ch-call-filmstrip .fm-ch-call-tile{flex:0 0 64px;height:44px;max-width:none;min-height:0}
.fm-ch-files-gallery{padding:12px;min-width:0;width:100%;box-sizing:border-box}
.fm-ch-huddle-artifacts{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,280px));gap:12px;margin:10px 0}
.fm-ch-huddle-artifact{border:1px solid var(--ch-border);border-radius:12px;overflow:hidden;padding:10px;display:grid;gap:8px;min-width:0}
.fm-ch-huddle-artifact video,.fm-ch-huddle-artifact audio{width:100%;max-height:180px}
`;
    style.textContent+=`
.fm-ch-formatbar{flex-wrap:nowrap;min-width:0;gap:2px;padding:0;border-bottom:0;margin-bottom:2px;overflow:hidden}
.fm-ch-formatbar>button,.fm-ch-formatbar .fm-ch-table-controls button{font:inherit;font-size:13px;cursor:pointer;border:0;background:transparent;color:var(--ch-muted,#667085);border-radius:6px;box-shadow:none;line-height:1;flex:none;height:26px}.fm-ch-formatbar button:hover{background:var(--ch-hover,#f2f4f7);color:var(--ch-accent,var(--primary,#d93025))}.fm-ch-formatbar button:focus-visible{outline:2px solid var(--ch-accent,var(--primary,#d93025));outline-offset:-2px}.fm-ch-formatbar [hidden]{display:none!important}
.fm-ch-table-controls{width:auto;flex:none;flex-wrap:nowrap}.fm-ch-formatbar .fm-ch-table-controls button{font-size:10px;padding:3px!important}
.fm-ch-composer-box{padding:5px 7px 3px}.fm-ch-composer-box .fm-ch-rich-editor{box-sizing:border-box;min-height:46px;padding:2px;line-height:21px}
.fm-ch-composer-box .fm-ch-composer-row{margin-top:4px;min-height:26px;gap:4px}
.fm-ch-composer-row .fm-ch-icon-btn,.fm-ch-composer-row [data-mention-button]{width:26px;height:26px;min-height:0;padding:3px;border:0;background:transparent;color:var(--ch-muted);cursor:pointer;border-radius:5px}
.fm-ch-composer-row .fm-ch-send{display:inline-flex;align-items:center;justify-content:center;flex:none;width:38px;height:28px;padding:0 10px!important;min-height:28px;border:0;border-radius:6px;background:var(--ch-accent,#d93025);color:var(--on-primary,#fff);font-size:13px}.fm-ch-composer-row .fm-ch-send:hover:not(:disabled){filter:brightness(1.06)}.fm-ch-composer-row .fm-ch-send:disabled{opacity:.4}.fm-ch-send-pair{border-left:0;padding-left:0;gap:0}.fm-ch-send-pair>.fm-ch-send{border-radius:6px 0 0 6px}.fm-ch-send-pair>.fm-ch-icon-btn{width:26px;height:28px;background:var(--ch-accent,#d93025);color:var(--on-primary,#fff);border-left:1px solid #ffffff55;border-radius:0 6px 6px 0}.fm-ch-composer-box>.fm-ch-reply-broadcast{margin:5px 0 0;font-size:11px}
.fm-ch-popover{overflow-x:hidden}.fm-ch-emoji-search{display:block;box-sizing:border-box;min-width:0;height:auto;line-height:1.45;background:#fff;color:var(--ch-text)}.fm-ch-emoji-search::placeholder{color:var(--ch-muted)}.fm-ch-message-menu{min-width:0;width:100%}.fm-ch-message-menu>button{width:100%;height:auto;min-height:32px;color:var(--ch-text);background:transparent;white-space:normal;overflow-wrap:anywhere}
.fm-ch-polish-icon{display:block;width:16px;height:16px;flex:none}
.fm-ch-rich-editor.fm-ch-polishing{pointer-events:none;user-select:none;-webkit-user-select:none;caret-color:transparent;mask-image:linear-gradient(110deg,#000 35%,#0008 50%,#000 65%);mask-size:250% 100%;animation:fm-ch-polish-shimmer 2s ease-in-out infinite}
@keyframes fm-ch-polish-shimmer{from{mask-position:100% 0}to{mask-position:0 0}}
.fm-ch-polish-spinner{display:block;width:16px;height:16px;animation:fm-ch-polish-spin .9s linear infinite}
@keyframes fm-ch-polish-spin{to{transform:rotate(360deg)}}
.fm-ch-polish-cancel-tip{position:fixed;inset:auto;margin:0;padding:5px 8px;border:0;border-radius:5px;background:#344054;color:#fff;box-shadow:0 2px 6px #10182826;font:500 11px/16px system-ui,sans-serif;white-space:nowrap;pointer-events:none;z-index:1700}
@media(prefers-reduced-motion:reduce){.fm-ch-rich-editor.fm-ch-polishing{animation:none;mask-image:none;opacity:.75}.fm-ch-polish-spinner{animation:none}}
.fm-ch-image-draft{position:relative;display:inline-block;flex:none;width:84px;height:84px;margin:7px 6px 3px 0;vertical-align:top}.fm-ch-image-draft>.fm-ch-image-preview{display:block;width:84px;height:84px;padding:0!important;border:0!important;border-radius:8px;overflow:hidden;background:#f2f4f7;cursor:zoom-in}.fm-ch-image-preview img{display:block;width:100%;height:100%;object-fit:cover}.fm-ch-image-draft>.fm-ch-image-remove{position:absolute;right:-5px;top:-5px;display:grid;place-items:center;width:22px;height:22px;padding:0!important;border:0!important;border-radius:50%;background:#344054!important;color:#fff!important;cursor:pointer;z-index:1}.fm-ch-image-remove svg{width:12px;height:12px}.fm-ch-image-view{display:block;max-width:100%;max-height:70vh;margin:auto;object-fit:contain}.fm-ch-pending-files:empty{display:none}
.fm-ch-format-menu{display:flex;flex-wrap:wrap;gap:4px;max-width:100%;padding:4px}.fm-ch-format-menu>button{display:grid;place-items:center;flex:none;width:32px;height:32px;padding:3px;border:0;border-radius:6px;background:transparent;color:var(--ch-muted,#667085);font:inherit;font-size:13px;cursor:pointer}.fm-ch-format-menu>button:hover{background:var(--ch-hover,#f2f4f7)}.fm-ch-format-menu>button[aria-pressed="true"]{color:#d93025;background:#fff0ee}
.fm-ch-recording-menu{display:flex;gap:4px;padding:4px}.fm-ch-recording-menu button{display:grid;place-items:center;width:32px;height:32px;border:0;border-radius:6px;background:transparent;color:var(--ch-text,#475467);cursor:pointer}.fm-ch-recording-menu button:hover{background:var(--ch-hover,#f2f4f7)}
.fm-ch-more-originals{display:contents}.fm-ch-more-originals>:not([aria-busy=true]){display:none!important}.fm-ch-popover.fm-ch-more-popover{width:min(440px,calc(100vw - 16px));max-width:calc(100vw - 16px);max-height:calc(100vh - 16px)}.fm-ch-recording-menu.fm-ch-more-labelled{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px;min-width:0}.fm-ch-recording-menu.fm-ch-more-labelled button{display:flex;align-items:center;justify-content:flex-start;gap:10px;width:100%;min-width:0;height:38px;padding:0 10px;font:inherit;font-size:13px;text-align:left;white-space:nowrap}.fm-ch-more-labelled button>span:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis}.fm-ch-recording-menu.fm-ch-more-labelled button:disabled{opacity:.45;cursor:default}.fm-ch-recording-menu.fm-ch-more-labelled button[aria-pressed=true]{color:#d93025;background:#fff0ee}.fm-ch-more-icon{display:grid;place-items:center;width:20px;flex:none}
.fm-ch-schedule-menu{min-width:240px;padding:4px}.fm-ch-schedule-menu header{font-size:12px;color:var(--ch-muted,#667085);padding:7px 10px}.fm-ch-schedule-menu button{display:block;width:100%;text-align:left;border:0;background:transparent;padding:10px;font:inherit;cursor:pointer;border-radius:5px}.fm-ch-schedule-menu button:hover{background:var(--ch-hover,#f2f4f7)}.fm-ch-schedule-menu hr{border:0;border-top:1px solid var(--ch-border,#e4e7ec);margin:4px 0}
`;
    document.head.appendChild(style);
  }

  function attachmentDraft(attachment,{url,onRemove}={}){
    if(!url)return null;
    try{if(!['http:','https:','blob:'].includes(new URL(url,location.href).protocol))return null;}catch{return null;}
    ensureStyles();const draft=el('div','fm-ch-image-draft'),preview=el('button','fm-ch-image-preview'),image=el('img');
    preview.type='button';preview.setAttribute('aria-label','Preview image');preview.title=attachment.file_name || 'Image attachment';image.src=url;image.alt='Image attachment';preview.append(image);
    preview.onclick=()=>showModal('Image',body=>{body.closest('.fm-ch-modal').style.width='min(900px,94vw)';const full=el('img','fm-ch-image-view');full.src=url;full.alt='Image attachment';body.append(full);},[]);
    const remove=el('button','fm-ch-image-remove','<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>');remove.type='button';remove.setAttribute('aria-label','Remove attachment');remove.onclick=()=>onRemove?.();draft.append(preview,remove);return draft;
  }
  function actionProxy(action){
    const proxy=el('button');proxy.type='button';
    const sync=()=>{proxy.innerHTML=action.innerHTML;const label=action.getAttribute('aria-label') || action.getAttribute('data-fm-native-title') || action.title || action.textContent;proxy.title=label;proxy.setAttribute('aria-label',label);proxy.disabled=action.disabled;if(action.hasAttribute('aria-pressed'))proxy.setAttribute('aria-pressed',action.getAttribute('aria-pressed'));};
    sync();proxy.onmousedown=event=>event.preventDefault();
    proxy.onclick=()=>{if(action.disabled)return;const anchor=proxy.getBoundingClientRect();const selection=getSelection();const range=selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;closePopover();if(range){selection.removeAllRanges();selection.addRange(range);}action._popoverRect=anchor;action.click();};
    return proxy;
  }
  const formatBars=new Set();
  const formatResize=new ResizeObserver(entries=>{for(const entry of entries)entry.target._fitFormatting?.();});
  // Watches the document only while a format bar exists (GP-441: every DOM change of every page ran it).
  const formatGone=new MutationObserver(()=>{for(const bar of formatBars){if(bar.isConnected)bar._wasConnected=true;else if(bar._wasConnected){formatResize.unobserve(bar);formatBars.delete(bar);}}if(!formatBars.size)formatGone.disconnect();});
  function responsiveFormatBar(bar,editor){
    const commands=[...bar.children].filter(node=>node.tagName==='BUTTON');
    const more=el('button','fm-ch-format-more','⋯');more.type='button';more.title='See more formatting';more.setAttribute('aria-label',more.title);more.setAttribute('aria-haspopup','menu');
    more.onmousedown=event=>{editor.saveSelection();event.preventDefault();};
    more.onclick=()=>showPopover(more,pop=>{pop.style.minWidth='0';const menu=el('div','fm-ch-format-menu');menu.setAttribute('role','menu');for(const action of commands.filter(button=>button.hidden)){const proxy=actionProxy(action);proxy.setAttribute('role','menuitem');menu.append(proxy);}pop.append(menu);});
    bar.append(more);
    bar._fitFormatting=()=>{
      if(!bar.isConnected || !bar.clientWidth)return;
      for(const button of commands)button.hidden=false;more.hidden=false;
      const gap=parseFloat(getComputedStyle(bar).gap)||2;
      const controls=bar.querySelector('.fm-ch-table-controls');
      const available=bar.clientWidth-(controls?.hidden ? 0 : (controls?.getBoundingClientRect().width || 0)+gap);
      const widths=commands.map(button=>button.getBoundingClientRect().width+gap);
      const total=widths.reduce((a,b)=>a+b,0);
      if(total-gap<=available){more.hidden=true;return;}
      let used=more.getBoundingClientRect().width+gap,overflow=false;
      commands.forEach((button,index)=>{if(overflow || used+widths[index]>available){button.hidden=true;overflow=true;}else used+=widths[index];});
    };
    if(!formatBars.size)formatGone.observe(document.documentElement,{childList:true,subtree:true});
    formatBars.add(bar);formatResize.observe(bar);
    new MutationObserver(()=>bar._fitFormatting()).observe(bar.querySelector('.fm-ch-table-controls'),{attributes:true,attributeFilter:['hidden']});
    requestAnimationFrame(bar._fitFormatting);
  }
  function labelComposerSend(button,label){button.innerHTML='<i class="fas fa-paper-plane" aria-hidden="true"></i>';button.title=label;button.setAttribute('aria-label',label);}
  function composerSendButton(label){const button=el('button','fm-ch-send');button.type='button';labelComposerSend(button,label);return button;}
  function moreActions(mount,actions,options={}){
    actions=actions.filter(Boolean);if(!mount || !actions.length)return null;
    if(actions.length===1 && !options.labels){const action=actions[0];if(action.parentElement!==mount)mount.insertBefore(action,mount.querySelector(':scope > button[type=submit],:scope > .fm-ch-send-pair,:scope > .fm-ch-send'));return null;}
    const originals=el('span','fm-ch-more-originals');originals.append(...actions);
    const button=el('button','fm-ch-icon-btn fm-ch-more-actions','<i class="fas fa-ellipsis" aria-hidden="true"></i>');button.type='button';button.title='More options';button.setAttribute('aria-label',button.title);button.setAttribute('aria-haspopup','menu');
    button.onclick=()=>showPopover(button,pop=>{pop.style.minWidth='0';if(options.labels)pop.classList.add('fm-ch-more-popover');const menu=el('div','fm-ch-recording-menu'+(options.labels ? ' fm-ch-more-labelled' : ''));menu.setAttribute('role','menu');for(const action of actions){const proxy=actionProxy(action);if(options.labels)proxy.innerHTML=`<span class="fm-ch-more-icon">${proxy.innerHTML}</span><span>${esc(proxy.title)}</span>`;proxy.setAttribute('role','menuitem');menu.append(proxy);}pop.append(menu);});
    mount.append(originals);mount.insertBefore(button,mount.querySelector(':scope > button[type=submit]'));return button;
  }

  // GP-268: phones get the simplified composer. Bold, italic, strikethrough and
  // one More menu on the format bar; the caller keeps attach, dictate and record
  // in its row and hands every other control to the menu.
  const phoneComposer=()=>{try{return !!(root.top || root).matchMedia?.('(max-width:760px)').matches;}catch{return !!root.matchMedia?.('(max-width:760px)').matches;}};
  function simplifyComposer(bar,actions=[],editor=null){
    if(!bar || !phoneComposer())return null;
    const formats=[...bar.children].filter(node=>node.tagName==='BUTTON' && !['bold','italic','strikeThrough'].includes(node.dataset.formatToggle) && !node.classList.contains('fm-ch-format-more'));
    const more=moreActions(bar,[...actions,...formats],{labels:true});
    if(!more)return null;
    bar.classList.add('fm-ch-formatbar-simple');
    bar.querySelector(':scope>[data-format-toggle=strikeThrough]')?.after(more);
    more.onmousedown=event=>{editor?.saveSelection?.();event.preventDefault();};
    return more;
  }

  // One lifecycle for Channels, Notes and Feed rich-text drafts.
  function mountDraftPolish(editor,row,options={}){
      if(!editor || !row || !options.request)return null;
      ensureStyles();
      const identity=options.identity || (()=>editor),isBusy=options.isBusy,isCurrent=options.isCurrent || (()=>true),showError=options.onError || (()=>{});
      const lockRoot=options.lockRoot || editor.closest('form,.fm-ch-composer-box') || editor.parentElement;
      const icon='<svg class="fm-ch-polish-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.75 4.92H8.4M1.75 9H8.75M1.75 13.08H9.92"/><g transform="translate(9 1) scale(.2916667)" stroke-width="3"><path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/></g></svg>';
      const button=el('button','fm-ch-icon-btn',icon);button.type='button';button.dataset.polishDraft='';button.title='Polish text';button.setAttribute('aria-label',button.title);let active=null,revision=0;
      const refresh=()=>button.disabled=!active && (!editor.value.trim() || !!isBusy?.() || !!editor.uploadingFiles);
      const onInput=()=>{revision++;refresh();};editor.addEventListener('input',onInput);editor.addEventListener('fm:formatting-change',refresh);
      const preserveAttributes=(node,names)=>{const values=names.map(name=>[name,node.getAttribute(name)]);return ()=>{for(const [name,value] of values)if(value===null)node.removeAttribute(name);else node.setAttribute(name,value);};};
      function lockDraft(run){
        const box=lockRoot,selection=root.getSelection();
        editor.saveSelection();editor.blur();button.blur();if(selection?.anchorNode && editor.contains(selection.anchorNode))selection.removeAllRanges();
        closePopover();root.FirstMatePickerWidgets?.closeFor?.();options.closeMenus?.();root.PlatformUI?.hideTooltip?.(button);
        const restoreEditor=preserveAttributes(editor,['contenteditable','inert','tabindex','aria-busy','aria-readonly']);
        const restoreButton=preserveAttributes(button,['title','data-fm-tooltip','data-fm-tooltip-html','data-fm-native-title','aria-describedby']);
        for(const name of ['title','data-fm-tooltip','data-fm-tooltip-html','data-fm-native-title'])button.removeAttribute(name);
        editor.contentEditable='false';editor.inert=true;editor.tabIndex=-1;editor.setAttribute('aria-busy','true');editor.setAttribute('aria-readonly','true');editor.classList.add('fm-ch-polishing');
        const controls=[...box.querySelectorAll('button,input,select,textarea')].filter(control=>control!==button).map(control=>[control,control.disabled]);
        for(const [control] of controls)control.disabled=true;
        // Guard non-button controls and rich-editor event handlers as well.
        const events=['beforeinput','keydown','paste','drop','pointerdown','click','submit'];
        const block=event=>{if(!button.contains(event.target)){event.preventDefault();event.stopImmediatePropagation();}};
        for(const name of events)box.addEventListener(name,block,true);
        button.setAttribute('aria-busy','true');button.setAttribute('aria-label','Click to cancel');
        button.innerHTML='<svg class="fm-ch-polish-spinner" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6" opacity=".2"/><path d="M8 2a6 6 0 0 1 6 6" stroke-linecap="round"/></svg>';
        const tip=el('div','fm-ch-polish-cancel-tip','Click to cancel');tip.id='fm-ch-polish-tip-'+Math.random().toString(36).slice(2);tip.setAttribute('role','tooltip');
        button.setAttribute('aria-describedby',[button.getAttribute('aria-describedby'),tip.id].filter(Boolean).join(' '));document.body.append(tip);
        if(tip.showPopover){tip.popover='manual';tip.showPopover();}
        const position=()=>{const r=button.getBoundingClientRect(),t=tip.getBoundingClientRect();tip.style.left=Math.max(8,Math.min(root.innerWidth-t.width-8,r.left+(r.width-t.width)/2))+'px';tip.style.top=(r.top>=t.height+8 ? r.top-t.height-6 : r.bottom+6)+'px';};
        position();root.addEventListener('resize',position);document.addEventListener('scroll',position,true);
        const watcher=new MutationObserver(()=>{if(!editor.isConnected || !isCurrent() || identity()!==run.context)cancel(false);else position();});watcher.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
        run.unlock=()=>{watcher.disconnect();root.removeEventListener('resize',position);document.removeEventListener('scroll',position,true);tip.remove();for(const name of events)box.removeEventListener(name,block,true);restoreEditor();restoreButton();editor.classList.remove('fm-ch-polishing');for(const [control,disabled] of controls)control.disabled=disabled;button.removeAttribute('aria-busy');button.setAttribute('aria-label','Polish text');button.innerHTML=icon;};
        refresh();
      }
      function finish(run){if(active!==run)return;active=null;run.unlock();options.onSettled?.();refresh();}
      function cancel(focus=true){const run=active;if(!run)return;run.controller.abort();finish(run);if(focus && editor.isConnected)editor.restoreSelection();}
      button.onclick=async()=>{
        if(active){cancel();return;}
        if(isBusy?.() || editor.uploadingFiles || !editor.value.trim())return;
        const text=editor.value,version=revision,context=identity(),mentions=editor._mentionApi?.confirmedMentions?.() || editor.mentionUsers || [];
        const run={context,controller:new AbortController(),unlock(){}};active=run;
        try{
          lockDraft(run);
          const result=await options.request({text,mention_names:mentions.map(user=>user.name).filter(Boolean)},{signal:run.controller.signal});
          if(active!==run || !isCurrent() || !editor.isConnected || identity()!==context)return;
          finish(run); // Native insertHTML needs an editable host, and retains Undo.
          if(revision!==version || editor.value!==text || isBusy?.()){showError(new Error('Your draft changed while polishing. Click Polish text again to polish the latest version.'));return;}
          if(!result?.text?.trim())throw Error('Text could not be polished. Your draft is unchanged.');
          if(result.text!==text){editor.focus();const range=document.createRange();range.selectNodeContents(editor);const selection=root.getSelection();selection.removeAllRanges();selection.addRange(range);if(!document.execCommand('insertHTML',false,renderBody({text:result.text})))throw Error('Text could not be updated. Your draft is unchanged.');editor.saveSelection();editor.dispatchEvent(new Event('input',{bubbles:true}));editor._mentionApi?.setSelectedMentions?.(mentions);}
        }catch(error){if(!run.controller.signal.aborted && editor.isConnected && identity()===context)showError(error);}
        finally{finish(run);}
      };
      row.insertBefore(button,row.querySelector(':scope>.fm-ch-more-actions,:scope>.fm-ch-send-pair,:scope>.fm-ch-send,:scope>.pn-add,:scope>[data-comment-attachments],:scope>button[type=submit]'));
      const mention=row.querySelector(':scope>[data-mention-button]');if(mention)mention.after(button);const more=row.querySelector(':scope>.fm-ch-more-actions');if(more && (more.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING))button.after(more);
      const handle={button,refresh,cancel:()=>cancel(false),get polishing(){return !!active;},destroy(){cancel(false);editor.removeEventListener('input',onInput);editor.removeEventListener('fm:formatting-change',refresh);button.remove();}};
      editor._polishApi=handle;refresh();return handle;
  }


  // --- popover / modal plumbing -------------------------------------------------

  let openPopover = null;
  function closePopover(){
    if (openPopover) {
      openPopover._anchor?.setAttribute('aria-expanded','false');openPopover.remove();
      openPopover = null;
      document.removeEventListener('mousedown', popoverOutside, true);
      document.removeEventListener('keydown',popoverEscape,true);
    }
  }
  function popoverEscape(event){if(event.key==='Escape' && openPopover){event.preventDefault();event.stopImmediatePropagation();const anchor=openPopover._anchor;closePopover();anchor?.focus();}}
  function popoverOutside(event){
    if (openPopover && !openPopover.contains(event.target) && !openPopover._anchor?.contains(event.target)) closePopover();
  }
  function showPopover(anchor, build){
    if(openPopover?._anchor===anchor){closePopover();return null;}
    const rect = (!anchor.getClientRects().length && anchor._popoverRect) || anchor.getBoundingClientRect();
    closePopover();
    const pop = el('div', 'fm-ch-popover');
    build(pop);
    (anchor.closest('dialog[open]') || document.body).appendChild(pop);
    pop.style.margin='0';pop.style.inset='auto';
    if(pop.showPopover){pop.setAttribute('popover','manual');pop.showPopover();}
    else {let layer=1601;for(let node=anchor;node;node=node.parentElement){const z=parseInt(getComputedStyle(node).zIndex,10);if(Number.isFinite(z))layer=Math.max(layer,z+20);}pop.style.zIndex=Math.min(layer,2147483647);}
    const popRect = pop.getBoundingClientRect();
    let top = rect.bottom + 6;
    if (top + popRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - popRect.height - 6);
    let left = Math.min(rect.left, window.innerWidth - popRect.width - 8);
    pop.style.top = `${Math.max(8, top)}px`;
    pop.style.left = `${Math.max(8, left)}px`;
    openPopover = pop;pop._anchor=anchor;anchor.setAttribute('aria-expanded','true');
    const items=()=>[...pop.querySelectorAll('[role=menuitem]')].filter(item=>!item.disabled);
    pop.addEventListener('keydown',event=>{if(!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','Home','End'].includes(event.key))return;const nodes=items();if(!nodes.length)return;event.preventDefault();const index=nodes.indexOf(document.activeElement),next=event.key==='Home' ? 0 : event.key==='End' ? nodes.length-1 : (index+(event.key==='ArrowUp' || event.key==='ArrowLeft' ? -1 : 1)+nodes.length)%nodes.length;nodes[next].focus();});
    items()[0]?.focus();
    document.addEventListener('keydown',popoverEscape,true);
    setTimeout(() => document.addEventListener('mousedown', popoverOutside, true), 0);
    return pop;
  }

  function showModal(title, buildBody, buttons){
    const backdrop = el('div', 'fm-ch-modal-backdrop');
    const modal = el('div', 'fm-ch-modal');
    const head = el('div', 'fm-ch-modal-head', `<span>${esc(title)}</span>`);
    const closeBtn = el('button', 'fm-ch-icon-btn', '<i class="fas fa-xmark"></i>');
    head.appendChild(closeBtn);
    const body = el('div', 'fm-ch-modal-body');
    const foot = el('div', 'fm-ch-modal-foot');
    modal.append(head, body, foot);
    backdrop.appendChild(modal);
    const previousFocus = document.activeElement;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', title);
    closeBtn.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("channels-ui","m_a21847cfbafe98","Close dialog") ?? "Close dialog"));
    const keydown = event => {
      if (backdrop !== [...document.querySelectorAll('.fm-ch-modal-backdrop:not(.closing)')].at(-1)) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        const nodes = [...modal.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter(node => !node.disabled && node.getClientRects().length);
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    let onClose;
    let closing = false;
    const close = () => {
      if (closing) return; closing = true;
      if (typeof onClose === 'function') onClose();
      document.removeEventListener('keydown', keydown);
      backdrop.classList.add('closing'); backdrop.inert = true;
      if (previousFocus?.isConnected) previousFocus.focus();
      backdrop.setAttribute('aria-hidden', 'true');
      setTimeout(() => backdrop.remove(), root.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 150);
    };
    document.addEventListener('keydown', keydown);
    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) close(); });
    for (const button of buttons || []) {
      const node = el('button', `fm-ch-btn${button.primary ? ' primary' : ''}`, esc(button.label));
      node.addEventListener('click', async () => {
        if (node.disabled) return; node.disabled = true;
        try { await button.onClick(close, body); } finally { if (!closing) node.disabled = false; }
      });
      foot.appendChild(node);
    }
    onClose = buildBody(body, close);
    (previousFocus?.closest('dialog[open]') || document.body).appendChild(backdrop);
    if(backdrop.showPopover){backdrop.setAttribute('popover','manual');Object.assign(backdrop.style,{margin:'0',border:'0',width:'100%',height:'100%',boxSizing:'border-box'});backdrop.showPopover();}
    closeBtn.focus();
    return { close, body };
  }

  // --- instance ------------------------------------------------------------------

  function create(container, options = {}){
    if (!container) throw new Error('FirstMateChannels.create needs a container element');
    const api = root.ChannelsAPI;
    if (!api) throw new Error('FirstMateChannels requires window.ChannelsAPI');
    ensureStyles();

    const orgId = cleanText(options.orgId || root.__APP?.userOrgId);
    const currentUser = options.currentUser || {
      id: cleanText(root.__APP?.userId || root.Portal?.currentUser?.id),
      name: cleanText(root.__APP?.userName || root.__APP?.userEmail),
      email: cleanText(root.__APP?.userEmail).toLowerCase()
    };
    // A missing current-user id must never disable self-filters (own typing
    // indicator, unread divider); resolve it lazily once the session loads.
    if (!currentUser.id) {
      const claim = () => {
        const resolved = cleanText(root.__APP?.userId || root.Portal?.currentUser?.id);
        if (resolved) currentUser.id = resolved;
        else setTimeout(claim, 1500);
      };
      claim();
    }
    const mode = ['conversation', 'embedded', 'list'].includes(options.mode) ? options.mode : 'full';
    const features = { ...DEFAULT_FEATURES, ...(options.features || {}) };
    const defaults = { audience: [], tags: [], ...(options.defaults || {}) };
    const collapsedGroupsStorageKey = `fm_channels_collapsed_groups_v1:${orgId || 'default'}`;
    const loadCollapsedGroups = () => {
      try {
        const stored = JSON.parse(root.localStorage?.getItem?.(collapsedGroupsStorageKey) || '[]');
        return new Set(Array.isArray(stored) ? stored.map(cleanText).filter(Boolean) : []);
      } catch (_) {
        return new Set();
      }
    };

    let messageRowEpoch = 0; // GP-402: bumped when something every message row reads changes (preferences).
    const state = {
      destroyed: false,
      channels: [],
      sidebarSections: [],
      channelsById: new Map(),
      activeChannelId: '',
      activeChannel: null,
      messages: [],
      unreadDividerSeq: 0,
      threadRootId: '',
      thread: null,
      threadMutes: new Map(),
      view: 'channel', // 'channel' | 'saved' | 'search'
      editingMessageId: '',
      editingThread: false,
      replyDrafts: new Map(),
      pendingAttachments: [],
      scheduledMessages: [],
      pendingAudioNote: null,
      typing: new Map(), // channelId -> Map(userId, {name, expires})
      typingExpiryTimer:null,
      searchResults: [],
      searchQuery: '',
      activityFilter: 'all',
      activityUnreadOnly: false,
      threadsUnreadOnly: false,
      tabs: [],
      activeTab: 'messages',
      resources: [],
      huddle: null,
      huddleStates: new Map(),
      huddleStreams: [],
      huddleAudioGates: new Map(),
      huddleAudioContext:null,
      huddleRecordingUploads:0,
      huddleActiveSpeaker: "",
      huddleSpeakers: new Set(),
      huddlePeerId: '',
      huddleSignalCursor: 0,
      huddleSignalTimer: null,
      huddlePeers: new Map(),
      huddleRemoteStreams: new Map(),
      huddleLivekitRoom: null,
      huddleMinimized: false,
      huddleFullscreen: false,
      huddlePanel: '',
      huddleNoiseSuppression: true,
      huddlePoll: null,
      huddleRecording: null,
      collaborationPreferences: { send_mode: 'enter' },
      unsubscribe: null,
      markReadTimer: null,
      revealTarget: '',
      collapsedGroups: loadCollapsedGroups()
    };
    const translationPending = new Map();
    const translationQueue = [];
    const translatedChannels = new Map();
    let translationActive = 0;

    // --- skeleton ---------------------------------------------------------------

    container.innerHTML = '';
    const shell = el('div', `fm-ch fm-ch--${mode}${options.density === 'compact' ? ' fm-ch--compact' : ''}`);
    const sidebar = el('div', 'fm-ch-sidebar');
    // Stable hooks for the Channels tour (guided_experience channels.tab_tutorial): the left column, each of its
    // sections and their + buttons by group key, and the composer.
    sidebar.dataset.chSidebar = '';
    const main = el('div', 'fm-ch-main');
    const header = el('div', 'fm-ch-header');
    const externalHeaderActions = options.headerActionsTarget instanceof HTMLElement
      ? options.headerActionsTarget
      : null;
    const tabsBar = el('div', 'fm-ch-tabs');
    const bodyWrap = el('div', 'fm-ch-body');
    const listWrap = el('div', 'fm-ch-list-wrap');
    const list = el('div', 'fm-ch-list');
    const typingBar = el('div', 'fm-ch-typing');
    const composer = el('div', 'fm-ch-composer');
    composer.dataset.chComposer = '';
    const panel = el('div', 'fm-ch-panel');
    panel.style.display = 'none';

    // Offline (docs/architecture/offline.md, "Messages"): one line above the composer while there is no connection.
    const offlineBar = el('div', 'fm-ch-offline-bar');
    offlineBar.setAttribute('role', 'status');
    offlineBar.hidden = true;
    offlineBar.style.cssText = 'padding:4px 12px;font-size:11.5px;letter-spacing:-.01em;line-height:1.4;color:#b54708;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    offlineBar.innerHTML = `<i class="fas fa-cloud-arrow-up" aria-hidden="true" style="margin-right:5px;font-size:10.5px"></i>${esc((globalThis.PlatformLanguage?.text?.("shared","offline_messages_send_later","You're offline. Messages will send when you reconnect.") ?? "You're offline. Messages will send when you reconnect."))}`;
    listWrap.append(list, typingBar, offlineBar, composer);
    bodyWrap.append(listWrap, panel);
    main.append(header);
    if (options.tabsTarget instanceof HTMLElement) options.tabsTarget.append(tabsBar); else main.append(tabsBar);
    main.append(bodyWrap);
    if (mode !== 'embedded' && mode !== 'conversation') shell.appendChild(sidebar);
    if (mode !== 'list') shell.appendChild(main);
    container.appendChild(shell);
    list.addEventListener('scroll', debounce(scheduleMarkRead, 180), { passive:true });

    // Slack-style mobile navigation for the full workspace (see the 760px
    // media block in ensureStyles): the rail and the conversation alternate
    // as full-width screens.
    const mobileMedia = typeof root.matchMedia === 'function' ? root.matchMedia('(max-width:760px)') : null;
    const isMobileFull = () => mode === 'full' && mobileMedia?.matches === true;
    function showMobileList(){
      if (!isMobileFull()) return;
      shell.classList.add('fm-ch--mobile-list');
      renderSidebar();
    }
    function showMobileConversation(){
      shell.classList.remove('fm-ch--mobile-list');
    }
    const onMobileMediaChange = () => {
      if (!isMobileFull()) shell.classList.remove('fm-ch--mobile-list');
      renderHeader();
    };
    mobileMedia?.addEventListener?.('change', onMobileMediaChange);
    if (isMobileFull()) shell.classList.add('fm-ch--mobile-list');
    const onDocumentClickCloseHeaderMenu = (event) => {
      if (event.target.closest?.('.fm-ch-header-actions--menu-wrap')) return;
      shell.querySelectorAll('.fm-ch-header-menu.open').forEach((menu) => menu.classList.remove('open'));
    };
    document.addEventListener('click', onDocumentClickCloseHeaderMenu);

    // --- data loading -------------------------------------------------------------

    const channelSharing = window.FirstMateSharedList?.create('channel', () => orgId);
    let sharedConversation;
    function openSharedConversation(channel){
      sharedConversation?.close();
      const item=channel._shared;
      const buildConversation = (body) => {
        let closed=false, busy=false, timer, operationId=crypto.randomUUID();
        const apiShared=(path,body)=>window.PlatformAPI.request(new URL(`/v1/collaboration/organizations/${encodeURIComponent(orgId)}/resources/${path}`,location.origin).href,{method:'POST',body});
        body.innerHTML=`${channelSharing.badge(channel)}<div class="fm-ch-list" data-shared-messages style="min-height:100px;max-height:50vh;overflow:auto"></div><form data-shared-composer hidden><label>Message<textarea name="text" rows="3" maxlength="20000" required></textarea></label><button class="fm-ch-btn primary" type="submit">Send</button></form><p role="status">Loading conversation…</p>`;
        const list=body.querySelector('[data-shared-messages]'),form=body.querySelector('form'),status=body.querySelector('[role=status]');
        const active=()=>!closed&&!state.destroyed;
        async function refresh(){
          if(busy||!active())return;busy=true;
          try{
            const detail=await apiShared('read',item.resource);
            const result=detail.operations.includes('messages.read')?await apiShared('messages/read',{resource:item.resource}):{items:[]};
            if(!active())return;
            form.hidden=!detail.operations.includes('messages.post');
            const atBottom=list.scrollHeight-list.scrollTop-list.clientHeight<40;
            // GP-402: the 5 s poll keeps every message already drawn and adds or changes only what differs.
            const items=result.items||[],drawn=existingRows(list);
            const build=html=>{const t=document.createElement('template');t.innerHTML=html;return t.content.firstElementChild;};
            reconcileChildren(list,items.length?items.map((m,i)=>keptNode(drawn,`m|${m.id??i}|${unsignedKey([m.author?.name,m.created_at,m.text])}`,()=>build(`<article class="fm-ch-message" style="padding:12px 0"><div><strong>${esc(m.author?.name||'Participant')}</strong> <small>${esc(new Date(m.created_at).toLocaleString())}</small></div><div style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(m.text)}</div></article>`))):[keptNode(drawn,'empty',()=>build('<p>No messages yet.</p>'))]);
            if(atBottom)list.scrollTop=list.scrollHeight;
            status.textContent=form.hidden?'Read-only conversation':'';
          }catch(error){if(active()){list.replaceChildren();form.hidden=true;status.textContent=error.status===403?'This conversation is no longer shared with you.':error.message||'Could not load conversation.';}}
          finally{busy=false;}
        }
        form.onsubmit=async event=>{event.preventDefault();const button=form.querySelector('button'),input=form.elements.text,text=input.value.trim();if(!text||button.disabled)return;button.disabled=true;try{await apiShared('messages',{resource:item.resource,input:{text,client_operation_id:operationId}});if(!active())return;operationId=crypto.randomUUID();input.value='';await refresh();}catch(error){if(active())status.textContent=error.message||'Message could not be sent.';}finally{button.disabled=false;}};
        refresh();timer=setInterval(()=>{if(!document.hidden)refresh();},5000);
        return ()=>{closed=true;clearInterval(timer);};
      };
      if(mode==='list') {
        sharedConversation=showModal(channel.display_name || channel.name || 'Shared channel',buildConversation,[]);
      } else {
        const hidden=[...main.children].map(node=>({node,display:node.style.display}));
        hidden.forEach(({node})=>{node.style.display='none';});
        const reader=el('section','fm-ch-main');reader.dataset.sharedConversation=channel.id;reader.style.cssText='flex:1;min-height:0;width:100%';
        const head=el('div','fm-ch-header');
        const back=el('button','fm-ch-icon-btn','<i class="fas fa-arrow-left" aria-hidden="true"></i>');back.setAttribute('aria-label','Back to conversations');
        head.append(back,el('strong','',esc(channel.display_name||channel.name)));
        const body=el('div','fm-ch-modal-body');body.style.cssText='flex:1;min-height:0;display:flex;flex-direction:column';reader.append(head,body);main.append(reader);
        const cleanup=buildConversation(body);
        const messages=body.querySelector('[data-shared-messages]');messages.style.cssText='flex:1;min-height:100px;overflow:auto';
        let closed=false;sharedConversation={channelId:channel.id,close(){if(closed)return;closed=true;cleanup();reader.remove();hidden.forEach(({node,display})=>node.style.display=display);sharedConversation=null;renderSidebar();}};
        back.onclick=()=>{sharedConversation?.close();if(isMobileFull())showMobileList();};
        if(isMobileFull())showMobileConversation();
        renderSidebar();
      }
    }
    async function loadChannels(){
      if (mode === 'embedded') return;
      try {
        const [data, sectionsData] = await Promise.all([
          api.channels.list(orgId),
          features.attention ? api.sidebarSections?.list?.(orgId).catch(() => ({ sections:[] })) : Promise.resolve({ sections:[] })
        ]);
        const wasPostingBlocked = postingBlocked();
        await channelSharing?.load();
        if (state.destroyed) return;
        state.channels = [...(data.channels || []), ...(channelSharing?.incoming || []).map(item=>({id:channelSharing.id(item),name:item.data?.name || item.data?.title || 'Shared channel',type:'public',members:[],_shared:item}))];
        state.sidebarSections = sectionsData?.sections || [];
        state.channelsById = new Map(state.channels.map((channel) => [channel.id, channel]));
        if (state.activeChannel && state.activeChannel.type !== 'project' && !state.channelsById.has(state.activeChannelId)) {
          state.activeChannelId = ''; state.activeChannel = null; state.messages = []; state.scheduledMessages = [];
          state.thread = null; state.threadRootId = ''; state.tabs = [];
          renderMessages(); renderComposer(); renderPanel(); renderTabs(); renderHeader();
        }
        renderSidebar();
        if (mode === 'list') return;
        if (mode === 'conversation') {
          if (state.activeChannelId) {
            state.activeChannel = state.channelsById.get(state.activeChannelId) || state.activeChannel;
            if (wasPostingBlocked !== postingBlocked()) { renderComposer(); if(state.threadRootId) renderPanel({resetComposer:true}); }
            renderHeader();
          }
          return;
        }
        if (!state.activeChannelId && state.channels.length && !sharedConversation) {
          // On mobile the workspace opens on the channel list; auto-selecting
          // a channel would navigate straight into a conversation.
          if (isMobileFull()) { showMobileList(); return; }
          const preferred = state.channels.find((channel) => channel.name === 'general' && channel.type === 'public') || state.channels[0];
          await setChannel(preferred.id);
        } else if (state.activeChannelId) {
          state.activeChannel = state.channelsById.get(state.activeChannelId) || state.activeChannel;
            if (wasPostingBlocked !== postingBlocked()) { renderComposer(); if(state.threadRootId) renderPanel({resetComposer:true}); }
          renderHeader();
        }
      } catch (error) {
        console.warn('[FirstMateChannels] failed to list channels', error);
      }
    }

    async function setChannel(channelId, { reveal } = {}){
      const shared=state.channelsById.get(channelId);
      if(shared?._shared) return openSharedConversation(shared);
      if(String(channelId).startsWith('shared:')) return; // Never route a foreign identity to local channel APIs.
      sharedConversation?.close();
      projectNotesWorkspace?.destroy(); projectNotesWorkspace = null;
      if (state.destroyed) return;
      if (mode === 'list') {
        // The rail never loads messages — the host decides where the
        // conversation opens (the portal pops it over the active app).
        state.view = 'channel';
        state.activeChannelId = channelId;
        renderSidebar();
        if (channelId) options.onOpenChannel?.(channelId, { reveal });
        return;
      }
      state.view = 'channel';
      state.activeChannelId = channelId;
      state.threadRootId = '';
      state.thread = null;
      state.editingMessageId = '';
      stopTyping();
      state.revealTarget = reveal || '';
      state.activeTab = 'messages';
      showMobileConversation();
      renderPanel();
      try {
        const [data, tabsData, scheduledData] = await Promise.all([
          api.messages.list(orgId, channelId, { limit: 60 }),
          features.resources ? api.tabs?.list?.(orgId, channelId).catch(() => ({ tabs:[] })) : Promise.resolve({ tabs:[] }),
          features.richMessages && api.scheduled?.list ? api.scheduled.list(orgId).catch(() => null) : null
        ]);
        if (state.destroyed || state.activeChannelId !== channelId) return;
        state.activeChannel = data.channel;
        state.channelsById.set(channelId, data.channel);
        state.messages = data.messages || [];
        state.tabs = tabsData?.tabs || [];
        state.scheduledMessages = (scheduledData?.scheduled_messages || []).filter(item => ['scheduled','sending','failed'].includes(item.state));
        state.unreadDividerSeq = Number(data.channel?.unread?.last_read_seq ?? 0);
        renderHeader();
        renderTabs();
        renderMessages();
        renderComposer();
        renderSidebar();
        scheduleMarkRead(Number(data.channel?.message_seq) || 0);
        if (state.revealTarget) await revealMessage(state.revealTarget);
        options.onNavigate?.({ channel: channelId });
        return true;
      } catch (error) {
        list.innerHTML = `<div class="fm-ch-empty">${esc(error?.message || 'This conversation could not be loaded.')}</div>`;
        header.innerHTML = ''; header._headerKey = '';
        if (externalHeaderActions) externalHeaderActions.replaceChildren();
        return false;
      }
    }

    const offlineApi = () => root.PlatformOffline || null;
    const paintOfflineBar = () => { let online = true; try { online = offlineApi()?.state?.()?.online !== false; } catch (_) {} offlineBar.hidden = online; };
    let offlineRefreshTimer = 0;
    const stopOfflineWatch = [];
    try {
      const watch = offlineApi()?.on;
      if (watch) {
        stopOfflineWatch.push(watch('state', paintOfflineBar));
        // A message written without a connection reached the server: the list is read again and shows the server's.
        stopOfflineWatch.push(watch('synced', (change) => {
          if (change?.contract !== 'messages' || state.destroyed) return;
          clearTimeout(offlineRefreshTimer);
          offlineRefreshTimer = setTimeout(() => { void refreshActiveMessages(); }, 600);
        }));
      }
      Promise.resolve(offlineApi()?.ready).then(paintOfflineBar).catch(() => {});
    } catch (_) {}

    async function refreshActiveMessages(){
      if (!state.activeChannelId || state.view !== 'channel') return;
      try {
        const channelId = state.activeChannelId;
        const data = await api.messages.list(orgId, channelId, { limit: 60 });
        if (state.destroyed || state.activeChannelId !== channelId) return;
        state.activeChannel = data.channel;
        state.messages = data.messages || [];
        renderTabs();
        if (state.activeTab === "notes" && !state.activeChannel.separate_notes) {await openChannelTab("messages");}
        renderMessages({ keepScroll: true });
        scheduleMarkRead(Number(data.channel?.message_seq) || 0);
        void refreshScheduledMessages();
      } catch (error) {}
    }
    const handlePreferencesUpdated = () => { messageRowEpoch += 1; refreshActiveMessages(); };
    root.addEventListener('fm:user-preferences:updated', handlePreferencesUpdated);

    async function refreshScheduledMessages(){
      if (!features.richMessages || !api.scheduled?.list || mode === 'list') return;
      const channelId = state.activeChannelId;
      try {
        const data = await api.scheduled.list(orgId);
        if (state.destroyed || channelId !== state.activeChannelId) return;
        state.scheduledMessages = (data.scheduled_messages || []).filter(item => ['scheduled','sending','failed'].includes(item.state));
        renderMessages({keepScroll:true});
      } catch (_) {}
    }
    const scheduledPoll = setInterval(() => {
      if (state.scheduledMessages.some(item => item.channel_id === state.activeChannelId)) refreshActiveMessages();
    }, 15000);

    async function loadOlder(){
      if (!state.messages.length) return;
      const oldest = state.messages[0];
      try {
        const channelId = state.activeChannelId;
        const data = await api.messages.list(orgId, channelId, { before: oldest.seq, limit: 60 });
        if (state.olderMissingFor === channelId) { state.olderMissingFor = ''; list.querySelector(':scope > .fm-ch-older-missing')?.remove(); }
        if (!data.messages?.length) return;
        const prevHeight = list.scrollHeight;
        state.messages = [...data.messages, ...state.messages];
        renderMessages({ keepScroll: true, prevHeight });
      } catch (error) {
        // Without a connection an older page is only there if it was read before: say so in one line, once.
        if (!api.unreachable?.(error) || Number(oldest.seq) <= 1 || state.olderMissingFor === state.activeChannelId) return;
        state.olderMissingFor = state.activeChannelId;
        renderMessages({ keepScroll: true });
      }
    }

    // --- realtime ------------------------------------------------------------------

    let presenceStop = null;
    let onlineUsers = new Map();
    const presenceInstance = Math.random().toString(36).slice(2);
    function onlineDot(userId, corner=false){
      const status=onlineUsers.get(userId), label=status==='active'?'Active':status==='away'?'Away':'Offline';
      return `<span class="fm-ch-presence-dot${corner?' corner':''}" data-online-instance="${presenceInstance}" data-online-user="${esc(userId || '')}" role="img" aria-label="${label}" title="${label}" style="background:${status==='away'?'#98a2b3':'#16a34a'};visibility:${status?'visible':'hidden'}"></span>`;
    }
    function connectRealtime(){
      if (options.realtime === false || !root.PlatformRealtime) return;
      presenceStop?.();
      presenceStop = root.PlatformRealtime.watchPresence?.(orgId, 'online', users => {
        onlineUsers = new Map(users.map(user => [user.user_id, user.status || 'active']));
        document.querySelectorAll('[data-online-user]').forEach(dot => {
          if (dot.dataset.onlineInstance !== presenceInstance) return;
          const status = onlineUsers.get(dot.dataset.onlineUser);
          const online = !!status;
          dot.style.background=status==='away'?'#98a2b3':'#16a34a';
          dot.style.visibility = online ? 'visible' : 'hidden';
          dot.title = status === 'active' ? 'Active' : status === 'away' ? 'Away' : 'Offline';
          dot.setAttribute('aria-label', dot.title);
        });
      });
      state.unsubscribe = root.PlatformRealtime.subscribe(orgId, 'channels.', (event) => {
        if (state.destroyed) return;
        const payload = event.payload || {};
        const topic = event.topic || '';
        if (topic === 'channels.huddle.ended') { state.huddleStates.set(payload.huddle_id, 'ended'); refreshActiveMessages(); }
        if (topic === 'channels.huddle.artifact' && payload.channel_id === state.activeChannelId) refreshActiveMessages();
        if (topic === 'channels.typing') return handleTypingEvent(payload);
        if (topic === 'channels.thread_subscription.updated') {
          if (payload.root_message_id && (typeof payload.thread_muted === 'boolean' || payload.notify_level)) {
            applyThreadMute(payload.root_message_id, payload.thread_muted ?? payload.notify_level === 'muted');
          }
          return;
        }
        if (topic === 'channels.directory.updated') { loadChannels(); if (mode !== 'list') refreshActiveMessages(); return; }
        if (topic === 'channels.message.created' && payload.message?.author?.id) handleTypingEvent({channel_id:payload.channel_id, user_id:payload.message.author.id, typing:false});
        if (mode === 'list') {
          // The rail only cares about names and unread badges.
          debouncedLoadChannels();
          return;
        }
        if (topic === 'channels.channel.updated' || topic === 'channels.unreads.changed' || topic === 'channels.read.updated') {
          debouncedLoadChannels();
          if (topic === 'channels.channel.updated' && payload.action === 'members_changed' && payload.channel_id === state.activeChannelId) refreshActiveMessages();
          return;
        }
        if (topic.startsWith('channels.huddle.') && state.huddle?.id === payload.huddle_id) {
          const expectedHuddleId = state.huddle.id;
          api.huddles.get(orgId, expectedHuddleId).then((data) => {
            // Leaving can finish while this request is in flight. Never allow
            // a stale realtime refresh to resurrect the locally closed card.
            if (state.huddle?.id !== expectedHuddleId) return;
            // GP-402: like the 2 s poll, the call card (and its video tiles) is rebuilt only when who is in it or its settings changed.
            const changed = JSON.stringify([state.huddle.participants,state.huddle.settings]) !== JSON.stringify([data.huddle?.participants,data.huddle?.settings]);
            state.huddle = {...data.huddle, signaling:data.huddle?.signaling || state.huddle.signaling};
            if (state.huddle?.state === 'ended' || state.huddle?.participants?.some(item => item.user_id === currentUser.id && item.role === 'removed')) stopHuddleSession();
            else if (changed) renderHuddle();
          }).catch(() => {});
          return;
        }
        if (!payload.channel_id) return;
        if (payload.channel_id !== state.activeChannelId) {
          debouncedLoadChannels();
          return;
        }
        if (state.activeTab === 'files' && (topic.startsWith('channels.message.') || topic.startsWith('channels.resource.'))) {
          void refreshFilesTab();
        }
        if (topic.startsWith('channels.message.')) void refreshVisiblePins();
        if (payload.stub) {
          refreshActiveMessages();
          if (state.threadRootId) openThread(state.threadRootId, { silent: true });
          return;
        }
        const message = payload.message;
        if (!message) return;
        applyIncomingMessage(topic, message, payload);
        // Rehydrate viewer-specific saved/translation state. The realtime
        // envelope is shared by channel members and is intentionally not the
        // source of truth for personal preferences.
        if (message.translation) refreshActiveMessages();
      }, { onResync: () => { loadChannels(); refreshActiveMessages(); } });
    }

    function applyIncomingMessage(topic, message, payload){
      if (state.activeChannel?.type === "project" && message.metadata?.project_note === true) {
        projectNotesWorkspace?.refresh?.(); return;
      }
      const inThread = Boolean(message.parent_id);
      const inChannel = !inThread || message.metadata?.reply_broadcast === true;
      if (topic === 'channels.message.created' && inChannel) {
        if (message.metadata?.scheduled_message_id) state.scheduledMessages = state.scheduledMessages.filter(item => item.id !== message.metadata.scheduled_message_id);
        const existing = state.messages.findIndex((item) => item.id === message.id);
        if (existing >= 0) state.messages[existing] = message;
        else state.messages.push(message);
        renderMessages({ keepScroll: true });
        scheduleMarkRead();
      } else if (inChannel) {
        const index = state.messages.findIndex((item) => item.id === message.id);
        if (index >= 0) {
          state.messages[index] = message;
          renderMessages({ keepScroll: true });
        }
      }
      if (state.threadRootId && (message.parent_id === state.threadRootId || message.id === state.threadRootId)) {
        openThread(state.threadRootId, { silent: true });
      }
      if (inThread && message.parent_id !== state.threadRootId) {
        const rootIndex = state.messages.findIndex((item) => item.id === message.parent_id);
        if (rootIndex >= 0) refreshActiveMessages();
      }
      if (topic === 'channels.message.created') scheduleMarkRead(Number(message.seq) || 0);
    }

    function handleTypingEvent(payload){
      if (!features.typing || !payload.channel_id || !payload.user_id || payload.user_id === currentUser.id) return;
      const people = state.typing.get(payload.channel_id) || new Map();
      const expires = payload.expires_at ? Date.parse(payload.expires_at) : Date.now() + Math.min(Number(payload.expires_in_ms) || 6000,6000);
      if (payload.typing === false || expires <= Date.now()) people.delete(payload.user_id);
      else people.set(payload.user_id, {name:payload.user_name || 'Someone', expires});
      if (people.size) state.typing.set(payload.channel_id, people); else state.typing.delete(payload.channel_id);
      refreshTyping();
    }
    function typingNames(channelId){
      return [...(state.typing.get(channelId)?.values() || [])].filter(person => person.expires > Date.now()).map(person => person.name);
    }
    function refreshTyping(){
      if (state.destroyed) return;
      clearTimeout(state.typingExpiryTimer);
      let next = Infinity;
      for (const [channelId, people] of state.typing) {
        for (const [id, person] of people) { if (person.expires <= Date.now()) people.delete(id); else next = Math.min(next,person.expires); }
        if (!people.size) state.typing.delete(channelId);
      }
      sidebar.querySelectorAll('.fm-ch-side-row').forEach(row => {
        const names = features.typing ? typingNames(row.dataset.channelId) : [];
        row.classList.toggle('is-typing',names.length > 0);
        const indicator = row.querySelector('.fm-ch-side-typing');
        if (indicator) { const label = `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} typing`; indicator.title = label; indicator.setAttribute('aria-label',label); }
      });
      renderTyping();
      if (Number.isFinite(next)) state.typingExpiryTimer = setTimeout(refreshTyping,Math.max(1,next-Date.now()+20));
    }
    let typingChannel = '', typingLastSent = 0, typingIdleTimer = null;
    let typingRequests = Promise.resolve();
    function publishTyping(channelId, typing){
      typingRequests = typingRequests.catch(()=>{}).then(()=>api.typing?.note?.(orgId,channelId,typing)).catch(()=>{});
    }
    function stopTyping(){
      clearTimeout(typingIdleTimer);
      if (typingChannel) publishTyping(typingChannel,false);
      typingChannel = ''; typingLastSent = 0;
    }
    function bindTyping(editor){
      const channelId = state.activeChannelId;
      editor.addEventListener('input', () => {
        if (!features.typing || state.destroyed || channelId !== state.activeChannelId) return;
        if (!editor.value.trim()) { stopTyping(); return; }
        const now = Date.now();
        if (typingChannel !== channelId || now-typingLastSent >= 1500) {
          typingChannel = channelId; typingLastSent = now; publishTyping(channelId,true);
        }
        clearTimeout(typingIdleTimer); typingIdleTimer = setTimeout(stopTyping,2500);
      });
      editor.addEventListener('blur',stopTyping);
    }

    const debouncedLoadChannels = debounce(loadChannels, 800);

    // --- mark read -------------------------------------------------------------------

    let openedReadSnapshot = null;
    function scheduleMarkRead(openedSeq = 0){
      const channelId = state.activeChannelId;
      if (openedSeq > 0) openedReadSnapshot = { channelId, seq: Math.max(openedSeq, openedReadSnapshot?.channelId === channelId ? openedReadSnapshot.seq : 0) };
      clearTimeout(state.markReadTimer);
      state.markReadTimer = setTimeout(async () => {
        if (state.destroyed || state.activeChannelId !== channelId || state.view !== 'channel' || state.activeTab !== 'messages' || document.hidden || !document.hasFocus?.()) return;
        if (isMobileFull() && shell.classList.contains('fm-ch--mobile-list')) return;
        const listRect = list.getBoundingClientRect();
        if (!listRect.width || !listRect.height || listRect.bottom <= 0 || listRect.right <= 0 || listRect.top >= root.innerHeight || listRect.left >= root.innerWidth || getComputedStyle(list).visibility === 'hidden') return;
        // Opening the channel acknowledges its loaded snapshot, including replies
        // behind root rows. Later arrivals are handled by a fresh snapshot/event.
        let maxSeq = openedReadSnapshot?.channelId === channelId ? openedReadSnapshot.seq : 0;
        list.querySelectorAll('[data-message-id]').forEach((row) => {
          const rect = row.getBoundingClientRect();
          const visiblePixels = Math.min(rect.bottom, listRect.bottom) - Math.max(rect.top, listRect.top);
          if (visiblePixels < Math.min(24, Math.max(1, rect.height * .5))) return;
          const message = state.messages.find((item) => item.id === row.dataset.messageId);
          maxSeq = Math.max(maxSeq, Number(message?.seq) || 0);
        });
        const lastRead = Number(state.activeChannel?.unread?.last_read_seq ?? 0);
        if (maxSeq > lastRead || state.activeChannel?.unread?.manual_unread_seq != null) {
          try {
            await api.readState.markRead(orgId, channelId, maxSeq);
            if (openedReadSnapshot?.channelId === channelId && openedReadSnapshot.seq <= maxSeq) openedReadSnapshot = null;
            const candidates = [...state.channels, state.channelsById.get(channelId), state.activeChannel].filter(channel => channel?.id === channelId);
            for (const channel of candidates) {
              const cleared = Number(channel.message_seq || 0) <= maxSeq;
              channel.unread = { ...channel.unread, last_read_seq: Math.max(maxSeq, Number(channel.unread?.last_read_seq) || 0), manual_unread_seq: null, ...(cleared ? { unread_count:0, mention_count:0 } : {}) };
            }
            renderSidebar();
            await loadChannels();
          } catch (error) {}
        }
      }, 800);
    }
    const resumeChannelRead = () => { if (openedReadSnapshot?.channelId === state.activeChannelId) scheduleMarkRead(); };
    root.addEventListener('focus', resumeChannelRead);
    document.addEventListener('visibilitychange', resumeChannelRead);

    // --- sidebar ---------------------------------------------------------------------

    function channelIcon(channel){
      if (channel.type === 'private') return '<i class="fas fa-lock"></i>';
      if (channel.type === 'project') return '<i class="fas fa-diagram-project"></i>';
      if (channel.type === 'dm' || channel.type === 'group_dm') return '';
      return '<i class="fas fa-hashtag"></i>';
    }

    function hiddenChannelIds(){
      return new Set(state.collaborationPreferences.hidden_channel_ids || []);
    }
    async function setChannelHidden(channel, hidden){
      // Reload before merging so other preference changes are preserved.
      const current = await api.preferences.collaboration(orgId);
      const ids = new Set(current.preferences?.hidden_channel_ids || []);
      if (hidden) ids.add(channel.id); else ids.delete(channel.id);
      const result = await api.preferences.updateCollaboration(orgId, {hidden_channel_ids:[...ids]});
      state.collaborationPreferences = result.preferences;
      root.dispatchEvent(new CustomEvent('fm:channels-sidebar:changed', {detail:{orgId}}));
      renderSidebar();
    }
    const sidebarChanged = async event => {
      if (event.detail?.orgId !== orgId || state.destroyed) return;
      try { const result = await api.preferences.collaboration(orgId); state.collaborationPreferences = result.preferences; await loadChannels(); } catch (_) {}
    };
    root.addEventListener('fm:channels-sidebar:changed', sidebarChanged);

    function sideItem(channel){
      if(channel._shared){
        const row=el('div','fm-ch-side-row');row.dataset.channelId=channel.id;
        const button=el('button',`fm-ch-side-item${sharedConversation?.channelId===channel.id?' active':''}`,`<span class="fm-ch-hash"><i class="fas fa-hashtag" aria-hidden="true"></i></span><span class="fm-ch-side-label">${esc(channel.name)}${channelSharing.badge(channel)}</span>`);
        button.type='button';button.onclick=()=>openSharedConversation(channel);row.append(button);return row;
      }
      const unread = channel.unread || {};
      const unreadCount = Math.max(0, Math.floor(Number(unread.unread_count) || 0));
      const member = (channel.members || []).find(person => person.id === currentUser.id);
      const muted = member?.notify_level === 'muted';
      const row = el('div', `fm-ch-side-row${muted ? ' muted' : ''}`); row.dataset.channelId = channel.id;
      const item = el('button', `fm-ch-side-item${!sharedConversation && channel.id === state.activeChannelId && state.view === 'channel' ? ' active' : ''}${unread.unread_count ? ' unread' : ''}`);
      item.type = 'button';
      const isDm = channel.type === 'dm' || channel.type === 'group_dm';
      const label = channel.display_name || channel.name || 'untitled';
      const peer = channel.assistant_dm ? {id:'agent_assistant',name:label} : (channel.members || []).find(person => person.id !== currentUser.id) || {name:label};
      item.innerHTML = `${isDm
        ? `<span class="fm-ch-presence-avatar">${avatarHtml(peer, 'sm')}${channel.type === 'dm' && !channel.assistant_dm ? onlineDot(peer.id, true) : ''}</span>`
        : `<span class="fm-ch-hash">${channelIcon(channel)}</span>`}
        <span class="fm-ch-side-label">${esc(label)}</span>
        ${muted ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" role="img" aria-label="Muted"><path d="m3 3 18 18M9 5a6 6 0 0 1 9 5v4M6 6v8l-2 3h13M10 21h4"/></svg>' : ''}
        ${unreadCount ? `<span class="fm-ch-badge" aria-label="${unreadCount} unread message${unreadCount === 1 ? '' : 's'}" title="${unreadCount} unread message${unreadCount === 1 ? '' : 's'}">${unreadCount}</span>` : ''}`;
      item.querySelector('.fm-ch-side-label')?.insertAdjacentHTML('beforeend',channelSharing?.badge(channel)||'');
      item.addEventListener('click', () => setChannel(channel.id));
      const actions = el('div', 'fm-ch-side-actions');
      const more = el('button', '', '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>');
      const hide = el('button', '', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9 5.4A11 11 0 0 1 12 5c6 0 10 7 10 7a18 18 0 0 1-4 4M6 6a22 22 0 0 0-4 6s4 7 10 7a12 12 0 0 0 5-1"/></svg>');
      more.type = hide.type = 'button';
      more.title = `More options for ${label}`; more.setAttribute('aria-label', more.title); more.setAttribute('aria-haspopup', 'menu');
      hide.title = `Hide ${label}`; hide.setAttribute('aria-label', hide.title);
      hide.onclick = async () => { hide.disabled = true; try { await setChannelHidden(channel, true); } catch (error) { hide.disabled = false; showError(error); } };
      more.onclick = () => {
        const pop = showPopover(more, pop => {
          pop.classList.add('fm-ch-message-menu'); pop.setAttribute('role', 'menu'); pop.setAttribute('aria-label', `Options for ${label}`);
          const commands = [
            [muted ? 'Unmute' : 'Mute', async () => {
              await api.channels.setNotifyLevel(orgId, channel.id, currentUser.id, muted ? (state.collaborationPreferences.default_notify_level === 'all' ? 'all' : 'mentions') : 'muted');
              root.dispatchEvent(new CustomEvent('fm:channels-sidebar:changed', {detail:{orgId}}));
            }],
            ['Open in split view', async () => {
              if (options.onOpenChannel) options.onOpenChannel(channel.id, {windowMode:'docked'});
              else if (root.FirstMateChannelsOverlay?.open) root.FirstMateChannelsOverlay.open(channel.id, {windowMode:'docked'});
              else throw new Error('Split view is available from the FirstMate workspace.');
            }],
            ['Mark as read', async () => {
              await api.readState.markRead(orgId, channel.id, Number(channel.message_seq || 0));
              channel.unread = {...unread, last_read_seq:Number(channel.message_seq || 0), unread_count:0, mention_count:0};
              root.dispatchEvent(new CustomEvent('fm:channels-sidebar:changed', {detail:{orgId}})); renderSidebar();
            }]
          ];
          if (channel.can_manage && ['public','private'].includes(channel.type) && window.FirstMateSharing) commands.unshift(['Share', () => window.FirstMateSharing.openChannel({orgId,channel})]);
          if (channel.type === 'project' && cleanText(channel.project_id)) commands.unshift(['Open project', () => openChannelProject(channel)]);
          for (const [title, run] of commands) {
            const action = el('button', '', esc(title)); action.type = 'button'; action.setAttribute('role', 'menuitem');
            action.disabled = title === 'Open in split view' && !options.onOpenChannel && !root.FirstMateChannelsOverlay?.open;
            action.onclick = async () => { closePopover(); more.focus(); try { await run(); } catch (error) { showError(error); } }; pop.append(action);
          }
          pop.addEventListener('keydown', event => {
            const buttons = [...pop.querySelectorAll('button')]; const index = buttons.indexOf(document.activeElement);
            if (event.key === 'Escape') { event.preventDefault(); closePopover(); more.focus(); }
            if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
              event.preventDefault(); buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus();
            }
          });
        });
        if (pop.showPopover) { pop.popover = 'manual'; pop.style.margin = '0'; pop.style.bottom = 'auto'; pop.style.right = 'auto'; pop.showPopover(); }
        pop.querySelector('button')?.focus();
      };
      const indicator = el('span','fm-ch-side-typing','<span></span><span></span><span></span>'); indicator.setAttribute('role','img');
      item.prepend(indicator); row.classList.toggle('is-typing', features.typing && typingNames(channel.id).length > 0);
      const typingLabel = typingNames(channel.id).join(', ') + ' typing'; indicator.title=typingLabel; indicator.setAttribute('aria-label',typingLabel);
      actions.append(more, hide); row.append(item, actions); return row;
    }

    // GP-402: the sidebar is reconciled, not cleared. A row is kept while what it draws is unchanged (presence dots and
    // typing are updated in place elsewhere), so a channel event that changes one unread badge rebuilds that row only
    // and an open "More options" menu on any other row stays open.
    function sideItemKey(channel){
      if (channel._shared) return unsignedKey(['shared', channel.id, channel.name, sharedConversation?.channelId === channel.id, channelSharing?.badge(channel) || '']);
      const member = (channel.members || []).find(person => person.id === currentUser.id);
      const label = channel.display_name || channel.name || 'untitled';
      const peer = channel.assistant_dm ? {id:'agent_assistant',name:label} : (channel.members || []).find(person => person.id !== currentUser.id) || {name:label};
      const avatar = channel.type === 'dm' || channel.type === 'group_dm' ? avatarHtml(peer, 'sm').replace(/\?[^"]*"/g, '"') : '';
      return unsignedKey([channel.id, channel.type, label, avatar, peer.id, channel.assistant_dm, channel.can_manage, channel.project_id, channel.message_seq, channel.unread?.unread_count, member?.notify_level,
        state.collaborationPreferences?.default_notify_level, !sharedConversation && channel.id === state.activeChannelId && state.view === 'channel', channelIcon(channel), channelSharing?.badge(channel) || '']);
    }
    function keptSideItem(existing, channel){
      const key = sideItemKey(channel);
      const row = existing.get(channel.id);
      if (row && row._rowKey === key) return row;
      const fresh = sideItem(channel); fresh._rowKey = key; return fresh;
    }

    function renderSidebar(){
      if (mode === 'embedded') return;
      const existingTop = existingRows(sidebar);
      const nextTop = [];
      const assigned = new Set(state.sidebarSections.flatMap((section) => section.channel_ids || []));
      const starredSection = state.sidebarSections.find((section) => section.id === 'starred');
      const customSections = state.sidebarSections.filter((section) => section.id !== 'starred');
      const groups = [
        ...(starredSection ? [{
          key:'custom:starred',
          title:(globalThis.PlatformLanguage?.text("channels-ui","m_239e04fad247dd","Starred") ?? "Starred"),
          icon:'fa-star',
          filter:(channel) => (starredSection.channel_ids || []).includes(channel.id),
          add:null
        }] : []),
        ...customSections.map((section) => ({
          key:`custom:${section.id}`,
          title:section.label,
          filter:(channel) => (section.channel_ids || []).includes(channel.id),
          add:null
        })),
        { key: 'channels', title: (globalThis.PlatformLanguage?.text("channels-ui","m_dc8b4f6c066b30","Channels") ?? "Channels"), filter: (channel) => !assigned.has(channel.id) && (channel.type === 'public' || channel.type === 'private'), add: features.channelCreate ? () => openCreateChannelModal() : null },
        ...(features.dms ? [{ key: 'dms', title: (globalThis.PlatformLanguage?.text("channels-ui","m_f304f7d46421ed","Direct messages") ?? "Direct messages"), filter: (channel) => !assigned.has(channel.id) && (channel.type === 'dm' || channel.type === 'group_dm'), add: () => openNewDmModal() }] : []),
        { key: 'projects', title: (globalThis.PlatformLanguage?.text("channels-ui","m_c53bfe8bfab030","Project messages") ?? "Project messages"), filter: (channel) => !assigned.has(channel.id) && channel.type === 'project', add: null }
      ];

      const hiddenForKey = state.channels.filter(channel => hiddenChannelIds().has(channel.id));
      nextTop.push(keptNode(existingTop, `quick|${mode}|${state.view}|${hiddenForKey.map(channel => `${channel.id}:${channel.display_name || channel.name}`).join(',')}`, () => {
      const quick = el('div', 'fm-ch-quick');
      const quickItems = [
        ['discover','Browse channels','fa-hashtag',() => openChannelDirectory().catch(showError)],
        ...(features.saved ? [['saved', 'Later', 'fa-bookmark', openSavedView]] : [])
      ];
      if (mode !== 'embedded' && root.FirstMateAppSettings) quickItems.push(['settings', root.PlatformLanguage?.text?.('channels-ui', 'settings', 'Settings') ?? 'Settings', 'fa-gear', () => root.FirstMateAppSettings.open('channels', '', { orgId }).catch(showError)]);
      for (const [view, label, icon, handler] of quickItems) {
        const item = el('button', `fm-ch-side-item${state.view === view ? ' active' : ''}`, `<span class="fm-ch-hash"><i class="fas ${icon}"></i></span><span class="fm-ch-side-label">${label}</span>`);
        item.setAttribute('aria-label', label);
        item.addEventListener('click', mode === 'list' && view !== 'settings' && typeof options.onOpenView === 'function'
          ? () => options.onOpenView(view)
          : handler);
        quick.appendChild(item);
      }
      if (mode === 'full' && features.attention) {
        const sections = el('button', 'fm-ch-side-item', `<span class="fm-ch-hash"><i class="fas fa-layer-group"></i></span><span class="fm-ch-side-label">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_49091612e47337","Edit sections") ?? "Edit sections")}</span>`);
        sections.addEventListener('click', openSidebarSectionsModal);
        quick.appendChild(sections);
      }
      const hidden = state.channels.filter(channel => hiddenChannelIds().has(channel.id));
      if (hidden.length) {
        const manage = el('button', 'fm-ch-side-item', `Hidden conversations (${hidden.length})`);
        manage.onclick = () => showModal('Hidden conversations', (body, close) => {
          body.append(el('p', '', 'Hidden only from your sidebar. You remain a member and can restore them here.'));
          for (const channel of hidden) {
            const restore = el('button', 'fm-ch-btn', `Show ${esc(channel.display_name || channel.name || 'conversation')}`);
            restore.onclick = async () => { restore.disabled = true; try { await setChannelHidden(channel, false); close(); } catch (error) { restore.disabled = false; showError(error); } };
            body.append(restore);
          }
        });
        quick.append(manage);
      }
      return quick;
      }));

      for (const group of groups) {
        const channels = state.channels.filter(channel => !hiddenChannelIds().has(channel.id) && group.filter(channel) && (!channelSharing || channelSharing.matches(channel)));
        if (!channels.length && !group.add && group.key !== 'channels') continue;
        const collapsed = state.collapsedGroups.has(group.key);
        // Channels keeps the overall channel count when conversations are moved
        // into Starred or custom sections. Hidden conversations stay excluded.
        const unreadChannels = group.key === 'channels'
          ? state.channels.filter(channel => !hiddenChannelIds().has(channel.id) && (channel.type === 'public' || channel.type === 'private') && (!channelSharing || channelSharing.matches(channel)))
          : channels;
        const unreadCount = unreadChannels.reduce((sum, channel) => sum + Math.max(0, Math.floor(Number(channel.unread?.unread_count) || 0)), 0);
        const section = keptNode(existingTop, `section|${group.key}`, () => { const node = el('div', 'fm-ch-side-section'); node.dataset.chSection = group.key; node._items = el('div', 'fm-ch-side-items'); return node; });
        section.classList.toggle('collapsed', collapsed);
        nextTop.push(section);
        const items = section._items;
        items.hidden = collapsed;
        const sectionExisting = existingRows(section);
        const head = keptNode(sectionExisting, `head|${collapsed}|${unreadCount}|${group.title}|${group.icon || ''}|${group.add ? 1 : 0}`, () => {
        const head = el('div', 'fm-ch-side-head');
        const title = el('span', 'fm-ch-side-title', `${group.icon ? `<i class="fas ${group.icon}" aria-hidden="true"></i> ` : ''}${esc(group.title)}`);
        const toggle = el('button', 'fm-ch-side-toggle', '<i class="fas fa-chevron-down" aria-hidden="true"></i>');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        toggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${group.title}`);
        const toggleGroup = () => {
          if (state.collapsedGroups.has(group.key)) state.collapsedGroups.delete(group.key);
          else state.collapsedGroups.add(group.key);
          try {
            root.localStorage?.setItem?.(collapsedGroupsStorageKey, JSON.stringify([...state.collapsedGroups]));
          } catch (_) {}
          renderSidebar();
        };
        head.addEventListener('click', toggleGroup);
        head.appendChild(title);
        if (unreadCount) {
          const badge = el('span', 'fm-ch-group-badge', unreadCount);
          badge.setAttribute('aria-label', `${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'} in ${group.title}`);
          head.appendChild(badge);
        }
        if (group.add) {
          const addBtn = el('button', 'fm-ch-side-add', '+');
          addBtn.title = group.key === 'dms' ? 'New direct message' : 'Create a channel';
          addBtn.setAttribute('aria-label', addBtn.title);
          addBtn.dataset.chAdd = group.key;
          addBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            group.add();
          });
          head.appendChild(addBtn);
        }
        head.appendChild(toggle);
        return head;
        });
        reconcileChildren(section, [head, items]);
        const itemsExisting = new Map([...items.children].filter(row => row.dataset.channelId && row._rowKey).map(row => [row.dataset.channelId, row]));
        reconcileChildren(items, channels.map(channel => keptSideItem(itemsExisting, channel)));
      }
      reconcileChildren(sidebar, nextTop);
    }

    // --- header ------------------------------------------------------------------------

    function renderHeader(){
      // GP-402: a channel refresh that changes nothing the header draws leaves it (and an open menu in it) alone.
      const channelNow = state.activeChannel;
      const starredNow = state.sidebarSections.find((section) => section.id === 'starred')?.channel_ids?.includes(channelNow?.id);
      const headerKey = JSON.stringify([mode, state.view, state.searchQuery, isMobileFull(), channelNow && [channelNow.id, channelNow.type, channelNow.display_name, channelNow.name, channelNow.topic, channelNow.project_id, channelNow.can_manage, channelNow.is_member, channelNow.member_count, translatedChannels.get(channelNow.id), starredNow]]);
      if (header._headerKey === headerKey && header.isConnected) return;
      header._headerKey = headerKey;
      header.innerHTML = '';
      if (externalHeaderActions) externalHeaderActions.replaceChildren();
      // Embedded surfaces (project notes and the like) supply their own
      // heading — repeating the channel/project name here is duplication.
      if (mode === 'embedded') {
        header.style.display = 'none';
        return;
      }
      header.style.display = options.compactHeader && externalHeaderActions ? 'none' : '';
      if (isMobileFull()) {
        const back = el('button', 'fm-ch-mobile-back', '<i class="fas fa-chevron-left"></i>');
        back.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("channels-ui","m_ee38d534903602","Back to channels") ?? "Back to channels"));
        back.addEventListener('click', showMobileList);
        header.appendChild(back);
      }
      const channel = state.activeChannel;
      if (state.view === 'saved') {
        header.append(el('div', 'fm-ch-header-title', '<i class="fas fa-bookmark"></i> Later'));
        return;
      }
      if (state.view === 'unreads') {
        header.append(el('div', 'fm-ch-header-title', '<i class="fas fa-inbox"></i> All Unreads'));
        const actions = el('div', 'fm-ch-header-actions');
        const markAll = el('button', 'fm-ch-btn', 'Mark all read');
        markAll.addEventListener('click', markAllReadWithUndo);
        actions.appendChild(markAll);
        (externalHeaderActions || header).appendChild(actions);
        return;
      }
      if (state.view === 'activity') {
        header.append(el('div', 'fm-ch-header-title', '<i class="fas fa-bell"></i> Activity'));
        const actions = el('div', 'fm-ch-header-actions');
        const markAll = el('button', 'fm-ch-btn', 'Mark all read');
        markAll.addEventListener('click', async () => {
          await api.activity.readAll?.(orgId);
          await openActivityView();
        });
        actions.appendChild(markAll);
        (externalHeaderActions || header).appendChild(actions);
        return;
      }
      if (state.view === 'threads') {
        header.append(el('div', 'fm-ch-header-title', '<i class="fas fa-comments"></i> Threads'));
        return;
      }
      if (state.view === 'search') {
        header.append(el('div', 'fm-ch-header-title', `Search: “${esc(state.searchQuery)}”`));
        return;
      }
      if (!channel) return;
      const icon = channelIcon(channel);
      if (!options.compactHeader) {
        const title = el('div', 'fm-ch-header-title', icon ? `${icon} ` : '');
        title.append(createChannelTitle(channel));
        header.appendChild(title);
        if (channel.topic) header.appendChild(el('div', 'fm-ch-header-topic', esc(channel.topic)));
        else header.appendChild(el('div', 'fm-ch-header-topic', ''));
      }

      const actions = el('div', 'fm-ch-header-actions');
      const addAction = (title, icon2, onClick) => {
        const button = el('button', 'fm-ch-icon-btn', icon2);
        button.title = title;
        button.setAttribute('aria-label', title);
        button.addEventListener('click', onClick);
        actions.appendChild(button);
        return button;
      };
      if (channel.type === 'project' && cleanText(channel.project_id)) {
        if (isMobileFull()) addAction('Open project', '<i class="fas fa-diagram-project"></i>', () => openChannelProject(channel));
        else {
          const more = addAction('More channel options', '<i class="fas fa-ellipsis"></i>', () => {
            showPopover(more, pop => {
              pop.classList.add('fm-ch-message-menu'); pop.setAttribute('role', 'menu');
              const open = el('button', '', '<i class="fas fa-diagram-project" aria-hidden="true"></i><span>Open project</span>');
              open.type = 'button'; open.setAttribute('role', 'menuitem');
              open.onclick = () => { closePopover(); more.focus(); openChannelProject(channel); };
              pop.append(open);
            });
          });
          more.setAttribute('aria-haspopup', 'menu');
        }
      }
      if (api.messages?.translate) {
        const enabled = translatedChannels.get(channel.id) === true;
        const translateAll = el('button',`fm-ch-icon-btn${enabled ? ' on' : ''}`,'<i class="fas fa-language" aria-hidden="true"></i>');
        translateAll.type = 'button';
        translateAll.setAttribute('aria-pressed',String(enabled));
        translateAll.title = enabled ? 'Show Originals' : 'Translate All';
        translateAll.setAttribute('aria-label', translateAll.title);
        translateAll.onclick = () => {
          translatedChannels.set(channel.id,!enabled);
          const messages = new Map([...state.messages,...(state.thread ? [state.thread.root,...state.thread.replies] : [])].filter(Boolean).map(message=>[message.id,message]));
          for (const message of messages.values()) {
            message._show_translation = !enabled;
            if (!enabled && message.translation?.available && !message.translation.cached_text) requestTranslation(message,true);
            replaceMessage(message,{inPlace:true});
          }
          renderHeader();
        };
        actions.append(translateAll);
      }
      if (features.attention) addAction('Conversation notifications', '<i class="fas fa-bell"></i>', openChannelNotificationModal);
      if (features.search && mode === 'full') addAction('Search messages', '<i class="fas fa-magnifying-glass"></i>', () => openSearchPrompt());
      if (features.ai) addAction('Ask FirstMate for a recap', '<i class="fas fa-wand-magic-sparkles"></i>', requestChannelRecap);
      if (api.sidebarSections?.save) {
        const starred = state.sidebarSections.find((section) => section.id === 'starred')?.channel_ids?.includes(channel.id);
        const starButton = addAction(starred ? 'Remove from Starred' : 'Add to Starred', `<i class="${starred ? 'fas' : 'far'} fa-star"></i>`, () => toggleStarredChannel(channel.id));
        starButton.classList.toggle('on', starred);
        starButton.setAttribute('aria-pressed', starred ? 'true' : 'false');
      }
      if (features.pins) addAction('Pinned messages', '<i class="fas fa-thumbtack"></i>', () => openPinsPanel());
      if (mode === 'full' && ['public', 'private'].includes(channel.type)) {
        if (!channel.is_member) {
          addAction('Join channel', '<i class="fas fa-user-plus"></i>', async () => {
            try { await api.channels.addMembers(orgId, channel.id, [currentUser.id]); await setChannel(channel.id); } catch (error) { showError(error); }
          });
        } else if (channel.name !== 'general') {
          addAction('Leave channel', '<i class="fas fa-arrow-right-from-bracket"></i>', async () => {
            try {
              await api.channels.removeMember(orgId, channel.id, currentUser.id);
              state.activeChannelId = '';
              await loadChannels();
            } catch (error) { showError(error); }
          });
        }
      }
      if (channel.type !== 'project') addAction(`People in channel (${channel.member_count || 0})`, '<i class="fas fa-user-group"></i>', () => openMembersModal().catch(showError));
      if (features.channelSettings && channel.can_manage && !['dm', 'group_dm', 'project'].includes(channel.type)) {
        addAction('Channel settings', '<i class="fas fa-gear"></i>', () => openChannelSettingsModal());
      }
      if (features.huddles) addAction('Start or join huddle', '<i class="fas fa-headphones"></i>', () => openHuddleStartModal());
      // On phones a row of icon actions crowds the title out of the header;
      // collapse them into a single kebab menu with labeled entries.
      if (isMobileFull() && actions.children.length > 1) {
        const wrap = el('div', 'fm-ch-header-actions fm-ch-header-actions--menu-wrap');
        const kebab = el('button', 'fm-ch-icon-btn', '<i class="fas fa-ellipsis-vertical"></i>');
        kebab.title = (globalThis.PlatformLanguage?.text("channels-ui","m_6131de4ee6c3cf","Conversation actions") ?? "Conversation actions");
        const menu = el('div', 'fm-ch-header-menu');
        [...actions.children].forEach((source) => {
          const item = el('button', 'fm-ch-header-menu-item',
            `${source.querySelector('i')?.outerHTML || ''}<span>${esc(source.title || (globalThis.PlatformLanguage?.text("channels-ui","m_1561bf1f3d2922","Action") ?? "Action"))}</span>`);
          item.addEventListener('click', (event) => {
            event.stopPropagation();
            menu.classList.remove('open');
            source.click();
          });
          menu.appendChild(item);
        });
        kebab.addEventListener('click', (event) => {
          event.stopPropagation();
          menu.classList.toggle('open');
        });
        actions.style.display = 'none';
        wrap.append(kebab, menu, actions);
        header.appendChild(wrap);
        return;
      }
      (externalHeaderActions || header).appendChild(actions);
    }

    async function toggleStarredChannel(channelId){
      const existing = state.sidebarSections.find((section) => section.id === 'starred');
      const channelIds = new Set(existing?.channel_ids || []);
      const removing = channelIds.has(channelId);
      if (removing) channelIds.delete(channelId);
      else channelIds.add(channelId);
      const nextSection = {
        id:'starred',
        label:(globalThis.PlatformLanguage?.text("channels-ui","m_239e04fad247dd","Starred") ?? "Starred"),
        position:0,
        collapsed:false,
        channel_ids:[...channelIds]
      };
      try {
        const result = await api.sidebarSections.save(orgId, 'starred', nextSection);
        const saved = result?.section || nextSection;
        state.sidebarSections = [
          saved,
          ...state.sidebarSections.filter((section) => section.id !== 'starred')
        ];
        renderHeader();
        renderSidebar();
        root.dispatchEvent(new CustomEvent('fm:channels-sidebar-sections-updated', {
          detail:{ source:container }
        }));
        root.Portal?.ui?.showToast?.(
          removing ? 'Removed from Starred' : 'Added to Starred',
          removing ? 'The conversation is back in its regular section.' : 'The conversation now appears at the top of Channels.',
          true
        );
      } catch (error) {
        showError(error);
      }
    }

    async function requestChannelRecap(){
      try {
        if (!root.PlatformAssistant?.openChannelConversation) throw new Error('FirstMate Assistant is still loading. Please try again.');
        await root.PlatformAssistant.openChannelConversation({ orgId, channelId:state.activeChannelId });
      } catch (error) { showError(error); }
    }

    function openChannelNotificationModal(){
      const current = state.activeChannel?.members?.find((member) => member.id === currentUser.id)?.notify_level
        || state.collaborationPreferences.default_notify_level
        || 'mentions';
      showModal('Conversation notifications', (body) => {
        const choices = el('div', 'fm-ch-choice-list');
        choices.setAttribute('role','radiogroup'); choices.setAttribute('aria-label','Notify me about');
        for (const [value, title, description, icon] of [
          ['all','All new messages','Every message sent to this conversation.','fa-comments'],
          ['mentions','Mentions and replies','Messages that mention you and replies to your threads.','fa-at'],
          ['muted','Nothing','Mute notifications for this conversation.','fa-bell-slash']
        ]) {
          const choice = el('button','fm-ch-choice',`<i class="fas ${icon}" aria-hidden="true"></i><span><strong>${title}</strong><small>${description}</small></span>`);
          choice.type='button'; choice.dataset.notifyLevel=value; choice.setAttribute('role','radio');
          choice.setAttribute('aria-checked',String(value===current)); choice.tabIndex=value===current?0:-1;
          const select=()=>{ for(const node of choices.children){node.setAttribute('aria-checked',String(node===choice));node.tabIndex=node===choice?0:-1;} };
          choice.addEventListener('click',select);
          choice.addEventListener('keydown',event=>{
            if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
            event.preventDefault(); const nodes=[...choices.children], index=nodes.indexOf(choice);
            const next=event.key==='Home'?0:event.key==='End'?nodes.length-1:(index+(['ArrowDown','ArrowRight'].includes(event.key)?1:-1)+nodes.length)%nodes.length;
            nodes[next].click();nodes[next].focus();
          });
          choices.append(choice);
        }
        body.append(el('p','','Choose which activity you want to hear about.'),choices);
      }, [{ label:(globalThis.PlatformLanguage?.text("channels-ui","m_5bab3e72de1ebf","Save") ?? "Save"), primary:true, onClick:async (close, body) => {
        try {
          const level = body.querySelector('[data-notify-level][aria-checked=true]')?.dataset.notifyLevel || 'mentions';
          await api.channels.setNotifyLevel(orgId, state.activeChannelId, currentUser.id, level);
          const member = state.activeChannel?.members?.find((item) => item.id === currentUser.id);
          if (member) member.notify_level = level;
          close();
        } catch (error) { showError(error); }
      } }]);
    }

    function openWorkflowShortcuts(){
      showModal('Workflow shortcuts', (body, close) => {
        const latest = [...state.messages].reverse().find((message) => !message.deleted_at && message.kind !== 'system');
        const shortcuts = el('div', 'fm-ch-workflow-list');
        const todo = el('button', 'fm-ch-resource', `<span class="fm-ch-resource-icon"><i class="fas fa-square-check"></i></span><span class="fm-ch-resource-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_cf158e3d6b6368","Create To Do from latest message") ?? "Create To Do from latest message")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_95f15902640767","Keep the channel and project context attached.") ?? "Keep the channel and project context attached.")}</span></span>`);
        todo.disabled = !latest;
        todo.addEventListener('click', () => {
          close();
          if (latest) openCreateTodoModal(latest);
        });
        const recap = el('button', 'fm-ch-resource', `<span class="fm-ch-resource-icon"><i class="fas fa-wand-magic-sparkles"></i></span><span class="fm-ch-resource-copy"><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_7c97c63718af8a","Generate a channel recap") ?? "Generate a channel recap")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_1d0527c667a73b","Ask FirstMate for decisions and action items.") ?? "Ask FirstMate for decisions and action items.")}</span></span>`);
        recap.addEventListener('click', () => {
          close();
          requestChannelRecap();
        });
        shortcuts.append(todo, recap);
        body.appendChild(shortcuts);
      });
    }

    let projectNotesWorkspace = null;
    function renderTabs(){
      if ((!features.resources && !state.activeChannel?.separate_notes) || mode === 'embedded' || state.view !== 'channel' || !state.activeChannel) {
        tabsBar.innerHTML = ''; tabsBar._tabsKey = '';
        tabsBar.hidden = true;
        return;
      }
      tabsBar.hidden = false;
      const tabs = [...(state.tabs.length ? state.tabs : [
        { id:'messages', kind:'messages', label:(globalThis.PlatformLanguage?.text("channels-ui","m_820b9cb136d6ed","Messages") ?? "Messages") },
        { id:'files', kind:'files', label:(globalThis.PlatformLanguage?.text("channels-ui","m_357a58f2b3675d","Files") ?? "Files") },
        { id:'todos', kind:'todos', label:(globalThis.PlatformLanguage?.text("channels-ui","m_4bec39f8fa90dd","To Dos") ?? "To Dos") },
        { id:'pins', kind:'pins', label:(globalThis.PlatformLanguage?.text("channels-ui","m_576cd53c8d929f","Pins") ?? "Pins") }
      ])
      ];
      if (state.activeChannel.separate_notes && !tabs.some(tab => tab.kind === 'notes')) tabs.splice(1, 0, {id:'notes',kind:'notes',label:'Notes'});
      const seen = new Set();
      const drawn = [];
      for (const tab of tabs) {
        const originalKind = cleanText(tab.kind || tab.id);
        const kind = originalKind === 'documents' ? 'files' : originalKind;
        if (kind === 'files' && seen.has(kind)) continue;
        seen.add(kind);
        drawn.push({ kind, label: kind === 'files' ? 'Files' : tab.label || kind });
      }
      // GP-402: a refresh that finds the same tabs leaves the bar alone.
      const key = JSON.stringify([state.activeTab, drawn]);
      if (tabsBar._tabsKey === key && tabsBar.childElementCount) return;
      tabsBar._tabsKey = key;
      tabsBar.innerHTML = '';
      for (const { kind, label } of drawn) {
        const button = el('button', `fm-ch-tab${state.activeTab === kind ? ' active' : ''}`, esc(label));
        button.type = 'button';
        button.addEventListener('click', () => openChannelTab(kind));
        tabsBar.appendChild(button);
      }
    }

    async function openChannelTab(kind){
      projectNotesWorkspace?.destroy(); projectNotesWorkspace = null;
      state.activeTab = kind === 'documents' ? 'files' : cleanText(kind) || 'messages';
      const channelId = state.activeChannelId, activeTab = state.activeTab;
      renderTabs();
      if (state.activeTab === 'messages') {
        renderMessages();
        renderComposer();
        return;
      }
      composer.innerHTML = '';
      typingBar.textContent = '';
      if (state.activeTab === 'notes' && state.activeChannel?.separate_notes) {
        list.replaceChildren();
        const project = {id:state.activeChannel.project_id, title:state.activeChannel.display_name};
        projectNotesWorkspace = root.Portal.ProjectNotes.mount(list,{project,channelId});
        return;
      }
      if (state.activeTab === 'pins') {
        const data = await api.pins.list(orgId, state.activeChannelId).catch((error) => ({ error }));
        if (state.destroyed || state.activeChannelId !== channelId || state.activeTab !== activeTab) return;
        if (data.error) return showError(data.error);
        renderResourceLikeMessages(data.messages || []);
        return;
      }
      list.innerHTML = `<div class="fm-ch-empty"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_c5b83d77acbf15"," Loading resources...") ?? " Loading resources...")}</div>`;
      try {
        const type = state.activeTab === 'files' ? 'files'
          : state.activeTab === 'documents' ? 'documents'
            : state.activeTab === 'todos' ? 'todos'
              : state.activeTab === 'media' ? 'media'
                : state.activeTab;
        const data = await api.resources.list(orgId, channelId, { type });
        if (state.destroyed || state.activeChannelId !== channelId || state.activeTab !== activeTab) return;
        state.resources = data.resources || [];
        renderResources(state.resources, state.activeTab);
      } catch (error) {
        showError(error);
      }
    }

    function pinsEmptyState(){
      return el('div','fm-ch-pins-empty','<div class="fm-ch-pins-empty-icon" aria-hidden="true"><i class="fas fa-thumbtack"></i></div><h3>No pinned messages yet</h3><p>Easy access to all of your most important messages. Right-click on a message to pin it to the channel.</p>');
    }

    // GP-402: pins are reconciled like the message list; an unchanged pin keeps its node.
    function renderResourceLikeMessages(messages){
      if (!messages.length) {
        reconcileChildren(list, [keptNode(existingRows(list), 'pins-empty', pinsEmptyState)]);
        return;
      }
      let cards = list.querySelector(':scope > .fm-ch-pins-list');
      if (!cards || list.childElementCount !== 1) { cards = el('div','fm-ch-pins-list'); list.replaceChildren(cards); }
      const existing = existingRows(cards), context = `pins|${membersKey()}`;
      reconcileChildren(cards, messages.map(message => keptMessageRow(existing, message, { context })));
    }

    // GP-402: a realtime event reads the Files tab again without a spinner, and redraws it only when its files changed.
    async function refreshFilesTab(){
      const channelId = state.activeChannelId, activeTab = state.activeTab;
      if (activeTab !== 'files') return;
      try {
        const data = await api.resources.list(orgId, channelId, { type:'files' });
        if (state.destroyed || state.activeChannelId !== channelId || state.activeTab !== activeTab) return;
        const resources = data.resources || [];
        if (unsignedKey(resources) === unsignedKey(state.resources || [])) return;
        state.resources = resources;
        // GP-411: what differs is drawn, so its search, filters, scroll and size stay; the gallery is mounted again only
        // from or to the empty state.
        const files = state.filesGallery;
        if (resources.length && files && files.panel.parentNode === list && list.childElementCount === 1) {
          files.gallery.set(channelFilePhotos(resources));
          return;
        }
        const scrollTop = list.scrollTop;
        renderResources(resources, activeTab);
        list.scrollTop = scrollTop;
      } catch (_) {}
    }

    function resourceIcon(type){
      if (type === 'media') return 'fa-photo-film';
      if (type === 'document') return 'fa-file-lines';
      if (type === 'action_item') return 'fa-square-check';
      if (type === 'link') return 'fa-link';
      return 'fa-paperclip';
    }

    function channelFilePhotos(resources){
      return resources.map(entry=>{
        const item=entry.resource || {}, media=entry.resource_type==='media';
        return {...item,id:entry.resource_id,resource_type:entry.resource_type,media_id:media?entry.resource_id:undefined,
          src:media?api.mediaFileUrl(orgId,entry.resource_id):(item.url || item.file_url || ''),
          label:item.label || item.title || item.file_name || item.name || 'File',
          content_type:item.content_type || (media?'application/octet-stream':'application/pdf'),
          uploaded_at:item.uploaded_at || item.created_at || entry.created_at || item.updated_at,
          metadata:{...item.metadata,channel_resource_type:entry.resource_type,channel_resource_id:entry.resource_id}};
      });
    }

    function renderResources(resources, tabKind){
      state.filesGallery = null;
      list.innerHTML = '';
      if (!resources.length) {
        list.innerHTML = `<div class="fm-ch-empty">${((v0) => globalThis.PlatformLanguage?.htmlText("channels-ui","m_1d86dd5d32c030",`No ${v0} have been shared here yet.`,{v0}) ?? `No ${v0} have been shared here yet.`)(esc(tabKind))}</div>`;
        return;
      }
      if (tabKind === 'files') {
        if (!root.FirstMatePhotoGallery) {
          const channelId = state.activeChannelId;
          Promise.resolve(root.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/view-kinds/view-kinds.js','/libraries/view-kinds/photos.js','/libraries/view-kinds/photo-gallery.js'])).catch(()=>null).then(()=>{
            if (state.destroyed || state.activeChannelId !== channelId || state.activeTab !== 'files' || state.filesGallery) return;
            if (root.FirstMatePhotoGallery) renderResources(state.resources || resources, 'files');
            else list.replaceChildren(el('div','fm-ch-empty','The shared Files viewer could not load. Reload FirstMate to try again.'));
          });
          return;
        }
        const photos=channelFilePhotos(resources);
        const panel=el('div','fm-ch-files-gallery');list.append(panel);
        const gallery=root.FirstMatePhotoGallery.mount(panel,{
          orgId,photos,scope:{channel_id:state.activeChannelId},project:{id:'',title:state.activeChannel.display_name || state.activeChannel.name},
          types:true,receipts:true,select:false,layouts:['mosaic','list'],viewer:()=>({route:false}),quiet:true,counted:n=>n===1?(globalThis.PlatformLanguage?.text("feed_views","files_one","1 file") ?? "1 file"):(globalThis.PlatformLanguage?.text("feed_views","files_many","{count} files",{count:n.toLocaleString()}) ?? `${n.toLocaleString()} files`),
          empty:{icon:'fa-folder-open',title:globalThis.PlatformLanguage?.text("feed_views","photos_no_files","No files yet") ?? "No files yet"},
          open:(photo)=>{
            const metadata=photo.metadata || {};
            if(metadata.channel_resource_type!=='document' || photo.src) return false;
            const projectId=photo.project_id || state.activeChannel.project_id;
            if(projectId) return root.Portal?.navigation?.navigate?.({project:projectId,projectTab:'docs',document:metadata.channel_resource_id});
            if(photo.folder_id) return root.Portal?.navigation?.navigate?.({tab:'documents_studio',studioSection:'folder',studioFolder:photo.folder_id,studioDocument:metadata.channel_resource_id});
            return showError(new Error('This document has no preview link. Open its original message to access the document.'));
          }
        });
        state.filesGallery=gallery ? {gallery,panel} : null;
        return;
      }
      const grid = el('div', 'fm-ch-resource-grid');
      for (const entry of resources) {
        const resource = entry.resource || {};
        const type = cleanText(entry.resource_type);
        const title = cleanText(resource.label || resource.title || resource.file_name || resource.name || entry.display_note)
          || (type === 'action_item' ? 'To Do' : type === 'document' ? 'Document' : 'Media');
        const subtitle = cleanText(resource.status || resource.content_type || resource.updated_at || entry.source);
        const card = el(type === 'media' ? 'a' : 'div', 'fm-ch-resource');
        card.innerHTML = `<span class="fm-ch-resource-icon"><i class="fas ${resourceIcon(type)}"></i></span><span class="fm-ch-resource-copy"><strong>${esc(title)}</strong><span>${esc(subtitle)}</span></span>`;
        if (type === 'media' && entry.resource_id) {
          card.style.cursor = 'pointer';
          card.href = api.mediaFileUrl(orgId, entry.resource_id);
          card.target = '_blank'; card.rel = 'noopener';
        }
        grid.appendChild(card);
      }
      list.appendChild(grid);
    }

    function channelHuddleDefaults(channel = state.activeChannel){
      const settings = channel?.settings && typeof channel.settings === 'object' ? channel.settings : {};
      return {
        recordingEnabled:settings.huddle_recording_enabled !== false,
        recordVideo:settings.huddle_record_video !== false
      };
    }

    function openHuddleStartModal(){
      if (state.huddle) {
        renderHuddle();
        return;
      }
      const defaults = channelHuddleDefaults();
      showModal('Start or join huddle', (body) => {
        body.innerHTML = `
          <p style="margin:0;color:#667085;font-size:11.5px;line-height:1.5">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_7a57f0bd2cce89","Huddles begin audio-only. Anyone can turn on a camera or share a screen after joining.") ?? "Huddles begin audio-only. Anyone can turn on a camera or share a screen after joining.")}</p>
          ${String(features.recording ? `<div class="fm-ch-setting-group">
            <p>Recording runs in the starter’s browser. Keep that tab open until the recording is saved. You can use other tabs or apps while the huddle continues.</p>
            <strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_55e29000de24ef","Recording for this huddle") ?? "Recording for this huddle")}</strong>
            <p>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_4dda343a2c2609","These choices apply if this starts a new huddle. An existing huddle keeps the recording policy it started with.") ?? "These choices apply if this starts a new huddle. An existing huddle keeps the recording policy it started with.")}</p>
            <label class="fm-ch-check-row">
              <span><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_d6b91b318d8042","Record this huddle") ?? "Record this huddle")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_9aa73a62da062e","Everyone sees a recording indicator while retention is active.") ?? "Everyone sees a recording indicator while retention is active.")}</small></span>
              <input type="checkbox" data-huddle-record ${defaults.recordingEnabled && features.recording ? 'checked' : ''} ${features.recording ? '' : 'disabled'}>
            </label>
            <label class="fm-ch-check-row">
              <span><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_c0fafd4c71c164","Include video and shared screens") ?? "Include video and shared screens")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_4834f9fc9896d5","When off, the retained recording contains mixed audio only.") ?? "When off, the retained recording contains mixed audio only.")}</small></span>
              <input type="checkbox" data-huddle-record-video ${defaults.recordVideo && features.recordVideo ? 'checked' : ''}>
            </label>
          </div>` : '')}`;
        const record = body.querySelector('[data-huddle-record]');
        const video = body.querySelector('[data-huddle-record-video]');
        if (!record || !video) return;
        const sync = () => {
          video.disabled = !features.recordVideo || !record.checked;
          if (!record.checked) video.checked = false;
        };
        record.addEventListener('change', sync);
        sync();
      }, [
        { label:(globalThis.PlatformLanguage?.text("channels-ui","m_cbef679b21abb4","Cancel") ?? "Cancel"), onClick:(close) => close() },
        { label:(globalThis.PlatformLanguage?.text("channels-ui","m_dbfccd94e07ada","Start or join") ?? "Start or join"), primary:true, onClick:async (close, body) => {
          const recordingEnabled = Boolean(body.querySelector('[data-huddle-record]')?.checked) && features.recording;
          const recordVideo = recordingEnabled && Boolean(body.querySelector('[data-huddle-record-video]')?.checked) && features.recordVideo;
          close();
          await startHuddle({ recordingEnabled, recordVideo });
        } }
      ]);
    }

    async function startHuddle(recordingOptions = {}){
      if (!state.activeChannelId || !navigator.mediaDevices?.getUserMedia || !root.RTCPeerConnection) {
        return showError(new Error('Huddles are not supported in this browser.'));
      }
      const defaults = channelHuddleDefaults();
      const recordingEnabled = recordingOptions.recordingEnabled ?? (features.recording && defaults.recordingEnabled);
      const recordVideo = recordingOptions.recordVideo ?? (recordingEnabled && features.recordVideo && defaults.recordVideo);
      let stream = null;
      try {
        // Acquire permission before creating server state so a denied or
        // unavailable microphone cannot leave an empty active huddle behind.
        const micConstraints = { audio:{echoCancellation:true, noiseSuppression:state.huddleNoiseSuppression, autoGainControl:true}, video:false };
        stream = await (root.FirstMateMicAccess?.getStream(micConstraints, { purpose:'join the huddle' }) ?? navigator.mediaDevices.getUserMedia(micConstraints));
        const data = recordingOptions.huddleId ? await api.huddles.get(orgId, recordingOptions.huddleId) : await api.huddles.create(orgId, state.activeChannelId, {
          audio:true,
          video:true,
          recording_enabled:Boolean(recordingEnabled),
          record_video:Boolean(recordVideo)
        });
        if (data.huddle.state !== 'active') throw new Error('This huddle has ended.');
        state.huddle = (await api.huddles.join(orgId, data.huddle.id)).huddle;
        state.huddleStreams.push(stream);
        if (state.huddle.signaling?.mode === 'livekit') {
          await connectLiveKitHuddle(state.huddle.signaling, stream);
        } else {
          state.huddlePeerId = `${currentUser.id || 'guest'}_${root.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}`;
          state.huddleSignalCursor = 0;
        }
        startHuddleRecording();
        renderHuddle();
        const joinedId = state.huddle.id;
        state.huddlePoll = setInterval(async () => {
          try {
            const data = await api.huddles.get(orgId, joinedId);
            if (state.huddle?.id !== joinedId) return;
            const removed = data.huddle?.participants?.some(item => item.user_id === currentUser.id && item.role === 'removed');
            if (data.huddle?.state === 'ended' || removed) {
              stopHuddleSession();
              if (removed) showError(new Error('The host removed you from this call.'));
            } else {
              const changed = JSON.stringify([state.huddle.participants,state.huddle.settings]) !== JSON.stringify([data.huddle.participants,data.huddle.settings]);
              state.huddle = {...data.huddle, signaling:state.huddle.signaling};
              if (!state.huddle.settings?.recording_enabled) finishHuddleRecording(); else startHuddleRecording();
              if (changed) renderHuddle();
              else {
                const elapsed = Math.floor((Date.now() - new Date(state.huddle.started_at).getTime()) / 1000);
                const status = (state.huddleWindowRoot || main).querySelector('.fm-ch-huddle-status span');
                if (status) status.textContent = `${state.huddleLivekitRoom?.state || ([...state.huddlePeers.values()].some(peer => peer.connectionState === 'connected') ? 'Connected' : 'Waiting for connection')} · ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
              }
            }
          } catch (_) {}
        }, 2000);
        if (state.huddle.signaling?.mode !== 'livekit') {
          await sendHuddleSignal('hello', {});
          pollHuddleSignals();
        }
      } catch (error) {
        stream?.getTracks?.().forEach((track) => track.stop());
        if (state.huddle?.id) { api.huddles.leave(orgId, state.huddle.id).catch(() => {}); stopHuddleSession(); }
        showError(error);
      }
    }

    async function connectLiveKitHuddle(connection, stream){
      const LK = root.LivekitClient;
      if (!LK?.Room || !connection?.url || !connection?.token) {
        throw new Error('The production call client is unavailable.');
      }
      const room = new LK.Room({
        adaptiveStream:true,
        dynacast:true,
        disconnectOnPageLeave:true
      });
      const rememberTrack = (track, publication, participant) => {
        const mediaTrack = track?.mediaStreamTrack;
        if (!mediaTrack) return;
        mediaTrack._callSource = [LK.Track.Source.ScreenShare, LK.Track.Source.ScreenShareAudio].includes(publication?.source || track.source) ? 'screen' : track.kind === 'video' ? 'camera' : 'microphone';
        mediaTrack._callMuted = Boolean(track.isMuted);
        const peerId = cleanText(participant?.identity || participant?.sid || mediaTrack.id);
        const existing = state.huddleRemoteStreams.get(peerId) || new root.MediaStream();
        if (!existing.getTracks().some((item) => item.id === mediaTrack.id)) existing.addTrack(mediaTrack);
        state.huddleRemoteStreams.set(peerId, existing);
        addHuddleRecordingStream(existing);
        renderHuddle();
      };
      room.on(LK.RoomEvent.TrackSubscribed, rememberTrack);
      room.on(LK.RoomEvent.ActiveSpeakersChanged, participants => {state.huddleSpeakers=new Set(participants.map(person=>person.identity));updateHuddleSpeakers();});
      room.on(LK.RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
        const stream = state.huddleRemoteStreams.get(cleanText(participant?.identity || participant?.sid));
        if (stream && track?.mediaStreamTrack) stream.removeTrack(track.mediaStreamTrack);
        renderHuddle();
      });
      const updateTrackMute = publication => {
        if (publication?.track?.mediaStreamTrack) publication.track.mediaStreamTrack._callMuted = Boolean(publication.isMuted);
        renderHuddle();
      };
      room.on(LK.RoomEvent.TrackMuted, updateTrackMute);
      room.on(LK.RoomEvent.TrackUnmuted, updateTrackMute);
      room.on(LK.RoomEvent.DataReceived, (bytes, participant, _kind, topic) => {
        if (topic !== 'firstmate.reaction') return;
        try { showHuddleReaction(JSON.parse(new TextDecoder().decode(bytes)).emoji, participant?.name || 'Participant'); } catch (_) {}
      });
      room.on(LK.RoomEvent.ParticipantDisconnected, (participant) => {
        state.huddleRemoteStreams.delete(cleanText(participant?.identity || participant?.sid));
        renderHuddle();
      });
      room.on(LK.RoomEvent.Disconnected, () => {
        if (state.huddle && state.huddleLivekitRoom === room) stopHuddleSession();
      });
      await room.connect(connection.url, connection.token);
      state.huddleLivekitRoom = room;
      const audioTrack = stream?.getAudioTracks?.()[0];
      if (audioTrack) {
        await room.localParticipant.publishTrack(audioTrack, { source:LK.Track.Source.Microphone });
      } else {
        await room.localParticipant.setMicrophoneEnabled(true);
      }
    }

    function syncHuddleMediaState(patch){
      const huddleId = state.huddle?.id;
      if (!huddleId || !api.huddles.mediaState) return;
      const participant = state.huddle.participants?.find(person => person.user_id === currentUser.id);
      if (participant) Object.assign(participant, patch);
      renderHuddle();
      api.huddles.mediaState(orgId, huddleId, patch).then((data) => {
        if (state.huddle?.id !== huddleId) return;
        state.huddle = data.huddle || state.huddle;
        renderHuddle();
      }).catch(showError);
    }

    async function sendHuddleSignal(kind, payload, targetPeerId){
      if (!state.huddle?.id || !state.huddlePeerId) return;
      await api.huddles.signal(orgId, state.huddle.id, {
        sender_peer_id:state.huddlePeerId,
        ...(targetPeerId ? { target_peer_id:targetPeerId } : {}),
        kind,
        payload
      });
    }

    function closeHuddlePeer(peerId){
      state.huddlePeers.get(peerId)?.close?.();
      state.huddlePeers.delete(peerId);
      state.huddleRemoteStreams.delete(peerId);
      renderHuddle();
    }

    function ensureHuddlePeer(peerId){
      if (!peerId || peerId === state.huddlePeerId) return null;
      if (state.huddlePeers.has(peerId)) return state.huddlePeers.get(peerId);
      const iceServers = state.huddle?.signaling?.ice_servers || (Array.isArray(root.__APP?.webrtcIceServers) && root.__APP.webrtcIceServers.length
        ? root.__APP.webrtcIceServers
        : [{ urls:'stun:stun.l.google.com:19302' }]);
      const peer = new root.RTCPeerConnection({ iceServers });
      peer._makingOffer = false;
      peer._ignoreOffer = false;
      peer._settingRemoteAnswer = false;
      peer._pendingIce = [];
      peer.addEventListener('negotiationneeded', () => offerToHuddlePeer(peerId).catch(showError));
      // Reserve camera and screen slots at connection setup. replaceTrack then
      // switches media without racing a new SDP offer on each camera toggle.
      peer._mediaSenders = new Map(); peer._mediaSources = new Map();
      const initialSources = state.huddlePeerId.localeCompare(peerId) < 0 ? [['microphone','audio'], ['camera','video'], ['screen','video'], ['screen_audio','audio']] : [];
      for (const [source, kind] of initialSources) {
        const stream = state.huddleStreams.find(item => source.startsWith('screen') ? item._screen : source === 'camera' ? item._camera : !item._screen && !item._camera);
        const track = stream?.getTracks().find(item => item.kind === kind && item.readyState === 'live');
        const transceiver = peer.addTransceiver(track || kind, {direction:'sendrecv', ...(track ? {streams:[stream]} : {})});
        peer._mediaSenders.set(source, transceiver.sender); peer._mediaSources.set(transceiver, source);
      }
      peer.addEventListener('icecandidate', (event) => {
        if (event.candidate) sendHuddleSignal('ice', { candidate:event.candidate.toJSON?.() || event.candidate }, peerId).catch(() => {});
      });
      peer.addEventListener('track', (event) => {
        event.track._callSource = peer._mediaSources.get(event.transceiver) || ['microphone','camera','screen','screen_audio'][peer.getTransceivers().indexOf(event.transceiver)];
        const stream = state.huddleRemoteStreams.get(peerId) || new MediaStream();
        if (!stream.getTracks().some(track => track.id === event.track.id)) stream.addTrack(event.track);
        event.track.addEventListener('ended', () => { stream.removeTrack(event.track); renderHuddle(); });
        event.track.addEventListener('mute', renderHuddle);
        event.track.addEventListener('unmute', renderHuddle);
        state.huddleRemoteStreams.set(peerId, stream);
        addHuddleRecordingStream(stream);
        renderHuddle();
      });
      peer.addEventListener('connectionstatechange', () => {
        if (['failed', 'closed', 'disconnected'].includes(peer.connectionState)) closeHuddlePeer(peerId);
      });
      state.huddlePeers.set(peerId, peer);
      return peer;
    }

    async function offerToHuddlePeer(peerId){
      const peer = ensureHuddlePeer(peerId);
      if (!peer || peer._makingOffer || peer.signalingState !== 'stable') return;
      if (!peer.remoteDescription && state.huddlePeerId.localeCompare(peerId) > 0) return;
      try {
        peer._makingOffer = true;
        await peer.setLocalDescription();
        await sendHuddleSignal('offer', { description:peer.localDescription?.toJSON?.() || peer.localDescription }, peerId);
      } finally { peer._makingOffer = false; }
    }

    async function handleHuddleSignal(signal){
      const peerId = cleanText(signal.sender_peer_id);
      if (!peerId || peerId === state.huddlePeerId) return;
      const payload = signal.payload || {};
      if (signal.kind === 'bye') return closeHuddlePeer(peerId);
      if (signal.kind === 'reaction') return showHuddleReaction(payload.emoji, payload.name || 'Participant');
      if (signal.kind === 'hello') {
        ensureHuddlePeer(peerId);
        if (state.huddlePeerId.localeCompare(peerId) < 0) await offerToHuddlePeer(peerId);
        return;
      }
      const peer = ensureHuddlePeer(peerId);
      if (!peer) return;
      if (signal.kind === 'offer' || signal.kind === 'answer') {
        // Deterministic polite/impolite roles resolve simultaneous camera and
        // screen changes without both sides rejecting each other's SDP offer.
        const polite = state.huddlePeerId.localeCompare(peerId) > 0;
        const ready = !peer._makingOffer && (peer.signalingState === 'stable' || peer._settingRemoteAnswer);
        const collision = signal.kind === 'offer' && !ready;
        peer._ignoreOffer = !polite && collision;
        if (peer._ignoreOffer) { peer._pendingIce = []; return; }
        if (signal.kind === 'answer' && peer.signalingState !== 'have-local-offer') return;
        peer._settingRemoteAnswer = signal.kind === 'answer';
        try { await peer.setRemoteDescription(payload.description); }
        finally { peer._settingRemoteAnswer = false; }
        if (!peer._mediaSenders.size) {
          // The answerer adopts the offered transceivers. Pre-creating its own
          // would append duplicate m-lines instead of establishing duplex media.
          const transceivers = peer.getTransceivers();
          for (const [index, source] of ['microphone','camera','screen','screen_audio'].entries()) {
            const transceiver = transceivers[index]; if (!transceiver) continue;
            const stream = state.huddleStreams.find(item => source.startsWith('screen') ? item._screen : source === 'camera' ? item._camera : !item._screen && !item._camera);
            const kind = source === 'microphone' || source === 'screen_audio' ? 'audio' : 'video';
            const track = stream?.getTracks().find(item => item.kind === kind && item.readyState === 'live');
            transceiver.direction = 'sendrecv';
            await transceiver.sender.replaceTrack(track || null);
            peer._mediaSenders.set(source, transceiver.sender); peer._mediaSources.set(transceiver, source);
          }
        }
        for (const candidate of peer._pendingIce.splice(0)) await peer.addIceCandidate(candidate);
        if (signal.kind === 'offer') {
          await peer.setLocalDescription();
          await sendHuddleSignal('answer', { description:peer.localDescription?.toJSON?.() || peer.localDescription }, peerId);
        }
      } else if (signal.kind === 'ice' && payload.candidate) {
        if (peer._ignoreOffer) return;
        if (!peer.remoteDescription) peer._pendingIce.push(payload.candidate);
        else await peer.addIceCandidate(payload.candidate);
      }
    }

    async function pollHuddleSignals(){
      clearTimeout(state.huddleSignalTimer);
      if (!state.huddle?.id || !state.huddlePeerId) return;
      try {
        const data = await api.huddles.signals(orgId, state.huddle.id, state.huddlePeerId, state.huddleSignalCursor);
        state.huddleSignalCursor = Number(data.cursor || state.huddleSignalCursor);
        for (const signal of data.signals || []) {
          try { await handleHuddleSignal(signal); } catch (error) { console.warn('[FirstMateChannels] huddle signal failed', error); }
        }
        state.huddleSignalTimer = setTimeout(pollHuddleSignals, 750);
      } catch (_) {
        state.huddleSignalTimer = setTimeout(pollHuddleSignals, 2000);
      }
    }

    function addTracksToHuddlePeers(stream){
      addHuddleRecordingStream(stream);
      for (const peer of state.huddlePeers.values()) {
        for (const track of stream.getTracks()) {
          const source = stream._screen ? (track.kind === 'audio' ? 'screen_audio' : 'screen') : (track.kind === 'audio' ? 'microphone' : 'camera');
          peer._mediaSenders.get(source)?.replaceTrack(track).catch(showError);
        }
      }
    }

    function detachHuddleStream(stream){
      for (const peer of state.huddlePeers.values()) for (const sender of peer.getSenders()) {
        if (stream.getTracks().some(track => track.id === sender.track?.id)) sender.replaceTrack(null).catch(showError);
      }
      stream.getTracks().forEach(track => track.stop());
      state.huddleStreams = state.huddleStreams.filter(item => item !== stream);
    }

    function stopHuddleStreams(){
      for (const stream of state.huddleStreams) stream?.getTracks?.().forEach((track) => track.stop());
      state.huddleStreams = [];
    }

    function preferredHuddleRecordingType(video){
      const candidates = video
        ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
        : ['audio/webm;codecs=opus', 'audio/webm', 'video/webm;codecs=opus', 'video/webm'];
      return candidates.find((type) => root.MediaRecorder?.isTypeSupported?.(type)) || '';
    }

    function attachHuddleCompositeVideo(recording){
      if (!state.huddle?.settings?.record_video || !document.createElement('canvas').captureStream) return;
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const context = canvas.getContext('2d');
      const stream = canvas.captureStream(15);
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) recording.stream.addTrack(videoTrack);
      const draw = () => {
        if (recording.stopping) return;
        context.fillStyle = '#101828';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const videos = [...(state.huddleWindowRoot || main).querySelectorAll('.fm-ch-huddle video')].filter((video) => {
          const source = video.srcObject;
          return source?.getVideoTracks?.().some((track) => track.readyState === 'live') && video.readyState >= 2;
        });
        if (videos.length) {
          const columns = videos.length === 1 ? 1 : 2;
          const rows = Math.ceil(videos.length / columns);
          const cellWidth = canvas.width / columns;
          const cellHeight = canvas.height / rows;
          videos.slice(0, 6).forEach((video, index) => {
            const col = index % columns;
            const row = Math.floor(index / columns);
            const ratio = Math.min(cellWidth / Math.max(1, video.videoWidth), cellHeight / Math.max(1, video.videoHeight));
            const width = video.videoWidth * ratio;
            const height = video.videoHeight * ratio;
            context.drawImage(video, col * cellWidth + (cellWidth - width) / 2, row * cellHeight + (cellHeight - height) / 2, width, height);
          });
        } else {
          context.fillStyle = '#fff';
          context.font = '700 42px Arial';
          context.textAlign = 'center';
          context.fillText('FirstMate Huddle', canvas.width / 2, canvas.height / 2 - 15);
          context.fillStyle = '#98a2b3';
          context.font = '26px Arial';
          context.fillText('Audio-only conversation', canvas.width / 2, canvas.height / 2 + 35);
        }
        recording.animationFrame = root.requestAnimationFrame(draw);
      };
      recording.canvas = canvas;
      recording.canvasStream = stream;
      draw();
    }

    function addHuddleRecordingStream(stream){
      const recording = state.huddleRecording;
      if (!recording || recording.stopping || !stream?.getAudioTracks) return;
      const remote=[...state.huddleRemoteStreams].find(([,candidate])=>candidate===stream);
      const personId=remote ? (state.huddle?.participants || []).find(person=>remote[0]===person.user_id || remote[0].startsWith(person.user_id+'_'))?.user_id || remote[0] : currentUser.id;
      stream=audibleHuddleStream(stream,personId);
      for (const track of stream.getAudioTracks()) {
        if (recording.trackIds.has(track.id)) continue;
        recording.trackIds.add(track.id);
        if (recording.audioContext && recording.destination) {
          const sourceStream = new root.MediaStream([track]);
          const source = recording.audioContext.createMediaStreamSource(sourceStream);
          source.connect(recording.destination);
          recording.sources.push(source);
        } else {
          recording.stream.addTrack(track);
        }
      }
    }

    function startHuddleRecording(){
      if (!features.recording
        || !state.huddle?.settings?.recording_enabled
        || cleanText(state.huddle.started_by) !== cleanText(currentUser.id)
        || !root.MediaRecorder
        || !root.MediaStream
        || state.huddleRecording) return;
      try {
        const AudioContextType = root.AudioContext || root.webkitAudioContext;
        const audioContext = AudioContextType ? new AudioContextType() : null;
        const destination = audioContext?.createMediaStreamDestination?.() || null;
        const stream = destination?.stream || new root.MediaStream();
        const wantsVideo = state.huddle.settings?.record_video === true;
        const recording = {
          huddleId:state.huddle.id,
          channelId:state.activeChannelId,
          startedAt:Date.now(),
          stream,
          audioContext,
          destination,
          sources:[],
          trackIds:new Set(),
          chunks:[],
          stopping:false,
          video:wantsVideo,
          animationFrame:0,
          canvas:null,
          canvasStream:null
        };
        if (wantsVideo) attachHuddleCompositeVideo(recording);
        const mimeType = preferredHuddleRecordingType(wantsVideo);
        const recorder = new root.MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        recording.recorder = recorder;
        state.huddleRecording = recording;
        for (const localStream of state.huddleStreams) addHuddleRecordingStream(localStream);
        for (const remoteStream of state.huddleRemoteStreams.values()) addHuddleRecordingStream(remoteStream);
        recorder.addEventListener('dataavailable', (event) => {
          if (event.data?.size) recording.chunks.push(event.data);
        });
        recorder.start(1000);
        audioContext?.resume?.().catch(() => {});
      } catch (error) {
        state.huddleRecording = null;
        console.warn('[FirstMateChannels] huddle recording unavailable', error);
      }
    }

    function finishHuddleRecording(){
      const recording = state.huddleRecording;
      if (!recording || recording.stopping) return;
      recording.stopping = true;
      state.huddleRecording = null;
      if (recording.animationFrame) root.cancelAnimationFrame(recording.animationFrame);
      recording.canvasStream?.getTracks?.().forEach((track) => track.stop());
      const upload = async () => {
        state.huddleRecordingUploads++;
        try {
          await recording.audioContext?.close?.().catch(() => {});
          const type = recording.recorder.mimeType || 'audio/webm';
          const blob = new Blob(recording.chunks, { type });
          if (!blob.size) return;
          const stamp = new Date(recording.startedAt).toISOString().replace(/[:.]/g, '-');
          const file = new File([blob], `Huddle ${recording.video ? 'video' : 'audio'} recording ${stamp}.webm`, { type });
          const uploaded = await api.uploads.send(orgId, file, recording.channelId);
          await api.huddles.recording(orgId, recording.huddleId, uploaded.attachment.id);
          if (state.activeChannelId === recording.channelId) refreshActiveMessages();
          root.Portal?.ui?.showToast?.(
            (globalThis.PlatformLanguage?.text("channels-ui","m_e3cf1f291b77ca","Huddle recording saved") ?? "Huddle recording saved"),
            ((v0) => globalThis.PlatformLanguage?.text("channels-ui","m_b5fbd07409bba8",`The ${v0} recording is attached to the huddle conversation.`,{v0}) ?? `The ${v0} recording is attached to the huddle conversation.`)(recording.video ? 'video' : 'audio'),
            true
          );
        } catch (error) {
          showError(error);
        } finally { state.huddleRecordingUploads--; if(state.destroyed && !state.huddleRecordingUploads)root.removeEventListener("beforeunload",protectRecording); }
      };
      if (recording.recorder.state === 'inactive') {
        void upload();
        return;
      }
      recording.recorder.addEventListener('stop', () => { void upload(); }, { once:true });
      recording.recorder.stop();
    }

    function stopHuddleSession(){
      const hadCall = Boolean(state.huddle);
      if (state.huddleFullscreen) {
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
        if (!root.Portal?.navigation?.applying) root.Portal?.navigation?.replace?.({huddleFullscreen:null});
      }
      clearInterval(state.huddlePoll); state.huddlePoll = null;
      const cameraToStop = state.huddleCameraTrack; state.huddleCameraTrack = null;
      if (cameraToStop) {
        // Tear down the processor before its input track; stopping the camera
        // first can race a pending GPU frame during call teardown.
        state.huddleStreams = state.huddleStreams.filter(stream => !stream._camera);
        Promise.resolve(cameraToStop.stopProcessor?.()).catch(() => {}).finally(() => cameraToStop.stop());
      }
      state.huddleProcessor = null;
      if (state.huddleBackgroundUrl) URL.revokeObjectURL(state.huddleBackgroundUrl);
      state.huddleBackgroundUrl = ''; state.huddleBackground = 'off';
      state.huddleFullscreen = false;
      finishHuddleRecording();
      clearTimeout(state.huddleSignalTimer);
      state.huddleSignalTimer = null;
      const livekitRoom = state.huddleLivekitRoom;
      state.huddleLivekitRoom = null;
      livekitRoom?.disconnect?.();
      for (const peer of state.huddlePeers.values()) peer.close?.();
      state.huddlePeers.clear();
      state.huddleRemoteStreams.clear();
      for(const gate of state.huddleAudioGates.values())clearInterval(gate.timer);
      state.huddleAudioContext?.close().catch(()=>{});state.huddleAudioContext=null;
      state.huddleAudioGates.clear();state.huddleSpeakers.clear();state.huddleActiveSpeaker="";
      stopHuddleStreams();
      state.huddle = null;
      state.huddlePeerId = '';
      state.huddleMinimized = false;
      state.huddleLayoutObserver?.disconnect();state.huddleLayoutObserver=null;
      state.huddleWindow?.destroy(); state.huddleWindow=null;
      state.huddleWindowRoot?.remove(); state.huddleWindowRoot=null; state.huddleWindowBody=null; state.huddleDetached=false;
      if (!root.Portal?.navigation?.applying) root.Portal?.navigation?.replace?.({huddleWindow:null,huddlePinned:null,huddleFullscreen:null});
      if (hadCall) options.onCallEnded?.();
    }

    function detachCall(){
      if (!state.huddleWindow) return;
      const workspace = document.querySelector('main.main') || document.querySelector('.main');
      if (!workspace) return;
      state.huddleDetached = true;
      state.huddleWindow.rehost(workspace, workspace.querySelector(':scope > #mainPanels, :scope > #app'));
    }
    function ensureHuddleWindow(){
      if (state.huddleWindow) return;
      const workspace = document.querySelector('main.main') || document.querySelector('.main');
      // Calls are workspace windows in every Channels layout, including full
      // conversations and embedded project threads. Never constrain them to chat.
      const host = workspace || document.body;
      state.huddleDetached = true;
      const windowRoot = el('div', 'fm-call-window'); windowRoot.dataset.theme='dark';
      const header = el('div','');
      const title = el('div','',`<i class="fas fa-headphones"></i> Call${state.activeChannel?.display_name ? ` · ${esc(state.activeChannel.display_name)}` : ''}`);
      const body = el('div','fm-call-window-body'); header.append(title); windowRoot.append(header,body); host.append(windowRoot);
      state.huddleWindowRoot=windowRoot; state.huddleWindowBody=body;
      state.huddleLayoutObserver=new ResizeObserver(updateHuddleSpeakers);state.huddleLayoutObserver.observe(body);
      state.huddleWindow = root.FirstMateWindows.attach({
        element:windowRoot, header, title, body, host, contentTarget:workspace?.querySelector(':scope > #mainPanels, :scope > #app'),
        name:'call', label:(globalThis.PlatformLanguage?.text("channels-ui","m_a51c881ef80973","Call window") ?? "Call window"), mode:'floating', width:700, height:440, dockWidth:440, minWidth:320, minHeight:260,
        topInset:parent => { const bar=document.getElementById('platformTopbar'); return parent === workspace && bar?.offsetParent ? bar.offsetHeight : 0; },
        onChange:({mode,pinned}) => {
          state.huddleFullscreen=mode === 'full'; state.huddleMinimized=mode === 'minimized';
          if (mode === 'docked') detachCall();
          if (!root.Portal?.navigation?.applying) root.Portal?.navigation?.replace?.({huddleWindow:mode,huddlePinned:pinned ? '1' : null,huddleFullscreen:mode === 'full' ? '1' : null});
        },
        onClose:exitHuddle
      });
    }

    function showHuddleReaction(emoji, name){
      if (!EMOJI_SET.some(group => group.items.includes(emoji))) return;
      const card = (state.huddleWindowRoot || main).querySelector('.fm-ch-huddle');
      if (!card) return;
      const reduced = root.matchMedia('(prefers-reduced-motion: reduce)').matches;
      // Lightweight independent particles, distributed along the bottom edge.
      for (let index = 0; index < (reduced ? 1 : 7); index++) {
        const reaction = el('div', 'fm-ch-call-reaction', `<span>${esc(emoji)}</span>${index === 0 ? `<small>${esc(name)}</small>` : ''}`);
        reaction.setAttribute('aria-hidden', 'true');
        reaction.style.setProperty('--reaction-x', `${4 + Math.random() * 30}%`);
        reaction.style.setProperty('--reaction-drift', `${-35 + Math.random() * 70}px`);
        reaction.style.setProperty('--reaction-size', `${21 + Math.random() * 12}px`);
        reaction.style.animationDelay = `${index * 110}ms`;
        card.append(reaction); setTimeout(() => reaction.remove(), reduced ? 1800 : 4200);
      }
      // Bound the DOM when many participants react together.
      [...card.querySelectorAll('.fm-ch-call-reaction')].slice(0, -70).forEach(node => node.remove());
    }

    async function toggleHuddleCamera(){
      const existing = state.huddleCameraTrack;
      if (existing) {
        const track = existing.mediaStreamTrack;
        state.huddleStreams = state.huddleStreams.filter(stream => !stream._camera);
        state.huddleCameraTrack = null; state.huddleProcessor = null;
        // Local capture must stop even if a disconnected transport cannot unpublish.
        try { if (state.huddleLivekitRoom) await state.huddleLivekitRoom.localParticipant.unpublishTrack(existing); } catch (_) {}
        for (const peer of state.huddlePeers.values()) for (const sender of peer.getSenders()) if (sender.track?.id === track.id) { try { await sender.replaceTrack(null); } catch (_) {} }
        try { await existing.stopProcessor?.(); } catch (_) {} finally { existing.stop(); }
        syncHuddleMediaState({camera_enabled:false}); renderHuddle(); return;
      }
      const LK = root.LivekitClient;
      if (!LK?.createLocalVideoTrack) throw new Error('The camera runtime is unavailable. Reload FirstMate and try again.');
      const joinedId = state.huddle?.id;
      const camera = await LK.createLocalVideoTrack({deviceId:state.huddleCameraDevice || undefined, resolution:{width:1280, height:720, frameRate:30}});
      if (!joinedId || state.huddle?.id !== joinedId) { camera.stop(); return; }
      state.huddleCameraTrack = camera;
      try {
        if (state.huddleBackground && state.huddleBackground !== 'off') {
          try { await applyHuddleBackground(state.huddleBackground); } catch (error) { root.Portal?.ui?.showToast?.('Camera on without effects', error.message); }
        }
        if (state.huddleCameraTrack !== camera || state.huddle?.id !== joinedId) { camera.stop(); return; }
        if (state.huddleLivekitRoom) await state.huddleLivekitRoom.localParticipant.publishTrack(camera, {source:LK.Track.Source.Camera});
        const stream = new MediaStream([camera.mediaStreamTrack]); stream._camera = true;
        state.huddleStreams.push(stream); addTracksToHuddlePeers(stream);
        syncHuddleMediaState({camera_enabled:true}); renderHuddle();
      } catch (error) { camera.stop(); state.huddleCameraTrack = null; state.huddleProcessor = null; throw error; }
    }

    async function applyHuddleBackground(mode){
      const camera = state.huddleCameraTrack;
      state.huddleBackground = mode;
      if (!camera) return;
      const before = camera.mediaStreamTrack;
      try {
        if (mode === 'off') {
          await camera.stopProcessor?.(); state.huddleProcessor = null;
        } else {
          if (!state.huddleProcessor) {
            const effects = await import('../calls-runtime/effects/track-processors.js?v=20260929-quality-v1');
            if (!effects.supportsBackgroundProcessors()) throw new Error('This browser does not support background effects.');
            const processor = effects.BackgroundProcessor({mode:'disabled', maxFps:30, segmenterOptions:{delegate:'GPU'}, assetPaths:{tasksVisionFileSet:'/libraries/calls-runtime/effects/wasm', modelAssetPath:'/libraries/calls-runtime/effects/selfie_multiclass.tflite', fallbackModelAssetPath:'/libraries/calls-runtime/effects/selfie_segmenter.tflite'}});
            await camera.setProcessor(processor);
            if (state.huddleCameraTrack !== camera) { await camera.stopProcessor(); return; }
            state.huddleProcessor = processor;
          }
          await state.huddleProcessor.switchTo(mode === 'blur' ? {mode:'background-blur', blurRadius:12} : {mode:'virtual-background', imagePath:state.huddleBackgroundUrl});
        }
      } catch (error) {
        if (state.huddleCameraTrack === camera) {
          state.huddleBackground = 'off'; state.huddleProcessor = null;
          try { await camera.stopProcessor?.(); } catch (_) {}
        }
        throw new Error('Background effect unavailable. Your camera is still usable without it. ' + (error?.message || 'Please try again.'));
      } finally {
        if (state.huddleCameraTrack === camera) {
          const after = camera.mediaStreamTrack;
          if (before.id !== after.id) {
            for (const peer of state.huddlePeers.values()) for (const sender of peer.getSenders()) if (sender.track?.id === before.id) await sender.replaceTrack(after);
            for (const stream of state.huddleStreams.filter(stream => stream._camera)) { stream.getTracks().forEach(track => stream.removeTrack(track)); stream.addTrack(after); }
          }
          renderHuddle();
        }
      }
    }

    async function openHuddleInvite(){
      const room = state.huddle;
      if (!room) return;
      try {
        const data = await api.channels.get(orgId, room.channel_id);
        const members = (data.channel.members || []).filter(user => user.id !== currentUser.id && !user.id.startsWith('agent_') && !(room.participants || []).some(person => person.user_id === user.id && (!person.left_at || person.role === 'removed')));
        const selected = new Set();
        showModal('Invite to this call', body => {
          body.append(el('p', '', 'Choose people in this conversation. They will receive a notification with a link to join.'));
          const search = el('input'); search.type = 'search'; search.placeholder = 'Find a person'; search.setAttribute('aria-label', 'Find a person'); body.append(search);
          const choices = el('div', 'fm-ch-invite-choices'); body.append(choices);
          const draw = () => {
            choices.replaceChildren();
            const matches = members.filter(user => `${user.name} ${user.email || ''}`.toLowerCase().includes(search.value.toLowerCase()));
            for (const user of matches) {
              const choice = el('button', 'fm-ch-member-row fm-ch-member-choice', `${avatarHtml(user, 'sm')}<span class="name">${esc(user.name)}</span><span aria-hidden="true">${selected.has(user.id) ? '✓' : '+'}</span>`);
              choice.type = 'button'; choice.setAttribute('aria-pressed', String(selected.has(user.id)));
              choice.onclick = () => { if (selected.has(user.id)) selected.delete(user.id); else selected.add(user.id); draw(); };
              choices.append(choice);
            }
            if (!matches.length) choices.append(el('p', '', members.length ? 'No matching people.' : 'Everyone in this conversation is already in the call.'));
          };
          search.oninput = draw; draw(); body.append(el('p', 'fm-ch-invite-status'));
        }, [{label:'Cancel', onClick:close => close()}, {label:'Send invitations', primary:true, onClick:async (close, body) => {
          if (!selected.size) { body.querySelector('.fm-ch-invite-status').textContent = 'Choose at least one person.'; return; }
          try {
            const result = await api.huddles.invite(orgId, room.id, [...selected]);
            const count = result.invited_user_ids?.length || 0;
            if (!count) { body.querySelector('.fm-ch-invite-status').textContent = 'These people have huddle notifications muted or Do Not Disturb enabled.'; return; }
            close(); root.Portal?.ui?.showToast?.('Invitations sent', `${count} ${count === 1 ? 'person' : 'people'} notified.`, true);
          } catch (error) { body.querySelector('.fm-ch-invite-status').textContent = error.message; }
        }}]);
      } catch (error) { showError(error); }
    }

    function openHuddleSettings(){
      if (!state.huddle) return;
      showModal('Call settings', body => {
        let stopDiagnostic = () => {};
        const tabs = el('div', 'fm-ch-call-settings-tabs'); tabs.setAttribute('role', 'tablist');
        const panel = el('div', 'fm-ch-call-settings-panel'); panel.setAttribute('role', 'tabpanel');
        body.append(tabs, panel);
        const status = () => { const note = el('p', '', ''); note.setAttribute('role', 'status'); panel.append(note); return note; };
        const choose = async kind => {
          stopDiagnostic();
          panel.innerHTML = '';
          for (const button of tabs.children) button.setAttribute('aria-selected', String(button.dataset.tab === kind));
          if (kind === 'audio') {
            panel.innerHTML = `<label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_cedfacd7206bc5","Microphone") ?? "Microphone")}</label><select data-mic></select><label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_543edcbe09e9aa","Speaker") ?? "Speaker")}</label><select data-speaker></select><label class="fm-ch-check-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b6c695bc2ccfc9","Noise suppression") ?? "Noise suppression")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b783439dfb8937","Reduce background sound and echo using your browser's audio processing.") ?? "Reduce background sound and echo using your browser's audio processing.")}</small></span><input type="checkbox" data-noise ${String(state.huddleNoiseSuppression ? 'checked' : '')}></label>`;
            const note = status();
            try {
              const devices = await navigator.mediaDevices.enumerateDevices();
              if (!panel.querySelector('[data-mic]')) return;
              for (const [selector, deviceKind, selected] of [['[data-mic]', 'audioinput', state.huddleMicrophone], ['[data-speaker]', 'audiooutput', state.huddleSpeaker]]) {
                const select = panel.querySelector(selector);
                select.append(new Option('System default', ''));
                devices.filter(device => device.kind === deviceKind).forEach((device, index) => select.append(new Option(device.label || `${deviceKind === 'audioinput' ? 'Microphone' : 'Speaker'} ${index + 1}`, device.deviceId)));
                select.value = selected || '';
              }
              const speaker = panel.querySelector('[data-speaker]');
              speaker.disabled = !('setSinkId' in HTMLMediaElement.prototype);
              if (speaker.disabled) note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_194d3058386bd1","This browser uses the system speaker. Change output in your operating system.") ?? "This browser uses the system speaker. Change output in your operating system.");
              speaker.onchange = async () => {
                try { await Promise.all([...(state.huddleWindowRoot || main).querySelectorAll('.fm-ch-huddle audio')].map(audio => audio.setSinkId(speaker.value))); state.huddleSpeaker = speaker.value; }
                catch (error) { note.textContent = error.message; }
              };
              const updateMicrophone = async () => {
                const noise = panel.querySelector('[data-noise]').checked;
                const deviceId = panel.querySelector('[data-mic]').value;
                try {
                  const constraints = {deviceId:deviceId ? {exact:deviceId} : undefined, noiseSuppression:noise, echoCancellation:true, autoGainControl:true};
                  const publication = state.huddleLivekitRoom?.localParticipant.getTrackPublication(root.LivekitClient.Track.Source.Microphone);
                  if (publication?.track?.restartTrack) await publication.track.restartTrack(constraints);
                  else {
                    const stream = await navigator.mediaDevices.getUserMedia({audio:constraints});
                    const next = stream.getAudioTracks()[0];
                    const previousStream = state.huddleStreams.find(source => !source._screen && source.getAudioTracks().length);
                    const previous = previousStream?.getAudioTracks()[0];
                    next.enabled = previous?.enabled !== false;
                    for (const peer of state.huddlePeers.values()) for (const sender of peer.getSenders()) if (sender.track?.id === previous?.id) await sender.replaceTrack(next);
                    if (previous) { previousStream.removeTrack(previous); previous.stop(); previousStream.addTrack(next); }
                    else state.huddleStreams.push(stream);
                  }
                  state.huddleMicrophone = deviceId; state.huddleNoiseSuppression = noise; note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_f14c3788c42990","Audio settings applied.") ?? "Audio settings applied.");
                } catch (error) { note.textContent = error.message; }
              };
              panel.querySelector('[data-mic]').onchange = updateMicrophone;
              panel.querySelector('[data-noise]').onchange = updateMicrophone;
            } catch (error) { note.textContent = error.message; }
          } else if (kind === 'video') {
            panel.innerHTML = `<label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_4fc089007391b2","Camera") ?? "Camera")}</label><select data-camera></select><label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_986685f23ed459","Background") ?? "Background")}</label><select data-background><option value="off">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_2d4ff8a83b1b5c","None") ?? "None")}</option><option value="blur">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_25e31e6df3932b","Blur background") ?? "Blur background")}</option><option value="image">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_dded30d0d11aa4","Custom image") ?? "Custom image")}</option></select><label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_ba52df24a42201","Background image") ?? "Background image")}</label><input type="file" data-background-file accept="image/png,image/jpeg,image/webp"><p>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_6b53ab1f380683","Effects are applied to the video other people see. Your image stays on this device for this call.") ?? "Effects are applied to the video other people see. Your image stays on this device for this call.")}</p>`;
            const note = status();
            panel.querySelector('[data-background]').value = state.huddleBackground || 'off';
            const apply = async mode => {
              if (mode === 'image' && !state.huddleBackgroundUrl) { note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_e9533d60edb911","Choose a background image first.") ?? "Choose a background image first."); return; }
              note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_c6c8674cb454c2","Applying background…") ?? "Applying background…");
              const controls = Array.from(panel.querySelectorAll('select,input')); controls.forEach(control => control.disabled = true);
              try { await applyHuddleBackground(mode); note.textContent = state.huddleCameraTrack ? 'Background applied.' : 'Background will apply when you turn on your camera.'; }
              catch (error) { note.textContent = error.message; const background = panel.querySelector('[data-background]'); if (background) background.value = state.huddleBackground || 'off'; }
              finally { controls.forEach(control => control.disabled = false); }
            };
            panel.querySelector('[data-background]').onchange = event => apply(event.target.value);
            panel.querySelector('[data-background-file]').onchange = async event => {
              const file = event.target.files[0]; if (!file) return;
              if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) { note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_d73822bd85f3bb","Choose a PNG, JPEG, or WebP image under 10 MB.") ?? "Choose a PNG, JPEG, or WebP image under 10 MB."); return; }
              if (state.huddleBackgroundUrl) URL.revokeObjectURL(state.huddleBackgroundUrl);
              state.huddleBackgroundUrl = URL.createObjectURL(file);
              panel.querySelector('[data-background]').value = 'image'; await apply('image');
            };
            const select = panel.querySelector('[data-camera]'); select.append(new Option('System default', ''));
            try {
              const devices = await navigator.mediaDevices.enumerateDevices();
              devices.filter(device => device.kind === 'videoinput').forEach((device, index) => select.append(new Option(device.label || `Camera ${index + 1}`, device.deviceId)));
              select.value = state.huddleCameraDevice || '';
              select.onchange = async () => {
                state.huddleCameraDevice = select.value;
                try { if (state.huddleCameraTrack) { await toggleHuddleCamera(); await toggleHuddleCamera(); } note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_10952f493a2ade","Camera selected.") ?? "Camera selected."); }
                catch (error) { note.textContent = error.message; }
              };
            } catch (error) { note.textContent = error.message; }
          } else {
            panel.innerHTML = `<p>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_04f8c6b251c5a9","Check browser permissions and the selected devices first. If screen sharing stops, choose the window or tab again. Headphones can help prevent echo.") ?? "Check browser permissions and the selected devices first. If screen sharing stops, choose the window or tab again. Headphones can help prevent echo.")}</p><ul><li>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_a902b5e18d940f","Microphone or camera blocked: allow access using the browser address bar.") ?? "Microphone or camera blocked: allow access using the browser address bar.")}</li><li>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_475289e103df8d","No screen audio: choose a browser tab and enable the browser’s share-audio option.") ?? "No screen audio: choose a browser tab and enable the browser’s share-audio option.")}</li><li>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_9bdc55fd8ac4a4","Choppy video: stop sharing, turn off background effects, or turn off your camera.") ?? "Choppy video: stop sharing, turn off background effects, or turn off your camera.")}</li></ul>`;
            const run = el('button', 'fm-ch-btn', 'Run connection check');
            const speakerTest = el('button', 'fm-ch-btn', 'Test speaker');
            const microphoneTest = el('button', 'fm-ch-btn', 'Test microphone level');
            const note = status(); panel.append(run, speakerTest, microphoneTest);
            run.onclick = async () => {
              const results = [`Secure browser: ${root.isSecureContext ? 'yes' : 'no'}`, `Network: ${navigator.onLine ? 'online' : 'offline'}`, `Connection: ${state.huddleLivekitRoom?.state || [...state.huddlePeers.values()].map(peer => peer.connectionState).join(', ') || 'Waiting for others'}`];
              try {
                const devices = await navigator.mediaDevices.enumerateDevices();
                results.push(`Microphones: ${devices.filter(device => device.kind === 'audioinput').length}`, `Cameras: ${devices.filter(device => device.kind === 'videoinput').length}`);
                for (const peer of state.huddlePeers.values()) {
                  const stats = await peer.getStats();
                  stats.forEach(report => { if (report.type === 'inbound-rtp') results.push(`${report.kind}: ${report.packetsLost || 0} packets lost, ${Math.round((report.jitter || 0) * 1000)} ms jitter`); });
                }
                if (state.huddleLivekitRoom) results.push(`Media quality: ${state.huddleLivekitRoom.localParticipant.connectionQuality || 'unknown'}`);
              } catch (error) { results.push(error.message); }
              note.textContent = results.join('\n'); note.style.whiteSpace = 'pre-line';
            };
            speakerTest.onclick = async () => {
              const context = new (root.AudioContext || root.webkitAudioContext)();
              try {
                if (state.huddleSpeaker && context.setSinkId) await context.setSinkId(state.huddleSpeaker);
                await context.resume(); const oscillator = context.createOscillator(); const gain = context.createGain();
                gain.gain.value = 0.08; oscillator.frequency.value = 440; oscillator.connect(gain).connect(context.destination);
                oscillator.start(); oscillator.stop(context.currentTime + 0.5); oscillator.onended = () => context.close();
                note.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_d52bf5eb932218","A short tone played through your speaker.") ?? "A short tone played through your speaker.");
              } catch (error) { note.textContent = error.message; context.close(); }
            };
            const meterBox = el('div', 'fm-ch-mic-test'); meterBox.hidden = true;
            const meterLabel = el('strong', '', 'Microphone input');
            const meter = el('meter'); meter.min = 0; meter.max = 100; meter.low = 8; meter.high = 85; meter.optimum = 55; meter.value = 0; meter.setAttribute('aria-label', 'Microphone input level');
            const hint = el('small', '', 'Speak normally and watch the bar move.');
            meterBox.append(meterLabel, meter, hint); panel.append(meterBox);
            microphoneTest.onclick = async () => {
              stopDiagnostic();
              const track = state.huddleLivekitRoom?.localParticipant.getTrackPublication(root.LivekitClient.Track.Source.Microphone)?.track?.mediaStreamTrack || state.huddleStreams.find(stream => !stream._screen)?.getAudioTracks()[0];
              if (!track || !track.enabled) { note.textContent = 'Unmute your microphone to test it.'; return; }
              let context, timer;
              let active = true;
              stopDiagnostic = () => { active = false; clearInterval(timer); context?.close().catch(() => {}); microphoneTest.disabled = false; meter.value = 0; };
              try {
                context = new (root.AudioContext || root.webkitAudioContext)(); await context.resume();
                if (!active || !panel.isConnected) { stopDiagnostic(); return; }
                const analyser = context.createAnalyser(); context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
                const values = new Float32Array(analyser.fftSize); let count = 0, detected = false;
                meterBox.hidden = false; microphoneTest.disabled = true; note.textContent = 'Speak for five seconds…';
                timer = setInterval(() => {
                  if (!meter.isConnected || !state.huddle || ++count > 50) {
                    note.textContent = detected ? 'Your microphone is working.' : 'No sound detected. Check the selected microphone and browser permissions.';
                    stopDiagnostic(); return;
                  }
                  analyser.getFloatTimeDomainData(values);
                  const rms = Math.sqrt(values.reduce((sum, value) => sum + value ** 2, 0) / values.length);
                  const hasSound = rms > .01;
                  meter.value = hasSound ? Math.min(100, Math.round(Math.sqrt(rms) * 160)) : 0;
                  if (hasSound) detected = true;
                  hint.textContent = hasSound ? 'Voice detected' : 'Speak into the selected microphone';
                }, 100);
              } catch (error) { stopDiagnostic(); note.textContent = 'Could not test the microphone. ' + error.message; }
            };
          }
        };
        for (const [id, label] of [['audio','Audio'], ['video','Video & backgrounds'], ['troubleshooting','Troubleshooting']]) {
          const tab = el('button', '', label); tab.dataset.tab = id; tab.setAttribute('role','tab'); tab.onclick = () => choose(id); tabs.append(tab);
        }
        choose('audio');
        return () => stopDiagnostic();
      }, [{label:(globalThis.PlatformLanguage?.text("channels-ui","m_8cb6b086a0e69c","Done") ?? "Done"), primary:true, onClick:close => close()}]);
    }

    const protectRecording = event => {
      if (state.huddleRecording || state.huddleRecordingUploads) {event.preventDefault();event.returnValue='';}
    };
    root.addEventListener('beforeunload',protectRecording);
    function isHuddleAdmin(){
      const channel = state.channelsById.get(state.huddle?.channel_id) || (state.activeChannel?.id === state.huddle?.channel_id ? state.activeChannel : null);
      return channel?.can_manage || state.huddle?.started_by === currentUser.id || (state.huddle?.settings?.admin_user_ids || []).includes(currentUser.id);
    }
    async function exitHuddle(){
      const id=state.huddle?.id; if (!id) return;
      try {
        if (isHuddleAdmin()) await api.huddles.end(orgId,id);
        else await api.huddles.leave(orgId,id);
        if (state.huddle?.id === id) stopHuddleSession();
      } catch(error) { showError(error); }
    }
    function updateHuddleSpeakers(){
      const tiles=[...(state.huddleWindowRoot?.querySelectorAll('.fm-ch-call-tile') || [])];
      const speakers=state.huddleSpeakers;
      if (!speakers.has(state.huddleActiveSpeaker) && speakers.size) state.huddleActiveSpeaker=[...speakers][0];
      const focus=tiles.find(tile=>tile.classList.contains('screen')) || tiles.find(tile=>tile.dataset.person===state.huddleActiveSpeaker) || tiles.find(tile=>tile.dataset.person!==currentUser.id) || tiles[0];
      tiles.forEach(tile=>{tile.classList.toggle('speaking',speakers.has(tile.dataset.person));tile.classList.toggle('primary',tile===focus);});
      const stage=state.huddleWindowRoot?.querySelector('.fm-ch-call-stage');if(!stage)return;
      const compact=state.huddleWindowBody.clientWidth<=560 || state.huddleWindowBody.clientHeight<=260;
      stage.classList.toggle('compact',compact);
      let strip=stage.querySelector('.fm-ch-call-filmstrip');
      if(compact){
        if(!strip){strip=el('div','fm-ch-call-filmstrip');strip.setAttribute('aria-label','Other participants');stage.append(strip);}
        if(focus && focus.parentNode!==stage)stage.prepend(focus);
        for(const tile of tiles)if(tile!==focus && tile.parentNode!==strip)strip.append(tile);
        strip.hidden=tiles.length<2;
      }else if(strip){for(const tile of tiles)stage.append(tile);strip.remove();}

    }
    // A short hangover keeps syllable endings intact. Browser echo cancellation
    // and noise suppression run before this quiet-audio gate.
    function audibleHuddleStream(stream, personId){
      const tracks=stream.getAudioTracks(); if (!tracks.length) return stream;
      const key=tracks.map(track=>track.id).join(':');
      if (state.huddleAudioGates.has(key)) return state.huddleAudioGates.get(key).stream;
      const Context=root.AudioContext || root.webkitAudioContext; if (!Context) return stream;
      try {
        const context=state.huddleAudioContext || (state.huddleAudioContext=new Context()), source=context.createMediaStreamSource(new MediaStream(tracks));
        const analyser=context.createAnalyser(), gain=context.createGain(), destination=context.createMediaStreamDestination();
        analyser.fftSize=512;source.connect(analyser);source.connect(gain);gain.connect(destination);gain.gain.value=0;
        const data=new Float32Array(analyser.fftSize);let lastVoice=0;
        const tick=()=>{
          analyser.getFloatTimeDomainData(data);
          const level=Math.sqrt(data.reduce((sum,value)=>sum+value*value,0)/data.length);
          const person=state.huddle?.participants?.find(person=>person.user_id===personId);
          const enabled=person?.microphone_enabled!==false && tracks.some(track=>track.enabled && !track._callMuted && track.readyState==='live');
          if (enabled && level > (options.voiceActivityThreshold ?? .012)) lastVoice=Date.now();
          const speaking=enabled && Date.now()-lastVoice < 350;
          gain.gain.setTargetAtTime(speaking ? 1 : 0,context.currentTime,.015);
          if(speaking)state.huddleSpeakers.add(personId);else state.huddleSpeakers.delete(personId);
          updateHuddleSpeakers();
        };
        const timer=setInterval(tick,50);context.resume().catch(()=>{});
        state.huddleAudioGates.set(key,{stream:destination.stream,context,timer,personId});
        return destination.stream;
      } catch(_) { return stream; }
    }

    function renderHuddle(){
      (state.huddleWindowRoot || main).querySelector('.fm-ch-huddle')?.remove();
      if (!state.huddle) return;
      ensureHuddleWindow();
      const card = el('div', 'fm-ch-huddle');
      card.setAttribute('role','region'); card.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("channels-ui","m_a50a39d598d13a","Video call") ?? "Video call"));
      const head = el('div','fm-ch-huddle-head','');
      if (state.huddle.settings?.recording_enabled) {
        const indicator=el('span','fm-ch-huddle-recording','<i class="fas fa-circle"></i>');indicator.title='Recording — keep the recording host’s tab open until it is saved';indicator.setAttribute('aria-label','Recording');head.appendChild(indicator);
      }
      const activeParticipants = (state.huddle.participants || []).filter((item) => !item.left_at);
      head.appendChild(el('span', '', `${activeParticipants.length || 1} joined`));
      const preview = document.createElement('video');
      preview.className = 'fm-ch-huddle-preview';
      preview.autoplay = true;
      preview.muted = true;
      preview.playsInline = true;
      const localVideoStream = state.huddleCameraTrack ? new MediaStream([state.huddleCameraTrack.mediaStreamTrack]) : null;
      if (localVideoStream) preview.srcObject = localVideoStream;
      preview.hidden = !localVideoStream;
      const remotes = el('div', 'fm-ch-huddle-remotes');
      const stage = el('div', 'fm-ch-call-stage');
      const addTile = (person, stream, self = false, screen = false) => {
        const tile = el('div', `fm-ch-call-tile${screen ? ' screen' : ''}`);
        tile.dataset.person=person.user_id || person.id;
        const name = person.display_name || person.name || (self ? currentUser.name || 'You' : 'Participant');
        const profile = state.activeChannel?.members?.find(member => member.id === (person.user_id || person.id)) || person;
        const visual = stream?.getVideoTracks().find(track => track.readyState === 'live' && track.enabled && !track.muted && !track._callMuted);
        const identity = el('div', 'fm-ch-call-identity', avatarHtml({...profile, name}, '') + `<strong>${esc(name)}</strong><small>${self ? 'You' : 'Camera off'}</small>`);
        if (visual) {
          const video = self && !screen ? preview : document.createElement('video');
          video.autoplay = true; video.playsInline = true; video.muted = true;
          video.srcObject = new MediaStream([visual]); video.hidden = false; tile.append(video);
        } else tile.append(identity);
        tile.append(el('span', 'fm-ch-call-name', `${esc(name)}${self ? ' · You' : ''}${screen ? ' · Screen' : ''}${person.microphone_enabled === false ? ' · Muted' : ''}`));
        stage.append(tile);
      };
      const me = activeParticipants.find(person => person.user_id === currentUser.id) || {...currentUser, user_id:currentUser.id};
      addTile(me, localVideoStream, true);
      for (const stream of state.huddleStreams) if (stream._screen) addTile(me, stream, true, true);
      const lkScreen = state.huddleLivekitRoom?.localParticipant.getTrackPublication(root.LivekitClient.Track.Source.ScreenShare)?.track;
      if (lkScreen) addTile(me, new MediaStream([lkScreen.mediaStreamTrack]), true, true);
      const rendered = new Set();
      for (const [peerId, stream] of state.huddleRemoteStreams) {
        const participant = activeParticipants.find(person => peerId === person.user_id || peerId.startsWith(`${person.user_id}_`)) || {user_id:peerId, name:'Participant'};
        rendered.add(participant.user_id);
        const tracks = stream.getVideoTracks().filter(track => track.readyState === 'live' && track.enabled && !track.muted && !track._callMuted
          && !(track._callSource === 'screen' && participant.screen_enabled !== true)
          && !(track._callSource === 'camera' && participant.camera_enabled !== true));
        if (!tracks.some(track => track._callSource !== 'screen')) addTile(participant, null);
        tracks.forEach((track, index) => addTile(participant, new MediaStream([track]), false, track._callSource === 'screen' || (!track._callSource && index > 0) || Boolean(track.getSettings?.().displaySurface)));
        if (stream.getAudioTracks().length) {
          const audio = document.createElement('audio'); audio.autoplay = true;
          audio.srcObject = audibleHuddleStream(stream, participant.user_id);
          audio.muted = participant.microphone_enabled === false;
          if (state.huddleSpeaker && audio.setSinkId) audio.setSinkId(state.huddleSpeaker).catch(() => {});
          remotes.append(audio);
        }
      }
      for (const participant of activeParticipants) if (participant.user_id !== currentUser.id && !rendered.has(participant.user_id)) addTile(participant, null);
      const roster = el('div', 'fm-ch-huddle-roster');
      for (const participant of activeParticipants) {
        const name = cleanText(participant.display_name || participant.name || participant.user_id) || 'Participant';
        const person = el('div', 'fm-ch-huddle-person');
        person.innerHTML = `${avatarHtml({ id:participant.user_id, name }, 'sm')}<span class="fm-ch-huddle-person-name">${esc(name)}${(cleanText(participant.user_id) === cleanText(state.huddle.started_by) || (state.huddle.settings?.admin_user_ids || []).includes(participant.user_id)) ? ` <small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_523563ae2fd488","Host") ?? "Host")}</small>` : ''}</span><span class="fm-ch-huddle-person-media"><i class="fas fa-microphone${participant.microphone_enabled === false ? '-slash off' : ' on'}" title="${participant.microphone_enabled === false ? 'Muted' : 'Microphone on'}"></i><i class="fas fa-video${participant.camera_enabled ? ' on' : '-slash off'}" title="${participant.camera_enabled ? 'Camera on' : 'Camera off'}"></i>${participant.screen_enabled ? ("<i class=\"fas fa-desktop on\" title=\"" + (globalThis.PlatformLanguage?.htmlText("channels-ui","m_b7aad2d2258653","Sharing screen") ?? "Sharing screen") + "\"></i>") : ''}</span>`;
        roster.appendChild(person);
        if (isHuddleAdmin() && participant.user_id !== currentUser.id && !(state.huddle.settings?.admin_user_ids || []).includes(participant.user_id) && participant.user_id!==state.huddle.started_by) {
          const promote=el('button','','Make admin');promote.onclick=async()=>{try{state.huddle=(await api.huddles.manage(orgId,state.huddle.id,{admin_user_id:participant.user_id})).huddle;renderHuddle();}catch(error){showError(error);}};person.append(promote);
        }

        if (state.huddle.started_by === currentUser.id && participant.user_id !== currentUser.id) {
          const remove = el('button', '', 'Remove'); remove.title = ((v0) => globalThis.PlatformLanguage?.text("channels-ui","m_9d9046b4248149",`Remove ${v0}`,{v0}) ?? `Remove ${v0}`)(name);
          remove.onclick = () => showModal(`Remove ${name}?`, body => { body.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_fc150c2dd1023b","They will leave this call and cannot rejoin it.") ?? "They will leave this call and cannot rejoin it."); }, [{label:(globalThis.PlatformLanguage?.text("channels-ui","m_cbef679b21abb4","Cancel") ?? "Cancel"), onClick:close => close()}, {label:(globalThis.PlatformLanguage?.text("channels-ui","m_f643f568915438","Remove") ?? "Remove"), primary:true, onClick:async close => {
            try { const data = await api.huddles.removeParticipant(orgId, state.huddle.id, participant.user_id); state.huddle = data.huddle; close(); renderHuddle(); } catch (error) { showError(error); }
          }}]);
          person.append(remove);
        }
      }
      if (!roster.childElementCount) {
        roster.innerHTML = `<div class="fm-ch-huddle-person">${String(avatarHtml(currentUser, 'sm'))}<span class="fm-ch-huddle-person-name">${String(esc(currentUser.name || 'You'))} <small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_523563ae2fd488","Host") ?? "Host")}</small></span></div>`;
      }
      const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(state.huddle.started_at || Date.now()).getTime()) / 1000));
      const connection = state.huddleLivekitRoom?.state || ([...state.huddlePeers.values()].some(peer => peer.connectionState === 'connected') ? 'connected' : activeParticipants.length > 1 ? 'connecting' : 'Waiting for others');
      const status = el('div', 'fm-ch-huddle-status', `<span>${esc(connection)} · ${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, '0')}</span>`);
      const actions = el('div', 'fm-ch-huddle-actions');
      const mic = el('button', '', '<i class="fas fa-microphone"></i>');
      mic.title = me.microphone_enabled === false ? 'Unmute microphone' : 'Mute microphone';
      mic.innerHTML = `<i class="fas fa-microphone${me.microphone_enabled === false ? '-slash' : ''}"></i>`;
      mic.setAttribute('aria-pressed', String(me.microphone_enabled !== false));
      mic.setAttribute('aria-label', mic.title);
      mic.addEventListener('click', async () => {
        try {
        const enabled = me.microphone_enabled !== false;
        const tracks = state.huddleStreams.filter(stream=>!stream._screen).flatMap(stream=>stream.getAudioTracks());
        tracks.forEach(track=>{track.enabled=!enabled;});
        if(state.huddleLivekitRoom){
          const publication=state.huddleLivekitRoom.localParticipant.getTrackPublication(root.LivekitClient.Track.Source.Microphone);
          if(publication?.track) { if(enabled) await publication.track.mute(); else await publication.track.unmute(); }
          else await state.huddleLivekitRoom.localParticipant.setMicrophoneEnabled(!enabled);
        }
        syncHuddleMediaState({microphone_enabled:!enabled});
        } catch (error) { showError(error); }
      });
      const camera = el('button', '', '<i class="fas fa-video"></i>');
      camera.title = (globalThis.PlatformLanguage?.text("channels-ui","m_c899ea2cdeb3f4","Toggle camera") ?? "Toggle camera");
      camera.dataset.huddleVisual = 'camera';
      camera.setAttribute('aria-label', camera.title);
      camera.setAttribute('aria-pressed', String(Boolean(state.huddleCameraTrack)));
      camera.innerHTML = `<i class="fas fa-video${state.huddleCameraTrack ? '' : '-slash'}"></i>`;
      camera.addEventListener('click', async () => {
        camera.disabled = true;
        try { await toggleHuddleCamera(); } catch (error) { showError(error); }
        finally { if (camera.isConnected) camera.disabled = false; }
      });
      const share = el('button', '', '<i class="fas fa-desktop"></i>');
      share.title = (globalThis.PlatformLanguage?.text("channels-ui","m_ceb8082c94a6e3","Share screen") ?? "Share screen");
      share.title = me.screen_enabled ? 'Stop sharing' : 'Share screen';
      share.setAttribute('aria-pressed', String(Boolean(me.screen_enabled)));
      share.dataset.huddleVisual = 'screen';
      share.setAttribute('aria-label', share.title);
      share.addEventListener('click', async () => {
        try {
        if (state.huddleLivekitRoom) {
          const enabled = state.huddleLivekitRoom.localParticipant.isScreenShareEnabled;
          await state.huddleLivekitRoom.localParticipant.setScreenShareEnabled(!enabled, { audio:true });
          syncHuddleMediaState({ screen_enabled:!enabled });
          return;
        }
          const existing = state.huddleStreams.find(stream => stream._screen && stream.getVideoTracks().some(track => track.readyState === 'live'));
          if (existing) {
            detachHuddleStream(existing);
            syncHuddleMediaState({screen_enabled:false}); return;
          }
          const display = await navigator.mediaDevices.getDisplayMedia({ video:true, audio:true });
          display._screen = true;
          state.huddleStreams.push(display);
          addTracksToHuddlePeers(display);
          preview.srcObject = display;
          preview.hidden = false;
          syncHuddleMediaState({ screen_enabled:true });
          display.getVideoTracks()[0]?.addEventListener('ended', () => {
            detachHuddleStream(display);
            syncHuddleMediaState({ screen_enabled:false });
          });
        } catch (error) {
          if (error?.name !== 'NotAllowedError') showError(error);
        }
      });
      const leave = el('button', 'danger', '<i class="fas fa-phone-slash"></i>');
      leave.title = isHuddleAdmin() ? 'End huddle for everyone' : 'Leave huddle';
      leave.setAttribute('aria-label', leave.title);
      leave.onclick = async()=>{leave.disabled=true;await exitHuddle();if(leave.isConnected)leave.disabled=false;};
      actions.append(mic, camera, share);
      const control = (label, icon, fn) => {
        const button = el('button', '', `<i class="fas fa-${icon}"></i>`);
        button.title = label; button.setAttribute('aria-label', label);
        button.onclick = fn; actions.append(button); return button;
      };
      const reaction = control('React', 'face-smile', () => openEmojiPicker(reaction, async emoji => {
        showHuddleReaction(emoji, currentUser.name || 'You');
        try {
          if (state.huddleLivekitRoom) await state.huddleLivekitRoom.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({emoji})), {reliable:true, topic:'firstmate.reaction'});
          else await sendHuddleSignal('reaction', {emoji, name:currentUser.name || 'Participant'});
        } catch (error) { showError(error); }
      }));
      control('Invite people', 'user-plus', openHuddleInvite);
      control('Participants', 'users', () => { state.huddlePanel = state.huddlePanel === 'participants' ? '' : 'participants'; renderHuddle(); });
      control('Call settings and troubleshooting', 'gear', openHuddleSettings);

      if (features.recording && isHuddleAdmin() && state.huddle.settings?.recording_mode !== 'off') {
        const recording=control(state.huddle.settings?.recording_enabled ? 'Stop recording' : 'Resume recording','record-vinyl',async()=>{
          try {const data=await api.huddles.manage(orgId,state.huddle.id,{recording_enabled:!state.huddle.settings.recording_enabled});state.huddle=data.huddle;
            if(state.huddle.settings.recording_enabled)startHuddleRecording();else finishHuddleRecording();renderHuddle();
          }catch(error){showError(error);}
        });
        recording.setAttribute('aria-pressed',String(Boolean(state.huddle.settings.recording_enabled)));
      }
      actions.appendChild(leave);
      const labels = new Map([[mic,'Mic'], [camera,'Camera'], [share,'Share'], [reaction,'React'], [leave,isHuddleAdmin() ? 'End' : 'Leave']]);
      for (const button of actions.children) button.append(el('small', '', labels.get(button) || ({'Invite people':'Invite','Participants':'People','Call settings and troubleshooting':'Settings'}[button.title] || button.title)));
      roster.hidden = state.huddlePanel !== 'participants';
      card.append(head, stage, remotes, roster, status, actions);
      state.huddleWindowBody.append(card);
      for(const stream of state.huddleStreams.filter(stream=>!stream._screen)) audibleHuddleStream(stream,currentUser.id);
      updateHuddleSpeakers();
    }

    function prepareScreenClip(onPrepared){
      showModal('Record your screen', body => {
        body.innerHTML = '<p>Recording starts automatically as soon as you share a screen, window, or tab.</p><p>When you are finished, use Chrome’s <strong>Stop sharing</strong> control. Recording stops automatically and your clip will be ready to preview here.</p><p>Choose to share tab or system audio in the screen picker if you want it included. Allow microphone access to include your voice.</p>';
      }, [{label:'Cancel', onClick:close => close()}, {label:'Share screen', primary:true, onClick:close => {
        // Call capture directly from this click to preserve browser user activation.
        const recording = recordClip('screen', onPrepared); close();
        recording.catch(error => { if (error?.name !== 'NotAllowedError' && error?.name !== 'AbortError') showError(error); });
      }}]);
    }

    async function recordClip(mode, onPrepared){
      const channelId = state.activeChannelId;
      const capture = mode === 'screen'
        ? navigator.mediaDevices?.getDisplayMedia?.bind(navigator.mediaDevices)
        : navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
      if (!capture || !root.MediaRecorder) throw new Error('Clip recording is not supported in this browser.');
      const stream = await capture({ video:true, audio:true });
      if (state.destroyed) { stream.getTracks().forEach(track => track.stop()); return; }
      const sourceStreams = [stream];
      let audioContext = null;
      // Prepare a mixed audio track synchronously; microphone permission must
      // never hold up recording after Chrome grants screen sharing.
      let microphoneDestination = null;
      if (mode === 'screen' && (root.AudioContext || root.webkitAudioContext)) {
        try {
          audioContext = new (root.AudioContext || root.webkitAudioContext)();
          microphoneDestination = audioContext.createMediaStreamDestination();
          if (stream.getAudioTracks().length) audioContext.createMediaStreamSource(stream).connect(microphoneDestination);
          sourceStreams.push(new MediaStream([...stream.getTracks()]));
          stream.getAudioTracks().forEach(track => stream.removeTrack(track));
          microphoneDestination.stream.getAudioTracks().forEach(track => stream.addTrack(track));
          void audioContext.resume().catch(() => {});
        } catch (_) { await audioContext?.close().catch(() => {}); audioContext = null; }
      }
      const chunks = [];
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      let recorder;
      try { recorder = new MediaRecorder(stream, mimeType ? {mimeType} : undefined); }
      catch (error) { sourceStreams.forEach(source => source.getTracks().forEach(track => track.stop())); await audioContext?.close(); throw error; }
      const backdrop = el('div', 'fm-ch-modal-backdrop');
      const modal = el('div', 'fm-ch-modal');
      const head = el('div', 'fm-ch-modal-head', `<span>${mode === 'screen' ? 'Screen clip' : 'Video clip'}</span>`);
      const body = el('div', 'fm-ch-modal-body');
      const preview = document.createElement('video');
      preview.autoplay = true;
      preview.muted = true;
      preview.playsInline = true;
      preview.srcObject = stream;
      preview.style.width = '100%';
      preview.style.maxHeight = '48vh';
      preview.style.background = '#000';
      preview.style.borderRadius = '9px';
      const status = el('div', 'fm-ch-result-meta', 'Preview ready. Start when you are ready.');
      status.setAttribute('role', 'status');
      status.style.marginTop = '8px';
      body.append(preview, status);
      const foot = el('div', 'fm-ch-modal-foot');
      const cancel = el('button', 'fm-ch-btn', 'Discard');
      const start = el('button', 'fm-ch-btn primary', 'Start recording');
      start.disabled = true;
      preview.addEventListener('loadeddata', () => { start.disabled = false; }, {once:true});
      const stop = el('button', 'fm-ch-btn', 'Stop recording');
      const attach = el('button', 'fm-ch-btn primary', 'Attach clip');
      const retake = el('button', 'fm-ch-btn', 'Record again'); retake.hidden = true;
      stop.hidden = true; attach.hidden = true;
      foot.append(cancel, retake, start, stop, attach);
      modal.append(head, body, foot);
      backdrop.appendChild(modal);
      document.body.appendChild(backdrop);
      if (mode === 'screen') backdrop.style.display = 'none';
      modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', mode === 'screen' ? 'Screen clip preview' : 'Video clip');
      let playbackUrl = '';
      let timer = null;
      let discarded = false;
      const releaseTracks = () => {
        sourceStreams.forEach(source => source.getTracks().forEach(track => track.stop()));
        audioContext?.close().catch(() => {}); audioContext = null;
        clearInterval(timer);
      };
      const cleanup = () => {
        releaseTracks();
        if (playbackUrl) URL.revokeObjectURL(playbackUrl);
        backdrop.remove();
        if (state.clipCleanup === discardClip) state.clipCleanup = null;
      };
      const discardClip = () => {
        discarded = true;
        if (recorder.state !== 'inactive') recorder.stop();
        cleanup();
      };
      state.clipCleanup?.(); state.clipCleanup = discardClip;
      cancel.addEventListener('click', discardClip);
      retake.onclick = () => { discardClip(); if (mode === 'screen') prepareScreenClip(onPrepared); else recordClip(mode, onPrepared).catch(showError); };
      recorder.addEventListener('dataavailable', (event) => { if (event.data?.size) chunks.push(event.data); });
      recorder.addEventListener('error', () => {
        backdrop.style.display = ''; retake.hidden = false; root.focus();
        status.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_2c640a7cfa3b34","Recording failed. Discard this clip and try again.") ?? "Recording failed. Discard this clip and try again.");
        releaseTracks(); start.hidden = true; stop.hidden = true;
      });
      recorder.addEventListener('stop', () => {
        if (discarded || !backdrop.isConnected) return cleanup();
        releaseTracks();
        backdrop.style.display = ''; root.focus(); cancel.focus();
        start.hidden = true; stop.hidden = true;
        if (!chunks.length) { retake.hidden = false; status.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_8913da361938b8","No video was captured. Choose Record again to retry.") ?? "No video was captured. Choose Record again to retry."); return; }
        playbackUrl = URL.createObjectURL(new Blob(chunks, {type:recorder.mimeType}));
        preview.srcObject = null; preview.src = playbackUrl;
        preview.controls = true; preview.muted = false; preview.autoplay = false;
        attach.hidden = false;
        retake.hidden = false;
        status.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_f1485215a43d2a","Review your clip, then attach it to your draft. Send it when ready.") ?? "Review your clip, then attach it to your draft. Send it when ready.");
      });
      attach.addEventListener('click', async () => {
        attach.disabled = true;
        status.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_f29c3f0af21be8","Uploading clip...") ?? "Uploading clip...");
        try {
          const type = recorder.mimeType || 'video/webm';
          if (state.activeChannelId !== channelId) throw new Error('Return to the original conversation before attaching this clip.');
          const file = new File(chunks, `${mode}-clip-${Date.now()}.${type.includes('mp4') ? 'mp4' : 'webm'}`, { type });
          const uploaded = await api.uploads.send(orgId, file, channelId);
          if (state.destroyed || state.activeChannelId !== channelId) throw new Error('The conversation changed. Return to it before attaching your clip.');
          onPrepared(uploaded.attachment);
          cleanup();
        } catch (error) {
          status.textContent = cleanText(error?.message) || 'Upload failed.';
          attach.disabled = false;
        }
      });
      stop.addEventListener('click', () => {
        if (recorder.state !== 'inactive') recorder.stop();
      });
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (recorder.state !== 'inactive') recorder.stop();
      });
      const startRecording = () => {
        if (!stream.getVideoTracks().some(track => track.readyState === 'live')) { status.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_3630e6c31b9a9c","Screen or camera capture ended. Discard and try again.") ?? "Screen or camera capture ended. Discard and try again."); return; }
        recorder.start(1000);
        start.hidden = true; stop.hidden = false;
        const startedAt = Date.now();
        status.textContent = (globalThis.PlatformLanguage?.text("channels-ui","m_045c368e96af64","Recording · 0:00") ?? "Recording · 0:00");
        timer = setInterval(() => {
          const seconds = Math.floor((Date.now() - startedAt) / 1000);
          status.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("channels-ui","m_fcfb7b5e997465",`Recording · ${v0}:${v1}`,{v0,v1}) ?? `Recording · ${v0}:${v1}`)(Math.floor(seconds / 60),String(seconds % 60).padStart(2, '0'));
        }, 500);
      };
      start.addEventListener('click', startRecording);
      if (mode === 'screen') {
        try { startRecording(); } catch (error) { discardClip(); throw error; }
        // Ending the display track is the sole normal stop control for screen clips.
        start.hidden = true; stop.hidden = true;
        if (recorder.state === 'inactive') { backdrop.style.display = ''; retake.hidden = false; }
        if (microphoneDestination && navigator.mediaDevices.getUserMedia) {
          void navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true}, video:false}).then(microphone => {
            if (discarded || recorder.state === 'inactive' || !audioContext) { microphone.getTracks().forEach(track => track.stop()); return; }
            sourceStreams.push(microphone);
            audioContext.createMediaStreamSource(microphone).connect(microphoneDestination);
          }).catch(() => {}); // Screen/shared audio remains usable without a microphone.
        }
      }
    }

    // --- message list --------------------------------------------------------------------

    function tagChipHtml(tagId){
      const option = (features.tagOptions || []).find((tag) => tag.id === tagId);
      return `<span class="fm-ch-tag">${esc(option?.label || tagId.replace(/[_-]+/g, ' '))}</span>`;
    }

    function audienceLabel(audience){
      if (!audience?.length || audience.length >= AUDIENCE_GROUPS.length) return '';
      return audience.map((group) => AUDIENCE_GROUPS.find((item) => item.id === group)?.label || group).join(', ');
    }

    function translationLabel(code){
      return ({ en:'English', 'en-US':'English (US)', 'en-GB':'English (UK)', es:'Spanish', fr:'French', de:'German', pt:'Portuguese', it:'Italian', nl:'Dutch', pl:'Polish', ru:'Russian', uk:'Ukrainian', ar:'Arabic', hi:'Hindi', bn:'Bengali', ur:'Urdu', zh:'Chinese', ja:'Japanese', ko:'Korean', vi:'Vietnamese', th:'Thai', id:'Indonesian', tl:'Filipino', tr:'Turkish', he:'Hebrew' })[code] || code || 'another language';
    }

    function runTranslationQueue(){
      while (translationActive < 2 && translationQueue.length) {
        const message = translationQueue.shift();
        if (!message || translationPending.has(message.id) || message.translation?.cached_text) continue;
        translationActive += 1;
        message._translation_loading = true;
        const pending = api.messages.translate(orgId, message.id)
          .then((data) => {
            const translated = data?.translation?.translated_text;
            if (!translated) return;
            message.translation = { ...(message.translation || {}), ...data.translation, cached_text:translated, available:true };
            if (message._show_translation !== false) message._show_translation = true;
          })
          .catch((error) => {
            message._show_translation = false;
            if (!message._auto_translation_requested) showError(error);
          })
          .finally(() => {
            message._translation_loading = false;
            translationPending.delete(message.id);
            translationActive -= 1;
            replaceMessage(message, {inPlace:true});
            runTranslationQueue();
          });
        translationPending.set(message.id, pending);
      }
    }

    function requestTranslation(message, automatic = false){
      if (!message?.translation?.available) return;
      message._show_translation = true;
      if (message.translation.cached_text) {
        message._show_translation = true;
        replaceMessage(message, {inPlace:true});
        return;
      }
      if (translationPending.has(message.id) || translationQueue.some((item) => item.id === message.id)) return;
      message._auto_translation_requested = automatic;
      translationQueue.push(message);
      runTranslationQueue();
    }

    function bindUserSummary(trigger, author){
      if (!author?.id || String(author.id).startsWith('agent_')) return;
      trigger.dataset.fmSummaryType = 'summary.user';
      trigger.dataset.fmSummaryTarget = JSON.stringify({scope:'organization',organizationId:orgId,id:author.id});
      trigger.setAttribute('aria-label', `Preview ${author.name || 'team member'}`);
    }
    function bindMentionSummaries(container){
      for (const token of container.querySelectorAll('[data-fm-summary-user-id]')) {
        token.dataset.fmSummaryType = 'summary.user';
        token.dataset.fmSummaryTarget = JSON.stringify({scope:'organization',organizationId:orgId,id:token.dataset.fmSummaryUserId});
        delete token.dataset.fmSummaryUserId;
      }
    }

    function messageRow(message, { inThread } = {}){
      const threadRootId = message.parent_id || message.id;
      if (state.threadMutes.has(threadRootId)) message.thread_muted = state.threadMutes.get(threadRootId);
      const row = el('div', 'fm-ch-msg');
      row._channelMessage = message;
      row.tabIndex = 0;
      row.dataset.messageId = message.id;
      const gutter = el('div', 'fm-ch-msg-gutter');
      const content = el('div', 'fm-ch-msg-content');
      row.append(gutter, content);

      if (message.deleted_at) {
        gutter.innerHTML = '';
        const tomb = el('div', 'fm-ch-msg-deleted');
        tomb.innerHTML = `<span>${esc(message.deleted_by_user?.name || message.author?.name || 'A channel member')} deleted a message</span>${message.can_restore && features.deleteRestore ? '<button class="fm-ch-restore-link" data-act="restore">Restore message</button>' : ''}`;
        content.appendChild(tomb);
        wireRowActions(row, message);
        return row;
      }

      if (message.kind === 'system' && !message.metadata?.huddle_id && !message.huddle) {
        row.classList.add('fm-ch-system-line');
        content.textContent = message.text || '';
        row.replaceChildren(content);
        row.title = fmtDateTime(message.created_at);
        return row;
      }

      if (message.pinned_at) {
        row.classList.add('fm-ch-msg-pinned');
        content.append(el('div','fm-ch-pin-label','<i class="fas fa-thumbtack" aria-hidden="true"></i><span>Pinned to this conversation</span>'));
      }

      if (!inThread && message.parent_id && message.metadata?.reply_broadcast === true) {
        const context = el('button', 'fm-ch-thread-broadcast', `${esc(message.author?.name || 'Someone')} replied to a thread <span aria-hidden="true">↗</span>`);
        context.type = 'button';
        context.title = 'View thread';
        context.addEventListener('click', () => openThread(message.parent_id));
        content.append(context);
      }

      const avatarButton = el('button', 'fm-ch-summary-trigger', avatarHtml(message.author));
      avatarButton.type = 'button';
      bindUserSummary(avatarButton, message.author);
      gutter.append(avatarButton);
      const audience = audienceLabel(message.audience);
      const translation = message.translation || {};
      const translatedText = translation.cached_text;
      const translationChannelId = message.channel_id || state.activeChannelId;
      const autoTranslate = translatedChannels.has(translationChannelId) ? translatedChannels.get(translationChannelId) : translation.auto_translate;
      const shouldShowTranslation = translation.available && Boolean(translatedText) && (message._show_translation === true || (message._show_translation !== false && autoTranslate));
      if (autoTranslate && message._show_translation !== false && translation.available && !translatedText && !message._auto_translation_requested) {
        message._auto_translation_requested = true;
        queueMicrotask(() => requestTranslation(message, true));
      }
      const head = el('div', 'fm-ch-msg-head', `
        <button type="button" class="fm-ch-msg-author fm-ch-summary-trigger">${esc(message.author?.name || 'Unknown')}</button>
        <span class="fm-ch-msg-time">${esc(fmtTime(message.created_at))}</span>
        ${message.edited_at && features.editHistory ? `<a class="fm-ch-msg-edited" data-act="history">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_cd7e9c529b0a41","(edited)") ?? "(edited)")}</a>` : (message.edited_at ? `<span class="fm-ch-msg-edited">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_cd7e9c529b0a41","(edited)") ?? "(edited)")}</span>` : '')}
        ${(message.tags || []).map(tagChipHtml).join('')}
        ${audience ? `<span class="fm-ch-audience-note">${esc(audience)}</span>` : ''}
        ${translation.available ? `<button type="button" class="fm-ch-translate${shouldShowTranslation ? ' on' : ''}${message._translation_loading ? ' loading' : ''}" data-act="translate" title="${shouldShowTranslation ? 'Show original' : `Translate to ${esc(translationLabel(translation.target_language))}`}" aria-label="${shouldShowTranslation ? 'Show original message' : 'Translate message'}" aria-pressed="${shouldShowTranslation ? 'true' : 'false'}"><i class="fas ${message._translation_loading ? 'fa-circle-notch' : 'fa-language'}"></i></button>` : ''}
      `);
      bindUserSummary(head.querySelector('.fm-ch-msg-author'), message.author);
      const body = el('div', 'fm-ch-msg-body', renderBody(message, shouldShowTranslation ? translatedText : message.text));
      bindMentionSummaries(body);
      decorateTables(body);
      const edited = head.querySelector('.fm-ch-msg-edited');
      if (edited) body.append(edited);
      content.append(head, body);
      // Written without a connection and still on this device.
      let waitingToSend = false; try { waitingToSend = !!root.PlatformOffline?.isPending?.(message.id); } catch (_) {}
      if (waitingToSend) {
        const waiting = el('div', 'fm-ch-msg-waiting', `<i class="fas fa-clock" aria-hidden="true"></i> ${esc((globalThis.PlatformLanguage?.text?.("shared","offline_message_not_sent","Not sent · waiting for connection") ?? "Not sent · waiting for connection"))}`);
        waiting.style.cssText = 'margin-top:2px;font-size:11.5px;color:#b54708';
        content.append(waiting);
      }
      const gifCard=gifMessageCard(message.metadata?.giphy || message.metadata?.forwarded?.giphy);
      if(gifCard)content.append(gifCard);
      if (!message.text) body.hidden = true;
      const forwardedCard = message.metadata?.forwarded ? forwardCard(message.metadata.forwarded) : null;
      if (forwardedCard) content.append(forwardedCard);
      if (features.huddles && message.metadata?.event === 'huddle_started' && message.metadata.huddle_id) {
        const id = message.metadata.huddle_id;
        const summary = message.huddle;
        if (summary?.state === 'ended') {
          state.huddleStates.set(id,'ended');
          const seconds = Math.max(0,Math.floor((Date.parse(summary.ended_at)-Date.parse(summary.started_at))/1000));
          body.textContent = `Huddle ended · ${Math.floor(seconds/60)}m ${seconds%60}s`;
        }
        const artifacts=el('div','fm-ch-huddle-artifacts');const seenArtifacts=new Set();
        for (const artifact of summary?.artifacts || []) {
          const key=artifact.media_id || artifact.id;if(seenArtifacts.has(key))continue;seenArtifacts.add(key);
          const label=({transcript:'Transcript',notes:'Call notes',video_recording:'Video recording',audio_recording:'Audio recording'})[artifact.kind] || 'Call attachment';
          const card=el('div','fm-ch-huddle-artifact');card.append(el('strong','',esc(label)));
          if(artifact.media_id){
            const url=api.mediaFileUrl(orgId,artifact.media_id);
            if(['video_recording','audio_recording'].includes(artifact.kind)){
              const player=document.createElement(artifact.kind==='video_recording'?'video':'audio');player.controls=true;player.preload='metadata';player.src=url;card.append(player);
            }
            const download=el('a','fm-ch-btn','<i class="fas fa-download"></i> Download');download.href=url;download.download=label+(artifact.kind==='video_recording'?'.webm':'');card.append(download);
          }else if(artifact.metadata?.text || artifact.metadata?.transcript){
            const details=el('details','');details.append(el('summary','','View '+label),el('div','fm-ch-msg-body',esc(artifact.metadata.text || artifact.metadata.transcript)));card.append(details);
          }
          artifacts.append(card);
        }
        if(artifacts.childElementCount)content.append(artifacts);
        const join = el('button', 'fm-ch-btn primary', 'Join huddle');
        const end = el('button','fm-ch-btn danger','End huddle');
        end.style.marginLeft='8px'; end.hidden=true;
        end.onclick=async()=>{end.disabled=true;try{await api.huddles.end(orgId,id);state.huddleStates.set(id,'ended');if(state.huddle?.id===id)stopHuddleSession();await refreshActiveMessages();}catch(error){end.disabled=false;showError(error);}};
        const update = room => {
          if (!join.isConnected) return;
          const ended = room?.state === 'ended' || state.huddleStates.get(id) === 'ended';
          const channel=state.channelsById.get(message.channel_id) || (state.activeChannel?.id===message.channel_id?state.activeChannel:null);
          end.hidden=ended || !channel?.can_manage;
          join.disabled = false; join.textContent = ended ? 'Start a new huddle' : state.huddle?.id === id ? 'Return to huddle' : 'Join huddle';
        };
        join.onclick = async () => {
          if (state.huddle?.id === id) { ensureHuddleWindow(); state.huddleWindow?.setMode?.('floating'); renderHuddle(); return; }
          if (state.huddle) return showError(new Error('Leave your current huddle before joining another.'));
          join.disabled = true;
          try { await startHuddle(state.huddleStates.get(id) === 'ended' ? {} : {huddleId:id}); } finally { join.disabled = false; update(); }
        };
        content.append(join,end);
        queueMicrotask(() => update());
        if (!state.huddleStates.has(id)) api.huddles.get(orgId, id).then(data => { state.huddleStates.set(id, data.huddle.state); update(data.huddle); }).catch(() => { join.disabled = true; join.textContent = 'Huddle unavailable'; });
      }
      if (shouldShowTranslation) {
        content.appendChild(el('div', 'fm-ch-translation-note', `<i class="fas fa-language"></i> Translated from ${esc(translationLabel(translation.source_language))}`));
      }

      const attachments = message.attachments || [];
      if (attachments.length) {
        const wrap = el('div', 'fm-ch-attachments');
        const audioNote = message.metadata?.audio_note;
        let audioRendered = false;
        for (const attachment of attachments) {
          const fileUrl = api.mediaFileUrl(orgId, attachment.media_id);
          if (!audioRendered && audioNote && String(attachment.content_type || '').startsWith('audio/') && root.FirstMateAudioNotes?.createPlayer) {
            wrap.appendChild(root.FirstMateAudioNotes.createPlayer({
              url:fileUrl,
              duration:Number(audioNote.duration_seconds) || 0,
              peaks:Array.isArray(audioNote.peaks) ? audioNote.peaks : []
            }));
            audioRendered = true;
            continue;
          }
          if (String(attachment.content_type || '').startsWith('image/')) {
            // The message shows a thumbnail; the link opens the file.
            wrap.appendChild(el('a', '', `<img class="fm-ch-attachment-img" loading="lazy" decoding="async" src="${esc(api.mediaFileUrl(orgId, attachment.media_id, 'thumb_640'))}" alt="${esc(attachment.file_name)}">`)).href = fileUrl;
            wrap.lastChild.target = '_blank';
          } else if (String(attachment.content_type || '').startsWith('video/')) {
            const video = document.createElement('video');
            video.className = 'fm-ch-attachment-img';
            video.src = fileUrl;
            video.controls = true;
            video.preload = 'metadata';
            wrap.appendChild(video);
          } else {
            const link = el('a', 'fm-ch-attachment', `<i class="fas fa-paperclip"></i> <span>${esc(attachment.file_name || 'attachment')}</span>`);
            link.href = fileUrl;
            link.target = '_blank';
            wrap.appendChild(link);
          }
        }
        (forwardedCard || content).appendChild(wrap);
      }
      if (message.metadata?.channel_tag?.project_id) {
        const tag = message.metadata.channel_tag;
        const link = el('button', 'fm-ch-thread-link');
        link.textContent = tag.label || 'Open tagged project';
        link.onclick = () => root.Portal?.navigation?.navigate?.({
          project:tag.project_id, projectTab:tag.photo_id ? 'photos' : 'materials',
          photo:tag.photo_id || null, photoScope:tag.photo_id ? 'project' : null,
          projectNote:tag.note_id || null
        }, {source:'channel-tag'});
        content.appendChild(link);
      }
      if (message.metadata?.resource_ref) {
        const ref = message.metadata.resource_ref;
        const card = el('div', 'fm-ch-resource');
        card.innerHTML = `<span class="fm-ch-resource-icon"><i class="fas ${resourceIcon(cleanText(ref.resource_type))}"></i></span><span class="fm-ch-resource-copy"><strong>${esc(ref.label || 'Shared resource')}</strong><span>${esc(ref.resource_type || '')}</span></span>`;
        content.appendChild(card);
      }

      if (features.reactions) {
        const wrap = el('div', 'fm-ch-reactions');
        for (const reaction of message.reactions || []) {
          const chip = el('button', `fm-ch-reaction${reaction.reacted ? ' mine' : ''}`, `${esc(reaction.emoji)} ${reaction.count}`);
          const people = reaction.users || (reaction.user_ids || []).map(id => (state.activeChannel?.members || []).find(user=>user.id===id) || (id===currentUser.id?currentUser:{name:'Former member'}));
          chip.title = `${people.map(user=>user.name).join(', ') || 'Someone'} reacted with ${reaction.emoji}`;
          chip.setAttribute('aria-label', chip.title);
          chip.addEventListener('click', () => api.messages.react(orgId, message.id, reaction.emoji, !reaction.reacted).then((data) => replaceMessage(data.message)).catch(showError));
          wrap.appendChild(chip);
        }
        if (!(message.reactions || []).some(reaction => reaction.emoji === '👍')) {
          const quick = el('button','fm-ch-reaction fm-ch-quick-like','<i class="far fa-thumbs-up" aria-hidden="true"></i>');
          quick.title = 'React with thumbs up'; quick.setAttribute('aria-label',quick.title);
          quick.onclick = () => api.messages.react(orgId,message.id,'👍',true).then(data=>replaceMessage(data.message,{inPlace:true})).catch(showError);
          wrap.append(quick);
        }
        content.appendChild(wrap);
      }

      if (features.threads && !inThread && message.reply_count > 0) {
        const people = (message.reply_participants || []).slice(0, 4);
        const link = el('button', 'fm-ch-thread-link', `${people.length ? `<span class="fm-ch-reply-people" aria-hidden="true">${people.map(person => `<span title="${esc(person.name || 'Unknown')}">${avatarHtml(person, 'sm')}</span>`).join('')}</span>` : ''}<span>${message.reply_count} ${message.reply_count === 1 ? 'reply' : 'replies'}</span>${message.last_reply_at ? `<span class="fm-ch-last-reply">Last reply ${esc(fmtDateTime(message.last_reply_at))}</span>` : ''}`);
        link.type = 'button';
        link.addEventListener('click', () => openThread(message.parent_id || message.id));
        content.appendChild(link);
      }

      // hover toolbar
      const toolbar = el('div', 'fm-ch-toolbar');
      const tools = [];
      if (features.reactions) tools.push({ act: 'react', icon: '<i class="fas fa-face-smile"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_b9ef31beb43d75","Add reaction") ?? "Add reaction") });
      if (features.threads && !inThread) tools.push({ act: 'thread', icon: '<i class="fas fa-comment-dots"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_2630a6ec2a8192","Reply in thread") ?? "Reply in thread") });
      if (features.threads) tools.push({ act: 'thread-mute', icon: '<i class="fas fa-bell-slash"></i>', title: message.thread_muted ? 'Unmute thread' : 'Mute thread', on: message.thread_muted });
      if (features.saved) tools.push({ act: 'save', icon: '<i class="fas fa-bookmark"></i>', title: message.is_saved ? 'Remove from saved' : 'Save for later', on: message.is_saved });
      if (features.richMessages) tools.push({ act: 'remind', icon: '<i class="fas fa-clock"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_a3718df1119c03","Remind me about this") ?? "Remind me about this") });
      if (features.richMessages) tools.push({ act: 'forward', icon: '<i class="fas fa-share"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_2ac9359a61d42d","Forward message") ?? "Forward message") });
      tools.push({ act: 'copy-link', icon: '<i class="fas fa-link"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_c84df5383df857","Copy message link") ?? "Copy message link") });
      tools.push({act:'copy-text',icon:'<i class="far fa-copy"></i>',title:'Copy message text'});
      tools.push({ act: 'todo', icon: '<i class="fas fa-square-check"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_ffae27506c46f3","Create To Do") ?? "Create To Do") });
      tools.push({ act: 'unread', icon: '<i class="fas fa-envelope"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_5d57431152ad0a","Mark unread from here") ?? "Mark unread from here") });
      if (features.pins) tools.push({ act: 'pin', icon: '<i class="fas fa-thumbtack"></i>', title: message.pinned_at ? 'Unpin' : 'Pin to channel', on: !!message.pinned_at });
      if (message.can_edit) tools.push({ act: 'edit', icon: '<i class="fas fa-pen"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_b5c26cfdc21ae1","Edit message") ?? "Edit message") });
      if (message.can_delete && features.deleteRestore) tools.push({ act: 'delete', icon: '<i class="fas fa-trash"></i>', title: (globalThis.PlatformLanguage?.text("channels-ui","m_6d961bac26bd8e","Remove message") ?? "Remove message"), danger: true });
      const primary = tools.filter(tool => ['react', 'thread', 'save'].includes(tool.act));
      const overflow = tools.filter(tool => !primary.includes(tool));
      for (const tool of primary) {
        toolbar.insertAdjacentHTML('beforeend', `<button data-act="${tool.act}" title="${esc(tool.title)}" aria-label="${esc(tool.title)}" class="${tool.on ? 'on' : ''}">${tool.icon}</button>`);
      }
      if (overflow.length) {
        const more = el('button', '', '<i class="fas fa-ellipsis"></i>');
        more.title = (globalThis.PlatformLanguage?.text("channels-ui","m_0092f30ae15099","More message actions") ?? "More message actions"); more.setAttribute('aria-label', more.title); more.setAttribute('aria-haspopup', 'menu');
        const openMessageMenu = event => {
          event.stopPropagation();
          const anchor=event.type==='contextmenu' && (event.clientX || event.clientY)
            ? {getBoundingClientRect:()=>({left:event.clientX,top:event.clientY,bottom:event.clientY})} : more;
          const pop = showPopover(anchor, pop => {
            pop.classList.add('fm-ch-message-menu'); pop.setAttribute('role', 'menu');
            pop.dataset.threadRootId = message.parent_id || message.id;
            for (const tool of overflow) {
              if (tool.act === 'thread-mute') {
                tool.title = message.thread_muted ? 'Unmute thread' : 'Mute thread';
                tool.icon = message.thread_muted ? '<i class="fas fa-bell"></i>' : '<i class="fas fa-bell-slash"></i>';
              }
              const item = el('button', tool.danger ? 'danger' : '', tool.icon + `<span>${esc(tool.title)}</span>`);
              item.setAttribute('role', 'menuitem'); item.dataset.act = tool.act;
              item.setAttribute('aria-label', tool.title);
              pop.append(item);
            }
            wireRowActions(pop, message, { inThread });
            pop.addEventListener('click', event => { closePopover(); if(event.target.closest('[data-act]')?.dataset.act !== 'edit')more.focus(); });
            pop.addEventListener('keydown', event => {
              const items = [...pop.querySelectorAll('button')];
              const index = items.indexOf(document.activeElement);
              if (event.key === 'Escape') { closePopover(); more.focus(); }
              if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
            });
          });
          pop.querySelector('button')?.focus();
        };
        more.onclick = openMessageMenu;
        row.addEventListener('contextmenu', event => {
          if(event.target.closest('a,input,textarea,[contenteditable],video,audio,img') || root.getSelection()?.toString()) return;
          event.preventDefault();openMessageMenu(event);
        });
        row.addEventListener('keydown', event => {
          if(event.target!==row || !(event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')))return;
          event.preventDefault();openMessageMenu(event);
        });
        toolbar.append(more);
      }
      if (tools.length) row.appendChild(toolbar);
      wireRowActions(row, message, { inThread });
      return row;
    }

    function wireRowActions(row, message, { inThread } = {}){
      row.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-act]');
        if (!target || !row.contains(target)) return;
        const act = target.dataset.act;
        try {
          if (act === 'restore') replaceMessage((await api.messages.restore(orgId, message.id)).message);
          else if (act === 'react') openEmojiPicker(target, (emoji) => api.messages.react(orgId, message.id, emoji, true).then((data) => replaceMessage(data.message)).catch(showError));
          else if (act === 'thread') openThread(message.parent_id || message.id);
          else if (act === 'thread-mute') {
            const rootId = message.parent_id || message.id;
            const data = await api.threads.subscribe(orgId, rootId, true, message.thread_muted ? 'all' : 'muted');
            applyThreadMute(rootId, data.subscription.notify_level === 'muted');
          }
          else if (act === 'save') {
            if (message.is_saved) await api.saved.remove(orgId, message.id);
            else await api.saved.add(orgId, message.id);
            message.is_saved = !message.is_saved;
            replaceMessage(message);
          }
          else if (act === 'pin') {
            const updated=(message.pinned_at ? await api.messages.unpin(orgId, message.id) : await api.messages.pin(orgId, message.id)).message;
            if(state.activeChannelId===message.channel_id){replaceMessage(updated,{inPlace:true});await refreshVisiblePins();}
          }
          else if (act === 'unread') {
            await api.readState.markUnread(orgId, message.channel_id, message.seq);
            await loadChannels();
          }
          else if (act === 'todo') openCreateTodoModal(message);
          else if (act === 'remind') openReminderModal(message);
          else if (act === 'forward') openForwardModal(message);
          else if (act === 'copy-text') {
            const copy = el('div','fm-ch-msg-body',renderBody(message));
            copy.style.cssText = 'position:fixed;left:-10000px;white-space:pre-wrap'; document.body.append(copy);
            const text = copy.innerText; copy.remove();
            await navigator.clipboard.writeText(text);
            root.Portal?.ui?.showToast?.('Message text copied','',true);
          }
          else if (act === 'copy-link') {
            const base = String(root.location.href).split(/[?#]/)[0];
            const query = `tab=channels&channel=${encodeURIComponent(message.channel_id)}&channelMessage=${encodeURIComponent(message.id)}`;
            await navigator.clipboard.writeText(`${base}?${query}`);
            root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("channels-ui","m_886008ad2522eb","Message link copied") ?? "Message link copied"), '', true);
          }
          else if (act === 'edit') startEdit(message, { inThread });
          else if (act === 'delete') {
            replaceMessage((await api.messages.remove(orgId, message.id)).message);
          }
          else if (act === 'history') openHistoryPopover(target, message);
          else if (act === 'translate') {
            if (target.getAttribute('aria-pressed') === 'true') {
              message._show_translation = false;
              replaceMessage(message, {inPlace:true});
            } else if (message.translation?.cached_text) {
              message._show_translation = true;
              replaceMessage(message, {inPlace:true});
            } else {
              requestTranslation(message, false);
              replaceMessage(message, {inPlace:true});
            }
          }
        } catch (error) {
          showError(error);
        }
      });
    }

    function applyThreadMute(rootId, muted){
      state.threadMutes.set(rootId, Boolean(muted));
      const messages = [...state.messages, ...(state.pinned || []), ...state.searchResults,
        ...(state.thread ? [state.thread.root, ...state.thread.replies] : [])];
      for (const row of shell.querySelectorAll('[data-message-id]')) {
        if (row._channelMessage) messages.push(row._channelMessage);
      }
      for (const message of messages) {
        if (message && (message.parent_id || message.id) === rootId) message.thread_muted = Boolean(muted);
      }
      // Keep both composers and any message editor in place while changing preferences.
      for (const row of shell.querySelectorAll('[data-message-id]')) {
        const message = row._channelMessage;
        if (!message || (message.parent_id || message.id) !== rootId) continue;
        for (const button of row.querySelectorAll('[data-act="thread-mute"]')) {
          button.title = muted ? 'Unmute thread' : 'Mute thread';
          button.setAttribute('aria-label', button.title);
          button.classList.toggle('on', Boolean(muted));
        }
      }
      for (const menu of document.querySelectorAll('.fm-ch-message-menu')) {
        if (menu.dataset.threadRootId !== rootId) continue;
        const button = menu.querySelector('[data-act="thread-mute"]');
        if (!button) continue;
        const label = muted ? 'Unmute thread' : 'Mute thread';
        button.innerHTML = `<i class="fas ${muted ? 'fa-bell' : 'fa-bell-slash'}"></i><span>${label}</span>`;
        button.setAttribute('aria-label', label);
      }
    }

    function replaceMessage(message, {inPlace = false} = {}){
      if (!message) return;
      const index = state.messages.findIndex((item) => item.id === message.id);
      if (index >= 0) {
        state.messages[index] = message;
        if (!inPlace) renderMessages();
      }
      if (state.thread) {
        if (state.thread.root?.id === message.id) state.thread.root = message;
        const replyIndex = state.thread.replies.findIndex((item) => item.id === message.id);
        if (replyIndex >= 0) state.thread.replies[replyIndex] = message;
        if (!inPlace) renderPanel({ preserveComposer: true, scrollToEnd: false });
      }
      if (inPlace && !state.destroyed) {
        for (const scroller of [list, panel.querySelector('.fm-ch-panel-body')].filter(Boolean)) {
          const rows = [...scroller.querySelectorAll('[data-message-id]')];
          const row = rows.find(item => item.dataset.messageId === message.id);
          if (!row) continue;
          const top = scroller.getBoundingClientRect().top;
          const anchor = rows.find(item => item.getBoundingClientRect().bottom > top);
          const anchorId = anchor?.dataset.messageId;
          const offset = anchor?.getBoundingClientRect().top;
          const scrollTop = scroller.scrollTop;
          const focused = row.contains(document.activeElement) ? document.activeElement?.dataset.act : null;
          const replacement = messageRow(message, {inThread:scroller !== list});
          replacement._rowKey = messageRowKey(message, scroller !== list, scroller === list ? membersKey() : `thread|${membersKey()}`);
          row.replaceWith(replacement);
          const nextAnchor = anchorId === message.id ? replacement : anchor;
          if (nextAnchor?.isConnected && offset !== undefined) scroller.scrollTop += nextAnchor.getBoundingClientRect().top-offset;
          else scroller.scrollTop = scrollTop;
          if (focused === 'translate') replacement.querySelector('[data-act="translate"]')?.focus({preventScroll:true});
        }
      }
    }

    // GP-402: the message list is reconciled, never cleared. Each row remembers the key of what it drew (the message
    // without URL signatures, plus the state its markup reads); a row whose key is unchanged stays the same node, so
    // an open menu, a playing audio or video note, loaded images and the reader's scroll survive a background refresh.
    function messageRowKey(message, inThread, context){
      const threadRootId = message.parent_id || message.id;
      if (state.threadMutes.has(threadRootId)) message.thread_muted = state.threadMutes.get(threadRootId);
      let waiting = false; try { waiting = !!root.PlatformOffline?.isPending?.(message.id); } catch (_) {}
      const channelId = message.channel_id || state.activeChannelId;
      const huddleId = message.metadata?.huddle_id;
      const huddle = huddleId ? `${state.huddleStates.get(huddleId) || ''}:${state.huddle?.id === huddleId ? 1 : 0}` : '';
      return `${messageRowEpoch}|${context}|${inThread ? 1 : 0}|${waiting ? 1 : 0}|${huddle}|${translatedChannels.has(channelId) ? translatedChannels.get(channelId) : ''}|${unsignedKey(message)}`;
    }
    // A row drawn for this message, reused when what it would draw is unchanged.
    function keptMessageRow(existing, message, { inThread, context = '' } = {}){
      const key = messageRowKey(message, inThread, context);
      const row = existing.get(message.id);
      if (row && row._rowKey === key) return row;
      const fresh = messageRow(message, { inThread });
      fresh._rowKey = key;
      return fresh;
    }
    function membersKey(){ return (state.activeChannel?.members || []).map(user => `${user.id}:${user.name}`).join(','); }

    function renderMessages(scrollOptions = {}){
      if (state.view !== 'channel' || state.activeTab !== 'messages') return;
      const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      const existing = existingRows(list);
      const nodes = [];
      if (!state.messages.length && !state.scheduledMessages.some(item => item.channel_id === state.activeChannelId)) {
        const text = options.emptyStateText || 'No messages yet. Say something!';
        reconcileChildren(list, [keptNode(existing, `empty|${text}`, () => el('div', 'fm-ch-empty', esc(text)))]);
        return;
      }
      let lastDay = '';
      let dividerPlaced = false;
      if (state.olderMissingFor && state.olderMissingFor === state.activeChannelId) {
        nodes.push(keptNode(existing, 'older-missing', () => {
          const missing = el('div', 'fm-ch-empty fm-ch-older-missing', esc((globalThis.PlatformLanguage?.text?.("shared","offline_older_messages_not_on_device","Older messages are not saved on this device.") ?? "Older messages are not saved on this device.")));
          missing.style.cssText = 'padding:10px 16px;font-size:12.5px';
          return missing;
        }));
      }
      const context = membersKey();
      for (const message of state.messages) {
        const day = dayKey(message.created_at);
        if (day !== lastDay) {
          nodes.push(keptNode(existing, `day|${day}|${fmtDay(message.created_at)}`, () => dayDivider(message.created_at)));
          lastDay = day;
        }
        if (!dividerPlaced && state.unreadDividerSeq > 0 && message.seq > state.unreadDividerSeq && message.author?.id !== currentUser.id) {
          nodes.push(keptNode(existing, 'new-divider', () => el('div', 'fm-ch-new-divider', 'New')));
          dividerPlaced = true;
        }
        nodes.push(keptMessageRow(existing, message, { context }));
      }
      for (const scheduled of state.scheduledMessages.filter(item => item.channel_id === state.activeChannelId && ['scheduled','sending','failed'].includes(item.state))) {
        nodes.push(keptNode(existing, `scheduled|${unsignedKey(scheduled)}`, () => {
          const card = el('div', 'fm-ch-scheduled-message'); card.dataset.scheduledId = scheduled.id;
          const label = scheduled.state === 'failed' ? 'Not sent — ' + (scheduled.failure_reason || 'Delivery failed') : scheduled.state === 'sending' ? 'Sending…' : `Scheduled for ${fmtDateTime(scheduled.scheduled_at)}`;
          card.append(el('div', 'fm-ch-scheduled-label', `<i class="fas fa-clock" aria-hidden="true"></i> ${esc(label)} <span>Only visible to you</span>`));
          const body = el('div', 'fm-ch-msg-body', renderBody({text:scheduled.text})); decorateTables(body); card.append(body);
          if (scheduled.attachment_ids?.length) card.append(el('small', '', `${scheduled.attachment_ids.length} attachment(s)`));
          if (scheduled.state !== 'sending') {
            const cancel = el('button', 'fm-ch-btn', 'Cancel scheduled message');
            cancel.onclick = async () => {
              cancel.disabled = true;
              try { await api.scheduled.remove(orgId, scheduled.id); await refreshScheduledMessages(); }
              catch (error) { cancel.disabled = false; showError(error); }
            };
            card.append(cancel);
          }
          return card;
        }));
      }
      reconcileChildren(list, nodes);
      if (scrollOptions.keepScroll && scrollOptions.prevHeight) {
        list.scrollTop = list.scrollHeight - scrollOptions.prevHeight;
      } else if (nearBottom || !scrollOptions.keepScroll) {
        list.scrollTop = list.scrollHeight;
      }
    }

    list.addEventListener('scroll', debounce(() => {
      if (list.scrollTop < 40 && state.view === 'channel') loadOlder();
    }, 200));

    function renderTyping(){
      const now = Date.now();
      const names = typingNames(state.activeChannelId);
      typingBar.textContent = !features.typing || !names.length
        ? ''
        : names.length === 1 ? `${names[0]} is typing…` : `${names.slice(0, 2).join(' and ')}${names.length > 2 ? ' and others' : ''} are typing…`;
    }

    async function revealMessage(messageId){
      state.revealTarget = '';
      const channelId = state.activeChannelId;
      const selector = `[data-message-id="${CSS.escape(messageId)}"]`;
      const highlight = () => {
        const row = panel.querySelector(selector) || list.querySelector(selector);
        if (!row) return false;
        row.scrollIntoView({block:'center'}); row.classList.add('highlight');
        setTimeout(() => row.classList.remove('highlight'),2600); return true;
      };
      if (highlight()) return true;
      try {
        const {message} = await api.messages.get(orgId, messageId);
        if (state.destroyed || state.activeChannelId !== channelId || message?.channel_id !== channelId) return false;
        if (message.parent_id) await openThread(message.parent_id, {silent:true});
        else {
          const data = await api.messages.list(orgId, channelId, {before:Number(message.seq)+1, limit:60});
          if (state.destroyed || state.activeChannelId !== channelId) return false;
          state.messages = data.messages || []; renderMessages();
        }
        if (state.activeChannelId !== channelId) return false;
        return highlight();
      } catch (error) { showError(error); return false; }
    }

    // --- edit history popover --------------------------------------------------------

    async function openHistoryPopover(anchor, message){
      try {
        const data = await api.messages.revisions(orgId, message.id);
        showPopover(anchor, (pop) => {
          pop.appendChild(el('div', 'fm-ch-popover-head', 'Edit history'));
          const current = el('div', 'fm-ch-revision current');
          current.append(
            el('div', 'fm-ch-revision-meta', `Current · ${esc(fmtDateTime(data.current.edited_at || data.current.created_at))}`),
            el('div', '', esc(data.current.text).replace(/\n/g, '<br>'))
          );
          pop.appendChild(current);
          for (const revision of data.revisions || []) {
            const node = el('div', 'fm-ch-revision');
            node.append(
              el('div', 'fm-ch-revision-meta', `${esc(revision.edited_by_user?.name || 'Unknown')} · ${esc(fmtDateTime(revision.edited_at))}`),
              el('div', '', esc(revision.text).replace(/\n/g, '<br>'))
            );
            pop.appendChild(node);
          }
        });
      } catch (error) {
        showError(error);
      }
    }

    // --- emoji picker ------------------------------------------------------------------

    async function openEmojiPicker(anchor, onPick){
      try{const widgets=await loadPickerWidgets();if(anchor.isConnected){closePopover();widgets.openEmojiPicker(anchor,onPick);}}catch(error){showError(error);}
    }

    // --- composer ------------------------------------------------------------------------

    const gifDrafts = new Map();
    const composerState = {
      audience: [...(defaults.audience || [])],
      tags: [...(defaults.tags || [])]
    };

    let textarea = null;
    let mentionApi = null;

    function mentionMenuOpen(){
      return Boolean(document.getElementById('fmMentionMenu')?.classList.contains('visible'));
    }

    function bindEnterToSend(editor, send){
      // Capture before rich-text list/quote handlers can consume plain Enter.
      editor.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.defaultPrevented
          || event.isComposing || event.keyCode === 229 || mentionMenuOpen()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) send();
      }, {capture: true});
    }

    function composerHint(){
      const hint = el('div', 'fm-ch-composer-hint');
      hint.textContent = globalThis.PlatformLanguage?.text('channels-ui', 'composer_new_line_hint', 'Shift+Enter for a new line') ?? 'Shift+Enter for a new line';
      return hint;
    }

    function collectMentions(text){
      const confirmed = [...new Map((mentionApi ? mentionApi.confirmedMentions() : (textarea?.mentionUsers?.filter(user => text.includes(`@${user.name}`)) || [])).map(user=>[user.id || user.user_id || user.email,user])).values()];
      if (Array.isArray(confirmed) && confirmed.length) {
        return confirmed.map((user) => ({
          id: cleanText(user.id || user.user_id),
          name: cleanText(user.name || user.label),
          email: cleanText(user.email).toLowerCase(),
          avatar: cleanText(user.avatar || '')
        })).filter((user) => user.id || user.email);
      }
      return [];
    }

    function conversationMemberIds(){
      return (state.activeChannel?.members || []).map(user => user.id || user.user_id);
    }

    function bindRichMentions(editor, box, row){
      const channelId = state.activeChannel?.id;
      mountMentionButton(editor, box, {mount:row,
        isCurrent:()=>editor.isConnected && state.activeChannel?.id === channelId,
        candidates:async()=>[
          {id:'broadcast:channel',name:'channel',email:'Everyone in this conversation'},
          {id:'broadcast:here',name:'here',email:'Online members of this conversation'},
          {id:'agent_assistant',name:'FirstMate Assistant'},
          ...(await orgUsers()).filter(user => user.id !== 'agent_assistant' && conversationMemberIds().includes(user.id))
        ],
        onError:showError
      });
    }

    function composerFileUploads(editor, pendingWrap, onAdd, onRemove){
      const channelId = state.activeChannelId;
      const upload = async files => {
        editor.uploadingFiles = (editor.uploadingFiles || 0) + files.length;
        for (const file of files) {
          const chip = el('span', 'fm-ch-chip', `<i class="fas fa-circle-notch fa-spin"></i> ${esc(file.name || 'Clipboard file')}`);
          pendingWrap.append(chip);
          try {
            const data = await api.uploads.send(orgId, file, channelId);
            if (state.destroyed || state.activeChannelId !== channelId || !editor.isConnected) { chip.remove(); continue; }
            onAdd(data.attachment);
            const remove=()=>{onRemove(data.attachment.id);(preview || chip).remove();editor.dispatchEvent(new Event('input',{bubbles:true}));};
            const url=api.mediaFileUrl?.(orgId,data.attachment.media_id) || data.attachment.url || data.attachment.public_url || '';
            const preview=String(data.attachment.content_type || file.type).startsWith('image/') ? attachmentDraft(data.attachment,{url,onRemove:remove}) : null;
            if(preview)chip.replaceWith(preview);
            else {chip.innerHTML = `<i class="fas fa-paperclip"></i> ${esc(file.name || data.attachment.file_name || 'Clipboard file')} <button type="button" aria-label="Remove attachment">×</button>`;chip.querySelector('button').onclick=remove;}
            editor.dispatchEvent(new Event('input', {bubbles:true}));
          } catch (error) { chip.remove(); showError(error); }
          finally { editor.uploadingFiles--; }
        }
      };
      if (features.attachments) editor.pasteFiles = upload;
      return upload;
    }


    function postingBlocked(){ return state.activeChannel?.can_post === false || (state.activeChannel?.settings?.posting_locked === true && !state.activeChannel?.can_manage); }

    function renderComposer(){
      composer.innerHTML = '';
      if (state.view !== 'channel' || state.activeTab !== 'messages' || !state.activeChannel) return;
      if (state.activeChannel.archived_at) {
        composer.innerHTML = `<div class="fm-ch-empty">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_14199c5517db0f","This channel is archived.") ?? "This channel is archived.")}</div>`;
        return;
      }
      if (postingBlocked()) { composer.append(el('div','fm-ch-empty','Only channel managers can post here. You can still react to messages.')); return; }
      const editNote = el('div', 'fm-ch-edit-note');
      editNote.style.display = 'none';
      const box = el('div', 'fm-ch-composer-box');
      const audioMount = el('div', 'fm-ch-audio-mount');
      const dictationMount = el('div', 'fm-ch-audio-mount');
      textarea = createMessageEditor(cleanText(options.composerPlaceholder)
        || (state.activeChannel.type === 'project' ? (globalThis.PlatformLanguage?.text?.("shared","message_composer_project_placeholder","Write a message…") ?? "Write a message…") : `Message ${state.activeChannel.display_name || '#' + state.activeChannel.name}`));
      const composerInput=textarea;
      const formatBar = features.richMessages ? messageFormatBar(composerInput) : null, simple = !!formatBar && phoneComposer();
      if (formatBar) box.appendChild(formatBar);
      box.appendChild(composerInput);


      const row = el('div', 'fm-ch-composer-row');
      const recordingActions=[];
      const pendingWrap = el('div', 'fm-ch-pending-files');
      const channelId=state.activeChannelId, gifPreview=el('div');
      let schedule;
      const paintGif=()=>{renderGifDraft(gifPreview,gifDrafts.get(channelId),()=>{if(send.disabled)return;gifDrafts.delete(channelId);paintGif();});if(schedule)schedule.disabled=!!gifDrafts.get(channelId);};
      const gifButton=createGifPickerButton({orgId,onError:showError,onSelect:selected=>{if(!box.isConnected)return;if(send.disabled)throw Error('Wait for the message to finish sending.');gifDrafts.set(channelId,selected);paintGif();}});
      paintGif();

      // audience chips (project surfaces)
      if (features.audienceSelector && state.activeChannel.type === 'project') {
        for (const group of AUDIENCE_GROUPS) {
          const chip = el('button', `fm-ch-chip${composerState.audience.includes(group.id) ? ' on' : ''}`, esc(group.label));
          chip.title = (globalThis.PlatformLanguage?.text("channels-ui","m_1e8712c5d8783c","Who can see this message") ?? "Who can see this message");
          chip.addEventListener('click', () => {
            const index = composerState.audience.indexOf(group.id);
            if (index >= 0) composerState.audience.splice(index, 1);
            else composerState.audience.push(group.id);
            chip.classList.toggle('on');
          });
          row.appendChild(chip);
        }
      }

      // tag chips
      for (const tag of (features.tagOptions || [])) {
        const chip = el('button', `fm-ch-chip${composerState.tags.includes(tag.id) ? ' on' : ''}`, esc(tag.label));
        chip.addEventListener('click', () => {
          const index = composerState.tags.indexOf(tag.id);
          if (index >= 0) composerState.tags.splice(index, 1);
          else composerState.tags.push(tag.id);
          chip.classList.toggle('on');
        });
        row.appendChild(chip);
      }

      const emojiBtn = el('button', 'fm-ch-icon-btn', '<i class="fas fa-face-smile"></i>');
      emojiBtn.title = (globalThis.PlatformLanguage?.text("channels-ui","m_1832447bbc385c","Insert emoji") ?? "Insert emoji");
      emojiBtn.setAttribute('aria-label',emojiBtn.title);
      emojiBtn.addEventListener('click', () => openEmojiPicker(emojiBtn, (emoji) => {
        composerInput.insertText(emoji);
        composerInput.focus();
      }));
      row.appendChild(emojiBtn);
      if(features.attachments)row.append(gifButton);

      if (features.attachments) {
        const fileBtn = el('button', 'fm-ch-icon-btn', '<i class="fas fa-paperclip"></i>');
        fileBtn.title = (globalThis.PlatformLanguage?.text("channels-ui","m_281fbe3da74b11","Attach a file") ?? "Attach a file");
        fileBtn.setAttribute('aria-label',fileBtn.title);
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.multiple = true;
        fileInput.style.display = 'none';
        fileBtn.addEventListener('click', () => fileInput.click());
        const upload = composerFileUploads(composerInput, pendingWrap,
          attachment => state.pendingAttachments.push(attachment),
          id => { state.pendingAttachments = state.pendingAttachments.filter(item => item.id !== id); });
        fileInput.addEventListener('change', async () => { await upload([...fileInput.files || []]); fileInput.value = ''; });
        row.append(fileBtn, fileInput);
      }

      if (features.audioNotes && root.FirstMateAudioNotes?.prepareInline) {
        const audioBtn = el('button', 'fm-ch-icon-btn', '<span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/record.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/record.svg) center/contain no-repeat"></span>');
        audioBtn.title = (globalThis.PlatformLanguage?.text("channels-ui","m_eb0aa857e4778b","Record an audio note") ?? "Record an audio note");
        audioBtn.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("channels-ui","m_eb0aa857e4778b","Record an audio note") ?? "Record an audio note"));
        audioBtn.dataset.voiceMode = 'record';
        const dictateBtn = el('button', 'fm-ch-icon-btn', '<span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat"></span>');
        dictateBtn.type = audioBtn.type = 'button';
        dictateBtn.style.fontSize = audioBtn.style.fontSize = '18px';
        dictateBtn.dataset.voiceMode = 'dictation';
        dictateBtn.title = 'Dictate message';
        dictateBtn.setAttribute('aria-label', dictateBtn.title);
        let capturing = false, captureMode='', recorderControl=null;
        const recordingState = button => control => {
          recorderControl=control;
          button.classList.toggle('voice-active',!!control);button.setAttribute('aria-pressed',String(!!control));
          button.disabled=!control;
          button.title=control?(button===dictateBtn?'Finish dictation':'Finish recording'):(button===dictateBtn?'Dictate message':'Record an audio note');
          button.setAttribute('aria-label',button.title);
        };
        const voiceEditor = composerInput;
        dictateBtn.addEventListener('click', async () => {
          if (capturing) { if(captureMode==='dictation') recorderControl?.stop(); return; }
          captureMode='dictation';
          capturing = true;
          dictateBtn.disabled = audioBtn.disabled = true;
          const channelId = state.activeChannelId;
          try {
            const prepared = await root.FirstMateAudioNotes.prepareInline(orgId, channelId, { mount:dictationMount, mode:'dictation', onRecordingState:recordingState(dictateBtn) });
            if (state.activeChannelId !== channelId || composerInput !== voiceEditor || !voiceEditor.isConnected) return;
            voiceEditor.value = [voiceEditor.value, prepared.text].filter(Boolean).join(' ');
            voiceEditor.dispatchEvent(new Event('input', { bubbles:true }));
            voiceEditor.focus();
          } catch (error) {
            if (!String(error?.message || '').toLowerCase().includes('cancelled')) showError(error);
          } finally {
            capturing = false; recorderControl=null;
            dictateBtn.classList.remove('voice-active');audioBtn.classList.remove('voice-active');
            dictateBtn.setAttribute('aria-pressed','false');audioBtn.setAttribute('aria-pressed','false');
            audioBtn.disabled=!!state.pendingAudioNote;
            dictateBtn.disabled = false;
            audioBtn.disabled = !!state.pendingAudioNote;
          }
        });
        audioBtn.addEventListener('click', async () => {
          if(capturing){if(captureMode==='record')recorderControl?.stop();return;}
          captureMode='record';
          if ( audioBtn.disabled || state.pendingAudioNote || state.editingMessageId) return;
          capturing = true;
          dictateBtn.disabled = audioBtn.disabled = true;
          const channelId = state.activeChannelId;
          let attachmentId = '';
          const removeAudio = () => {
            if (attachmentId) state.pendingAttachments = state.pendingAttachments.filter((item) => item.id !== attachmentId);
            state.pendingAudioNote = null;
            attachmentId = '';
            audioBtn.disabled = false;
          };
          try {
            const prepared = await root.FirstMateAudioNotes.prepareInline(orgId, channelId, {
              mount:audioMount,
              mode:'record',
              onRecordingState:recordingState(audioBtn),
              onRemove:removeAudio
            });
            if (state.activeChannelId !== channelId || composerInput !== voiceEditor || !voiceEditor.isConnected) return;
            attachmentId = prepared.attachment.id;
            state.pendingAudioNote = prepared.metadata;
            state.pendingAttachments.push(prepared.attachment);

          } catch (error) {
            if (!String(error?.message || '').toLowerCase().includes('cancelled')) showError(error);
            if (!state.pendingAudioNote) audioBtn.disabled = false;
          } finally {
            capturing = false; recorderControl=null;
            dictateBtn.classList.remove('voice-active');audioBtn.classList.remove('voice-active');
            dictateBtn.setAttribute('aria-pressed','false');audioBtn.setAttribute('aria-pressed','false');
            audioBtn.disabled=!!state.pendingAudioNote;
            dictateBtn.disabled = false;
          }
        });
        if (simple) row.append(dictateBtn, audioBtn); else { row.append(dictateBtn); recordingActions.push(audioBtn); }
      }

      if (features.clips && features.attachments && root.MediaRecorder && navigator.mediaDevices) {
        const addClipAttachment = (attachment) => {
          state.pendingAttachments.push(attachment);
          const chip = el('span', 'fm-ch-chip', `<i class="fas fa-video"></i> ${String(esc(attachment.file_name || 'Clip'))} <button title="${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-xmark"></i></button>`);
          chip.querySelector('button').addEventListener('click', () => {
            state.pendingAttachments = state.pendingAttachments.filter((item) => item.id !== attachment.id);
            chip.remove();
          });
          pendingWrap.appendChild(chip);
        };
        const videoClip = el('button', 'fm-ch-icon-btn', '<i class="fas fa-video"></i>');
        videoClip.title = (globalThis.PlatformLanguage?.text("channels-ui","m_f9d80bb65553c0","Record video clip") ?? "Record video clip");
        videoClip.addEventListener('click', () => recordClip('camera', addClipAttachment).catch(showError));
        const screenClip = el('button', 'fm-ch-icon-btn', '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><circle cx="12" cy="10" r="3"/></svg>');
        screenClip.title = (globalThis.PlatformLanguage?.text("channels-ui","m_be0922566fcacc","Record screen clip") ?? "Record screen clip");
        screenClip.setAttribute('aria-label', screenClip.title);
        screenClip.addEventListener('click', () => prepareScreenClip(addClipAttachment));
        videoClip.type=screenClip.type='button';videoClip.setAttribute('aria-label',videoClip.title);
        recordingActions.push(videoClip,screenClip);
      }

      bindRichMentions(composerInput,box,row);if(!simple)moreActions(row,recordingActions);
      schedule = features.richMessages ? el('button', 'fm-ch-icon-btn', '<i class="fas fa-clock"></i>') : null;
      if (schedule) {
        schedule.title = (globalThis.PlatformLanguage?.text("channels-ui","m_dc866baaa05168","Schedule message") ?? "Schedule message");
        schedule.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("channels-ui","m_dc866baaa05168","Schedule message") ?? "Schedule message"));
      }
      const send = composerSendButton('Send');
      send.type = 'button';
      const sendPair = el('div', 'fm-ch-send-pair');
      sendPair.appendChild(send);
      if (schedule) sendPair.appendChild(schedule);
      row.appendChild(sendPair);
      box.append(pendingWrap,gifPreview,row);
      composer.append(editNote, box, composerHint(), dictationMount, audioMount);
      paintGif();

      const autosize = () => {
        composerInput.style.height = 'auto';
        composerInput.style.height = `${Math.min(180, composerInput.scrollHeight)}px`;
      };
      composerInput.addEventListener('input', autosize);
      const draftKey = `channel:${state.activeChannelId}`;
      const saveDraft = debounce(() => {
        if (state.editingMessageId) return;
        const value = composerInput.value;
        if (!value.trim() && !state.pendingAttachments.length) {
          api.drafts?.remove?.(orgId, draftKey).catch(() => {});
          return;
        }
        api.drafts?.save?.(orgId, draftKey, {
          channel_id:state.activeChannelId,
          text:value,
          content:{ type:'doc', blocks:[{ type:'paragraph', text:value }] },
          attachment_ids:state.pendingAttachments.map((attachment) => attachment.id)
        }).catch(() => {});
      }, 450);
      if (features.richMessages) composerInput.addEventListener('input', saveDraft);
      if (features.richMessages) api.drafts?.get?.(orgId, draftKey).then((data) => {
        if (!composerInput.value && data?.draft?.text && state.activeChannelId === data.draft.channel_id) {
          composerInput.value = data.draft.text;
          autosize();
        }
      }).catch(() => {});

      // mention autocomplete via the shared tags library
      mentionApi?.destroy?.();
      mentionApi = null;
      try {
        if (root.FirstMateTags?.attachMentionTextarea) {
          mentionApi = root.FirstMateTags.attachMentionTextarea(composerInput, { orgId, source: 'channels', memberIds: conversationMemberIds, onSelect:user=>{if (!composerInput.mentionUsers.some(item=>item.id===user.id)) composerInput.mentionUsers.push(user);} }) || null;
          composerInput._mentionApi = mentionApi;
        }
      } catch (error) {}

      bindTyping(composerInput);
      const polish=mountPolishButton(composerInput,row,()=>state.activeChannelId+':'+state.editingMessageId,()=>send.disabled || !!box.querySelector('.voice-active'));
      if(simple)simplifyComposer(formatBar,[emojiBtn,features.attachments && gifButton,row.querySelector(':scope>[data-mention-button]'),polish?.button,...recordingActions],composerInput);

      const doSend = async () => {
        if(send.disabled)return;
        if (postingBlocked()) return showError(new Error('Only channel managers can post here.'));
        if (composerInput.uploadingFiles) return showError(new Error('Wait for attachments to finish uploading.'));
        const text = composerInput.value.trim();
        if (!text && !state.pendingAttachments.length && (state.editingMessageId || !gifDrafts.get(channelId))) return;
        const selectedGif=gifDrafts.get(channelId);
        const wasEditing=Boolean(state.editingMessageId && !state.editingThread);
        send.disabled = true;
        try {
          if (state.editingMessageId && !state.editingThread) {
            const data = await api.messages.edit(orgId, state.editingMessageId, {
              text,
              mention_users: collectMentions(text),
              ...(features.audienceSelector && state.activeChannel.type === 'project' ? { audience: composerState.audience } : {})
            });
            replaceMessage(data.message);
            cancelEdit();
          } else {
            const clientMsgId = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
            const data = await api.messages.post(orgId, channelId, {
              text,
              content:{ type:'doc', blocks:[{ type:'paragraph', text:text || '' }] },
              content_schema_version:1,
              client_msg_id: clientMsgId,
              mention_users: collectMentions(text),
              attachment_ids: state.pendingAttachments.map((attachment) => attachment.id),
              metadata:{...(state.pendingAudioNote?{audio_note:state.pendingAudioNote}:{}),...(selectedGif?{giphy:selectedGif}:{})},
              ...(features.audienceSelector && state.activeChannel.type === 'project' ? { audience: composerState.audience } : {}),
              ...(composerState.tags.length ? { tags: composerState.tags } : {})
            });
            if(gifDrafts.get(channelId)===selectedGif)gifDrafts.delete(channelId);
            if(!box.isConnected || state.activeChannelId!==channelId){if(features.richMessages)api.drafts?.remove?.(orgId,draftKey).catch(()=>{});return;}
            if (!state.messages.some((item) => item.id === data.message.id)) state.messages.push(data.message);
            state.pendingAttachments = [];
            state.pendingAudioNote = null;
            paintGif();
            audioMount.innerHTML = '';
            pendingWrap.innerHTML = '';
            if (features.richMessages) api.drafts?.remove?.(orgId, draftKey).catch(() => {});
            renderMessages();
            scheduleMarkRead();
          }
          stopTyping(); if(!wasEditing)composerInput.value = '';
          autosize();
          composerInput.mentionUsers=[];mentionApi?.setSelectedMentions?.([]);
        } catch (error) {
          showError(sendFailure(error));
        } finally {
          send.disabled = false;
          composerInput.focus();
        }
      };
      send.addEventListener('click', doSend);
      schedule?.addEventListener('click', () => {
        if(schedule.disabled || gifDrafts.has(channelId))return;
        const validateDraft=()=>{if(composerInput.uploadingFiles)throw new Error('Wait for attachments to finish uploading.');if(gifDrafts.has(channelId))throw new Error('GIF messages cannot be scheduled.');return composerInput.value.trim();};
        try{if(!validateDraft() && !state.pendingAttachments.length)return;}catch(error){showError(error);return;}
        let scheduling=false;
        const saveSchedule=async(date,close)=>{
          if(scheduling)return;
          scheduling=true;schedule.disabled=true;send.disabled=true;
          try {
            const text=validateDraft();
            if(!text && !state.pendingAttachments.length)throw new Error('Write a message or add an attachment.');
            if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) throw new Error('Choose a future date and time.');
            const scheduledResult = await api.scheduled.create(orgId, {
              channel_id:channelId,
              text,
              content:{ type:'doc', blocks:[{ type:'paragraph', text }] },
              attachment_ids:state.pendingAttachments.map((attachment) => attachment.id),
              scheduled_at:date.toISOString(),
              timezone:Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.()).resolvedOptions().timeZone || 'UTC',
              client_operation_id:`schedule_${Date.now().toString(36)}`
            });
            if(state.destroyed || state.activeChannelId!==channelId || !composerInput.isConnected){close();return;}
            if (scheduledResult.scheduled_message) { state.scheduledMessages.push(scheduledResult.scheduled_message); renderMessages(); }
            composerInput.value = '';autosize();
            state.pendingAttachments = [];
            pendingWrap.innerHTML = '';
            api.drafts?.remove?.(orgId, draftKey).catch(() => {});
            close();
            await refreshScheduledMessages();
            root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("channels-ui","m_adcf3157ee531f","Message scheduled") ?? "Message scheduled"), ((v0) => globalThis.PlatformLanguage?.text("channels-ui","m_030b85747ce9b2",`It will send ${v0}.`,{v0}) ?? `It will send ${v0}.`)(date.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.())), true);
          } catch (error) { showError(error); }
          finally{scheduling=false;schedule.disabled=gifDrafts.has(channelId);send.disabled=false;}

        };
        const customTime=async()=>{
        if (!root.FirstMateDateTimePicker?.mount) {
          try { await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/libraries/date-time-picker/date-time-picker.js?v=20260929-inline';script.onload=resolve;script.onerror=reject;document.head.append(script);}); }
          catch (_) { showError(new Error('The scheduling calendar could not load. Please try again.')); return; }
        }
        let inlinePicker;
        showModal('Schedule message', (body) => {
          const defaultDate = new Date(Date.now() + 60 * 60_000);
          defaultDate.setMinutes(Math.ceil(defaultDate.getMinutes() / 15) * 15, 0, 0);
          body.closest('.fm-ch-modal').style.width='min(680px, calc(100vw - 32px))';
          body.innerHTML = `<input hidden required aria-label="Scheduled date and time" type="datetime-local" data-field="scheduled" value="${String(new Date(defaultDate.getTime() - defaultDate.getTimezoneOffset() * 60000).toISOString().slice(0,16))}"><div data-schedule-calendar></div>`;
          const earliest=new Date(Date.now()+60_000);
          body.querySelector('input').min=new Date(earliest.getTime()-earliest.getTimezoneOffset()*60_000).toISOString().slice(0,16);
          inlinePicker=root.FirstMateDateTimePicker.mount(body.querySelector('[data-schedule-calendar]'),body.querySelector('input'));
          return ()=>inlinePicker?.destroy();
        }, [{label:'Schedule send',primary:true,onClick:(close)=>saveSchedule(new Date(inlinePicker?.readValue() || ''),close)}]);
        };
        showPopover(schedule,pop=>{
          const menu=el('div','fm-ch-schedule-menu');menu.setAttribute('role','menu');menu.append(el('header','','Schedule message'));
          for(const [label,days] of [['Tomorrow at 9:00 AM',1],['Next Monday at 9:00 AM',null]]){
            const button=el('button','',label);button.type='button';button.setAttribute('role','menuitem');button.onclick=async()=>{if(scheduling)return;const date=new Date();date.setDate(date.getDate()+(days ?? ((1-date.getDay()+7)%7 || 7)));date.setHours(9,0,0,0);button.disabled=true;await saveSchedule(date,closePopover);if(button.isConnected)button.disabled=false;};menu.append(button);
          }
          menu.append(el('hr'));const custom=el('button','','Custom time');custom.type='button';custom.setAttribute('role','menuitem');custom.onclick=()=>{closePopover();customTime();};menu.append(custom);pop.append(menu);
        });
      });
      bindEnterToSend(composerInput, doSend);
      composerInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && state.editingMessageId) cancelEdit();
      });

      let draftBeforeEdit=null;
      function cancelEdit(){
        state.editingMessageId = '';
        editNote.style.display = 'none';
        composerInput.value = draftBeforeEdit ?? '';
        draftBeforeEdit=null;labelComposerSend(send,'Send');if(schedule)schedule.hidden=false;gifButton.disabled=false;gifPreview.hidden=false;
        autosize();
      }

      composer._startEdit = (message) => {
        if(!state.editingMessageId)draftBeforeEdit=composerInput.value;
        state.editingMessageId = message.id;
        state.editingThread = false;
        editNote.style.display = 'flex';
        editNote.innerHTML = `<span>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_6a6c0d2dcfcb47","Editing message") ?? "Editing message")}</span><button>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>`;
        editNote.querySelector('button').addEventListener('click', cancelEdit);
        composerInput.value = message.text;
        composerInput.mentionUsers = [...(message.mention_users || []),...(message.metadata?.mention_broadcasts || []).map(name=>({id:'broadcast:'+name,name}))];
        mentionApi?.setSelectedMentions?.(composerInput.mentionUsers);
        labelComposerSend(send,'Save changes');if(schedule)schedule.hidden=true;gifButton.disabled=true;gifPreview.hidden=true;
        composerState.audience = [...(message.audience || [])];
        autosize();
        composerInput.focus();
      };
    }

    function startEdit(message, { inThread } = {}){
      if (inThread && state.thread) {
        panel._startEdit?.(message);
        return;
      }
      composer._startEdit?.(message);
    }

    // --- side panel: thread / pins ----------------------------------------------------

    async function openThread(rootId, { silent, resetComposer } = {}){
      if (!features.threads) return;
      try {
        const data = await api.messages.thread(orgId, rootId);
        const preserveComposer = silent && !resetComposer && state.threadRootId === rootId;
        state.threadRootId = rootId;
        state.thread = { root: data.root, replies: data.replies || [] };
        const rootIndex = state.messages.findIndex(message => message.id === rootId);
        if (rootIndex >= 0) {
          state.messages[rootIndex] = data.root;
          renderMessages({ keepScroll: true });
        }
        renderPanel({ scrollToEnd: !silent, preserveComposer });
        const lastReplySeq = Math.max(0, ...(state.thread.replies || []).map((reply) => Number(reply.seq) || 0));
        api.threads.markRead?.(orgId, rootId, lastReplySeq).catch(() => {});
        if (!silent) options.onNavigate?.({ channel: state.activeChannelId, thread: rootId });
      } catch (error) {
        showError(error);
      }
    }

    function closePanel(){
      state.threadRootId = '';
      state.thread = null;
      state.panelMode = '';
      renderPanel();
      options.onNavigate?.({ channel: state.activeChannelId, thread: '' });
    }

    async function refreshVisiblePins(){
      if(state.activeTab!=='pins' && state.panelMode!=='pins')return;
      const channelId=state.activeChannelId;
      try{
        const data=await api.pins.list(orgId,channelId);
        if(state.destroyed || state.activeChannelId!==channelId)return;
        state.pinned=data.messages||[];
        if(state.activeTab==='pins' && state.view==='channel')renderResourceLikeMessages(state.pinned);
        if(state.panelMode==='pins')renderPanel();
      }catch(error){showError(error);}
    }

    async function openPinsPanel(){
      try {
        const channelId=state.activeChannelId;
        const data = await api.pins.list(orgId, channelId);
        if(state.destroyed || state.activeChannelId!==channelId)return;
        state.panelMode = 'pins';
        state.pinned = data.messages || [];
        state.threadRootId = '';
        state.thread = null;
        renderPanel();
      } catch (error) {
        showError(error);
      }
    }

    function renderPanel(panelOptions = {}){
      if (state.thread) {
        // GP-402: a refresh of the open thread reconciles its replies in place and keeps the composer, the reader's
        // scroll and any menu or playing note; the panel is built whole only when a thread opens.
        const rootId = state.thread.root?.id;
        const currentBody = panel.querySelector(':scope > .fm-ch-panel-body');
        const existingComposer = panelOptions.preserveComposer ? panel.querySelector('.fm-ch-composer') : null;
        const sameThread = Boolean(existingComposer && currentBody && panel._threadRootId === rootId);
        const scrollTop = currentBody?.scrollTop || 0;
        const nearBottom = sameThread && currentBody.scrollHeight - currentBody.scrollTop - currentBody.clientHeight < 80;
        const existing = sameThread ? existingRows(currentBody) : new Map();
        const context = `thread|${membersKey()}`;
        const nodes = [keptMessageRow(existing, state.thread.root, { inThread: true, context })];
        if (state.thread.replies.length) {
          const count = `${state.thread.replies.length} ${state.thread.replies.length === 1 ? 'reply' : 'replies'}`;
          nodes.push(keptNode(existing, `count|${count}`, () => el('div', 'fm-ch-day', count)));
        }
        let replyDay = dayKey(state.thread.root.created_at);
        for (const reply of state.thread.replies) {
          const nextDay = dayKey(reply.created_at);
          if(nextDay !== replyDay) { nodes.push(keptNode(existing, `day|${nextDay}|${fmtDay(reply.created_at)}`, () => dayDivider(reply.created_at))); replyDay = nextDay; }
          nodes.push(keptMessageRow(existing, reply, { inThread: true, context }));
        }
        if (sameThread) {
          reconcileChildren(currentBody, nodes);
          if (panelOptions.scrollToEnd !== false || nearBottom) currentBody.scrollTop = currentBody.scrollHeight;
          return;
        }
        panel.style.display = 'flex';
        panel.innerHTML = '';
        panel._threadRootId = rootId; panel._pinsPanel = false;
        const head = el('div', 'fm-ch-panel-head', `<span>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_13f4d69b6c2991","Thread") ?? "Thread")}</span>`);
        const close = el('button', 'fm-ch-icon-btn', '<i class="fas fa-xmark"></i>');
        close.addEventListener('click', closePanel);
        head.appendChild(close);
        const body = el('div', 'fm-ch-panel-body');
        body.append(...nodes);
        const threadComposer = existingComposer || el('div', 'fm-ch-composer');
        if (!existingComposer) buildThreadComposer(threadComposer);
        panel.append(head, body, threadComposer);
        if (panelOptions.scrollToEnd !== false) body.scrollTop = body.scrollHeight;
        else body.scrollTop = scrollTop;
        return;
      }
      panel._threadRootId = '';
      if (state.panelMode === 'pins') {
        const pinRows = (existing) => (state.pinned || []).map(message => {
          const result = keptMessageRow(existing, message, { context: `pin-panel|${membersKey()}` });
          if (!result._pinPanelLink) {
            const open = el('button', 'fm-ch-thread-link', 'View in conversation');
            open.type = 'button';
            open.addEventListener('click', () => { closePanel(); revealMessage(message.id); });
            result.querySelector('.fm-ch-msg-content')?.append(open);
            result._pinPanelLink = true;
          }
          return result;
        });
        // GP-402: the open pins panel is reconciled by message id when the pins are read again.
        const currentBody = panel._pinsPanel ? panel.querySelector(':scope > .fm-ch-panel-body') : null;
        if (currentBody) {
          const existing = existingRows(currentBody);
          reconcileChildren(currentBody, state.pinned?.length ? pinRows(existing) : [keptNode(existing, 'pins-empty', pinsEmptyState)]);
          return;
        }
        panel.style.display = 'flex';
        panel.innerHTML = '';
        panel._pinsPanel = true;
        const head = el('div', 'fm-ch-panel-head', `<span><i class="fas fa-thumbtack"></i>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_55feed3cbfa4d3"," Pinned") ?? " Pinned")}</span>`);
        const close = el('button', 'fm-ch-icon-btn', '<i class="fas fa-xmark"></i>');
        close.addEventListener('click', closePanel);
        head.appendChild(close);
        const body = el('div', 'fm-ch-panel-body');
        if (!state.pinned?.length) body.append(keptNode(new Map(), 'pins-empty', pinsEmptyState));
        else body.append(...pinRows(new Map()));
        panel.append(head, body);
        return;
      }
      panel._pinsPanel = false;
      panel.style.display = 'none';
      panel.innerHTML = '';
    }

    function mountPolishButton(editor,row,identity,isBusy){
      if(!features.ai || !api.compose?.polish)return;
      return mountDraftPolish(editor,row,{identity,isBusy,isCurrent:()=>!state.destroyed,onError:showError,lockRoot:editor.closest('.fm-ch-composer-box'),request:(input,options)=>api.compose.polish(orgId,state.activeChannelId,input,options)});
    }

    function buildThreadComposer(node){
      if (postingBlocked()) { node.append(el('div','fm-ch-empty','Only channel managers can reply here. You can still react to messages.')); return; }
      const channelId=state.activeChannelId, rootId=state.threadRootId;
      const box = el('div', 'fm-ch-composer-box');
      const threadInput = createMessageEditor('Reply…');
      bindTyping(threadInput);
      const threadFiles = [];
      let threadGif=null,threadAudioNote=null,threadCapturing=false,threadCaptureMode='',threadControl=null,editingId='';
      const threadCurrent=()=>node.isConnected && !state.destroyed && state.activeChannelId===channelId && state.threadRootId===rootId;
      const audioMount=el('div','fm-ch-audio-mount'),dictationMount=el('div','fm-ch-audio-mount');
      const removeThreadFile=id=>{const index=threadFiles.findIndex(file=>file.id===id);if(index>=0)threadFiles.splice(index,1);};
      const gifPreview=el('div');
      const paintGif=()=>renderGifDraft(gifPreview,threadGif,()=>{if(send.disabled)return;threadGif=null;paintGif();});
      const gifButton=createGifPickerButton({orgId,onError:showError,onSelect:selected=>{if(!node.isConnected)return;if(send.disabled)throw Error('Wait for the reply to finish sending.');threadGif=selected;paintGif();}});
      const pendingWrap = el('div', 'fm-ch-pending-files');
      const uploadThreadFiles=composerFileUploads(threadInput,pendingWrap,attachment=>threadFiles.push(attachment),removeThreadFile);
      const formatBar=features.richMessages ? messageFormatBar(threadInput) : null,simple=!!formatBar && phoneComposer();
      if (formatBar) box.appendChild(formatBar);
      box.appendChild(threadInput);

      const row = el('div', 'fm-ch-composer-row');
      const send = composerSendButton('Reply');
      send.type = 'button';
      const broadcastLabel = el('label', 'fm-ch-reply-broadcast');
      const broadcast = document.createElement('input');
      broadcast.type = 'checkbox';
      broadcastLabel.append(broadcast, document.createTextNode('Also send to channel'));
      box.append(pendingWrap,gifPreview,broadcastLabel);
      const tool=(label,html)=>{const button=el('button','fm-ch-icon-btn',html);button.type='button';button.title=label;button.setAttribute('aria-label',label);return button;};
      const emoji=tool('Insert emoji','<i class="fas fa-face-smile" aria-hidden="true"></i>');emoji.onmousedown=()=>threadInput.saveSelection();emoji.onclick=()=>openEmojiPicker(emoji,value=>{threadInput.insertText(value);threadInput.focus();});row.append(emoji);
      const uploadControls=[],recordingActions=[];
      if(features.attachments){
        row.append(gifButton);const attach=tool('Attach a file','<i class="fas fa-paperclip" aria-hidden="true"></i>'),input=el('input');input.type='file';input.multiple=true;input.hidden=true;attach.onclick=()=>input.click();input.onchange=async()=>{await uploadThreadFiles([...input.files || []]);input.value='';};row.append(attach,input);uploadControls.push(attach);
      }
      if(features.audioNotes && root.FirstMateAudioNotes?.prepareInline){
        const icon=mode=>'<span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:18px;height:18px;background:currentColor;mask:url(/libraries/voice-icons/'+mode+'.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/'+mode+'.svg) center/contain no-repeat"></span>';
        const dictate=tool('Dictate message',icon('dictation')),audio=tool('Record an audio note',icon('record'));audio.dataset.voiceMode='record';dictate.dataset.voiceMode='dictation';if(simple)row.append(dictate,audio);else{row.append(dictate);recordingActions.push(audio);}uploadControls.push(audio);
        for(const [mode,button,mount] of [['dictation',dictate,dictationMount],['record',audio,audioMount]])button.onclick=async()=>{
          if(threadCapturing){if(threadCaptureMode===mode)threadControl?.stop();return;}
          if(send.disabled || (mode==='record' && (editingId || threadAudioNote)))return;
          threadCapturing=true;threadCaptureMode=mode;dictate.disabled=audio.disabled=true;let audioId='';
          try{
            const prepared=await root.FirstMateAudioNotes.prepareInline(orgId,channelId,{mount,mode,onRecordingState:control=>{if(!threadCurrent()){control?.stop();return;}threadControl=control;button.classList.toggle('voice-active',!!control);button.disabled=!control;button.setAttribute('aria-pressed',String(!!control));button.title=control ? (mode==='record'?'Finish recording':'Finish dictation') : (mode==='record'?'Record an audio note':'Dictate message');button.setAttribute('aria-label',button.title);},onRemove:()=>{removeThreadFile(audioId);threadAudioNote=null;audio.disabled=!!editingId;}});
            if(!threadCurrent())return;
            if(mode==='dictation'){threadInput.value=[threadInput.value,prepared.text].filter(Boolean).join(' ');threadInput.dispatchEvent(new Event('input',{bubbles:true}));threadInput.focus();}
            else{audioId=prepared.attachment.id;threadFiles.push(prepared.attachment);threadAudioNote=prepared.metadata;}
          }catch(error){if(!String(error?.message || '').toLowerCase().includes('cancelled'))showError(error);}
          finally{threadCapturing=false;threadControl=null;for(const [b,label] of [[dictate,'Dictate message'],[audio,'Record an audio note']]){b.classList.remove('voice-active');b.setAttribute('aria-pressed','false');b.title=label;b.setAttribute('aria-label',label);}dictate.disabled=false;audio.disabled=!!editingId || !!threadAudioNote;}
        };
        const watcher=new MutationObserver(()=>{if(!node.isConnected){threadControl?.stop();watcher.disconnect();}});watcher.observe(container,{childList:true,subtree:true});
      }
      if(features.clips && features.attachments && root.MediaRecorder && navigator.mediaDevices){
        const addClip=attachment=>{if(!threadCurrent())return;threadFiles.push(attachment);const chip=el('span','fm-ch-chip','<i class="fas fa-video" aria-hidden="true"></i> '+esc(attachment.file_name || 'Clip')+' <button type="button" aria-label="Remove attachment">×</button>');chip.querySelector('button').onclick=()=>{removeThreadFile(attachment.id);chip.remove();};pendingWrap.append(chip);};
        const video=tool('Record video clip','<i class="fas fa-video" aria-hidden="true"></i>'),screen=tool('Record screen clip','<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>');video.onclick=()=>recordClip('camera',addClip).catch(showError);screen.onclick=()=>prepareScreenClip(addClip);recordingActions.push(video,screen);uploadControls.push(video,screen);
      }
      bindRichMentions(threadInput,box,row);if(!simple)moreActions(row,recordingActions);row.append(send);box.append(row);node.append(box,composerHint(),dictationMount,audioMount);
      let threadMentionApi = null;
      try {
        if (root.FirstMateTags?.attachMentionTextarea) {
          threadMentionApi = root.FirstMateTags.attachMentionTextarea(threadInput, { orgId, source: 'channels', memberIds: conversationMemberIds }) || null;
          threadInput._mentionApi = threadMentionApi;
        }
      } catch (error) {}
      const polish=mountPolishButton(threadInput,row,()=>state.activeChannelId+':'+state.threadRootId+':'+editingId,()=>send.disabled || threadCapturing);
      if(simple)simplifyComposer(formatBar,[emoji,features.attachments && gifButton,row.querySelector(':scope>[data-mention-button]'),polish?.button,...recordingActions],threadInput);
      const editNote = el('div', 'fm-ch-edit-note');
      editNote.style.display = 'none';
      node.prepend(editNote);
      const doSend = async () => {
        if (send.disabled) return;
        if(threadCapturing)return showError(new Error('Finish recording before sending your reply.'));
        const text = threadInput.value.trim();
        if (threadInput.uploadingFiles) return showError(new Error('Wait for attachments to finish uploading.'));
        if (!text && !threadFiles.length && (editingId || !threadGif)) return;
        send.disabled = true;
        try {
          const mentions = [...new Map((threadMentionApi ? threadMentionApi.confirmedMentions() : threadInput.mentionUsers.filter(user => text.includes(`@${user.name}`))).map(user=>[user.id || user.user_id || user.email,user])).values()];
          if (editingId) {
            const data = await api.messages.edit(orgId, editingId, { text, mention_users: mentions });
            replaceMessage(data.message);
            editingId = '';
            editNote.style.display = 'none';
            broadcastLabel.hidden = false;gifButton.disabled=false;gifPreview.hidden=false;
          } else {
            await api.messages.post(orgId, channelId, {
              text,
              parent_id: rootId,
              reply_broadcast: broadcast.checked,
              metadata:{...(threadGif?{giphy:threadGif}:{}),...(threadAudioNote?{audio_note:threadAudioNote}:{})},
              attachment_ids: threadFiles.map(file => file.id),
              client_msg_id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
              mention_users: mentions
            });
            threadGif=null;threadAudioNote=null;audioMount.replaceChildren();paintGif();threadFiles.length=0;pendingWrap.replaceChildren();threadInput.value='';
            if(!node.isConnected || state.activeChannelId!==channelId || state.threadRootId!==rootId)return;
            await openThread(rootId, { silent: true, resetComposer: true });
            await refreshActiveMessages();
          }
          stopTyping(); threadInput.value = '';
          threadInput.mentionUsers=[];threadMentionApi?.setSelectedMentions?.([]);
        } catch (error) {
          showError(sendFailure(error));
        } finally {
          send.disabled = false;
        }
      };
      send.addEventListener('click', doSend);
      bindEnterToSend(threadInput, doSend);
      panel._startEdit = (message) => {
        editingId = message.id;gifButton.disabled=true;gifPreview.hidden=true;uploadControls.forEach(button=>button.disabled=true);
        broadcastLabel.hidden = true;
        editNote.style.display = 'flex';
        editNote.innerHTML = `<span>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_34e633033239eb","Editing reply") ?? "Editing reply")}</span><button>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>`;
        editNote.querySelector('button').addEventListener('click', () => {
          editingId = '';gifButton.disabled=false;gifPreview.hidden=false;uploadControls.forEach(button=>button.disabled=button.dataset.voiceMode==='record' && !!threadAudioNote);
          broadcastLabel.hidden = false;
          editNote.style.display = 'none';
          threadInput.value = '';
        });
        threadInput.value = message.text;
        threadInput.mentionUsers = [...(message.mention_users || []),...(message.metadata?.mention_broadcasts || []).map(name=>({id:'broadcast:'+name,name}))];
        threadMentionApi?.setSelectedMentions?.(threadInput.mentionUsers);
        threadInput.focus();
      };
    }

    // --- attention / saved / search views -----------------------------------------------

    function beginStandaloneView(view){
      state.view = view;
      state.threadRootId = '';
      state.thread = null;
      state.activeTab = '';
      showMobileConversation();
      renderPanel();
      renderHeader();
      renderTabs();
      renderSidebar();
      composer.innerHTML = '';
      typingBar.textContent = '';
      list.innerHTML = `<div class="fm-ch-empty"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b0f32b15b02e72"," Loading...") ?? " Loading...")}</div>`;
    }

    async function openUnreadsView(){
      beginStandaloneView('unreads');
      try {
        const data = await api.readState.messages(orgId, { limit:100 });
        list.innerHTML = '';
        const toolbar = el('div', 'fm-ch-view-toolbar');
        toolbar.innerHTML = `<span><strong>${String(Number(data.total_unread || 0))}</strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_d6f1ae5e7d9a04"," unread messages") ?? " unread messages")}</span><span class="fm-ch-view-summary">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_7f3dff4cdd30a9","Grouped by conversation") ?? "Grouped by conversation")}</span>`;
        list.appendChild(toolbar);
        if (!data.conversations?.length) {
          list.appendChild(el('div', 'fm-ch-empty', '<i class="fas fa-circle-check"></i><br>You are all caught up.'));
          return;
        }
        for (const group of data.conversations) {
          const section = el('section', 'fm-ch-unread-group');
          const heading = el('div', 'fm-ch-unread-head');
          const toggle = el('button', 'fm-ch-icon-btn', '<i class="fas fa-chevron-down"></i>');
          const title = el('strong', '', esc(group.channel?.display_name || group.channel?.name || 'Conversation'));
          title.style.cursor = 'pointer';
          title.addEventListener('click', () => setChannel(group.channel.id));
          const count = el('span', 'fm-ch-unread-count', `${(group.messages || []).length} unread`);
          const messages = el('div', 'fm-ch-unread-messages');
          for (const message of group.messages || []) messages.appendChild(messageRow(message));
          toggle.addEventListener('click', () => {
            messages.hidden = !messages.hidden;
            toggle.innerHTML = `<i class="fas fa-chevron-${messages.hidden ? 'right' : 'down'}"></i>`;
          });
          const done = el('button', 'fm-ch-btn', 'Mark conversation read');
          done.addEventListener('click', async () => {
            await api.readState.markRead(orgId, group.channel.id, Number(group.channel.message_seq || group.messages.at(-1)?.seq || 0));
            section.remove();
          });
          heading.append(toggle, title, count, done);
          section.append(heading, messages);
          list.appendChild(section);
        }
      } catch (error) { showError(error); }
    }

    async function markAllReadWithUndo(){
      try {
        const result = await api.readState.markAllRead(orgId);
        await openUnreadsView();
        const undo = async () => {
          await api.readState.undo(orgId, result.operation_id);
          await loadChannels();
          await openUnreadsView();
        };
        if (root.Portal?.ui?.showToast) {
          root.Portal.ui.showToast((globalThis.PlatformLanguage?.text("channels-ui","m_70757cc690568f","All messages marked read") ?? "All messages marked read"), (globalThis.PlatformLanguage?.text("channels-ui","m_9664a34f6e1e30","Use Undo within 30 seconds from the Channels header.") ?? "Use Undo within 30 seconds from the Channels header."), true);
        }
        const button = el('button', 'fm-ch-btn', 'Undo mark all read');
        button.style.margin = '12px auto';
        button.addEventListener('click', undo);
        list.prepend(button);
      } catch (error) { showError(error); }
    }

    async function openActivityView(){
      beginStandaloneView('activity');
      try {
        const data = await api.activity.list(orgId, { limit:150 });
        list.innerHTML = '';
        const items = data.items || [];
        const toolbar = el('div', 'fm-ch-view-toolbar');
        const results = el('div');
        const filters = [['all', 'All'], ['mention', 'Mentions'], ['thread_reply', 'Threads'], ['reaction', 'Reactions'], ['huddle', 'Huddles']];
        const render = () => {
          results.innerHTML = '';
          const visible = items.filter((item) => {
            const kind = cleanText(item.kind);
            const kindMatches = state.activityFilter === 'all'
              || (state.activityFilter === 'huddle' ? kind.startsWith('huddle_') : kind === state.activityFilter);
            return kindMatches && (!state.activityUnreadOnly || !item.read_at);
          });
          toolbar.querySelector('.fm-ch-view-summary').textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("channels-ui","m_edf6b0d1b49ce8",`${v0} shown · ${v1} unread`,{v0,v1}) ?? `${v0} shown · ${v1} unread`)(visible.length,items.filter((item) => !item.read_at).length);
          for (const button of toolbar.querySelectorAll('[data-activity-filter]')) {
            button.classList.toggle('on', button.dataset.activityFilter === state.activityFilter);
          }
          toolbar.querySelector('[data-activity-unread]')?.classList.toggle('on', state.activityUnreadOnly);
          if (!visible.length) {
            results.appendChild(el('div', 'fm-ch-empty', state.activityUnreadOnly ? 'No unread activity in this category.' : 'No activity in this category yet.'));
            return;
          }
          let lastDay = '';
          for (const item of visible) {
            const day = dayKey(item.created_at);
            if (day !== lastDay) {
              results.appendChild(dayDivider(item.created_at));
              lastDay = day;
            }
            const kind = cleanText(item.kind);
            const labels = {
              mention:['Mention', 'fa-at'],
              direct_message:['Direct message', 'fa-message'],
              thread_reply:['Thread reply', 'fa-comments'],
              reaction:['Reaction', 'fa-face-smile'],
              huddle_started:['Huddle started', 'fa-headphones'],
              huddle_ended:['Huddle ended', 'fa-phone-slash']
            };
            const [label, icon] = labels[kind] || [kind.replace(/_/g, ' ') || 'Activity', 'fa-bell'];
            const previewText = cleanText(item.text);
            const showPreview = previewText && previewText.toLocaleLowerCase() !== label.toLocaleLowerCase();
            const row = el('div', `fm-ch-attention-row${item.read_at ? '' : ' unread'}`);
            row.innerHTML = `<span class="fm-ch-attention-icon"><i class="fas ${String(icon)}"></i></span><span class="fm-ch-attention-main"><span class="fm-ch-attention-heading"><span class="fm-ch-attention-title">${((v1,v2) => globalThis.PlatformLanguage?.htmlText("channels-ui","m_c59a4df2d5e7e9",`${v1} in ${v2}`,{v1,v2}) ?? `${v1} in ${v2}`)(esc(label),esc(item.channel_name || 'a conversation'))}</span><span class="fm-ch-result-meta">${String(esc(fmtDateTime(item.created_at)))}</span></span>${String(showPreview ? `<span class="fm-ch-attention-copy">${renderBody({ text:previewText })}</span>` : '')}</span><span class="fm-ch-attention-actions">${String(item.read_at ? '' : `<span class="fm-ch-attention-dot" title="${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_e6bd48170f22a4","Unread") ?? "Unread")}"></span>`)}</span>`;
            row.addEventListener('click', async (event) => {
              if (event.target.closest('button')) return;
              await api.activity.update(orgId, item.id, { read:true }).catch(() => {});
              item.read_at = new Date().toISOString();
              await setChannel(item.channel_id, { reveal:item.message_id });
              if (item.root_message_id) await openThread(item.root_message_id);
            });
            const actions = row.querySelector('.fm-ch-attention-actions');
            if (!item.read_at) {
              const read = el('button', 'fm-ch-icon-btn', '<i class="fas fa-check"></i>');
              read.title = (globalThis.PlatformLanguage?.text("channels-ui","m_3ade71c99c71d0","Mark read") ?? "Mark read");
              read.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("channels-ui","m_1ec8982748eb43","Mark activity read") ?? "Mark activity read"));
              read.addEventListener('click', async (event) => {
                event.stopPropagation();
                await api.activity.update(orgId, item.id, { read:true });
                item.read_at = new Date().toISOString();
                render();
              });
              actions.appendChild(read);
            }
            results.appendChild(row);
          }
        };
        for (const [value, label] of filters) {
          const button = el('button', 'fm-ch-filter', esc(label));
          button.dataset.activityFilter = value;
          button.addEventListener('click', () => { state.activityFilter = value; render(); });
          toolbar.appendChild(button);
        }
        const unread = el('button', 'fm-ch-filter', 'Unread');
        unread.dataset.activityUnread = 'true';
        unread.addEventListener('click', () => { state.activityUnreadOnly = !state.activityUnreadOnly; render(); });
        toolbar.append(unread, el('span', 'fm-ch-view-summary'));
        list.append(toolbar, results);
        render();
      } catch (error) { showError(error); }
    }

    async function openThreadsView(){
      beginStandaloneView('threads');
      try {
        const data = await api.threads.list(orgId);
        list.innerHTML = '';
        const threads = data.threads || [];
        const toolbar = el('div', 'fm-ch-view-toolbar');
        const all = el('button', 'fm-ch-filter on', 'All threads');
        const unread = el('button', 'fm-ch-filter', 'Unread');
        const summary = el('span', 'fm-ch-view-summary');
        toolbar.append(all, unread, summary);
        const results = el('div');
        const render = () => {
          results.innerHTML = '';
          all.classList.toggle('on', !state.threadsUnreadOnly);
          unread.classList.toggle('on', state.threadsUnreadOnly);
          const visible = threads.filter((thread) => !state.threadsUnreadOnly || Number(thread.unread_count) > 0);
          summary.textContent = ((v0,v1,v2) => globalThis.PlatformLanguage?.text("channels-ui","m_6dfc68be1187f5",`${v0} thread${v1} · ${v2} unread replies`,{v0,v1,v2}) ?? `${v0} thread${v1} · ${v2} unread replies`)(visible.length,visible.length === 1 ? '' : 's',threads.reduce((sum, thread) => sum + Number(thread.unread_count || 0), 0));
          if (!visible.length) {
            results.appendChild(el('div', 'fm-ch-empty', state.threadsUnreadOnly ? 'No unread thread replies.' : 'Threads you participate in or follow will appear here.'));
            return;
          }
          for (const thread of visible) {
            const channel = state.channelsById.get(thread.root.channel_id);
            const latest = (thread.replies || []).at(-1);
            const card = el('article', `fm-ch-thread-card${Number(thread.unread_count) ? ' unread' : ''}`);
            const head = el('div', 'fm-ch-thread-card-head', `<strong>${String(esc(channel?.display_name || channel?.name || 'Conversation'))}</strong><span>${((v1) => globalThis.PlatformLanguage?.htmlText("channels-ui","m_4d41aac4ff52eb",`${v1} replies`,{v1}) ?? `${v1} replies`)(Number(thread.root.reply_count || thread.replies?.length || 0))}</span><span>${String(esc(fmtDateTime(thread.root.last_reply_at || latest?.created_at || thread.root.created_at)))}</span>`);
            if (Number(thread.unread_count)) {
              const markRead = el('button', 'fm-ch-btn', 'Mark read');
              markRead.style.marginLeft = 'auto';
              markRead.addEventListener('click', async (event) => {
                event.stopPropagation();
                await api.threads.markRead(orgId, thread.root.id, Number(thread.last_reply_seq || latest?.seq || 0));
                thread.unread_count = 0;
                render();
              });
              head.appendChild(markRead);
            }
            const body = el('div', 'fm-ch-thread-card-body');
            body.appendChild(messageRow(thread.root, { inThread:true }));
            if (latest) body.appendChild(el('div', 'fm-ch-thread-latest', `<strong>${esc(latest.author?.name || 'Someone')}</strong> ${renderBody(latest)}<div class="fm-ch-result-meta">${esc(fmtDateTime(latest.created_at))}</div>`));
            card.append(head, body);
            card.addEventListener('click', (event) => {
              if (!event.target.closest('button,a')) setChannel(thread.root.channel_id, { reveal:thread.root.id }).then(() => openThread(thread.root.id));
            });
            results.appendChild(card);
          }
        };
        all.addEventListener('click', () => { state.threadsUnreadOnly = false; render(); });
        unread.addEventListener('click', () => { state.threadsUnreadOnly = true; render(); });
        list.append(toolbar, results);
        render();
      } catch (error) { showError(error); }
    }

    async function openSavedView(){
      try {
        const [data, reminderData] = await Promise.all([
          api.saved.list(orgId),
          features.richMessages ? api.reminders.list(orgId).catch(() => ({ reminders:[] })) : Promise.resolve({ reminders:[] })
        ]);
        beginStandaloneView('saved');
        list.innerHTML = '';
        const reminders = reminderData.reminders || [];
        if (!data.messages?.length && !reminders.length) {
          list.innerHTML = `<div class="fm-ch-empty">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b96e086a77005b","Nothing saved yet. Hover a message and choose the bookmark to save it.") ?? "Nothing saved yet. Hover a message and choose the bookmark to save it.")}</div>`;
          return;
        }
        if (reminders.length) list.append(el('h3','fm-ch-later-heading','Reminders'));
        const decorateSaved = (result, message) => {
          const body=result.lastElementChild; body.classList.add('fm-ch-msg-body'); decorateTables(body);
          if(message.metadata?.forwarded)result.append(forwardCard(message.metadata.forwarded));
          if(message.attachments?.length){
            const attachments=el('div','fm-ch-attachments');
            for(const attachment of message.attachments){
              const link=el('a','fm-ch-attachment',`<i class="fas fa-paperclip" aria-hidden="true"></i><span>${esc(attachment.file_name||'Attachment')}</span>`);
              link.href=api.mediaFileUrl(orgId,attachment.media_id);link.target='_blank';link.rel='noopener';attachments.append(link);
            }
            result.append(attachments);
          }
          const actions=el('div','fm-ch-result-actions');
          const open=el('button','fm-ch-btn','Open message');open.type='button';open.addEventListener('click',()=>setChannel(message.channel_id,{reveal:message.id}));
          actions.append(open);result.append(actions);
        };
        for (const reminder of reminders) {
          const message = reminder.message || {};
          const result = el('div', `fm-ch-result${reminder.due ? ' unread' : ''}`);
          result.innerHTML = `<div class="fm-ch-result-meta"><i class="fas fa-clock"></i> ${reminder.due ? 'Due now' : `Reminder ${esc(fmtDateTime(reminder.remind_at))}`} · ${esc(reminder.channel?.name || '')}</div><div>${renderBody(message)}</div>`;
          decorateSaved(result,message);
          result.setAttribute('role','article');
          result.addEventListener('click', event => { if(!event.target.closest('a,button')) setChannel(message.channel_id, { reveal:message.id }); });
          list.appendChild(result);
        }
        if (data.messages?.some(message=>!reminders.some(reminder=>reminder.message?.id===message.id))) list.append(el('h3','fm-ch-later-heading','Saved messages'));
        for (const message of data.messages || []) {
          if (reminders.some((reminder) => reminder.message?.id === message.id)) continue;
          const result = el('div', 'fm-ch-result');
          const channelName = message.channel?.type === 'project' ? `${message.channel?.name || 'Project'}` : `#${message.channel?.name || ''}`;
          result.innerHTML = `<div class="fm-ch-result-meta">${esc(channelName)} · ${esc(message.author?.name || '')} · ${esc(fmtDateTime(message.created_at))}</div><div>${renderBody(message)}</div>`;
          decorateSaved(result,message);
          result.setAttribute('role','article');
          result.addEventListener('click', event => { if(!event.target.closest('a,button')) setChannel(message.channel_id, { reveal:message.id }); });
          list.appendChild(result);
        }
      } catch (error) {
        showError(error);
      }
    }

    function openSearchPrompt(){
      showModal('Search messages', (body, close) => {
        const input = el('input');
        input.type = 'text';
        input.placeholder = (globalThis.PlatformLanguage?.text("channels-ui","m_466cd309589c55","Search…") ?? "Search…");
        input.className = '';
        body.appendChild(el('label', '', 'Search all channels you can see'));
        body.appendChild(input);
        input.style.width = '100%';
        input.style.padding = '8px 10px';
        input.style.border = '1px solid #e4e7ec';
        input.style.borderRadius = '8px';
        const run = async () => {
          const q = input.value.trim();
          if (!q) return;
          close();
          await runSearch(q);
        };
        input.addEventListener('keydown', (event) => { if (event.key === 'Enter') run(); });
        setTimeout(() => input.focus(), 0);
      }, [{ label: (globalThis.PlatformLanguage?.text("channels-ui","m_55524759bb89e3","Search") ?? "Search"), primary: true, onClick: (close, body) => {
        const input = body.querySelector('input');
        const q = input?.value.trim();
        if (q) { close(); runSearch(q); }
      } }]);
    }

    async function runSearch(q){
      try {
        const data = await api.search(orgId, q);
        state.view = 'search';
        state.searchQuery = q;
        showMobileConversation();
        renderHeader();
        renderTabs();
        composer.innerHTML = '';
        typingBar.textContent = '';
        list.innerHTML = '';
        if (!data.messages?.length) {
          list.innerHTML = `<div class="fm-ch-empty">${((v0) => globalThis.PlatformLanguage?.htmlText("channels-ui","m_b6f14625c56412",`No matches for “${v0}”.`,{v0}) ?? `No matches for “${v0}”.`)(esc(q))}</div>`;
          return;
        }
        for (const message of data.messages) {
          const result = el('div', 'fm-ch-result');
          const channelName = message.channel?.type === 'project' ? `${message.channel?.name || 'Project'}` : `#${message.channel?.name || ''}`;
          result.innerHTML = `<div class="fm-ch-result-meta">${esc(channelName)} · ${esc(message.author?.name || '')} · ${esc(fmtDateTime(message.created_at))}</div><div>${renderBody(message)}</div>`;
          result.tabIndex=0; result.setAttribute('role','link');
          result.addEventListener('keydown',event=>{if(event.key==='Enter')result.click();});
          result.addEventListener('click', event => { if(!event.target.closest('a,button')) setChannel(message.channel_id, { reveal:message.id }); });
          list.appendChild(result);
        }
      } catch (error) {
        showError(error);
      }
    }

    // --- modals: create channel / dm / members / settings ---------------------------------

    async function orgUsers(){
      try {
        if (api?.directory?.list) {
          const data = await api.directory.list(orgId);
          return (data?.users || [])
            .map((user) => ({
              id: user.id,
              name: cleanText(user.name || user.email) || 'Unknown',
              email: cleanText(user.email).toLowerCase(),
              disabled: user.disabled === true
              ,department_ids:user.department_ids||[],departments:user.departments||[]
            }))
            .filter((user) => user.id && user.id !== currentUser.id && !user.disabled);
        }
        const platform = root.PlatformAPI;
        const data = platform?.users?.list ? await platform.users.list(orgId) : await platform.request(`/organizations/${encodeURIComponent(orgId)}/users`);
        const documents = data?.users || data?.documents || [];
        return documents.map((doc) => ({
          id: doc.id,
          name: cleanText(doc.data?.name || doc.data?.email || doc.name || doc.email) || 'Unknown',
          email: cleanText(doc.data?.email || doc.email).toLowerCase(),
          disabled: doc.disabled === true || doc.data?.disabled === true || cleanText(doc.data?.status || doc.status).toLowerCase() === 'disabled'
        })).filter((user) => user.id && user.id !== currentUser.id && !user.disabled);
      } catch (error) {
        return [];
      }
    }

    function openSidebarSectionsModal(){
      const modal = showModal('Edit sidebar sections', (body) => {
        body.innerHTML = `<label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_586f9a248e27e5","Section") ?? "Section")}</label><select data-section-id></select><label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_59ef362ab40231","Section name") ?? "Section name")}</label><input data-section-label maxlength="80" placeholder="${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_12978eee46da51","For example: Install team") ?? "For example: Install team")}"><label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_ee81752261cfa1","Conversations") ?? "Conversations")}</label><div data-section-channels></div>`;
        const select = body.querySelector('[data-section-id]');
        select.innerHTML = `<option value="">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_3eea1424539334","New section") ?? "New section")}</option>`;
        for (const section of state.sidebarSections) {
          const option = document.createElement('option');
          option.value = section.id;
          option.textContent = section.label;
          select.appendChild(option);
        }
        const render = () => {
          const section = state.sidebarSections.find((item) => item.id === select.value);
          body.querySelector('[data-section-label]').value = section?.label || '';
          const selected = new Set(section?.channel_ids || []);
          const holder = body.querySelector('[data-section-channels]');
          holder.innerHTML = '';
          for (const channel of state.channels.filter(channel=>!channel._shared)) {
            const row = el('label', 'fm-ch-section-conversation', `<input type="checkbox" value="${esc(channel.id)}"${selected.has(channel.id) ? ' checked' : ''}><span class="name">${esc(channel.display_name || channel.name)}</span>`);
            holder.appendChild(row);
          }
        };
        select.addEventListener('change', render);
        render();
      }, [
        { label:(globalThis.PlatformLanguage?.text("channels-ui","m_7b78fd90e05b38","Delete section") ?? "Delete section"), onClick:async (close, body) => {
          const id = cleanText(body.querySelector('[data-section-id]')?.value);
          if (!id) return;
          try {
            await api.sidebarSections.remove(orgId, id);
            close();
            await loadChannels();
          } catch (error) { showError(error); }
        } },
        { label:(globalThis.PlatformLanguage?.text("channels-ui","m_c62df86c349814","Save section") ?? "Save section"), primary:true, onClick:async (close, body) => {
          try {
            const label = cleanText(body.querySelector('[data-section-label]')?.value);
            if (!label) throw new Error('Give the section a name.');
            const existingId = cleanText(body.querySelector('[data-section-id]')?.value);
            const id = existingId || `section_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`;
            const channelIds = [...body.querySelectorAll('[data-section-channels] input:checked')].map((input) => input.value);
            await api.sidebarSections.save(orgId, id, {
              id,
              label,
              position:existingId ? Number(state.sidebarSections.find((item) => item.id === existingId)?.position || 0) : state.sidebarSections.length,
              collapsed:false,
              channel_ids:channelIds
            });
            close();
            await loadChannels();
          } catch (error) { showError(error); }
        } }
      ]);
      return modal;
    }

    function openCreateChannelModal(){
      showModal('Create a channel', (body) => {
        body.innerHTML = `
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_8cf345002184e5","Name") ?? "Name")}</label>
          <input type="text" data-field="name" placeholder="${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_764c04db3ecb32","e.g. installs") ?? "e.g. installs")}">
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_e23660d62b184c","Topic (optional)") ?? "Topic (optional)")}</label>
          <input type="text" data-field="topic" placeholder="${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_726dc4834a1366","What is this channel about?") ?? "What is this channel about?")}">
          <label>Visibility</label><label class="fm-ch-check-row fm-ch-visibility-row"><input type="radio" name="channel-visibility" value="public" checked><span><strong>Public</strong><small>Anyone in the company can find and join.</small></span></label><label class="fm-ch-check-row fm-ch-visibility-row"><input type="radio" name="channel-visibility" value="private"><span><strong>Private</strong><small>Only invited members can see it. Channel managers add people.</small></span></label>`;
      }, [{ label: (globalThis.PlatformLanguage?.text("channels-ui","m_3c21a9590eb762","Create") ?? "Create"), primary: true, onClick: async (close, body) => {
        try {
          const name = body.querySelector('[data-field=name]').value;
          const topic = body.querySelector('[data-field=topic]').value;
          const type = body.querySelector('[name=channel-visibility]:checked').value;
          const data = await api.channels.create(orgId, { type, name, topic, member_user_ids: [] });
          close();
          await loadChannels();
          await setChannel(data.channel.id);
        } catch (error) {
          showError(error);
        }
      } }]);
    }

    function openResourcePickerModal(){
      showModal('Share a resource', (body, close) => {
        body.innerHTML = `<div class="fm-ch-empty"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_e67b602876c30e"," Loading project and channel resources...") ?? " Loading project and channel resources...")}</div>`;
        api.resources.list(orgId, state.activeChannelId).then((data) => {
          body.innerHTML = '';
          const resources = data.resources || [];
          if (!resources.length) {
            body.innerHTML = `<div class="fm-ch-empty">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b95c74804804aa","No resources are available in this conversation yet.") ?? "No resources are available in this conversation yet.")}</div>`;
            return;
          }
          const grid = el('div', 'fm-ch-resource-grid');
          for (const entry of resources) {
            const resource = entry.resource || {};
            const type = cleanText(entry.resource_type);
            const label = cleanText(resource.label || resource.title || resource.file_name || resource.name || entry.display_note) || 'Shared resource';
            const button = el('button', 'fm-ch-resource');
            button.innerHTML = `<span class="fm-ch-resource-icon"><i class="fas ${resourceIcon(type)}"></i></span><span class="fm-ch-resource-copy"><strong>${esc(label)}</strong><span>${esc(type)}</span></span>`;
            button.addEventListener('click', async () => {
              try {
                await api.messages.post(orgId, state.activeChannelId, {
                  text:`Shared ${label}`,
                  content:{ type:'doc', blocks:[{ type:'resource', resource_type:type, resource_id:entry.resource_id, label }] },
                  content_schema_version:1,
                  metadata:{ resource_ref:{ resource_type:type, resource_id:entry.resource_id, label } },
                  client_msg_id:`resource_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`
                });
                close();
              } catch (error) { showError(error); }
            });
            grid.appendChild(button);
          }
          body.appendChild(grid);
        }).catch(showError);
      });
    }

    async function openReminderModal(message){
      if (!root.FirstMateDateTimePicker?.mount) {
        try { await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/libraries/date-time-picker/date-time-picker.js?v=20260930-linear-pla20-compact-layout';script.onload=resolve;script.onerror=reject;document.head.append(script);}); }
        catch (_) { showError(new Error('The reminder calendar could not load. Please try again.')); return; }
      }
      let inlinePicker;
      showModal('Remind me', (body) => {
        const date = new Date(Date.now() + 60 * 60_000);
        date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
        const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
        body.closest('.fm-ch-modal').style.width='min(680px, calc(100vw - 32px))';
        body.innerHTML = `<input hidden required aria-label="Reminder time" type="datetime-local" data-future-only data-reminder-at value="${String(local)}"><div data-reminder-calendar></div>`;
        const earliest = new Date(Date.now() + 60_000);
        body.querySelector('input').min = new Date(earliest.getTime() - earliest.getTimezoneOffset() * 60_000).toISOString().slice(0,16);
        inlinePicker = root.FirstMateDateTimePicker.mount(body.querySelector('[data-reminder-calendar]'), body.querySelector('input'), {customTimeDropdown:true,reminderLayout:true});
        return () => inlinePicker?.destroy();
      }, [{ label:(globalThis.PlatformLanguage?.text("channels-ui","m_9b6a0832346dfa","Save reminder") ?? "Save reminder"), primary:true, onClick:async (close, body) => {
        try {
          const value = inlinePicker?.readValue();
          if (!value) return;
          const date = new Date(value);
          if (!value || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) throw new Error('Choose a future reminder time.');
          await api.reminders.create(orgId, message.id, date.toISOString());
          if (!message.is_saved) {
            await api.saved.add(orgId, message.id);
            message.is_saved = true;
            replaceMessage(message);
          }
          close();
          root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("channels-ui","m_32afb1444d63bb","Reminder saved") ?? "Reminder saved"), date.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.()), true);
        } catch (error) { showError(error); }
      } }]);
    }

    function forwardCard(original, { preview = false, depth = 0 } = {}){
      const card=el('div','fm-ch-forward-card');
      const author=original.author || {};
      card.append(el('div','fm-ch-forward-heading',`${avatarHtml(author,'sm')}<span><strong>${esc(author.name || 'Former member')}</strong><small>${esc(fmtDateTime(original.created_at))} · ${esc(original.channel_name || 'Conversation')}</small></span>`));
      const copy=el('div','fm-ch-msg-body',renderBody(original)); decorateTables(copy); card.append(copy);
      if(original.original && depth<3)card.append(forwardCard(original.original,{preview,depth:depth+1}));
      if(!preview){
        const origin=el('button','fm-ch-forward-origin','View original message'); origin.type='button';
        const openOriginal=async(thread=false)=>{
          try{
            await api.messages.get(orgId,original.message_id);
            await setChannel(original.channel_id,{reveal:original.message_id});
            if(thread)await openThread(original.parent_id||original.message_id);
          }catch(error){showError(error);}
        };
        origin.addEventListener('click',()=>openOriginal());card.append(origin);
        if(original.reply_count>0 || original.parent_id){
          const thread=el('button','fm-ch-forward-origin',original.reply_count>0?`View thread · ${original.reply_count} ${original.reply_count===1?'reply':'replies'}`:'View thread');
          thread.type='button';thread.style.marginLeft='16px';thread.addEventListener('click',()=>openOriginal(true));card.append(thread);
        }
      }
      return card;
    }

    function openForwardModal(message){
      const selected=new Set();
      const selectedPeople=new Set();
      const peopleChannels=new Map();
      const sentTo=new Set();
      let forwarding=false;
      const operationId=`forward_${message.id}_${Date.now().toString(36)}`;
      showModal('Forward message', (body) => {
        body.closest('.fm-ch-modal').style.width='560px';
        body.innerHTML=`<label for="fm-forward-search">Send to</label><input id="fm-forward-search" type="search" data-forward-search placeholder="Find a channel or conversation" autocomplete="off"><div class="fm-ch-forward-destinations" role="group" aria-label="Destinations"></div><p class="fm-ch-forward-hint" data-forward-count>Choose up to 10 conversations.</p><label for="fm-forward-note">Add a note <span class="fm-ch-muted">(optional)</span></label><textarea id="fm-forward-note" data-forward-note rows="3" placeholder="Add context for your teammates"></textarea>`;
        const destinations=body.querySelector('.fm-ch-forward-destinations');
        const updateCount=()=>{
          const count=selected.size+selectedPeople.size;
          body.querySelector('[data-forward-count]').textContent=count?`${count} destination${count===1?'':'s'} selected${count>10?' — choose up to 10':''}`:'Choose up to 10 conversations or people.';
        };
        const render=()=>{
          destinations.replaceChildren();const query=body.querySelector('[data-forward-search]').value.trim().toLowerCase();
          const channels=state.channels.filter(item=>!item.archived_at && item.is_member!==false && (item.display_name||item.name||'').toLowerCase().includes(query));
          for(const channel of channels){
            const button=el('button','fm-ch-member-row fm-ch-member-choice',`<i class="fas ${channel.type==='dm'?'fa-user':'fa-hashtag'}" aria-hidden="true"></i><span class="name">${esc(channel.display_name||channel.name)}</span><span class="fm-ch-member-check" aria-hidden="true"><i class="fas fa-check"></i></span>`);
            button.type='button';button.classList.toggle('selected',selected.has(channel.id));button.setAttribute('aria-pressed',String(selected.has(channel.id)));
            button.addEventListener('click',()=>{if(selected.has(channel.id))selected.delete(channel.id);else if(selected.size+selectedPeople.size<10)selected.add(channel.id);render();});
            destinations.append(button);
          }
          if(!channels.length)destinations.append(el('div','fm-ch-empty','No matching conversations.'));
          updateCount();
        };
        body.querySelector('[data-forward-search]').addEventListener('input',render);render();
        const people=el('div');body.append(people);
        people.append(el('label','','Or send to a company person'));
        orgUsers().then(users=>{
          if(!body.isConnected)return;
          people.append(peoplePicker(users.filter(user=>!String(user.id).startsWith('agent_')),selectedPeople,updateCount));
        }).catch(error=>{if(body.isConnected)people.append(el('p','fm-ch-forward-hint','Company people could not be loaded. Try reopening this dialog.'));});
        const preview=el('div','fm-ch-forward-preview');
        preview.append(forwardCard({...message,channel_name:state.channelsById.get(message.channel_id)?.display_name || state.activeChannel?.name},{preview:true}));body.append(preview);
        if(message.attachments?.length){
          const attachments=el('label','fm-ch-check-row',`<span><strong>Include attachments</strong><small>${esc(message.attachments.map(item=>item.file_name||'Attachment').join(', '))}</small></span><input type="checkbox" data-forward-attachments checked>`);body.append(attachments);
        }
        body.append(el('p','fm-ch-forward-hint','The original message will be shared with everyone in the selected conversations. Opening its original conversation still requires access.'));
      }, [{label:'Cancel',onClick:close=>close()},{label:'Forward',primary:true,onClick:async(close,body)=>{
        if(forwarding)return;
        forwarding=true;
        try{
          if(!selected.size && !selectedPeople.size)throw new Error('Choose a conversation or person.');
          if(selected.size+selectedPeople.size>10)throw new Error('Choose up to 10 conversations or people.');
          const note=body.querySelector('[data-forward-note]').value.trim();
          const channelIds=new Set(selected);
          for(const userId of selectedPeople){
            let channelId=peopleChannels.get(userId);
            if(!channelId){
              const existing=state.channels.find(channel=>channel.type==='dm' && !channel.archived_at && channel.is_member!==false && channel.members?.length===2 && channel.members.some(member=>member.id===userId) && channel.members.some(member=>member.id===currentUser.id));
              channelId=existing?.id;
              if(!channelId){
                const data=await api.channels.create(orgId,{type:'dm',member_user_ids:[userId]});
                channelId=data.channel.id;
              }
              peopleChannels.set(userId,channelId);
            }
            channelIds.add(channelId);
          }
          for(const channelId of channelIds){
            if(sentTo.has(channelId))continue;
            const data=await api.messages.post(orgId,channelId,{
              text:note,forwarded_message_id:message.id,
              forward_include_attachments:body.querySelector('[data-forward-attachments]')?.checked!==false,
              client_msg_id:operationId
            });
            sentTo.add(channelId);
            if(channelId===state.activeChannelId && data.message)applyIncomingMessage('channels.message.created',data.message,{channel_id:channelId});
          }
          close();root.Portal?.ui?.showToast?.('Message forwarded',`Shared with ${sentTo.size} conversation${sentTo.size===1?'':'s'}.`,true);
        }catch(error){showError(error);}finally{forwarding=false;}
      }}]);
    }

    function openCreateTodoModal(message){
      showModal('Create To Do from message', (body) => {
        const title = cleanText(message.text).split(/\r?\n/).find(Boolean)?.slice(0, 120) || 'Message follow-up';
        body.innerHTML = `
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_29dbd3d8b69f55","Title") ?? "Title")}</label>
          <input type="text" data-field="title" value="${String(esc(title))}">
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b08ed1ca094f1a","Due date (optional)") ?? "Due date (optional)")}</label>
          <input type="datetime-local" data-field="due">
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_6484e03a4531ae","Priority") ?? "Priority")}</label>
          <select data-field="priority"><option value="normal">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_9a27adafe8f638","Normal") ?? "Normal")}</option><option value="high">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_56935738631420","High") ?? "High")}</option><option value="urgent">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_dc457ed9b0546e","Urgent") ?? "Urgent")}</option><option value="low">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_faf9ac4c2c4b3f","Low") ?? "Low")}</option></select>`;
      }, [{ label:(globalThis.PlatformLanguage?.text("channels-ui","m_ffae27506c46f3","Create To Do") ?? "Create To Do"), primary:true, onClick:async (close, body) => {
        try {
          const dueValue = body.querySelector('[data-field=due]')?.value;
          await api.todos.fromMessage(orgId, message.id, {
            title:body.querySelector('[data-field=title]')?.value,
            due_at:dueValue ? new Date(dueValue).toISOString() : undefined,
            priority:body.querySelector('[data-field=priority]')?.value,
            client_operation_id:`ui_${Date.now().toString(36)}`
          });
          close();
          root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("channels-ui","m_c527ae64bd7bca","To Do created") ?? "To Do created"), (globalThis.PlatformLanguage?.text("channels-ui","m_489fda8af18a36","The message is linked to the new To Do.") ?? "The message is linked to the new To Do."), true);
        } catch (error) { showError(error); }
      } }]);
    }

    function peoplePicker(users, selected, onChange = () => {}){
      users = users.filter(user => user.id !== 'agent_assistant');
      const picker = el('div', 'fm-ch-people-picker');
      const search = el('input'); search.type = 'search'; search.placeholder = 'Search people by name or email'; search.setAttribute('aria-label', 'Search people by name or email');
      const summary = el('div', 'fm-ch-people-summary'); summary.setAttribute('role', 'status');
      const chips = el('div', 'fm-ch-people-selected');
      const list = el('div', 'fm-ch-people-results'); list.setAttribute('aria-label', 'People');
      picker.append(search, summary, chips, list);
      const normalize = text => cleanText(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
      const entries = users.map(user => ({ user, search:normalize(`${user.name} ${user.email || ''} ${(user.departments||[]).map(d=>d.label).join(' ')}`) }));
      const departmentMap=new Map();
      for(const user of users)for(const department of user.departments||[])departmentMap.set(department.id,department);
      if(departmentMap.size>1){
        const departmentSelect=el('select');departmentSelect.setAttribute('aria-label','Add people by department');
        departmentSelect.append(new Option('Add a department…',''));
        for(const department of departmentMap.values())departmentSelect.append(new Option(department.label,department.id));
        departmentSelect.addEventListener('change',()=>{if(!departmentSelect.value)return;for(const user of users)if((user.department_ids||[]).includes(departmentSelect.value))selected.add(user.id);departmentSelect.value='';paint();});
        picker.insertBefore(departmentSelect,summary);
      }
      let limit = 50;
      const updateSelection = () => {
        chips.replaceChildren();
        for (const {user} of entries.filter(({user}) => selected.has(user.id))) {
          const chip = el('button', '', `${esc(user.name)} <span aria-hidden="true">×</span>`);
          chip.type = 'button'; chip.setAttribute('aria-label', `Deselect ${user.name}`);
          chip.onclick = () => { selected.delete(user.id); paint(); search.focus(); };
          chips.append(chip);
        }
        chips.hidden = !selected.size;
        onChange(selected.size);
      };
      const paint = () => {
        const query = normalize(search.value);
        const matches = entries.filter(entry => !query || entry.search.includes(query));
        summary.textContent = `${matches.length} ${matches.length === 1 ? 'person' : 'people'} · ${selected.size} selected`;
        list.replaceChildren();
        for (const {user} of matches.slice(0, limit)) {
          const row = el('button', 'fm-ch-member-row fm-ch-member-choice fm-ch-people-choice'); row.type = 'button';
          const sync = () => { row.classList.toggle('selected', selected.has(user.id)); row.setAttribute('aria-pressed', String(selected.has(user.id))); row.setAttribute('aria-label', `${selected.has(user.id) ? 'Deselect' : 'Select'} ${user.name}${user.email ? ` (${user.email})` : ''}`); };
          row.innerHTML = `${avatarHtml(user, 'sm')}<span class="name"><strong>${esc(user.name)}</strong><small>${esc(user.agent ? 'FirstMate assistant' : user.email || '')}</small></span><span class="fm-ch-member-check" aria-hidden="true">✓</span>`;
          sync(); row.onclick = () => { if (selected.has(user.id)) selected.delete(user.id); else selected.add(user.id); sync(); summary.textContent = `${matches.length} ${matches.length === 1 ? 'person' : 'people'} · ${selected.size} selected`; updateSelection(); };
          list.append(row);
        }
        if (!matches.length) list.append(el('div', 'fm-ch-people-empty', 'No people match your search.'));
        if (matches.length > limit) {
          const more = el('button', 'fm-ch-btn', `Show more (${matches.length - limit} remaining)`); more.type = 'button';
          more.onclick = () => { limit += 50; paint(); list.querySelectorAll('.fm-ch-people-choice')[limit - 50]?.focus(); }; list.append(more);
        }
        updateSelection();
      };
      search.addEventListener('input', () => { limit = 50; list.scrollTop = 0; paint(); });
      paint(); return picker;
    }

    async function openNewDmModal(){
      const users = await orgUsers();
      // The AI agent(s) can be DMed like teammates.
      const agents = await (root.FirstMateTags?.listAgentParticipants?.(orgId) || Promise.resolve([])).catch(() => []);
      for (const agent of agents) {
        if (!users.some((user) => user.id === agent.id)) users.push({ id: agent.id, name: agent.name, email: '', agent: true });
      }
      const selected = new Set();
      showModal('New direct message', (body) => {
        if (!users.length) {
          body.innerHTML = `<div class="fm-ch-empty">${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_a9019ea1900564","No teammates found.") ?? "No teammates found.")}</div>`;
          return;
        }
        body.appendChild(el('p', 'fm-ch-dm-help', 'Choose one teammate for a direct message, or select multiple people to start a group conversation.'));
        body.append(peoplePicker(users, selected, count => { body.parentElement.querySelector('.fm-ch-modal-foot button').disabled = !count; }));
      }, [{ label: (globalThis.PlatformLanguage?.text("channels-ui","m_1f492347b01f51","Start conversation") ?? "Start conversation"), primary: true, onClick: async (close) => {
        if (!selected.size) return;
        try {
          const data = await api.channels.create(orgId, { type: 'dm', name: '', topic: '', member_user_ids: [...selected] });
          close();
          await loadChannels();
          await setChannel(data.channel.id);
        } catch (error) {
          showError(error);
        }
      } }]);
    }

    function openQuickSwitcher(){
      showModal('Quick switcher', (body) => {
        const input = el('input');
        input.type = 'text';
        input.placeholder = (globalThis.PlatformLanguage?.text("channels-ui","m_4be13a4c37e830","Jump to a channel or conversation") ?? "Jump to a channel or conversation");
        input.style.width = '100%';
        input.style.padding = '8px 10px';
        input.style.border = '1px solid #e4e7ec';
        input.style.borderRadius = '8px';
        const results = el('div');
        const paint = () => {
          const query = cleanText(input.value).toLowerCase();
          results.innerHTML = '';
          state.channels
            .filter((channel) => !query || cleanText(channel.display_name || channel.name).toLowerCase().includes(query))
            .slice(0, 30)
            .forEach((channel) => {
              const row = sideItem(channel);
              row.addEventListener('click', () => document.querySelector('.fm-ch-modal-backdrop')?.remove(), { once:true });
              results.appendChild(row);
            });
        };
        input.addEventListener('input', paint);
        body.append(input, results);
        paint();
        setTimeout(() => input.focus(), 0);
      }, []);
    }

    async function openChannelDirectory(){
      const discovered = await api.channels.discover(orgId);
      const channels=[...discovered.channels,...state.channels.filter(c=>c._shared)];
      showModal('Browse channels',(body,close) => {
        const search = el('input'); search.type='search'; search.placeholder='Search channels'; search.setAttribute('aria-label',search.placeholder);
        const results = el('div','fm-ch-current-members');
        const paint = () => {
          results.replaceChildren();
          const matches = channels.filter(channel=>(!channelSharing || channelSharing.matches(channel)) && `${channel.name} ${channel.topic || ''}`.toLowerCase().includes(search.value.toLowerCase()));
          for (const channel of matches) {
            const row = el('div','fm-ch-member-row fm-ch-directory-row',`<span class="name"><strong># ${esc(channel.name)}</strong><small>${esc(channel.topic || '')}</small>${channelSharing?.badge(channel)||''}</span>`);
            const join = el('button','fm-ch-btn',channel._shared||channel.is_member?'Open':'Join channel');
            join.onclick=async()=>{ if(channel._shared){close();openSharedConversation(channel);return;}join.disabled=true; try {if(!channel.is_member)await api.channels.join(orgId,channel.id);await loadChannels();close();await setChannel(channel.id);}catch(error){join.disabled=false;showError(error);} };
            row.append(join);results.append(row);
          }
          if(!matches.length)results.append(el('p','fm-ch-people-empty','No channels match your filters.'));
        };
        const filters=el('div','',channelSharing?.fields() || '');
        filters.onchange=event=>{if(channelSharing?.change(event)){filters.innerHTML=channelSharing.fields();paint();renderSidebar();}};
        search.oninput=paint;body.append(search,filters,results);paint();
      },[]);
    }

    async function openMembersModal(){
      const channelId = state.activeChannelId;
      if (!channelId) return;
      const data = await api.channels.get(orgId, channelId);
      if (state.destroyed || state.activeChannelId !== channelId) return;
      let channel = data.channel;
      state.activeChannel = channel;
      const everyone = await orgUsers();
      if (state.destroyed || state.activeChannelId !== channelId) return;
      const selected = new Set();
      let mutate;
      showModal('Members', (body) => {
        const members = el('div', 'fm-ch-current-members');
        const summary = el('div', 'fm-ch-people-summary');
        const search = el('input');search.type='search';search.placeholder='Search channel members';search.setAttribute('aria-label',search.placeholder);
        search.oninput=()=>{for(const row of members.children)row.hidden=!row.dataset.search.includes(search.value.toLowerCase());};
        const people = el('div');
        const add = (channel.can_invite || channel.can_manage) ? el('button','fm-ch-btn primary','Add selected people') : null;
        if (add) {
          add.type='button';add.onclick=()=>{if(selected.size)return mutate(()=>api.channels.addMembers(orgId,channelId,[...selected]));};
          body.parentElement.querySelector('.fm-ch-modal-foot').append(add);
        }
        body.append(summary, search, members, people);
        let pending = false;
        const active = () => body.isConnected && !body.closest('.fm-ch-modal-backdrop')?.classList.contains('closing') && !state.destroyed && state.activeChannelId === channelId;
        const syncButtons = () => {
          members.querySelectorAll('button').forEach(button => { button.disabled = pending; });
          people.querySelectorAll('button,input').forEach(control => { control.disabled = pending; });
          if (add) add.disabled = pending || !selected.size || !(channel.can_invite || channel.can_manage);
        };
        const paint = (focusHint = null, initial = false) => {
          if (!initial && !active()) return;
          const scroll = body.scrollTop;
          const peopleSearch = people.querySelector('input[type=search]');
          const query = peopleSearch?.value || '';
          const peopleScroll = people.querySelector('.fm-ch-people-results')?.scrollTop || 0;
          const focused = focusHint || (body.contains(document.activeElement) ? document.activeElement : null);
          const focusedLabel = focused?.getAttribute('aria-label');
          const memberIds = new Set((channel.members || []).map(member => member.id));
          for (const id of selected) if (memberIds.has(id)) selected.delete(id);
          summary.textContent = `${memberIds.size} current members`;
          members.replaceChildren();
          for (const member of (channel.members || []).filter(member => member.id !== 'agent_assistant')) {
            const row = el('div', 'fm-ch-member-row');
            row.dataset.search=`${member.name} ${member.email || ''}`.toLowerCase();
            row.innerHTML = `${avatarHtml(member, 'sm')}<span class="name">${esc(member.name)}${onlineDot(member.id)} <span class="fm-ch-tag">${member.role !== 'member' ? 'Channel manager' : 'Member'}</span></span>`;
            if(channel.can_manage && ['public','private'].includes(channel.type) && !member.id.startsWith('agent_')) {
              const role=el('button','fm-ch-btn',member.role==='member'?'Make manager':'Make member');
              role.onclick=()=>mutate(()=>api.channels.setRole(orgId,channelId,member.id,member.role==='member'?'admin':'member'));
              row.append(role);
            }
            if (channel.can_manage && member.id !== currentUser.id) {
              const remove=el('button','fm-ch-btn','Remove');remove.type='button';
              remove.title=(globalThis.PlatformLanguage?.text("channels-ui","m_47839980185da7","Remove from channel") ?? "Remove from channel");
              remove.setAttribute('aria-label',`Remove ${member.name} from channel`);
              remove.onclick=()=>mutate(()=>api.channels.removeMember(orgId,channelId,member.id));
              row.append(remove);
            }
            members.append(row);
          }
          search.oninput();
          people.replaceChildren();
          const addable=everyone.filter(user=>user.id!=='agent_assistant' && !memberIds.has(user.id) && (channel.type!=='dm' || user.id.startsWith('agent_')));
          if (addable.length && (channel.can_invite || channel.can_manage)) {
            people.append(el('label','','Add people'),peoplePicker(addable,selected,syncButtons));
            const input=people.querySelector('input[type=search]');input.value=query;input.dispatchEvent(new Event('input'));
            people.querySelector('.fm-ch-people-results').scrollTop=peopleScroll;
          }
          syncButtons();
          if (focused && (!focused.isConnected || focused.disabled)) {
            const replacement=[...body.querySelectorAll('[aria-label]')].find(node=>node.getAttribute('aria-label')===focusedLabel && !node.disabled);
            (replacement || search).focus({preventScroll:true});
          }
          body.scrollTop=scroll;
        };
        mutate = async action => {
          if (pending || !active()) return;
          const focused = body.contains(document.activeElement) ? document.activeElement : null;
          pending=true;syncButtons();
          try {
            await action();
            await loadChannels();
            if (!active()) return;
            const fresh=await api.channels.get(orgId,channelId);
            if (!active()) return;
            channel=fresh.channel;state.activeChannel=channel;
            await refreshActiveMessages();
            if (active()) renderHeader();
          } catch(error) { if (active()) showError(error); }
          finally { pending=false;paint(focused); }
        };
        paint(null, true);
      }, [{label:(globalThis.PlatformLanguage?.text("channels-ui","m_8cb6b086a0e69c","Done") ?? "Done"),primary:false,onClick:async close=>{
        close();await loadChannels();
      }}]);
    }

    function openChannelSettingsModal(){
      const channel = state.activeChannel;
      const huddleDefaults = channelHuddleDefaults(channel);
      showModal(`Channel settings — #${channel.name}`, (body, close) => {
        body.innerHTML = `
          ${window.FirstMateSharing ? '<button type="button" class="fm-ch-btn" data-channel-share><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i> Share with another organization</button>' : ''}
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_8cf345002184e5","Name") ?? "Name")}</label>
          <input type="text" data-field="name" value="${String(esc(channel.name))}">
          <label>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_b0afebe3886365","Topic") ?? "Topic")}</label>
          <input type="text" data-field="topic" value="${String(esc(channel.topic))}">
          <label class="fm-ch-check-row"><span><strong>Lock channel</strong><small>Only channel managers can post or reply. Other members can still react.</small></span><input type="checkbox" data-field="posting-locked" ${channel.settings?.posting_locked === true ? 'checked' : ''}></label>
          ${String(features.recording ? `<div class="fm-ch-setting-group">
            <strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_d755d71a468c5b","Huddle recording defaults") ?? "Huddle recording defaults")}</strong>
            <p>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_bf4b6a6fbea876","People can override these defaults before starting each huddle.") ?? "People can override these defaults before starting each huddle.")}</p>
            <label class="fm-ch-check-row">
              <span><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_0827b63560c6ad","Record huddles by default") ?? "Record huddles by default")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_d9afd0516e2f66","Retain the conversation recording in this channel.") ?? "Retain the conversation recording in this channel.")}</small></span>
              <input type="checkbox" data-field="huddle-recording" ${huddleDefaults.recordingEnabled ? 'checked' : ''}>
            </label>
            <label class="fm-ch-check-row">
              <span><strong>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_1a1fcea0103f82","Include video and shared screens by default") ?? "Include video and shared screens by default")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("channels-ui","m_3f8ca37e692c8c","Turn this off to retain mixed audio only unless the starter opts in.") ?? "Turn this off to retain mixed audio only unless the starter opts in.")}</small></span>
              <input type="checkbox" data-field="huddle-record-video" ${huddleDefaults.recordVideo ? 'checked' : ''}>
            </label>
          </div>` : '')}`;
        body.querySelector('[data-channel-share]')?.addEventListener('click',()=>{close();window.FirstMateSharing.openChannel({orgId,channel});});
        const recording = body.querySelector('[data-field=huddle-recording]');
        const video = body.querySelector('[data-field=huddle-record-video]');
        const syncRecordingDefaults = () => {
          if (!recording || !video) return;
          video.disabled = !features.recordVideo || !recording.checked;
          if (!recording.checked) video.checked = false;
        };
        recording?.addEventListener('change', syncRecordingDefaults);
        syncRecordingDefaults();
        body.parentElement.querySelector('.fm-ch-modal-foot').hidden = true;
        const status = el('p', 'fm-ch-settings-status', 'Changes save automatically');
        status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        body.append(status);
        let timer, version = 0, savedVersion = 0, queuedVersion = 0, closed = false;
        let pending = Promise.resolve(true);
        const flush = () => {
          clearTimeout(timer);
          if (version === savedVersion) return Promise.resolve(true);
          if (version === queuedVersion) return pending;
          const revision = version;
          const name = body.querySelector('[data-field=name]').value;
          if (!name.trim()) { status.textContent = 'Enter a channel name.'; return Promise.reject(new Error('Enter a channel name.')); }
          const patch = {
            name, topic:body.querySelector('[data-field=topic]').value,
            settings:{...(channel.settings || {}), posting_locked:body.querySelector('[data-field=posting-locked]').checked,
              ...(features.recording ? {huddle_recording_enabled:Boolean(recording?.checked),
              huddle_record_video:features.recordVideo && Boolean(video?.checked)} : {})}
          };
          queuedVersion = revision; status.textContent = 'Saving…';
          pending = pending.catch(() => false).then(async () => {
            try {
              const result = await api.channels.update(orgId, channel.id, patch);
              savedVersion = revision;
              if (result.channel && state.activeChannelId === channel.id) { state.activeChannel = result.channel; renderHeader(); }
              if (version === revision) {
                status.textContent = 'Saved';
                if (result.channel?.name) body.querySelector('[data-field=name]').value = result.channel.name;
              }
              await loadChannels().catch(showError);
              return true;
            } catch (error) {
              if (queuedVersion === revision) queuedVersion = savedVersion;
              status.textContent = `Could not save: ${error.message || 'Please try again.'}`;
              throw error;
            }
          });
          return pending;
        };
        body.addEventListener('input', event => {
          if (!event.target.matches('[data-field]')) return;
          syncRecordingDefaults(); version++; clearTimeout(timer); status.textContent = 'Saving…';
          timer = setTimeout(() => { void flush().catch(error => { if (closed) showError(error); }); }, event.target.type === 'checkbox' ? 0 : 400);
        });
        const archive = el('button', 'fm-ch-btn', channel.archived_at ? 'Unarchive channel' : 'Archive channel');
        archive.style.marginTop = '14px';
        archive.addEventListener('click', async () => {
          archive.disabled = true;
          const inputs = [...body.querySelectorAll('[data-field]')];
          inputs.forEach(input => { input.disabled = true; });
          try {
            await flush();
            if (channel.archived_at) await api.channels.unarchive(orgId, channel.id);
            else await api.channels.archive(orgId, channel.id);
            close();
            await loadChannels();
            if (state.activeChannelId === channel.id) await setChannel(channel.id);
          } catch (error) {
            archive.disabled = false; inputs.forEach(input => { input.disabled = false; }); syncRecordingDefaults(); showError(error);
          }
        });
        body.appendChild(archive);
        return () => { closed = true; clearTimeout(timer); void flush().catch(showError); };
      }, []);
    }

    // --- errors -----------------------------------------------------------------------------

    /** A send that got no answer and is not queued (a reply, or one with files): the text stays in the box. */
    function sendFailure(error){
      return api.unreachable?.(error) ? Object.assign(new Error((globalThis.PlatformLanguage?.text?.("shared","offline_message_needs_connection","Not sent. Replies and attachments need a connection.") ?? "Not sent. Replies and attachments need a connection.")), { offline:true }) : error;
    }

    function showError(error){
      console.warn('[FirstMateChannels]', error);
      const message = cleanText(error?.message) || 'Something went wrong.';
      // A list that was still loading says why it did not, instead of spinning for good.
      if (list.querySelector(':scope > .fm-ch-empty > .fa-spin')) list.innerHTML = `<div class="fm-ch-empty">${esc(message)}</div>`;
      if (root.Portal?.toast) { root.Portal.toast(message, (globalThis.PlatformLanguage?.text("channels-ui","m_7e784f9b5540ab","error") ?? "error")); return; }
      const note = el('div', 'fm-ch-empty', esc(message));
      note.style.color = '#d92d20';
      typingBar.innerHTML = '';
      typingBar.appendChild(note.firstChild ? note : note);
      setTimeout(() => { typingBar.textContent = ''; renderTyping(); }, 4000);
    }

    const keyboardHandler = (event) => {
      if (state.destroyed || mode === 'list') return;
      const editable = event.target?.closest?.('input,textarea,select,[contenteditable=true]');
      const key = String(event.key || '').toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === 'k') {
        event.preventDefault();
        openQuickSwitcher();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'g') {
        event.preventDefault();
        openSearchPrompt();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'a') {
        event.preventDefault();
        openUnreadsView();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 't') {
        event.preventDefault();
        openThreadsView();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'm') {
        event.preventDefault();
        openActivityView();
        return;
      }
      if (!editable && event.key === 'Escape' && state.view === 'channel' && state.activeChannel) {
        event.preventDefault();
        api.readState.markRead(orgId, state.activeChannel.id, Number(state.activeChannel.message_seq || state.messages.at(-1)?.seq || 0)).then(loadChannels).catch(showError);
      }
      if (!editable && event.key === 'c' && state.view === 'channel') textarea?.focus();
      if (editable && event.key === 'ArrowUp' && !event.target.value && state.view === 'channel') {
        const own = [...state.messages].reverse().find((message) => message.can_edit && !message.deleted_at);
        if (own) startEdit(own);
      }
    };
    document.addEventListener('keydown', keyboardHandler);
    const sidebarSectionsUpdatedHandler = (event) => {
      if (event.detail?.source === container || state.destroyed) return;
      void loadChannels();
    };
    root.addEventListener('fm:channels-sidebar-sections-updated', sidebarSectionsUpdatedHandler);

    // --- boot -------------------------------------------------------------------------------

    async function boot(){
      connectRealtime();
      try {
        const result = await api.preferences?.collaboration?.(orgId);
        state.collaborationPreferences = result?.preferences || state.collaborationPreferences;
      } catch (_) {}
      if (mode === 'embedded') {
        sidebar.remove();
        const context = options.context || {};
        if (context.kind === 'project' && context.projectId) {
          try {
            const data = await api.channels.ensureProject(orgId, context.projectId);
            state.channelsById.set(data.channel.id, data.channel);
            await setChannel(data.channel.id);
          } catch (error) {
            list.innerHTML = `<div class="fm-ch-empty">${esc(error?.message || 'Project messages are unavailable.')}</div>`;
          }
        } else if (context.channelId) {
          await setChannel(context.channelId);
        }
        return;
      }
      await loadChannels();
    }
    root.Portal?.navigation?.registerSchema?.('huddleWindow', {values:['full','floating','docked','minimized']});
    root.Portal?.navigation?.registerSchema?.('huddlePinned', {values:['1']});
    root.Portal?.navigation?.registerSchema?.('huddleFullscreen', {values:['1']});
    const removeHuddleRouteHandler = root.Portal?.navigation?.registerHandler?.(`channels-huddle-${Math.random().toString(36).slice(2)}`, {
      priority:250,
      apply(route){
        if (!state.huddle) return;
        const mode = route.huddleWindow || (route.huddleFullscreen === '1' ? 'full' : state.huddleWindow?.state.mode || 'floating');
        state.huddleWindow?.setMode(mode,{silent:true});
        if (route.huddlePinned != null) state.huddleWindow?.setPinned(route.huddlePinned === '1',{silent:true});
        state.huddleFullscreen=mode === 'full'; state.huddleMinimized=mode === 'minimized';
        if (mode === 'docked') detachCall();
      }
    });
    boot();

    const instance = {
      destroy(){
        sharedConversation?.close();
        projectNotesWorkspace?.destroy();
        state.clipCleanup?.();
        if (state.huddle?.id) api.huddles.leave(orgId, state.huddle.id).catch(() => {});
        removeHuddleRouteHandler?.();
        state.destroyed = true;
        clearTimeout(offlineRefreshTimer);
        stopOfflineWatch.forEach((stop) => { try { stop?.(); } catch (_) {} });
        if(state.huddle?.id) (isHuddleAdmin()?api.huddles.end(orgId,state.huddle.id):api.huddles.leave(orgId,state.huddle.id)).catch(()=>{});
        if(!state.huddleRecording && !state.huddleRecordingUploads)root.removeEventListener("beforeunload",protectRecording);
        mobileMedia?.removeEventListener?.('change', onMobileMediaChange);
        document.removeEventListener('click', onDocumentClickCloseHeaderMenu);
        document.removeEventListener('keydown', keyboardHandler);
        root.removeEventListener('fm:channels-sidebar-sections-updated', sidebarSectionsUpdatedHandler);
        stopHuddleSession();
        clearInterval(scheduledPoll);
        root.removeEventListener('fm:user-preferences:updated', handlePreferencesUpdated);
        root.removeEventListener('fm:channels-sidebar:changed', sidebarChanged);
        if (options.tabsTarget instanceof HTMLElement) tabsBar.remove();
        state.unsubscribe?.();
        presenceStop?.(); presenceStop = null;
        stopTyping(); clearTimeout(state.typingExpiryTimer);
        clearTimeout(state.markReadTimer);
        root.removeEventListener('focus', resumeChannelRead);
        document.removeEventListener('visibilitychange', resumeChannelRead);
        closePopover();
        if (externalHeaderActions) externalHeaderActions.replaceChildren();
        container.innerHTML = '';
      },
      detachCall,
      setChannel: (channelId, opts) => setChannel(channelId, opts),
      revealMessage: (messageId) => revealMessage(messageId),
      openThread: (rootId) => openThread(rootId),
      openView(view){
        if (view === 'unreads') return openUnreadsView();
        if (view === 'activity') return openActivityView();
        if (view === 'threads') return openThreadsView();
        if (view === 'saved') return openSavedView();
      },
      refresh: () => { loadChannels(); refreshActiveMessages(); },
      setFeatures(patch){
        Object.assign(features, patch || {});
        renderHeader();
        renderMessages();
        renderComposer();
        renderSidebar();
      },
      update(){ resumeChannelRead(); },
      get state(){ return { activeChannelId: state.activeChannelId, view: state.view, threadRootId: state.threadRootId, inCall:Boolean(state.huddle) }; }
    };
    return instance;
  }

  function openChannelProject(channel){
    if (channel?.type !== 'project' || !cleanText(channel.project_id)) return;
    return root.Portal?.navigation?.navigate?.({
      project:channel.project_id, projectTab:null, projectNote:null, photo:null, photoScope:null,
      channelsOverlay:null, channelWindow:null, channelPinned:null
    }, {source:'channel-project'});
  }

  function createChannelTitle(channel){
    const isProject = channel?.type === 'project' && Boolean(cleanText(channel.project_id));
    const title = el(isProject ? 'button' : 'span', 'fm-ch-channel-title');
    title.textContent = channel?.display_name || channel?.name || 'Conversation';
    if (isProject) {
      title.type = 'button'; title.title = 'Open project';
      title.setAttribute('aria-label', `Open project: ${title.textContent}`);
      title.style.cssText = 'appearance:none;border:0;background:transparent;padding:0;color:inherit;font:inherit;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      title.addEventListener('click', () => openChannelProject(channel));
    }
    return title;
  }

  const composerWidgets={polishButton:mountDraftPolish,renderGifDraft,renderGifCard:gif=>{ensureStyles();return gifMessageCard(gif)?.outerHTML || '';},createEditor:(placeholder)=>{ensureStyles();return createMessageEditor(placeholder);},formatBar:(editor,commands)=>{ensureStyles();return messageFormatBar(editor,false,commands);},mentionButton:mountMentionButton,moreActions,simplify:simplifyComposer,isPhone:phoneComposer,attachmentDraft,renderBody:(message)=>{ensureStyles();return renderBody(message);}};
  root.FirstMateChannels = { create, createChannelTitle, openChannelProject, createGifPickerButton, mountEmojiPicker, mountLinkInput, composerWidgets, DEFAULT_FEATURES };
})();

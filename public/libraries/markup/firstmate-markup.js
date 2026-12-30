/* libraries/markup/firstmate-markup.js
 * Shared markup and media viewer primitives for FirstMate surfaces.
 */
(function(){
  const root = window;
  const PHOTO_MARKUP_LAYER = 'photo_markup';
  const PHOTO_COMMENTS_LAYER = 'photo_comments';
  const MARKUP_DEFAULT_COLORS = ['#111111', '#d93025', '#2563eb', '#15803d', '#fbbc04'];
  // What a new stroke, arrow or text box is drawn in until someone picks another colour. Every host (the photo
  // viewer's dock, FirstMatePdf's dock, the visual editor) starts from this, so the dock shows the colour text gets.
  const MARKUP_DEFAULT_COLOR = '#d93025';
  const MARKUP_RECENT_COLORS_KEY = 'fm_markup_recent_colors_v1';
  const ERASER_STROKE_WIDTH = 6;
  const ERASER_RADIUS = ERASER_STROKE_WIDTH / 200;
  const TEXT_SIZE_WIDTH_SCALE = 0.024;
  // Stickers: a white glyph on a disc of the sticker's colour, in a 24-unit box. The layer, downloads
  // (drawMarkupItems) and the server's markup thumbnails (platform/storage.ts MARKUP_STICKER_GLYPHS) draw the same.
  const MARKUP_STICKERS = {
    check: { color: '#16a34a', d: 'M6.8 12.4l3.4 3.4 7-7.4', label: ['m_markup_sticker_check', 'Check'] },
    x: { color: '#dc2626', d: 'M8 8l8 8M16 8l-8 8', label: ['m_markup_sticker_x', 'Wrong'] },
    warning: { color: '#f59e0b', d: 'M12 6.6v6.8M12 17.3v.2', label: ['m_markup_sticker_warning', 'Warning'] },
    up: { color: '#2563eb', d: 'M12 17.6V6.8M7.2 11.4L12 6.6l4.8 4.8', label: ['m_markup_sticker_up', 'Up'] },
    damage: { color: '#b42318', d: 'M13.6 5.6l-3.4 5.2 3.6 1.4-3.8 6.2', label: ['m_markup_sticker_damage', 'Damage'] },
    star: { color: '#eab308', d: 'M12 5.6l1.95 4.1 4.45.55-3.27 3.08.86 4.42L12 15.6l-3.99 2.15.86-4.42L5.6 10.25l4.45-.55z', fill: true, label: ['m_markup_sticker_star', 'Star'] }
  };
  const MARKUP_LINE_TYPES = ['stroke', 'polyline', 'rect', 'ellipse'];

  function cleanText(value){ return String(value ?? '').trim(); }
  function markupText(key, fallback){ return globalThis.PlatformLanguage?.text('markup', key, fallback) ?? fallback; }
  function escapeHtml(value){
    return cleanText(value).replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  }
  function escapeMarkupText(value){
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  }
  function sanitizeMarkupHtml(value){
    const template = document.createElement('template');
    template.innerHTML = String(value ?? '');
    const walk = (node) => {
      [...node.childNodes].forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) return;
        if (child.nodeType !== Node.ELEMENT_NODE) {
          child.remove();
          return;
        }
        const tag = child.tagName.toLowerCase();
        if (!['br', 'div', 'span', 'font'].includes(tag)) {
          child.replaceWith(document.createTextNode(child.textContent || ''));
          return;
        }
        [...child.attributes].forEach((attr) => {
          const name = attr.name.toLowerCase();
          const value = attr.value;
          if (name === 'color') return;
          if (name === 'style') {
            const match = value.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
            if (match) child.setAttribute('style', `color:${match[1].trim()}`);
            else child.removeAttribute(attr.name);
            return;
          }
          child.removeAttribute(attr.name);
        });
        walk(child);
      });
    };
    walk(template.content);
    return template.innerHTML;
  }
  function stripMarkupColors(value){
    const template = document.createElement('template');
    template.innerHTML = String(value ?? '');
    template.content.querySelectorAll('[color],[style]').forEach((node) => {
      node.removeAttribute('color');
      node.style?.removeProperty?.('color');
      if (!node.getAttribute('style')) node.removeAttribute('style');
    });
    return template.innerHTML;
  }
  function editablePlainText(el){
    if (!el) return '';
    const blocks = new Set(['div', 'p', 'li']);
    const readChildren = (parent) => {
      let value = '';
      [...parent.childNodes].forEach((node, index, siblings) => {
        if (node.nodeType === Node.TEXT_NODE) {
          value += node.nodeValue || '';
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const tag = node.tagName.toLowerCase();
        if (tag === 'br') {
          value += '\n';
          return;
        }
        const block = blocks.has(tag);
        if (block && value && !value.endsWith('\n')) value += '\n';
        value += readChildren(node);
        if (block && index < siblings.length - 1 && !value.endsWith('\n')) value += '\n';
      });
      return value;
    };
    return readChildren(el).replace(/\n$/, '').replace(/\u00a0/g, ' ');
  }
  function clamp(value, min, max){ return Math.max(min, Math.min(max, value)); }
  function normalizeColor(color){
    const value = cleanText(color).toLowerCase();
    if (/^#[0-9a-f]{6}$/i.test(value)) return value;
    if (/^#[0-9a-f]{3}$/i.test(value)) return `#${value.slice(1).split('').map((ch) => `${ch}${ch}`).join('')}`.toLowerCase();
    return '';
  }
  function escapeRegex(value){
    return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function mentionAvatar(mention = {}){
    return cleanText(mention.avatar || mention.avatar_url || mention.photo_url || mention.profile_photo_url || mention.image_url || mention.picture || mention.raw?.avatar || mention.raw?.avatar_url || mention.raw?.photo_url || mention.raw?.profile_photo_url);
  }
  function mentionChipHtml(mention = {}, label = ''){
    const name = cleanText(mention.name || mention.label || mention.email || mention.id || label.replace(/^@/, ''));
    const email = cleanText(mention.email || mention.id);
    const avatar = mentionAvatar(mention);
    const initial = (name || email || '?').slice(0, 1).toUpperCase();
    return `<span class="fm-photo-mention" role="button" tabindex="0" data-photo-mention-user="${escapeHtml(mention.id || email || name)}" data-photo-mention-name="${escapeHtml(name)}" data-photo-mention-email="${escapeHtml(email)}" data-photo-mention-avatar="${escapeHtml(avatar)}">${escapeHtml(label.replace(/^@/, '') || name)}<span class="fm-photo-mention-card"><span class="fm-photo-mention-avatar">${avatar ? `<img src="${escapeHtml(avatar)}" alt="">` : escapeHtml(initial)}</span><span style="min-width:0"><span class="fm-photo-mention-name">${escapeHtml(name || email || 'User')}</span>${email ? `<span class="fm-photo-mention-email">${escapeHtml(email)}</span>` : ''}</span></span></span>`;
  }
  function renderMentionText(text = '', mentions = []){
    const value = String(text ?? '');
    const mentionList = Array.isArray(mentions) ? mentions.filter(Boolean) : [];
    if (!value || !mentionList.length) return escapeMarkupText(value);
    const ranges = [];
    mentionList.forEach((mention) => {
      const labels = [mention.name, mention.email, mention.label, mention.id]
        .map(cleanText)
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
      labels.some((label) => {
        const re = new RegExp(`@${escapeRegex(label)}(?=$|\\s|[.,;:!?\\)\\]])`, 'i');
        const match = re.exec(value);
        if (!match) return false;
        const start = match.index;
        const end = start + match[0].length;
        if (ranges.some((range) => start < range.end && end > range.start)) return false;
        ranges.push({ start, end, mention, label: match[0] });
        return true;
      });
    });
    if (!ranges.length) return escapeMarkupText(value);
    ranges.sort((a, b) => a.start - b.start);
    let html = '';
    let cursor = 0;
    ranges.forEach((range) => {
      html += escapeMarkupText(value.slice(cursor, range.start));
      html += mentionChipHtml(range.mention, range.label);
      cursor = range.end;
    });
    html += escapeMarkupText(value.slice(cursor));
    return html;
  }
  function markupRecentColors(){
    try {
      const parsed = JSON.parse(root.localStorage?.getItem(MARKUP_RECENT_COLORS_KEY) || '[]');
      return (Array.isArray(parsed) ? parsed : [])
        .map(normalizeColor)
        .filter((color) => color && !MARKUP_DEFAULT_COLORS.includes(color))
        .slice(0, 6);
    } catch (_) {
      return [];
    }
  }
  function rememberMarkupColor(color){
    const normalized = normalizeColor(color);
    if (!normalized || MARKUP_DEFAULT_COLORS.includes(normalized)) return;
    const next = [normalized, ...markupRecentColors().filter((item) => item !== normalized)].slice(0, 6);
    try { root.localStorage?.setItem(MARKUP_RECENT_COLORS_KEY, JSON.stringify(next)); } catch (_) {}
  }
  function markupColorButton(color, extraAttrs = '', currentColor = ''){
    const normalized = normalizeColor(color);
    const selected = normalized && normalized === normalizeColor(currentColor);
    return normalized ? `<button type="button" class="r-proposal-markup-color${selected ? ' is-selected' : ''}" data-markup-color="${normalized}" aria-pressed="${selected}" ${extraAttrs} style="background:${normalized}"></button>` : '';
  }
  function markupColorPaletteHtml(currentColor = MARKUP_DEFAULT_COLOR){
    const recent = markupRecentColors();
    const recentRow = recent.length
      ? `<div class="r-proposal-markup-recent">${recent.map((color) => markupColorButton(color, 'data-markup-recent-color', currentColor)).join('')}</div>`
      : '<div class="r-proposal-markup-recent empty"></div>';
    return `
      ${recentRow}
      <div class="r-proposal-markup-colorbox">
        ${MARKUP_DEFAULT_COLORS.map((color) => markupColorButton(color, '', currentColor)).join('')}
        <label class="r-proposal-markup-color custom"><input type="color" aria-label="${escapeHtml(globalThis.PlatformLanguage?.text?.('markup', 'any_color', 'Any color') ?? 'Any color')}" value="${escapeHtml(normalizeColor(currentColor) || '#111111')}"></label>
      </div>
    `;
  }
  // The markup layer's own look: text boxes, their move/resize/delete controls, the formatting bar and arrow
  // handles. PhotoMarkup puts it in its document once, so every host (the photo viewer, FirstMatePdf, the
  // visual editor's frame) draws the same controls; a host sets only where the layer sits and its cursor, and may
  // set --fm-markup-accent. Controls show while the layer is .is-active.
  const MARKUP_LAYER_STYLE_ID = 'fm-markup-layer-style';
  // Markup text has its own family with real bold and italic faces: a host page's font may have one weight only
  // (the portal's Montserrat-Regular), and Bold would then change nothing. Downloads and covers draw with it too.
  const MARKUP_TEXT_FONT = "'FM Markup', Montserrat, Arial, sans-serif";
  const MARKUP_FONT_FACES = [['400', 'normal', 'Regular'], ['700', 'normal', 'Bold'], ['400', 'italic', 'Italic'], ['700', 'italic', 'BoldItalic']];
  const MARKUP_LAYER_CSS = `
${MARKUP_FONT_FACES.map(([weight, style, file]) => `@font-face{font-family:'FM Markup';src:local('Montserrat ${file.replace(/([a-z])([A-Z])/, '$1 $2')}'),local('Montserrat-${file}'),url('/fonts/Montserrat-${file}.ttf') format('truetype');font-weight:${weight};font-style:${style};font-display:swap}`).join('\n')}
.fm-photo-markup-layer{--fm-markup-accent-color:var(--fm-markup-accent,var(--primary,#d93025));--fm-markup-ease:cubic-bezier(.2,.8,.2,1)}
.fm-photo-markup-layer>svg{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}
.fm-photo-markup-layer .fm-photo-markup-path{fill:none;stroke:#111;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.fm-photo-markup-layer .fm-photo-markup-arrow{fill:none;stroke-linecap:round}
.fm-photo-markup-layer .fm-photo-markup-text{position:absolute;box-sizing:border-box;min-width:40px;min-height:20px;margin:0;padding:6px 8px;border:0;border-radius:6px;background:rgba(255,255,255,.72);color:#111;font-family:${MARKUP_TEXT_FONT};font-size:13px;line-height:1.2;letter-spacing:normal;text-align:left;white-space:pre-wrap;overflow:hidden;overflow-wrap:anywhere;word-break:normal;box-shadow:0 2px 10px rgba(15,23,42,.08);outline:1.5px solid transparent;outline-offset:0;cursor:text;transition:outline-color .16s ease,box-shadow .16s ease,background-color .16s ease}
.fm-photo-markup-layer.is-active .fm-photo-markup-text{outline:1.5px dashed color-mix(in srgb,var(--fm-markup-accent-color) 55%,transparent)}
.fm-photo-markup-layer.is-active .fm-photo-markup-text:is(.is-hovered,:focus){outline:2px solid var(--fm-markup-accent-color)}
.fm-photo-markup-layer.is-active .fm-photo-markup-text:focus{box-shadow:0 0 0 5px color-mix(in srgb,var(--fm-markup-accent-color) 16%,transparent),0 2px 10px rgba(15,23,42,.08)}
.fm-photo-markup-layer.is-active .fm-photo-markup-text.is-placing{outline:2px dashed var(--fm-markup-accent-color);background:color-mix(in srgb,var(--fm-markup-accent-color) 7%,rgba(255,255,255,.86));box-shadow:0 6px 18px -6px rgba(15,23,42,.22);transition:none}
.fm-photo-markup-layer :is(.fm-photo-markup-handle,.fm-photo-markup-text-size,.fm-photo-markup-text-delete){position:absolute;z-index:15;box-sizing:border-box;margin:0;padding:0;transform:translate(-50%,-50%);display:none;-webkit-tap-highlight-color:transparent;transition:transform .18s var(--fm-markup-ease),opacity .16s ease,background-color .14s ease,color .14s ease,border-color .14s ease,box-shadow .14s ease,visibility 0s linear 0s}
.fm-photo-markup-layer :is(.fm-photo-markup-handle,.fm-photo-markup-text-size,.fm-photo-markup-text-delete)::before{content:'';position:absolute;inset:-10px;border-radius:999px}
.fm-photo-markup-layer.is-active :is(.fm-photo-markup-handle,.fm-photo-markup-text-size,.fm-photo-markup-text-delete){display:block}
.fm-photo-markup-layer :is(.fm-photo-markup-handle,.fm-photo-markup-text-size){width:12px;height:12px;border:2px solid var(--fm-markup-accent-color);border-radius:999px;background:#fff;box-shadow:0 1px 4px rgba(15,23,42,.3);cursor:grab}
.fm-photo-markup-layer .fm-photo-markup-handle[data-markup-handle="text-move"]{cursor:move}
.fm-photo-markup-layer .fm-photo-markup-text-size{border-radius:3px;cursor:nwse-resize}
.fm-photo-markup-layer :is(.fm-photo-markup-handle,.fm-photo-markup-text-size):hover{transform:translate(-50%,-50%) scale(1.3);box-shadow:0 2px 8px rgba(15,23,42,.32)}
.fm-photo-markup-layer .fm-photo-markup-handle:active{cursor:grabbing}
.fm-photo-markup-layer .fm-photo-markup-text-delete{width:22px;height:22px;border:1px solid rgba(15,23,42,.14);border-radius:999px;background:#fff;color:#475467;box-shadow:0 2px 8px rgba(15,23,42,.18);font:0/0 a;cursor:pointer;appearance:none;-webkit-appearance:none}
.fm-photo-markup-layer button.fm-photo-markup-text-delete svg{position:absolute;left:50%;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;pointer-events:none}
.fm-photo-markup-layer .fm-photo-markup-text-delete:hover,.fm-photo-markup-layer .fm-photo-markup-text-delete:focus-visible{background:#d92d20;border-color:#d92d20;color:#fff;transform:translate(-50%,-50%) scale(1.14);box-shadow:0 4px 12px rgba(217,45,32,.35);outline:0}
.fm-photo-markup-layer .fm-photo-markup-text-delete:active{transform:translate(-50%,-50%) scale(.94)}
.fm-photo-markup-layer :is([data-markup-handle^="text-"],[data-markup-delete]){opacity:0;visibility:hidden;pointer-events:none;transform:translate(-50%,-50%) scale(.55);transition:transform .16s ease,opacity .14s ease,visibility 0s linear .16s}
.fm-photo-markup-layer.is-active :is([data-markup-handle^="text-"],[data-markup-delete]).text-control-visible{opacity:1;visibility:visible;pointer-events:auto;transform:translate(-50%,-50%) scale(1);transition:transform .2s var(--fm-markup-ease),opacity .14s ease,background-color .14s ease,color .14s ease,border-color .14s ease,box-shadow .14s ease,visibility 0s}
.fm-photo-markup-layer.is-active [data-markup-handle^="text-"].text-control-visible:hover{transform:translate(-50%,-50%) scale(1.3)}
.fm-photo-markup-layer.is-active [data-markup-delete].text-control-visible:is(:hover,:focus-visible){transform:translate(-50%,-50%) scale(1.14)}
.fm-photo-markup-layer.is-active [data-markup-delete].text-control-visible:active{transform:translate(-50%,-50%) scale(.94)}
.fm-photo-markup-layer .fm-photo-markup-format{position:absolute;z-index:14;display:flex;align-items:center;gap:2px;box-sizing:border-box;margin:0;padding:4px;border:1px solid rgba(15,23,42,.1);border-radius:10px;background:#fff;color:#344054;box-shadow:0 10px 24px -8px rgba(15,23,42,.3),0 2px 6px rgba(15,23,42,.08);white-space:nowrap;font:600 13px/1 system-ui,-apple-system,'Segoe UI',sans-serif;opacity:0;visibility:hidden;pointer-events:none;transform:translateY(-4px);transition:opacity .14s ease,transform .18s var(--fm-markup-ease),visibility 0s linear .18s}
.fm-photo-markup-layer .fm-photo-markup-format::before{content:'';position:absolute;left:-12px;right:-12px;top:-10px;bottom:-12px;z-index:-1}
.fm-photo-markup-layer .fm-photo-markup-format.is-above{transform:translateY(calc(-100% + 4px))}
.fm-photo-markup-layer.is-active .fm-photo-markup-format.text-control-visible{opacity:1;visibility:visible;pointer-events:auto;transform:none;transition:opacity .14s ease,transform .2s var(--fm-markup-ease),visibility 0s}
.fm-photo-markup-layer.is-active .fm-photo-markup-format.is-above.text-control-visible{transform:translateY(-100%)}
.fm-photo-markup-layer.is-dragging :is(.fm-photo-markup-text,.fm-photo-markup-handle,.fm-photo-markup-text-size,.fm-photo-markup-text-delete,.fm-photo-markup-format){transition:none}
.fm-photo-markup-layer .fm-photo-markup-format button{position:relative;display:grid;place-items:center;flex:none;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:7px;background:transparent;color:inherit;box-shadow:none;font:inherit;cursor:pointer;appearance:none;-webkit-appearance:none;transition:background-color .12s ease,color .12s ease}
.fm-photo-markup-layer .fm-photo-markup-format button:hover{background:#f2f4f7;color:#101828}
.fm-photo-markup-layer .fm-photo-markup-format button[aria-pressed="true"]{background:color-mix(in srgb,var(--fm-markup-accent-color) 14%,#fff);color:var(--fm-markup-accent-color)}
.fm-photo-markup-layer .fm-photo-markup-format button:active{transform:scale(.92)}
.fm-photo-markup-layer .fm-photo-markup-format button svg{position:static;inset:auto;display:block;width:16px;height:16px;overflow:visible;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.fm-photo-markup-layer .fm-photo-markup-format .fm-markup-sep{flex:none;width:1px;height:18px;margin:0 3px;background:#e4e7ec}
.fm-photo-markup-layer .fm-photo-markup-format .fm-markup-swatch{display:block;width:16px;height:16px;border-radius:999px;box-shadow:0 0 0 1.5px #fff,0 0 0 2.5px rgba(15,23,42,.18)}
.fm-photo-markup-layer .fm-photo-markup-format .fm-markup-font-size{display:flex;align-items:center;height:28px;border:1px solid #e4e7ec;border-radius:7px;overflow:hidden}
.fm-photo-markup-layer .fm-photo-markup-format .fm-markup-font-size button{width:24px;height:26px;border-radius:0}
.fm-photo-markup-layer .fm-photo-markup-format .fm-markup-font-size button svg{width:12px;height:12px}
.fm-photo-markup-layer .fm-photo-markup-format input{appearance:textfield;-moz-appearance:textfield;width:34px;height:26px;box-sizing:border-box;margin:0;padding:0 2px;border:0;border-left:1px solid #e4e7ec;border-right:1px solid #e4e7ec;border-radius:0;background:#fff;color:#101828;font:600 13px/1 system-ui,-apple-system,'Segoe UI',sans-serif;font-variant-numeric:tabular-nums;text-align:center;box-shadow:none;outline:0}
.fm-photo-markup-layer .fm-photo-markup-format input::-webkit-inner-spin-button,.fm-photo-markup-layer .fm-photo-markup-format input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.fm-photo-markup-layer .fm-photo-markup-format input:focus{background:color-mix(in srgb,var(--fm-markup-accent-color) 8%,#fff)}
.fm-photo-markup-layer .fm-photo-markup-format :focus-visible{outline:2px solid var(--fm-markup-accent-color);outline-offset:-2px}
.fm-photo-markup-layer .fm-markup-colors{position:absolute;left:-1px;top:calc(100% + 6px);display:none;grid-template-columns:repeat(6,22px);gap:6px;padding:8px;border:1px solid rgba(15,23,42,.1);border-radius:10px;background:#fff;box-shadow:0 10px 24px -8px rgba(15,23,42,.3)}
.fm-photo-markup-layer .fm-photo-markup-format.is-above .fm-markup-colors{top:auto;bottom:calc(100% + 6px)}
.fm-photo-markup-layer .fm-photo-markup-format.colors-open .fm-markup-colors{display:grid;animation:fm-markup-pop .18s var(--fm-markup-ease)}
.fm-photo-markup-layer .fm-markup-colors button{width:22px;height:22px;border-radius:999px;box-shadow:inset 0 0 0 1px rgba(15,23,42,.14)}
.fm-photo-markup-layer .fm-markup-colors button:hover{transform:scale(1.12)}
.fm-photo-markup-layer .fm-markup-colors button[aria-pressed="true"]{box-shadow:0 0 0 2px #fff,0 0 0 3.5px var(--fm-markup-accent-color)}
.fm-photo-markup-layer .fm-photo-markup-handle:not([data-markup-handle^="text-"]){opacity:.75}
.fm-photo-markup-layer .fm-photo-markup-handle.is-last{background:var(--fm-markup-accent-color);opacity:1;box-shadow:0 0 0 4px color-mix(in srgb,var(--fm-markup-accent-color) 25%,transparent)}
.fm-photo-markup-layer .fm-photo-markup-sticker{position:absolute;z-index:12;box-sizing:border-box;touch-action:none;filter:drop-shadow(0 2px 4px rgba(15,23,42,.28))}
.fm-photo-markup-layer .fm-photo-markup-sticker>svg{display:block;width:100%;height:100%;overflow:visible}
.fm-photo-markup-layer.is-active .fm-photo-markup-sticker{pointer-events:auto;cursor:grab}
.fm-photo-markup-layer.is-active .fm-photo-markup-sticker:active{cursor:grabbing}
.r-proposal-markupdock .r-proposal-markup-label,.r-proposal-markupdock [data-markup-more-toggle],.fm-markup-more,.fm-markup-more-scrim{display:none}
.fm-photo-markup-layer .fm-photo-markup-handle:not([data-markup-handle^="text-"]):hover{opacity:1}
@keyframes fm-markup-pop{from{opacity:0;transform:translateY(-4px) scale(.96)}to{opacity:1;transform:none}}
@media (pointer:coarse){.fm-photo-markup-layer :is(.fm-photo-markup-handle,.fm-photo-markup-text-size){width:16px;height:16px}.fm-photo-markup-layer .fm-photo-markup-text-delete{width:28px;height:28px}.fm-photo-markup-layer .fm-photo-markup-format button{width:34px;height:34px}}
@media (prefers-reduced-motion:reduce){.fm-photo-markup-layer *{transition-duration:0s!important;animation:none!important}}
`;
  // Waits (briefly) for the markup faces, so text drawn onto a canvas uses them rather than a fallback.
  async function markupFontsReady(doc = document){
    const fonts = doc?.fonts;
    if (!fonts?.load) return;
    ensureMarkupLayerStyles(doc);
    const load = Promise.all(MARKUP_FONT_FACES.map(([weight, style]) => fonts.load(`${style} ${weight} 20px 'FM Markup'`).catch(() => null)));
    await Promise.race([load, new Promise((resolve) => setTimeout(resolve, 2500))]);
  }
  function ensureMarkupLayerStyles(doc = document){
    if (!doc?.head || doc.getElementById(MARKUP_LAYER_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = MARKUP_LAYER_STYLE_ID;
    style.textContent = MARKUP_LAYER_CSS;
    doc.head.appendChild(style);
  }
  function uid(prefix = 'mk'){ return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`; }
  function orgId(){ return cleanText(root.__APP?.userOrgId || root.__APP?.orgId || root.Portal?.cfg?.userOrgId || root.Portal?.cfg?.orgId); }
  function userName(){ return cleanText(root.__APP?.userName || root.Portal?.cfg?.userName || root.__APP?.userEmail || 'You'); }
  function userEmail(){ return cleanText(root.__APP?.userEmail || root.Portal?.cfg?.userEmail); }
  function formatDateTime(value){
    const date = value instanceof Date ? value : new Date(value || '');
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function photoId(photo = {}){ return cleanText(photo.media_id || photo.id || photo.photo_id || photo.src); }
  function mediaKind(item = {}){
    const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const explicit = cleanText(item.media_type || item.mediaType || item.type || meta.media_type || meta.mediaType || meta.type).toLowerCase();
    if (explicit.startsWith('video')) return 'video';
    if (explicit.startsWith('image')) return 'image';
    if (explicit === 'pdf' || explicit === 'application/pdf') return 'pdf';
    if (explicit.startsWith('audio')) return 'audio';
    const mime = cleanText(item.mime_type || item.mimeType || item.content_type || item.contentType || meta.mime_type || meta.mimeType || meta.content_type || meta.contentType).toLowerCase();
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('image/')) return 'image';
    if (mime === 'application/pdf') return 'pdf';
    if (mime.startsWith('audio/')) return 'audio';
    const url = cleanText(item.src || item.url || item.thumb || item.label || item.name).toLowerCase();
    if (/\.(mp4|mov|m4v|webm|avi|mkv|ogv)(?:[?#].*)?$/.test(url)) return 'video';
    if (/\.pdf(?:[?#].*)?$/.test(url)) return 'pdf';
    if (/\.(mp3|m4a|wav|aac|flac|oga|ogg)(?:[?#].*)?$/.test(url)) return 'audio';
    if (/\.(png|jpe?g|gif|webp|bmp|avif|heic|svg)(?:[?#].*)?$/.test(url)) return 'image';
    // A file that says it is a document (or carries a non-media type) is a document, not a broken photo.
    if (['document', 'file'].includes(explicit) || (mime && !mime.startsWith('image/'))) return 'document';
    return 'image';
  }
  function isVideoMedia(item = {}){ return mediaKind(item) === 'video'; }
  function isImageMedia(item = {}){ return mediaKind(item) === 'image'; }
  function photoUrl(photo = {}, variant = 'original'){
    const oid = orgId();
    if (photo.media_id && root.PlatformAPI?.media?.fileUrl) return root.PlatformAPI.media.fileUrl(oid, photo.media_id, variant);
    return cleanText(variant === 'thumb_320' ? (photo.thumb || photo.src || photo.url) : (photo.src || photo.url || photo.thumb));
  }
  function safeFileName(value = 'photo', ext = 'jpg'){
    const base = cleanText(value).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90) || 'photo';
    const cleanExt = cleanText(ext).replace(/^\./, '') || 'jpg';
    return `${base}.${cleanExt}`;
  }
  function photoFileName(photo = {}, project = {}, suffix = ''){
    const source = cleanText(photo.label || photo.name || project.title || project.address || photoId(photo) || 'photo');
    const url = photoUrl(photo, 'original');
    const kind = mediaKind(photo);
    const sourceName = cleanText(photo.file_name || photo.fileName || photo.name || photo.label);
    const match = (kind === 'image' || kind === 'video' ? url : sourceName || url).split('?')[0].match(/\.([a-z0-9]{2,8})$/i);
    const ext = match?.[1] || 'jpg';
    const base = kind === 'image' || kind === 'video' ? source : source.replace(new RegExp(`\\.${escapeRegex(ext)}$`, 'i'), '');
    return safeFileName(`${base}${suffix ? `-${suffix}` : ''}`, suffix ? 'png' : ext);
  }
  function downloadBlob(blob, filename){
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  async function photoBlob(photo = {}){
    const response = await fetch(photoUrl(photo, 'original'), { credentials: 'include' });
    if (!response.ok) throw new Error(`Could not download image (${response.status})`);
    return response.blob();
  }
  function blobToImage(blob){
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not render image for download.'));
      };
      img.src = url;
    });
  }
  function wrapMarkupLines(ctx, text, maxWidth){
    const out = [];
    String(text || '').replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n').forEach((line) => {
      let current = '';
      line.split(/\s+/).forEach((word) => {
        const test = current ? `${current} ${word}` : word;
        if (current && ctx.measureText(test).width > maxWidth) { out.push(current); current = word; }
        else current = test;
      });
      out.push(current);
    });
    return out.length ? out : [''];
  }
  // Draws markup items onto a canvas context covering a width × height surface, the way the layer shows them:
  // strokes and arrows scaled to the surface, text boxes with their background, weight, style and font size.
  // A text box's size comes from fontPx on a surface options.refWidth wide (FirstMatePdf keeps page markup at
  // 1000 px), else fontWidthRatio, else the box height. Used for downloads and document covers.
  function drawMarkupItems(ctx, items, width, height, options = {}){
    const W = Math.max(1, Number(width) || 1), H = Math.max(1, Number(height) || 1);
    const strokeScale = Math.max(1, Math.sqrt(W * H) / 100);
    const refWidth = Number(options.refWidth) || 0;
    const family = cleanText(options.fontFamily) || MARKUP_TEXT_FONT;
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (!item) return;
      ctx.save();
      ctx.strokeStyle = item.color || '#111';
      ctx.fillStyle = item.color || '#111';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (item.type === 'stroke') {
        const points = Array.isArray(item.points) ? item.points : [];
        ctx.lineWidth = Math.max(1, Number(item.size || 2.2) * strokeScale);
        if (points.length === 1) {
          ctx.beginPath();
          ctx.arc(Number(points[0].x || 0) * W, Number(points[0].y || 0) * H, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        } else if (points.length > 1) {
          ctx.beginPath();
          points.forEach((point, index) => {
            const x = Number(point.x || 0) * W;
            const y = Number(point.y || 0) * H;
            if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          });
          ctx.stroke();
        }
      } else if (item.type === 'arrow') {
        ctx.lineWidth = Math.max(1, Number(item.size || 2.8) * strokeScale);
        Object.values(arrowParts(item)).forEach((part) => {
          ctx.beginPath();
          ctx.moveTo(part.x1 * W, part.y1 * H);
          ctx.lineTo(part.x2 * W, part.y2 * H);
          ctx.stroke();
        });
      } else if (item.type === 'rect' || item.type === 'ellipse' || item.type === 'polyline') {
        ctx.lineWidth = Math.max(1, Number(item.size || 2.2) * strokeScale);
        ctx.beginPath();
        if (item.type === 'polyline') {
          (Array.isArray(item.points) ? item.points : []).forEach((point, index) => {
            const x = Number(point.x || 0) * W, y = Number(point.y || 0) * H;
            if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          });
        } else {
          const box = shapeBox(item);
          if (item.type === 'rect') ctx.rect(box.left * W, box.top * H, (box.right - box.left) * W, (box.bottom - box.top) * H);
          else ctx.ellipse((box.left + box.right) / 2 * W, (box.top + box.bottom) / 2 * H, Math.max(0.5, (box.right - box.left) / 2 * W), Math.max(0.5, (box.bottom - box.top) / 2 * H), 0, 0, Math.PI * 2);
        }
        ctx.stroke();
      } else if (item.type === 'sticker') {
        const sticker = MARKUP_STICKERS[item.sticker] || MARKUP_STICKERS.check;
        const boxW = Number(item.width || 0.12) * W, boxH = Number(item.height || 0.12) * H;
        const size = Math.max(4, Math.min(boxW, boxH));
        ctx.translate(Number(item.x || 0) * W + (boxW - size) / 2, Number(item.y || 0) * H + (boxH - size) / 2);
        ctx.scale(size / 24, size / 24);
        ctx.beginPath();
        ctx.arc(12, 12, 11, 0, Math.PI * 2);
        ctx.fillStyle = normalizeColor(item.color) || sticker.color;
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        if (typeof Path2D === 'function') {
          const glyph = new Path2D(sticker.d);
          if (sticker.fill) { ctx.fillStyle = '#fff'; ctx.fill(glyph); }
          else { ctx.lineWidth = 2.6; ctx.stroke(glyph); }
        }
      } else if (item.type === 'text' && cleanText(item.text)) {
        const x = Number(item.x || 0) * W;
        const y = Number(item.y || 0) * H;
        const boxW = Number(item.width || 0.24) * W;
        const boxH = Number(item.height || 0.07) * H;
        const lineCount = String(item.text || '').split('\n').length || 1;
        let fontSize = 0;
        if (refWidth && Number(item.fontPx) > 0) fontSize = Number(item.fontPx) * W / refWidth;
        else if (Number(item.fontWidthRatio) > 0) fontSize = Number(item.fontWidthRatio) * W;
        else fontSize = boxH / (lineCount * 1.2 + 0.7);
        fontSize = Math.max(4, fontSize);
        const padX = Math.max(4 * W / Math.max(1, refWidth || W), fontSize * 0.45);
        const padY = Math.max(3 * W / Math.max(1, refWidth || W), fontSize * 0.35);
        ctx.fillStyle = 'rgba(255,255,255,.72)';
        ctx.beginPath();
        const radius = Math.min(boxH / 2, boxW / 2, fontSize * 0.4);
        if (ctx.roundRect) ctx.roundRect(x, y, boxW, boxH, radius); else ctx.rect(x, y, boxW, boxH);
        ctx.fill();
        ctx.fillStyle = item.color || '#111';
        ctx.font = `${item.italic ? 'italic ' : ''}${item.bold === false ? '400' : '700'} ${fontSize}px ${family}`;
        ctx.textBaseline = 'top';
        ctx.beginPath();
        ctx.rect(x, y, boxW, boxH);
        ctx.clip();
        // Glyphs sit in a 1.2 em line box on screen; start each line a tenth of an em down to match.
        wrapMarkupLines(ctx, item.text, Math.max(4, boxW - padX * 2)).forEach((line, index) => {
          ctx.fillText(line || ' ', x + padX, y + padY + fontSize * 0.1 + index * fontSize * 1.2);
        });
      }
      ctx.restore();
    });
  }
  async function renderPhotoWithMarkupBlob(photo = {}, items = null){
    const blob = await photoBlob(photo);
    const img = await blobToImage(blob);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const markupItems = Array.isArray(items) ? items : (photo.media_id ? await loadMarkup(orgId(), photo.media_id) : []);
    await markupFontsReady();
    drawMarkupItems(ctx, markupItems, canvas.width, canvas.height);
    return new Promise((resolve) => canvas.toBlob((result) => resolve(result || blob), 'image/png', 0.94));
  }
  async function downloadPhoto(photo = {}, options = {}){
    const project = photo.__project || options.project || {};
    const withMarkup = !!options.withMarkup;
    const useMarkup = withMarkup && !isVideoMedia(photo);
    const blob = useMarkup ? await renderPhotoWithMarkupBlob(photo, options.items) : await photoBlob(photo);
    downloadBlob(blob, photoFileName(photo, project, useMarkup ? 'markup' : ''));
  }
  function loadScriptOnce(id, src){
    if (root[id]) return Promise.resolve(root[id]);
    const existing = document.querySelector(`script[data-loader-id="${id}"]`);
    // A tag that loaded without defining the global (a failed or redirected load) is retried.
    if (existing?.dataset.loaderState === 'loaded') existing.remove();
    else if (existing) return new Promise((resolve, reject) => {
      existing.addEventListener('load', () => resolve(root[id]));
      existing.addEventListener('error', reject);
    });
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.dataset.loaderId = id;
      script.onload = () => { script.dataset.loaderState = 'loaded'; resolve(root[id]); };
      script.onerror = (error) => { script.remove(); reject(error); };
      document.head.appendChild(script);
    });
  }
  async function downloadPhotoZip(photos = [], options = {}){
    const JSZip = await loadScriptOnce('JSZip', 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
    if (!JSZip) throw new Error('Could not load zip tools.');
    const zip = new JSZip();
    const withMarkup = !!options.withMarkup;
    for (const photo of photos) {
      const project = photo.__project || {};
      const useMarkup = withMarkup && !isVideoMedia(photo);
      const blob = useMarkup ? await renderPhotoWithMarkupBlob(photo) : await photoBlob(photo);
      zip.file(photoFileName(photo, project, useMarkup ? 'markup' : ''), blob);
    }
    const out = await zip.generateAsync({ type: 'blob' });
    downloadBlob(out, safeFileName(`media${withMarkup ? '-with-markup' : ''}-${new Date().toISOString().slice(0, 10)}`, 'zip'));
  }
  function uploader(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return {
      id: cleanText(photo.uploaded_by_user_id || meta.uploaded_by_user_id || meta.actor_user_id || meta.user_id || meta.identity_id || ''),
      name: cleanText(photo.uploaded_by_name || meta.uploaded_by_name || meta.actor_name || meta.user_name || meta.name || meta.uploaded_by_email || photo.uploaded_by || ''),
      email: cleanText(photo.uploaded_by_email || meta.uploaded_by_email || meta.actor_email || meta.user_email || ''),
      avatar: cleanText(photo.uploaded_by_avatar || meta.uploaded_by_avatar || meta.avatar || meta.avatar_url || meta.photo_url || meta.profile_photo_url || meta.image_url || ''),
      // When it was added: the app's send time (a photo may have waited on the device before it arrived), else arrival.
      at: cleanText(photo.uploaded_at || meta.uploaded_at || photo.created_at || meta.created_at || photo.updated_at),
      // When the photo was taken, from the file itself (camera time or the file's own date); shown only in its details (GP-499).
      takenAt: cleanText(photo.taken_at || meta.taken_at)
    };
  }
  function normalizeItems(data = {}){
    if (Array.isArray(data)) return data;
    if (Array.isArray(data.items)) return data.items;
    if (data.data && Array.isArray(data.data.items)) return data.data.items;
    return [];
  }
  async function loadMarkup(selectedOrgId, mediaId){
    if (!selectedOrgId || !mediaId || !root.PlatformAPI?.media?.getMarkup) return [];
    const result = await root.PlatformAPI.media.getMarkup(selectedOrgId, mediaId, PHOTO_MARKUP_LAYER).catch(() => null);
    return normalizeItems(result?.layer?.data || result?.data || {});
  }
  async function saveMarkup(selectedOrgId, mediaId, items){
    if (!selectedOrgId || !mediaId || !root.PlatformAPI?.media?.saveMarkup) return null;
    try {
      const result = await root.PlatformAPI.media.saveMarkup(selectedOrgId, mediaId, PHOTO_MARKUP_LAYER, { schema: 1, items: items || [] }, {
        source: 'photo_markup',
        updated_by_name: userName(),
        updated_by_email: userEmail()
      });
      root.dispatchEvent?.(new CustomEvent('fm:media-markup-saved', {
        detail: {
          orgId: selectedOrgId,
          mediaId,
          hasMarkup: Array.isArray(items) && items.length > 0,
          revision: result?.layer?.revision || result?.media?.markup_thumbnail?.revision || '',
          updatedAt: result?.layer?.updated_at || result?.media?.markup_thumbnail?.updated_at || ''
        }
      }));
      return result;
    } catch (error) {
      console.warn('Could not save photo markup', error);
      return null;
    }
  }
  async function loadComments(selectedOrgId, mediaId){
    if (!selectedOrgId || !mediaId || !root.PlatformAPI?.media?.getMarkup) return [];
    const result = await root.PlatformAPI.media.getMarkup(selectedOrgId, mediaId, PHOTO_COMMENTS_LAYER).catch(() => null);
    const data = result?.layer?.data || result?.data || {};
    return Array.isArray(data.comments) ? data.comments : [];
  }
  async function saveComments(selectedOrgId, mediaId, comments){
    if (!selectedOrgId || !mediaId || !root.PlatformAPI?.media?.saveMarkup) return null;
    return root.PlatformAPI.media.saveMarkup(selectedOrgId, mediaId, PHOTO_COMMENTS_LAYER, { schema: 1, comments: comments || [] }, {
      source: 'photo_comments',
      updated_by_name: userName(),
      updated_by_email: userEmail()
    });
  }

  function injectStyles(){
    root.Portal?.util?.injectCSS?.('firstmate_photo_markup', `
      .fm-photo-modal{--fmv-bg:#f6f7f9;--fmv-stage:#eef0f4;--fmv-bar:#fff;--fmv-fg:#101828;--fmv-muted:#667085;--fmv-soft:#98a2b3;--fmv-line:#eaecf0;--fmv-hover:#f2f4f7;--fmv-glass:rgba(255,255,255,.84);--fmv-glass-hover:#fff;--fmv-glass-fg:#344054;--fmv-glass-line:rgba(16,24,40,.09);--fmv-accent:var(--primary,#2563eb);--fmv-accent-rgb:var(--primary-rgb,37,99,235);--fmv-side:360px;position:fixed;z-index:2147483140;display:flex;align-items:stretch;justify-content:center;color:var(--fmv-fg);background:var(--fmv-bg);overflow:hidden;animation:fmvIn .22s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-inline{position:absolute;inset:0;z-index:1;animation:none;--fmv-side:300px;border-radius:inherit}
      .fm-photo-modal[hidden]{display:none!important}
      .fm-photo-modal-shell{width:100%;height:100%;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) var(--fmv-side);background:var(--fmv-bg)}
      .fm-photo-modal.side-collapsed .fm-photo-modal-shell,.fm-photo-modal.is-empty .fm-photo-modal-shell{grid-template-columns:minmax(0,1fr) 0}
      .fm-photo-modal.side-collapsed:not(.is-mobile) .fm-photo-side,.fm-photo-modal.is-empty .fm-photo-side{visibility:hidden;border:0}
      .fmv-main{position:relative;min-width:0;min-height:0;display:flex;flex-direction:column;container-type:inline-size;container-name:fmv-main}
      .fm-photo-top{position:relative;z-index:30;flex:none;height:56px;display:flex;align-items:center;gap:12px;padding:0 10px 0 14px;background:var(--fmv-bar);border-bottom:1px solid var(--fmv-line)}
      .fm-photo-modal.is-inline .fm-photo-top{height:50px;padding:0 8px 0 12px;gap:10px}
      .fmv-title-icon{width:32px;height:32px;flex:none;border-radius:10px;display:grid;place-items:center;font-size:14px;color:var(--fmv-icon,var(--fmv-accent));background:color-mix(in srgb,var(--fmv-icon,var(--fmv-accent)) 12%,#fff)}
      .fm-photo-title{min-width:0;flex:1}
      .fm-photo-title strong{display:block;font-size:14px;font-weight:700;line-height:1.25;color:var(--fmv-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fm-photo-actions{display:flex;align-items:center;gap:4px;flex:none;pointer-events:auto}
      .fm-photo-actions-wrap{position:relative}
      .fm-photo-iconbtn{pointer-events:auto;width:36px;height:36px;flex:none;border:0;border-radius:10px;background:transparent;color:#475467;display:inline-flex;align-items:center;justify-content:center;font-size:15px;cursor:pointer;transition:background .15s ease,color .15s ease,transform .15s ease}
      .fm-photo-iconbtn:hover{background:var(--fmv-hover);color:var(--fmv-fg)}
      .fm-photo-iconbtn[aria-pressed=true],.fm-photo-iconbtn[aria-expanded=true]{background:rgba(var(--fmv-accent-rgb),.1);color:var(--primary-readable,var(--fmv-accent))}
      .fm-photo-iconbtn:focus-visible,.fmv-toolbtn:focus-visible,.fmv-thumb:focus-visible,.fm-photo-nav:focus-visible{outline:2px solid var(--fmv-accent);outline-offset:2px}
      .fm-photo-iconbtn[hidden],.fmv-toolbtn[hidden]{display:none!important}
      .fmv-sep{width:1px;height:22px;background:var(--fmv-line);margin:0 4px;flex:none}
      .fmv-toolbar{display:flex;align-items:center;gap:6px}
      .fmv-toolbar:empty,.fmv-toolbar:empty+.fmv-sep{display:none}
      .fmv-toolbtn{height:32px;display:inline-flex;align-items:center;gap:7px;padding:0 11px;border:1px solid var(--fmv-line);border-radius:9px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;transition:background .15s ease,border-color .15s ease}
      .fmv-toolbtn:hover{background:var(--fmv-hover);border-color:#d0d5dd}
      .fmv-toolbtn.primary{background:var(--fmv-accent);border-color:var(--fmv-accent);color:var(--on-primary,#fff)}.fm-photo-modal .fmv-toolbtn.primary,.fm-photo-modal .fmv-toolbtn.primary *{color:var(--on-primary,#fff)!important}.fmv-toolbtn.primary:hover{background:var(--fmv-accent);filter:brightness(.94)}
      .fm-photo-modal.is-empty :is(.fmv-sep,.fm-photo-actions-wrap,[data-media-info],[data-media-strip-toggle],.fmv-pager,.fm-photo-mobile-bar){display:none!important}
      .fmv-toolbtn i{font-size:12px}
      .fmv-pager{display:flex;align-items:center;gap:0;padding:2px;margin-right:2px;border-radius:10px;background:var(--fmv-hover)}
      .fmv-pager[hidden]{display:none}
      .fmv-pager button{width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#475467;cursor:pointer;font-size:11px}
      .fmv-pager button:hover{background:#fff;color:var(--fmv-fg);box-shadow:0 1px 2px rgba(16,24,40,.08)}
      .fmv-pager span{min-width:44px;text-align:center;font-size:12px;font-weight:600;color:#344054;font-variant-numeric:tabular-nums}
      .fm-photo-actions-menu{position:absolute;right:0;top:44px;z-index:90;width:236px;padding:6px;border:1px solid var(--fmv-line);border-radius:14px;background:#fff;color:var(--fmv-fg);box-shadow:0 20px 44px -12px rgba(16,24,40,.28),0 2px 6px rgba(16,24,40,.06);display:none;transform-origin:top right}
      .fm-photo-actions-menu.visible{display:block;animation:fmvMenuIn .16s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-actions-menu button{width:100%;border:0;border-radius:9px;background:transparent;color:#344054;padding:9px 10px;text-align:left;font:inherit;font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;gap:10px}
      .fm-photo-actions-menu button i{width:16px;text-align:center;color:#98a2b3;font-size:13px}
      .fm-photo-actions-menu button:hover{background:var(--fmv-hover);color:var(--fmv-fg)}
      .fm-photo-actions-menu button:hover i{color:#475467}
      .fm-photo-actions-menu button.danger,.fm-photo-actions-menu button.danger i{color:#d92d20}
      .fm-photo-actions-menu button.danger:hover{background:#fef3f2}
      .fm-photo-actions-menu button:disabled{opacity:.6;cursor:default}
      .fm-photo-actions-menu button[hidden]{display:none!important}
      .fm-photo-actions-menu [data-photo-custom-actions]:empty{display:none}
      .fm-photo-tags-btn{display:none!important}
      .fm-photo-modal.is-mobile .fm-photo-tags-btn:not([hidden]){display:inline-flex!important}
      .fm-photo-tags-menu{position:absolute;right:0;top:44px;z-index:90;width:280px;box-sizing:border-box;padding:12px 14px 14px;border:1px solid var(--fmv-line);border-radius:14px;background:#fff;color:var(--fmv-fg);box-shadow:0 20px 44px -12px rgba(16,24,40,.28),0 2px 6px rgba(16,24,40,.06);display:none;transform-origin:top right}
      .fm-photo-tags-menu.visible{display:block;animation:fmvMenuIn .16s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-tags-menu h4{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:13px;font-weight:700;color:#344054}
      .fm-photo-tags-menu h4 i{color:#98a2b3;font-size:12px}
      .fm-photo-tags-menu .fm-photo-tags{display:flex;flex-wrap:wrap;gap:6px;margin:0}
      .fm-photo-actions-menu [data-photo-custom-actions]:not(:empty){padding-bottom:5px;margin-bottom:5px;border-bottom:1px solid var(--fmv-line)}
      .fm-photo-actions-menu hr{border:0;border-top:1px solid var(--fmv-line);margin:5px 4px}
      .fm-photo-stage{position:relative;flex:1;min-width:0;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden;padding:16px;background:var(--fmv-stage);box-sizing:border-box}
      .fm-photo-modal.is-inline .fm-photo-stage{padding:10px}
      .fm-photo-stage img[data-photo-img]{max-width:100%;max-height:100%;object-fit:contain;display:block;border-radius:6px;box-shadow:0 1px 2px rgba(16,24,40,.06),0 16px 40px -18px rgba(16,24,40,.35);user-select:none;-webkit-user-drag:none;transition:opacity .2s ease}
      .fm-photo-stage img[data-photo-img].is-loading{opacity:0}
      .fm-photo-stage video{max-width:100%;max-height:100%;display:block;border-radius:10px;background:#0b0d12;box-shadow:0 16px 40px -18px rgba(16,24,40,.45)}
      .fm-photo-stage iframe{position:absolute;inset:0;z-index:2;width:100%;height:100%;border:0;background:#fff;display:block}
      .fm-photo-stage audio{width:min(620px,calc(100% - 96px));position:relative;z-index:2}
      .fm-photo-stage [hidden]{display:none!important}
      .fmv-custom-host{position:absolute;inset:0;z-index:3;overflow:auto;background:var(--fmv-stage)}
      .fmv-details-extra{margin-top:14px;font-size:12.5px;color:#344054;overflow-x:auto}
      .fmv-details-extra[hidden]{display:none}
      .fmv-pdf-host{position:absolute;inset:0;z-index:3;min-height:0;overflow:hidden;background:var(--fmv-stage)}
      .fmv-loading{position:absolute;inset:0;display:grid;place-items:center;color:var(--fmv-muted);font-size:13px;gap:10px;align-content:center}
      .fmv-loading i{font-size:22px;color:var(--fmv-soft)}
      .fm-media-file-fallback{position:relative;z-index:2;max-width:400px;margin:24px;padding:30px 28px;border:1px solid var(--fmv-line);border-radius:18px;background:#fff;color:var(--fmv-fg);text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px;box-shadow:0 16px 40px -20px rgba(16,24,40,.3)}
      .fm-media-file-fallback>i{width:56px;height:56px;border-radius:16px;display:grid;place-items:center;font-size:24px;color:var(--fmv-icon,#475467);background:color-mix(in srgb,var(--fmv-icon,#475467) 12%,#fff)}
      .fm-media-file-fallback strong{font-size:15px;line-height:1.3;overflow-wrap:anywhere}.fm-media-file-fallback span{font-size:12.5px;line-height:1.5;color:var(--fmv-muted)}
      .fm-media-file-fallback a{margin-top:6px;border-radius:10px;background:var(--fmv-accent);color:var(--on-primary,#fff);padding:9px 14px;text-decoration:none;font-size:12.5px;font-weight:700}
      .fmv-empty{position:relative;z-index:2;max-width:360px;margin:24px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:8px;color:var(--fmv-fg)}
      .fmv-empty>i{width:60px;height:60px;border-radius:18px;display:grid;place-items:center;font-size:24px;color:var(--primary-readable,var(--fmv-accent));background:rgba(var(--fmv-accent-rgb),.1);margin-bottom:6px}
      .fmv-empty strong{font-size:15px}.fmv-empty span{font-size:12.5px;line-height:1.5;color:var(--fmv-muted)}
      .fmv-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:10px}
      .fm-photo-nav{position:absolute;top:50%;z-index:18;width:40px;height:40px;margin-top:-20px;border:1px solid var(--fmv-glass-line);border-radius:999px;background:var(--fmv-glass);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);color:var(--fmv-glass-fg);display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:13px;box-shadow:0 8px 24px -10px rgba(16,24,40,.35);opacity:.78;transition:opacity .18s ease,transform .18s ease,background .18s ease}
      .fm-photo-stage:hover .fm-photo-nav,.fm-photo-nav:focus-visible{opacity:1}
      .fm-photo-nav:hover{background:var(--fmv-glass-hover);transform:scale(1.06)}
      .fm-photo-nav.prev{left:16px}.fm-photo-nav.next{right:16px}
      .fm-photo-modal.is-single .fm-photo-nav,.fm-photo-modal.is-empty .fm-photo-nav,.fm-photo-modal.flat-active .fm-photo-nav,.fm-photo-modal.markup-active .fm-photo-nav{display:none}
      .fmv-zoom{position:absolute;left:16px;bottom:16px;z-index:20;display:none;align-items:center;gap:2px;padding:3px;border:1px solid var(--fmv-glass-line);border-radius:999px;background:var(--fmv-glass);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 8px 24px -12px rgba(16,24,40,.35)}
      .fm-photo-modal.image-active:not(.is-mobile):not(.markup-active):not(.is-empty) .fmv-zoom{display:flex}
      .fmv-zoom button{height:28px;min-width:28px;border:0;border-radius:999px;background:transparent;color:var(--fmv-glass-fg);cursor:pointer;font:inherit;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;padding:0 6px}
      .fmv-zoom button:hover{background:rgba(16,24,40,.06)}
      .fmv-zoom [data-zoom-reset]{min-width:50px}
      .fm-photo-modal.is-zoomed .fm-photo-stage{cursor:grab}.fm-photo-modal.is-panning .fm-photo-stage{cursor:grabbing}
      .fm-photo-modal.is-zoomed .fm-photo-stage img[data-photo-img]{box-shadow:none;border-radius:0}
      .fmv-strip{flex:none;display:none;gap:8px;align-items:center;padding:10px 14px;overflow-x:auto;overflow-y:hidden;background:var(--fmv-bar);border-top:1px solid var(--fmv-line);scrollbar-width:thin;scroll-behavior:smooth}
      .fm-photo-modal.has-strip .fmv-strip{display:flex}
      .fmv-thumb{position:relative;flex:0 0 56px;width:56px;height:56px;padding:0;border:0;border-radius:10px;overflow:hidden;background:#f2f4f7;cursor:pointer;opacity:.7;transition:opacity .16s ease,transform .16s ease,box-shadow .16s ease}
      .fm-photo-modal.is-inline .fmv-thumb{flex-basis:52px;width:52px;height:52px}
      .fmv-thumb:hover{opacity:1;transform:translateY(-1px)}
      .fmv-thumb.active{opacity:1;box-shadow:0 0 0 2px var(--fmv-bar),0 0 0 4px var(--fmv-accent)}
      .fmv-thumb img{width:100%;height:100%;object-fit:cover;display:block}
      .fmv-thumb-icon{position:absolute;inset:0;display:grid;place-items:center;font-size:20px;color:var(--fmv-icon,#667085);background:color-mix(in srgb,var(--fmv-icon,#667085) 12%,#fff)}
      .fmv-thumb-icon.has-ext{align-content:center;gap:2px;font-size:16px}.fmv-thumb-ext{font-size:9px;font-weight:800;letter-spacing:.04em;font-family:inherit}
      @container fmv-main (max-width:760px){.fmv-toolbar .fmv-toolbtn span{display:none}.fmv-toolbar .fmv-toolbtn{width:34px;padding:0;justify-content:center}.fm-photo-modal .fmv-pager span{min-width:36px}}
      @container fmv-main (max-width:520px){.fmv-title-icon{display:none}}
      .fmv-thumb-badge{position:absolute;left:4px;bottom:4px;width:18px;height:18px;border-radius:999px;display:grid;place-items:center;font-size:8px;color:#fff;background:rgba(16,24,40,.55)}
      .fm-photo-side{position:relative;background:#fff;color:var(--fmv-fg);border-left:1px solid var(--fmv-line);display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
      .fm-photo-meta{flex:none;max-height:55%;overflow:auto;padding:18px 18px 14px;border-bottom:1px solid var(--fmv-line);overscroll-behavior:contain}
      .fm-photo-modal.is-inline .fm-photo-meta{padding:14px 14px 12px}
      .fmv-side-title{display:flex;align-items:flex-start;gap:6px}
      .fmv-side-title h3{flex:1;min-width:0;margin:0;font-size:16px;font-weight:700;line-height:1.3;color:var(--fmv-fg);overflow-wrap:anywhere}
      .fmv-side-title h3.can-rename{cursor:text;border-radius:7px;margin:-3px -5px;padding:3px 5px;transition:background .15s ease}
      .fmv-side-title h3.can-rename:hover{background:var(--fmv-hover)}
      .fmv-rename-btn{width:26px;height:26px;flex:none;border:0;border-radius:7px;background:transparent;color:var(--fmv-soft);cursor:pointer;font-size:11px;opacity:0;transition:opacity .15s ease}
      .fmv-side-title:hover .fmv-rename-btn,.fmv-rename-btn:focus-visible{opacity:1}.fmv-rename-btn:hover{background:var(--fmv-hover);color:#475467}
      .fmv-rename-btn[hidden]{display:none}
      .fmv-rename-input{width:100%;box-sizing:border-box;margin:-4px -6px;padding:3px 8px;font:inherit;font-size:16px;font-weight:700;line-height:1.3;color:var(--fmv-fg);border:1px solid var(--fmv-accent);border-radius:8px;outline:none;box-shadow:0 0 0 4px rgba(var(--fmv-accent-rgb),.14)}
      .fm-photo-project-link{display:inline-flex;align-items:center;gap:6px;max-width:100%;margin-top:6px;border:0;background:transparent;padding:0;text-align:left;font:inherit;font-size:12px;font-weight:600;line-height:1.3;color:var(--fmv-muted);cursor:pointer}
      .fm-photo-project-link span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-photo-project-link i{font-size:11px;color:var(--fmv-soft)}
      .fm-photo-project-link:hover{color:var(--primary-readable,var(--fmv-accent))}
      .fm-photo-project-link.is-static{cursor:default}.fm-photo-project-link.is-static:hover{color:var(--fmv-muted)}
      .fm-photo-project-link[hidden]{display:none}
      .fmv-who-line{display:flex;align-items:center;gap:6px;margin-top:14px}
      .fmv-who-line:first-child{margin-top:0}
      .fmv-who-line>.fm-photo-user-row{flex:1;min-width:0;width:auto;margin-top:0}
      .fmv-facts-btn{width:28px;height:28px;flex:none;border:0;border-radius:999px;background:transparent;color:var(--fmv-soft);cursor:pointer;font-size:14px;display:inline-flex;align-items:center;justify-content:center}
      .fmv-facts-btn:hover,.fmv-facts-btn[aria-expanded="true"]{background:var(--fmv-hover);color:#475467}
      .fmv-facts-btn[hidden],.fmv-facts[hidden]{display:none}
      .fmv-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 14px;margin:10px 0 0;padding:10px 12px;border-radius:10px;background:#f8f9fb;font-size:12px;line-height:1.35}
      .fmv-facts dt{color:var(--fmv-muted);white-space:nowrap}
      .fmv-facts dd{margin:0;color:var(--fmv-fg);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      .fmv-side-title[hidden]{display:none}
      .fmv-side-title[hidden]+.fm-photo-project-link[hidden]+.fmv-who-line{margin-top:0}
      .fm-photo-user-row{width:100%;margin-top:14px;border:0;background:transparent;padding:0;display:flex;align-items:center;gap:10px;color:var(--fmv-fg);font:inherit;text-align:left;cursor:pointer}
      .fm-photo-user-row.is-source{cursor:default}
      .fm-photo-user-row:not(.is-source):hover strong{color:var(--primary-readable,var(--fmv-accent))}
      .fm-photo-avatar{width:34px;height:34px;border-radius:999px;background:var(--fmv-accent);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex:none;overflow:hidden}
      .fm-photo-avatar img{width:100%;height:100%;object-fit:cover;display:block}
      .fm-photo-user-row.is-source .fm-photo-avatar{border-radius:10px;font-size:14px;color:var(--fmv-icon,var(--fmv-accent));background:color-mix(in srgb,var(--fmv-icon,var(--fmv-accent)) 12%,#fff)}
      .fmv-who{min-width:0}.fmv-who strong{display:block;font-size:13px;font-weight:650;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmv-who>span{display:block;margin-top:1px;font-size:12px;line-height:1.3;color:var(--fmv-muted)}
      .fmv-pills{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:14px}
      .fmv-pills:not(:has(>:where(.fm-photo-tags)>.fm-photo-tag,>:where(.fm-photo-tags)>.fm-photo-tag-editor)){display:none}
      .fmv-pills>.fm-photo-tags{display:contents}
      .fm-photo-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center}
      .fm-photo-tags:empty{display:none}
      .fm-photo-tag{display:inline-flex;align-items:center;gap:6px;height:26px;border:1px solid rgba(var(--fmv-accent-rgb),.2);border-radius:999px;background:rgba(var(--fmv-accent-rgb),.06);color:var(--primary-readable,var(--fmv-accent));padding:0 10px;font:inherit;font-size:11.5px;font-weight:600;white-space:nowrap}
      .fm-photo-tag>i:first-child{font-size:10px;opacity:.7}
      button.fm-photo-tag{cursor:pointer}
      button.fm-photo-tag .fa-xmark{font-size:10px;opacity:.55}
      button.fm-photo-tag:hover{background:#fef3f2;border-color:#fecdca;color:#b42318}
      .fm-photo-tag-editor{display:inline-flex;align-items:center;gap:4px}
      .fm-photo-tag-input{width:96px;height:26px;box-sizing:border-box;border:1px dashed #d0d5dd;border-radius:999px;padding:0 10px;font:inherit;font-size:11.5px;background:#fff;outline:none;transition:width .18s ease,border-color .15s ease}
      .fm-photo-tag-input:focus{width:130px;border-style:solid;border-color:var(--fmv-accent);box-shadow:0 0 0 3px rgba(var(--fmv-accent-rgb),.12)}
      .fm-photo-tag-add{width:26px;height:26px;border:0;border-radius:50%;background:var(--fmv-hover);color:#475467;cursor:pointer;font-size:11px}
      .fm-photo-tag-add:hover{background:rgba(var(--fmv-accent-rgb),.12);color:var(--primary-readable,var(--fmv-accent))}
      .fmv-note{display:flex;align-items:flex-start;gap:8px;margin-top:12px;padding:9px 11px;border-radius:10px;background:#f8f9fb;border:1px solid var(--fmv-line);color:#475467;font-size:12px;line-height:1.4}
      .fmv-note i{margin-top:2px;color:var(--fmv-soft)}
      .fmv-note[hidden]{display:none}
      .fm-photo-indicators{display:flex;flex-direction:column;gap:8px;margin-top:12px}
      .fm-photo-indicators:empty{display:none}
      .fm-photo-indicator{display:grid;grid-template-columns:30px minmax(0,1fr);align-items:center;gap:10px;padding:9px 11px;border:1px solid var(--fmv-line);border-radius:12px;background:#f9fafb;color:#344054}
      .fm-photo-indicator-icon{width:30px;height:30px;border-radius:999px;background:#eaecf0;color:#475467;display:flex;align-items:center;justify-content:center;font-size:12px}
      .fm-photo-indicator strong{display:block;font-size:12px;line-height:1.25;color:var(--fmv-fg)}.fm-photo-indicator span{display:block;margin-top:2px;font-size:11px;line-height:1.3;color:var(--fmv-muted)}
      .fm-photo-indicator.success{border-color:#abefc6;background:linear-gradient(135deg,#ecfdf3 0%,#f6fef9 100%)}.fm-photo-indicator.success .fm-photo-indicator-icon{background:#d1fadf;color:#067647}
      .fm-photo-indicator.pulse{animation:fm-photo-indicator-pulse .7s ease-out}
      @keyframes fm-photo-indicator-pulse{0%{transform:scale(.97);box-shadow:0 0 0 0 rgba(18,183,106,.32)}55%{transform:scale(1);box-shadow:0 0 0 7px rgba(18,183,106,0)}100%{box-shadow:none}}
      .fmv-comments-head{flex:none;display:flex;align-items:center;gap:8px;padding:12px 10px 8px 18px}
      .fm-photo-modal.is-inline .fmv-comments-head{padding-left:14px}
      .fmv-comments-head>strong{font-size:13px;font-weight:700;color:var(--fmv-fg)}
      .fmv-comments-head>i{font-size:13px;color:var(--fmv-soft)}
      .fmv-count{min-width:20px;height:20px;padding:0 6px;box-sizing:border-box;border-radius:999px;background:#f2f4f7;color:#475467;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
      .fmv-count:empty{display:none}
      .fmv-comments-head .fm-photo-iconbtn{margin-left:auto;width:30px;height:30px;font-size:12px;border-radius:8px}
      .fm-photo-comments{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
      .fm-photo-comments>.fmv-comments-node{display:flex;flex:1;min-height:0;width:100%}
      .fm-photo-side .pn-workspace{background:#fff;font-size:13px}
      .fm-photo-side .pn-workspace .pn-tools{display:none;border-bottom:0;padding:0 12px 8px}
      .fm-photo-side.show-comment-tools .pn-workspace .pn-tools{display:grid;animation:fmvMenuIn .16s ease-out}
      .fm-photo-side .pn-workspace .pn-history{background:#fff;padding:4px 14px 30px}
      .fm-photo-side .pn-pinned{background:#fff;padding:0 14px;border-bottom:1px solid var(--fmv-line)}
      .fm-photo-side .pn-card{border:0;background:#f7f8fa;border-radius:14px;padding:11px 12px;margin-bottom:8px;box-shadow:none}
      .fm-photo-side .pn-pinned .pn-card{background:#fffaeb}
      .fm-photo-side .pn-workspace .pn-composer{padding:18px 12px 12px}
      .fm-photo-side .pn-workspace .pn-composer-box{border-radius:14px;border-color:#d0d5dd;padding:6px 9px 4px;box-shadow:0 1px 2px rgba(16,24,40,.05);background:#fff}
      .fm-photo-side .pn-workspace .pn-composer-box:focus-within{border-color:var(--fmv-accent);box-shadow:0 0 0 3px rgba(var(--fmv-accent-rgb),.12)}
      .fm-photo-side .pn-workspace .pn-composer .pn-editor-mount>.fm-ch-formatbar{margin-right:96px;overflow:hidden}
      .fm-photo-side .pn-workspace .pn-main-audience{max-width:92px}
      .fm-photo-side .pn-workspace .pn-editor-mount>.fm-ch-rich-editor,.fm-photo-side .pn-workspace .pn-editor-mount>textarea{min-height:40px}
      .fm-photo-side .pn-workspace .pn-add button{border-radius:8px 0 0 8px;height:28px}
      .fm-photo-side .pn-workspace .pn-add button+button{border-radius:0 8px 8px 0}
      .fm-photo-side .pn-filter-menu{top:44px}
      .fmv-comments-off{margin:6px 16px 16px;padding:26px 18px;border:1px dashed #d0d5dd;border-radius:14px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:6px;background:#fcfcfd}
      .fmv-comments-off>i{width:40px;height:40px;border-radius:999px;display:grid;place-items:center;background:#f2f4f7;color:#667085;font-size:16px;margin-bottom:4px}
      .fmv-comments-off strong{font-size:13px;color:var(--fmv-fg)}.fmv-comments-off span{font-size:12px;line-height:1.5;color:var(--fmv-muted)}
      .fm-photo-mention{position:relative;display:inline-flex;align-items:center;vertical-align:baseline;margin:0 1px;padding:1px 5px;border:1px solid rgba(var(--primary-rgb,217,48,37),.2);border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025));font-weight:650;line-height:1.25;white-space:nowrap;cursor:pointer}
      .fm-photo-mention::before{content:'@';font-weight:700;opacity:.8}
      .fm-photo-mention-card{position:fixed;left:0;top:0;z-index:2147483400;width:max-content;min-width:220px;max-width:280px;padding:10px;border:1px solid rgba(15,23,42,.1);border-radius:14px;background:#fff;color:#101828;box-shadow:0 18px 38px rgba(15,23,42,.18);display:none;grid-template-columns:34px minmax(0,1fr);gap:9px;white-space:normal;pointer-events:none}
      .fm-photo-mention-card.visible{display:grid}
      .fm-photo-mention-avatar{width:34px;height:34px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;overflow:hidden;font-size:13px;font-weight:1000;flex:0 0 auto}
      .fm-photo-mention-avatar img{width:100%;height:100%;object-fit:cover;display:block}
      .fm-photo-mention-name{display:block;font-size:13px;font-weight:1000;line-height:1.15;color:#101828;overflow:hidden;text-overflow:ellipsis}
      .fm-photo-mention-email{display:block;margin-top:3px;font-size:11px;font-weight:700;line-height:1.2;color:#667085;overflow:hidden;text-overflow:ellipsis}
      .fm-photo-markup-layer{position:absolute;inset:0;z-index:10;pointer-events:none}
      .fm-photo-modal.markup-active .fm-photo-markup-layer{pointer-events:auto}
      .fm-photo-modal.video-active .fm-photo-markup-layer,.fm-photo-modal.non-image-active .fm-photo-markup-layer{pointer-events:none}
      .fm-photo-modal .r-proposal-markupdock{display:block;top:72px;right:18px}
      .fm-photo-modal.video-active .r-proposal-markupdock,.fm-photo-modal.video-active [data-photo-download-markup],.fm-photo-modal.non-image-active .r-proposal-markupdock,.fm-photo-modal.non-image-active [data-photo-download-markup]{display:none}
      .fm-photo-modal .r-proposal-markupdock{position:absolute;z-index:61;width:42px}
      .fm-photo-modal .r-proposal-markupdock.dock-bottom-right{top:auto;right:18px;bottom:18px}
      .fm-photo-modal .r-proposal-markupdock.expanded{width:42px}
      .fm-photo-modal .r-proposal-markup-btn{position:relative;width:42px;height:42px;border-radius:14px;border:1px solid rgba(15,23,42,.08);background:rgba(255,255,255,.92);backdrop-filter:blur(14px);color:#475467;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 18px 34px rgba(15,23,42,.12);transition:.18s ease}
      .fm-photo-modal .r-proposal-markup-btn:hover{transform:translateY(-1px);background:#fff;color:#101828}
      .fm-photo-modal .r-proposal-markup-btn.active{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);transform:scale(1.12);font-size:18px}
      @media(prefers-reduced-motion:reduce){.fm-photo-modal .r-proposal-markup-btn{transition:none}}
      .fm-photo-modal .r-proposal-markup-tools{position:absolute;top:52px;right:0;display:flex;flex-direction:column;gap:10px;pointer-events:none}
      .fm-photo-modal .r-proposal-markupdock.expand-left .r-proposal-markup-tools{top:0;right:52px;flex-direction:row-reverse}
      .fm-photo-modal .r-proposal-markupdock.expand-up .r-proposal-markup-tools{top:auto;bottom:52px}
      .fm-photo-modal .r-proposal-markupdock.expanded .r-proposal-markup-tools{pointer-events:auto}
      .fm-photo-modal .r-proposal-markup-tool{width:42px;height:42px;border-radius:14px;border:1px solid rgba(15,23,42,.08);background:rgba(255,255,255,.94);backdrop-filter:blur(14px);color:#475467;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 18px 34px rgba(15,23,42,.12);opacity:0;transform:translateY(-14px) scale(.88);transition:opacity .2s ease,transform .26s cubic-bezier(.22,1,.36,1),background .18s ease,color .18s ease,border-color .18s ease}
      .fm-photo-modal .r-proposal-markupdock.expanded .r-proposal-markup-tool{opacity:1;transform:translateY(0) scale(1)}
      .fm-photo-modal .r-proposal-markup-tool:hover{transform:translateY(0) scale(1.04);background:#fff;color:#101828}
      .fm-photo-modal .r-proposal-markup-tool:disabled{cursor:not-allowed;transform:translateY(-14px) scale(.88);background:#f2f4f7;color:#98a2b3}
      .fm-photo-modal .r-proposal-markupdock.expanded .r-proposal-markup-tool:disabled{opacity:1;transform:translateY(0) scale(1)}
      .fm-photo-modal .r-proposal-markup-tool.active{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-photo-modal .r-proposal-markup-tool.swatch{position:relative;overflow:hidden}
      .fm-photo-modal .r-proposal-markup-tool-swatch{position:absolute;inset:10px;border-radius:10px;border:1px solid rgba(255,255,255,.35)}
      .fm-photo-modal .r-proposal-markup-tool-size{font-size:11px;font-weight:1000;letter-spacing:.02em}
      .fm-photo-modal .r-proposal-markup-pop{position:absolute;right:52px;top:0;padding:12px;border-radius:16px;border:1px solid rgba(15,23,42,.08);background:rgba(255,255,255,.96);backdrop-filter:blur(14px);box-shadow:0 18px 34px rgba(15,23,42,.12);opacity:0;transform:translateX(8px) scale(.96);pointer-events:none;transition:opacity .18s ease,transform .22s cubic-bezier(.22,1,.36,1)}
      .fm-photo-modal .r-proposal-markupdock.expand-left .r-proposal-markup-pop{right:0;top:auto;bottom:52px;transform:translateY(8px) scale(.96)}
      .fm-photo-modal .r-proposal-markup-pop.visible{opacity:1;transform:translateX(0) scale(1);pointer-events:auto}
      .fm-photo-modal .r-proposal-markupdock.expand-left .r-proposal-markup-pop.visible{transform:translateY(0) scale(1)}
      .fm-photo-modal .r-proposal-markup-slider{width:140px}
      .fm-photo-modal .r-proposal-markup-slider input{width:100%}
      .fm-photo-modal .r-proposal-markup-colorbox,.fm-photo-modal .r-proposal-markup-recent{display:grid;grid-template-columns:repeat(6,28px);gap:8px}
      .fm-photo-modal .r-proposal-markup-recent{margin-bottom:8px;min-height:28px}
      .fm-photo-modal .r-proposal-markup-recent.empty{display:none}
      .fm-photo-modal .r-proposal-markup-color{width:28px;height:28px;border-radius:10px;border:1px solid rgba(15,23,42,.08);cursor:pointer;box-shadow:inset 0 0 0 1px rgba(255,255,255,.45)}
      .fm-photo-modal .r-proposal-markup-color.custom{position:relative;background:conic-gradient(#ff6b6b,#ffd166,#06d6a0,#118ab2,#9b5de5,#ff6b6b)}
      .fm-photo-modal .r-proposal-markup-color input{position:absolute;inset:0;opacity:0;cursor:pointer}
      .fm-photo-modal .r-proposal-markup-color{transition:transform .14s ease,box-shadow .14s ease}.fm-photo-modal .r-proposal-markup-color:hover{transform:scale(1.08)}
      .fm-photo-modal .r-proposal-markup-color.is-selected{box-shadow:0 0 0 2px #fff,0 0 0 4px var(--primary,#d93025)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.dock-bottom-right,.fm-photo-modal.is-mobile .fm-video-editdock{right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);transition:opacity .2s ease}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expand-left .r-proposal-markup-tools{top:auto;right:0;bottom:52px;flex-direction:column-reverse}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expand-left .r-proposal-markup-pop{right:52px;left:auto;top:auto;bottom:0;transform:translateX(8px) scale(.96)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expand-left .r-proposal-markup-pop.visible{transform:none}
      .fm-photo-modal.is-mobile .fm-photo-markup-layer{touch-action:none}
      .fm-photo-modal.is-mobile.chrome-hidden:not(.markup-active) :is(.fm-photo-top,.fm-photo-mobile-bar,.fm-photo-nav,.r-proposal-markupdock,.fm-video-editdock){opacity:0;pointer-events:none}
      .fm-photo-modal.video-active .r-proposal-markupdock,.fm-photo-modal.video-active [data-photo-download-markup],.fm-photo-modal.non-image-active .r-proposal-markupdock,.fm-photo-modal.non-image-active:not(.pdf-active) [data-photo-download-markup],.fm-photo-modal.is-empty .r-proposal-markupdock{display:none}
      .fm-photo-modal .r-proposal-markupdock.dock-bottom-right{top:auto;right:16px;bottom:16px}
      .fm-photo-modal .r-proposal-markup-btn{position:relative;width:42px;height:42px;border-radius:14px;border:1px solid var(--fmv-glass-line);background:var(--fmv-glass);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);color:#475467;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 10px 26px -10px rgba(15,23,42,.35);transition:.18s ease}
      .fm-photo-modal .r-proposal-markup-tool{width:42px;height:42px;border-radius:14px;border:1px solid rgba(15,23,42,.08);background:rgba(255,255,255,.94);backdrop-filter:blur(14px);color:#475467;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 10px 26px -10px rgba(15,23,42,.3);opacity:0;transform:translateY(-14px) scale(.88);transition:opacity .2s ease,transform .26s cubic-bezier(.22,1,.36,1),background .18s ease,color .18s ease,border-color .18s ease}
      .fm-photo-modal.pdf-viewer-active [data-photo-download-markup]:not([hidden]){display:flex}
      .fm-photo-modal.is-narrow:not(.is-mobile) .fm-photo-modal-shell{grid-template-columns:minmax(0,1fr) 0}
      .fm-photo-modal.is-narrow:not(.is-mobile):not(.side-collapsed) .fm-photo-side{position:absolute;right:0;top:56px;bottom:0;z-index:70;width:min(var(--fmv-side),92%);box-shadow:-24px 0 48px -16px rgba(16,24,40,.28);animation:fmvSideIn .24s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-inline.is-narrow:not(.is-mobile):not(.side-collapsed) .fm-photo-side{top:50px}
      .fm-photo-mobile-bar,.fm-photo-sheet-handle,.fm-photo-sheet-scrim{display:none}
      .fm-photo-modal.is-mobile .fm-photo-modal-shell{grid-template-columns:1fr}
      .fm-photo-modal.is-mobile .fm-photo-stage{touch-action:none;padding:0}
      .fm-photo-modal.is-mobile .fm-photo-stage img[data-photo-img]{transform-origin:center center;border-radius:0;box-shadow:none}
      .fm-photo-modal.is-mobile .fm-photo-stage video{border-radius:0}
      .fm-photo-modal.is-mobile:not(.flat-active) .fmv-pager,.fm-photo-modal.is-mobile [data-media-strip-toggle],.fm-photo-modal.is-mobile:not(.flat-active) [data-media-info]{display:none}
      .fm-photo-modal.is-mobile .fm-photo-actions-menu{position:fixed;left:8px;right:8px;top:auto;bottom:calc(8px + env(safe-area-inset-bottom,0px));width:auto;border-radius:16px;padding:8px;z-index:90;animation:fmPhotoSheetIn .22s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-mobile .fm-photo-top:has(>:where(.fm-photo-actions)>:where(.fm-photo-actions-wrap)>.fm-photo-actions-menu.visible){z-index:95}
      .fm-photo-modal.is-mobile .fm-photo-actions-menu.visible{box-shadow:0 0 0 100vmax rgba(0,0,0,.45),0 18px 44px rgba(0,0,0,.32)}
      .fm-photo-modal.is-mobile .fm-photo-tags-menu{position:fixed;left:8px;right:8px;top:auto;bottom:calc(8px + env(safe-area-inset-bottom,0px));width:auto;border-radius:16px;padding:14px 16px 18px;z-index:90;animation:fmPhotoSheetIn .22s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-mobile .fm-photo-top:has(>:where(.fm-photo-actions)>:where(.fm-photo-actions-wrap)>.fm-photo-tags-menu.visible){z-index:95}
      .fm-photo-modal.is-mobile .fm-photo-tags-menu.visible{box-shadow:0 0 0 100vmax rgba(0,0,0,.45),0 18px 44px rgba(0,0,0,.32)}
      .fm-photo-modal.is-mobile .fm-photo-tags-menu h4{font-size:15px;margin-bottom:12px}
      .fm-photo-modal.is-mobile .fm-photo-tags-menu .fm-photo-tag{height:32px;font-size:13px;padding:0 12px}
      .fm-photo-modal.is-mobile .fm-photo-tags-menu .fm-photo-tag-input{width:160px;height:32px}
      .fm-photo-modal.is-mobile .fm-photo-tags-menu .fm-photo-tag-add{width:32px;height:32px}
      .fm-photo-modal.is-mobile .fm-photo-actions-menu button{padding:13px 12px;font-size:14px;gap:12px}
      .fm-photo-modal.is-mobile .fm-photo-nav{width:36px;height:36px;margin-top:-18px;transition:opacity .2s ease}
      .fm-photo-modal.is-mobile .fm-photo-nav.prev{left:8px}.fm-photo-modal.is-mobile .fm-photo-nav.next{right:8px}
      .fm-photo-modal.is-mobile .fm-photo-mobile-bar{position:absolute;left:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);z-index:60;display:flex;align-items:center;gap:8px;transition:opacity .2s ease,transform .24s ease}
      .fm-photo-modal.is-mobile.flat-active .fm-photo-mobile-bar{display:none}
      .fm-photo-modal.is-mobile .fm-photo-details-btn{height:42px;display:inline-flex;align-items:center;gap:8px;padding:0 15px;border:1px solid var(--fmv-glass-line);border-radius:999px;background:var(--fmv-glass);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);color:var(--fmv-glass-fg);font:inherit;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 8px 24px -10px rgba(0,0,0,.4)}
      .fm-photo-modal.is-mobile .fm-photo-details-btn i{font-size:15px}.fm-photo-modal.is-mobile .fm-photo-details-btn span{font-variant-numeric:tabular-nums;opacity:.7;font-weight:600}.fm-photo-modal.is-mobile .fm-photo-details-btn span:empty{display:none}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.dock-bottom-right{right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);transition:opacity .2s ease}
      .fm-photo-modal.is-mobile .fm-video-editdock{right:12px;top:auto;bottom:calc(env(safe-area-inset-bottom,0px) + 14px);transition:opacity .2s ease}
      /* GP-259: the edit button sits over the stage, never in its row (in the row it pushed the video 21px left and
         itself off screen), and on a phone it is a labelled pill beside Details. */
      .fm-photo-modal .fm-video-editdock{position:absolute;right:18px;bottom:18px;z-index:61;display:none}
      .fm-photo-modal.video-active .fm-video-editdock{display:block}
      .fm-photo-modal .fm-video-editdock[hidden]{display:none!important}
      .fm-video-edit-label{display:none}
      .fm-photo-modal.is-mobile .fm-video-editdock [data-video-edit]{width:auto;height:46px;padding:0 18px;gap:8px;display:inline-flex;align-items:center;border-radius:999px;font-size:14px;font-weight:700;color:#fff;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.2);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);transition:transform .12s ease}
      .fm-photo-modal.is-mobile .fm-video-editdock [data-video-edit]:active{transform:scale(.94)}
      .fm-photo-modal.is-mobile .fm-video-edit-label{display:inline}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expand-left .r-proposal-markup-tools{top:auto;right:0;bottom:52px;flex-direction:column-reverse}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expand-left .r-proposal-markup-pop{right:52px;left:auto;top:auto;bottom:0;transform:translateX(8px) scale(.96)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expand-left .r-proposal-markup-pop.visible{transform:none}
      .fm-photo-modal.is-mobile .fm-photo-markup-layer{touch-action:none}
      .fm-photo-modal.is-mobile.markup-active .fm-photo-mobile-bar,.fm-photo-modal.is-mobile.markup-active .fm-photo-nav{opacity:0;pointer-events:none}
      .fm-photo-modal.is-mobile .fm-photo-sheet-scrim{display:block;position:absolute;inset:0;z-index:68;background:rgba(0,0,0,.42);opacity:0;pointer-events:none;transition:opacity .24s ease}
      .fm-photo-modal.is-mobile.sheet-open .fm-photo-sheet-scrim{opacity:1;pointer-events:auto}
      .fm-photo-modal.is-mobile .fm-photo-side{position:absolute;left:0;right:0;top:auto;bottom:0;z-index:70;width:auto;height:min(78%,680px);border:0;border-radius:18px 18px 0 0;box-shadow:0 -18px 48px rgba(0,0,0,.32);overflow:hidden;transform:translateY(calc(100% + 24px));visibility:hidden;transition:transform .32s cubic-bezier(.2,.8,.2,1),visibility 0s linear .32s;padding-bottom:env(safe-area-inset-bottom,0px);box-sizing:border-box}
      .fm-photo-modal.is-mobile.sheet-open .fm-photo-side{transform:translateY(var(--fm-sheet-drag,0px));visibility:visible;transition:transform .32s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-mobile.sheet-dragging .fm-photo-side{transition:none}
      .fm-photo-modal.is-mobile .fm-photo-sheet-handle{display:flex;align-items:center;justify-content:center;position:relative;flex:none;height:30px;touch-action:none;cursor:grab}
      .fm-photo-modal.is-mobile .fm-photo-sheet-handle>span{width:38px;height:4px;border-radius:2px;background:#d0d5dd}
      .fm-photo-modal.is-mobile .fm-photo-sheet-handle>button{position:absolute;right:8px;top:2px;width:32px;height:28px;border:0;border-radius:8px;background:transparent;color:#667085;cursor:pointer}
      .fm-photo-modal.is-mobile .fm-photo-meta{padding:0 16px 12px;max-height:46%}
      .fm-photo-modal.is-mobile .fmv-comments-head{padding-left:16px}
      .fm-photo-modal.is-mobile .fm-photo-indicators{flex-direction:row;flex-wrap:wrap;gap:6px;margin-top:10px}
      .fm-photo-modal.is-mobile .fm-photo-indicator{grid-template-columns:24px auto;gap:7px;padding:5px 10px 5px 5px;border-radius:999px}
      .fm-photo-modal.is-mobile .fm-photo-indicator-icon{width:24px;height:24px;font-size:10px}
      .fm-photo-modal.is-mobile .fm-photo-indicator span{display:none}
      .fm-photo-modal.is-mobile .fm-photo-tag-input{width:120px;height:30px;font-size:13px}
      .fm-photo-modal.is-mobile .fm-photo-tag-add{width:30px;height:30px}
      .fm-photo-modal.is-inline.is-mobile .fm-photo-actions-menu{position:absolute;left:auto;right:0;top:44px;bottom:auto;width:228px;box-shadow:0 20px 44px -12px rgba(16,24,40,.28);animation:fmvMenuIn .16s ease-out}
      .fm-photo-modal.is-inline.is-mobile .fm-photo-actions-menu button{padding:10px;font-size:13px}
      .fm-photo-modal.is-inline.is-mobile .fmv-toolbar .fmv-toolbtn span{display:none}
      .fm-photo-modal.is-inline.is-mobile .fmv-toolbar .fmv-toolbtn{width:34px;padding:0;justify-content:center}
      .fm-photo-modal.is-inline.is-mobile .fmv-title-icon{display:none}
      .fm-photo-modal.is-inline.is-mobile .fmv-strip{padding:8px 10px;gap:6px}
      .fm-photo-modal.is-inline.is-mobile .fmv-thumb{flex-basis:44px;width:44px;height:44px;border-radius:8px}
      .fm-photo-modal.is-inline.is-mobile .fm-photo-side{height:min(86%,640px)}
      .fm-photo-modal.is-phone{--fmv-bg:#000;--fmv-stage:#000;--fmv-glass:rgba(0,0,0,.58);--fmv-glass-hover:rgba(0,0,0,.72);--fmv-glass-fg:#fff;--fmv-glass-line:rgba(255,255,255,.12);animation:fmPhotoViewerIn .2s ease-out}
      .fm-photo-modal.is-phone .fm-photo-top{position:absolute;top:calc(env(safe-area-inset-top,0px) + 8px);left:12px;right:8px;height:auto;padding:0;gap:8px;background:transparent;border:0;transition:opacity .2s ease,transform .24s ease}
      .fm-photo-modal.is-phone .fmv-title-icon,.fm-photo-modal.is-phone .fmv-sep{display:none}
      .fm-photo-modal.is-phone .fm-photo-title{color:#fff;text-shadow:0 1px 12px rgba(0,0,0,.6)}
      .fm-photo-modal.is-phone .fm-photo-title strong{color:#fff;font-size:14px}
      .fm-photo-modal.is-phone .fm-photo-iconbtn{width:40px;height:40px;border-radius:999px;color:#fff;background:transparent;border:0;font-size:19px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.55))}
      .fm-photo-modal.is-phone .fm-photo-iconbtn:is(:hover,[aria-pressed=true],[aria-expanded=true]){background:rgba(255,255,255,.14);color:#fff}
      /* GP-271: the phone header is plain white icons (⋯, Tags, X) on a black fade, so they read over any photo. */
      .fm-photo-modal.is-phone:not(.flat-active) .fm-photo-top::before{content:"";position:absolute;z-index:-1;left:-12px;right:-8px;top:calc(-8px - env(safe-area-inset-top,0px));bottom:-28px;background:linear-gradient(rgba(0,0,0,.62),rgba(0,0,0,.32) 60%,rgba(0,0,0,0));pointer-events:none}
      .fm-photo-modal.is-phone .r-proposal-markupdock:not(.expanded) .r-proposal-markup-btn,.fm-photo-modal.is-phone .fm-video-editdock [data-video-edit]{color:#fff;background:var(--fmv-glass);border:1px solid var(--fmv-glass-line)}
      .fm-photo-modal.is-phone.flat-active .fm-photo-top{position:relative;top:0;left:0;right:0;padding:calc(env(safe-area-inset-top,0px) + 6px) 8px 6px 12px;background:#0b0d12}
      .fm-photo-modal.is-phone .fmv-strip{display:none}
      .fm-photo-modal.is-phone .fmv-pager{background:rgba(255,255,255,.12)}.fm-photo-modal.is-phone .fmv-pager span{color:#fff;min-width:38px}.fm-photo-modal.is-phone .fmv-pager button{color:#fff}.fm-photo-modal.is-phone .fmv-pager button:hover{background:rgba(255,255,255,.16);box-shadow:none}
      .fm-photo-modal.is-phone.chrome-hidden:not(.markup-active) :is(.fm-photo-top,.fm-photo-mobile-bar,.fm-photo-nav,.r-proposal-markupdock,.fm-video-editdock){opacity:0;pointer-events:none}
      .fm-photo-modal.is-phone.chrome-hidden:not(.markup-active) .fm-photo-top{transform:translateY(-8px)}
      .fm-photo-modal.is-phone.chrome-hidden:not(.markup-active) .fm-photo-mobile-bar{transform:translateY(8px)}
      /* GP-261: the photo appears at once. A blurred thumbnail (the tapped tile's own image when opened from one)
         stands in, with a small loader, until the full image has loaded and fades in over it. */
      .fm-photo-stage img[data-photo-img]{position:relative;z-index:1}
      .fm-photo-stage img[data-photo-img].is-loading{transition:none}
      .fm-photo-stage .fmv-placeholder{position:absolute;inset:0;z-index:0;width:100%;height:100%;box-sizing:border-box;padding:inherit;object-fit:contain;filter:blur(8px);opacity:1;pointer-events:none;user-select:none;transition:opacity .3s ease}
      .fm-photo-stage .fmv-placeholder.is-done{opacity:0}
      .fm-photo-stage .fmv-img-loader{position:absolute;left:50%;top:50%;z-index:2;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:999px;border:3px solid rgba(255,255,255,.3);border-top-color:#fff;box-shadow:0 0 0 1px rgba(16,24,40,.08);opacity:0;pointer-events:none;transition:opacity .16s ease}
      .fm-photo-modal:not(.is-phone) .fmv-img-loader{border-color:rgba(16,24,40,.14);border-top-color:var(--fmv-accent)}
      .fm-photo-modal.image-loading .fmv-img-loader{opacity:1;transition-delay:.12s;animation:fmvSpin .8s linear infinite}
      .fm-photo-modal.image-loading .fm-photo-markup-layer{opacity:0}
      .fm-photo-modal.zoom-opening{animation:fmvBackdropIn .3s ease both}
      .fm-photo-modal.zoom-opening :is(.fm-photo-modal-shell,.fm-photo-stage){background:transparent}
      .fm-photo-modal.zoom-opening .fm-photo-markup-layer{opacity:0}
      .fm-photo-modal.at-first .fm-photo-nav.prev,.fm-photo-modal.at-last .fm-photo-nav.next{opacity:0;pointer-events:none}
      .fm-photo-modal.at-first [data-media-prev],.fm-photo-modal.at-last [data-media-next]{opacity:.35;pointer-events:none}
      .fm-photo-modal.zoom-opening :is(.fm-photo-top,.fm-photo-mobile-bar,.r-proposal-markupdock,.fm-photo-nav,.fm-video-editdock,.fmv-img-loader){animation:fmvChromeIn .26s ease .14s both}
      @keyframes fmvBackdropIn{from{background-color:rgba(0,0,0,0)}}
      @keyframes fmvChromeIn{from{opacity:0}}
      @keyframes fmvSpin{to{transform:rotate(360deg)}}
      /* Every control answers the press at once. */
      .fm-photo-modal :is(.fm-photo-iconbtn,.fm-photo-nav,.fmv-toolbtn,.fm-photo-details-btn,.fmv-thumb,.r-proposal-markup-btn,.r-proposal-markup-tool,.fm-photo-tag-add,button.fm-photo-tag,.fmv-pager button,.fmv-zoom button,.r-proposal-markup-color,.fmv-rename-btn,.fm-photo-sheet-handle>button):active:not(:disabled){transform:scale(.92);transition-duration:.06s}
      .fm-photo-modal .fm-photo-actions-menu button:active:not(:disabled){background:var(--fmv-line)}
      .fm-markup-more :is(.fm-markup-more-tool,[data-markup-sticker],.fm-markup-more-comment,.r-proposal-markup-color):active{transform:scale(.94);transition-duration:.06s}
      /* GP-261: on a phone, markup is one row along the bottom (Text, Arrow, Draw, Colour, More, Done); More opens a
         sheet with the other tools, stickers, colour, thickness, tags and a comment. The desktop column is unchanged. */
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded{left:0;right:0;top:auto;bottom:0;width:auto;display:flex;align-items:center;gap:4px;padding:8px 10px calc(env(safe-area-inset-bottom,0px) + 8px);background:rgba(12,14,18,.82);backdrop-filter:blur(18px) saturate(1.3);-webkit-backdrop-filter:blur(18px) saturate(1.3);border-top:1px solid rgba(255,255,255,.08);animation:fmMarkupBarIn .26s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-btn{order:9;width:46px;height:46px;flex:none;border-radius:999px;border:0;background:var(--primary,#d93025);color:var(--on-primary,#fff);transform:none;font-size:17px;box-shadow:0 6px 18px -6px rgba(0,0,0,.5)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tools{position:static;flex:1;min-width:0;display:flex;flex-direction:row;align-items:center;justify-content:space-around;gap:0;pointer-events:auto}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded :is(.r-proposal-markup-tools>.r-proposal-markup-tool,[data-markup-color-wrap]>.r-proposal-markup-tool){width:56px;height:50px;flex:none;flex-direction:column;gap:4px;border:0;border-radius:14px;background:transparent;color:rgba(255,255,255,.82);box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;font-size:17px;opacity:1;transform:none;transition:background .14s ease,color .14s ease,transform .12s ease}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded :is(.r-proposal-markup-tools>.r-proposal-markup-tool,[data-markup-color-wrap]>.r-proposal-markup-tool):active{transform:scale(.9)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded :is(.r-proposal-markup-tools>.r-proposal-markup-tool,[data-markup-color-wrap]>.r-proposal-markup-tool).active{background:rgba(255,255,255,.14);color:#fff}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tool.active>i{color:var(--primary-on-dark,color-mix(in srgb,var(--primary,#d93025) 70%,#fff))}
      .fm-photo-modal.is-mobile .r-proposal-markupdock:not(.expanded) .r-proposal-markup-tools{visibility:hidden}
      .fm-photo-modal.is-mobile.markup-active .fm-photo-stage{padding-bottom:calc(env(safe-area-inset-bottom,0px) + 68px)}
      .fm-photo-modal.is-phone.markup-active .fm-photo-stage{padding-top:calc(env(safe-area-inset-top,0px) + 58px)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-label{display:block;font-size:10.5px;font-weight:650;line-height:1;letter-spacing:.01em;white-space:nowrap}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded [data-markup-more-toggle]{display:flex}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded :is([data-markup-tool="eraser"],[data-markup-clear],[data-markup-size-wrap]){display:none}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded [data-markup-tool="text"]{order:1}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded [data-markup-tool="arrow"]{order:2}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded [data-markup-tool="pen"]{order:3}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded [data-markup-color-wrap]{order:4;position:static}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded [data-markup-more-toggle]{order:5}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tool.swatch{overflow:visible}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tool-swatch{position:static;inset:auto;display:block;width:20px;height:20px;flex:none;border-radius:999px;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.25)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tools>:is([data-markup-undo],[data-markup-redo]){position:absolute;bottom:calc(100% + 12px);width:42px;height:42px;flex-direction:row;gap:0;border-radius:999px;border:1px solid var(--fmv-glass-line);background:var(--fmv-glass);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);color:#fff;font-size:15px}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tools>[data-markup-undo]{left:12px}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tools>[data-markup-redo]{left:60px}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-tools>:is([data-markup-undo],[data-markup-redo]):disabled{opacity:.38;transform:none;background:var(--fmv-glass);color:#fff}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-pop{left:50%;right:auto;top:auto;bottom:calc(100% + 12px);transform:translate(-50%,8px) scale(.96)}
      .fm-photo-modal.is-mobile .r-proposal-markupdock.expanded .r-proposal-markup-pop.visible{transform:translate(-50%,0)}
      .fm-photo-modal.is-mobile .fm-markup-more-scrim{display:block;position:absolute;inset:0;z-index:66;background:rgba(0,0,0,.42);opacity:0;pointer-events:none;transition:opacity .24s ease}
      .fm-photo-modal.is-mobile .fm-markup-more-scrim.is-open{opacity:1;pointer-events:auto}
      .fm-photo-modal.is-mobile .fm-markup-more{display:flex;flex-direction:column;position:absolute;left:0;right:0;bottom:0;z-index:67;max-height:min(78%,620px);box-sizing:border-box;padding-bottom:env(safe-area-inset-bottom,0px);border-radius:18px 18px 0 0;background:#fff;color:#101828;box-shadow:0 -18px 48px rgba(0,0,0,.32);transform:translateY(calc(100% + 24px));visibility:hidden;transition:transform .32s cubic-bezier(.2,.8,.2,1),visibility 0s linear .32s}
      .fm-photo-modal.is-mobile .fm-markup-more.is-open{transform:translateY(var(--fm-more-drag,0px));visibility:visible;transition:transform .32s cubic-bezier(.2,.8,.2,1)}
      .fm-photo-modal.is-mobile .fm-markup-more.is-dragging{transition:none}
      .fm-markup-more-handle{flex:none;height:26px;display:flex;align-items:center;justify-content:center;touch-action:none;cursor:grab}
      .fm-markup-more-handle>span{width:38px;height:4px;border-radius:2px;background:#d0d5dd}
      .fm-markup-more-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px 16px 16px}
      .fm-markup-more-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
      .fm-markup-more-tool{height:64px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;border:1px solid #eaecf0;border-radius:14px;background:#f9fafb;color:#344054;font:inherit;font-size:12px;font-weight:650;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .14s ease,border-color .14s ease,color .14s ease,transform .12s ease}
      .fm-markup-more-tool i{font-size:18px;color:#475467}
      .fm-markup-more-tool.active{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}
      .fm-markup-more-tool.active i{color:inherit}
      .fm-markup-more-section{margin-top:16px}
      .fm-markup-more-section h4{display:flex;align-items:center;gap:8px;margin:0 0 9px;font-size:12px;font-weight:700;letter-spacing:.02em;color:#475467}
      .fm-markup-more-section h4 span{margin-left:auto;font-variant-numeric:tabular-nums;color:#98a2b3;font-weight:600}
      .fm-markup-stickers{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px}
      .fm-markup-stickers button{display:flex;flex-direction:column;align-items:center;gap:5px;padding:6px 0;border:0;border-radius:12px;background:transparent;color:#475467;font:inherit;font-size:10.5px;font-weight:600;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .12s ease,background .14s ease}
      .fm-markup-stickers button svg{width:38px;height:38px;filter:drop-shadow(0 2px 4px rgba(15,23,42,.22))}
      .fm-markup-more-colors .r-proposal-markup-colorbox,.fm-markup-more-colors .r-proposal-markup-recent{display:grid;grid-template-columns:repeat(6,34px);justify-content:space-between;gap:8px}
      .fm-markup-more-colors .r-proposal-markup-recent{margin-bottom:8px}.fm-markup-more-colors .r-proposal-markup-recent.empty{display:none}
      .fm-markup-more-colors .r-proposal-markup-color{position:relative;width:34px;height:34px;border-radius:999px;border:1px solid rgba(15,23,42,.1);cursor:pointer;transition:transform .14s ease,box-shadow .14s ease}
      .fm-markup-more-colors .r-proposal-markup-color.custom{background:conic-gradient(#ff6b6b,#ffd166,#06d6a0,#118ab2,#9b5de5,#ff6b6b)}
      .fm-markup-more-colors .r-proposal-markup-color input{position:absolute;inset:0;opacity:0;cursor:pointer}
      .fm-markup-more-colors .r-proposal-markup-color.is-selected{box-shadow:0 0 0 2px #fff,0 0 0 4px var(--primary,#d93025)}
      .fm-markup-more-size{display:flex;align-items:center;gap:12px}
      .fm-markup-more-size svg{width:64px;height:20px;flex:none}
      .fm-markup-more-size input{flex:1;min-width:0;accent-color:var(--primary,#d93025)}
      .fm-markup-more-extra:empty{display:none}
      .fm-markup-more-extra .fm-photo-tags{margin-top:0}
      .fm-markup-more-extra .fm-photo-tags:empty{display:flex}
      .fm-markup-more-comment{width:100%;min-height:46px;display:flex;align-items:center;gap:10px;padding:0 14px;border:1px solid #eaecf0;border-radius:14px;background:#f9fafb;color:#344054;font:inherit;font-size:13px;font-weight:650;text-align:left;cursor:pointer;transition:transform .12s ease,background .14s ease}
      .fm-markup-more-comment i{font-size:15px;color:#667085}.fm-markup-more-comment span:last-child{margin-left:auto;color:#98a2b3;font-weight:600;font-variant-numeric:tabular-nums}
      .fm-photo-modal.fm-quick-markup{--fmv-bg:#000;--fmv-stage:#000;--fmv-glass:rgba(255,255,255,.16);--fmv-glass-hover:rgba(255,255,255,.26);--fmv-glass-fg:#fff;--fmv-glass-line:rgba(255,255,255,.18);border-radius:inherit}
      .fm-photo-modal.fm-quick-markup.markup-active .fm-photo-stage{padding:8px 8px 74px}
      .fm-photo-modal.fm-quick-markup .r-proposal-markupdock.expanded{padding-bottom:10px}
      .fm-photo-modal.fm-quick-markup .fm-quick-markup-cancel{position:absolute;left:10px;top:10px;z-index:62;width:40px;height:40px;border-radius:999px;color:#fff;background:var(--fmv-glass);border:1px solid var(--fmv-glass-line);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
      .fm-photo-modal.fm-quick-markup .fm-markup-more{max-height:86%}
      @keyframes fmMarkupBarIn{from{opacity:0;transform:translateY(14px)}}
      @media(prefers-reduced-motion:reduce){.fm-photo-modal :is(.fmv-placeholder,.fmv-img-loader,.r-proposal-markupdock,.fm-markup-more,.fm-markup-more-scrim,.r-proposal-markup-tool,.r-proposal-markup-pop){animation:none!important;transition:none!important}.fm-photo-modal.image-loading .fmv-img-loader{animation:fmvSpin 1.6s linear infinite!important}}
      @keyframes fmPhotoSheetIn{from{opacity:0;transform:translateY(20px)}}
      @keyframes fmPhotoViewerIn{from{opacity:0;transform:scale(.985)}}
      @keyframes fmvIn{from{opacity:0}}
      @keyframes fmvMenuIn{from{opacity:0;transform:translateY(-4px) scale(.98)}}
      @keyframes fmvSideIn{from{opacity:0;transform:translateX(16px)}}
      @media(prefers-reduced-motion:reduce){.fm-photo-modal,.fm-photo-modal .fm-photo-side,.fm-photo-modal .fm-photo-actions-menu,.fm-photo-modal .fmv-strip{animation:none!important;transition:none!important;scroll-behavior:auto}}
    `);
  }
  function svgPath(points = []){
    return points.map((point, index) => `${index ? 'L' : 'M'}${(point.x * 100).toFixed(3)} ${(point.y * 100).toFixed(3)}`).join(' ');
  }
  function arrowParts(item){
    const x1 = Number(item.x1 || 0), y1 = Number(item.y1 || 0), x2 = Number(item.x2 || 0), y2 = Number(item.y2 || 0);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const len = 0.035;
    const a = Math.PI / 7;
    return {
      shaft: { x1, y1, x2, y2 },
      left: { x1: x2, y1: y2, x2: x2 - Math.cos(angle - a) * len, y2: y2 - Math.sin(angle - a) * len },
      right: { x1: x2, y1: y2, x2: x2 - Math.cos(angle + a) * len, y2: y2 - Math.sin(angle + a) * len }
    };
  }
  // Rectangles and ellipses are kept as the two corners they were drawn between, like an arrow's two ends.
  function shapeBox(item = {}){
    const x1 = Number(item.x1 || 0), y1 = Number(item.y1 || 0), x2 = Number(item.x2 || 0), y2 = Number(item.y2 || 0);
    return { left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) };
  }
  // The line an item is drawn with, as points, for hit tests and the eraser.
  function markupLinePoints(item = {}){
    if (item.type === 'stroke' || item.type === 'polyline') return Array.isArray(item.points) ? item.points : [];
    const box = shapeBox(item);
    if (item.type === 'rect') return [{ x: box.left, y: box.top }, { x: box.right, y: box.top }, { x: box.right, y: box.bottom }, { x: box.left, y: box.bottom }, { x: box.left, y: box.top }];
    if (item.type !== 'ellipse') return [];
    const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2, rx = (box.right - box.left) / 2, ry = (box.bottom - box.top) / 2;
    return Array.from({ length: 49 }, (_, i) => ({ x: cx + Math.cos(i / 48 * Math.PI * 2) * rx, y: cy + Math.sin(i / 48 * Math.PI * 2) * ry }));
  }
  function stickerSvg(item = {}){
    const sticker = MARKUP_STICKERS[item.sticker] || MARKUP_STICKERS.check;
    const glyph = sticker.fill ? 'fill="#fff" stroke="none"' : 'fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"';
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="${escapeHtml(normalizeColor(item.color) || sticker.color)}" stroke="#fff" stroke-width="1.4"/><path d="${sticker.d}" ${glyph}/></svg>`;
  }
  function distanceToSegment(point, a, b){
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (!dx && !dy) return Math.hypot(point.x - a.x, point.y - a.y);
    const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
  }
  function ccw(a, b, c){
    return (c.y - a.y) * (b.x - a.x) > (b.y - a.y) * (c.x - a.x);
  }
  function segmentsIntersect(a, b, c, d){
    return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
  }
  function distanceBetweenSegments(a, b, c, d){
    if (segmentsIntersect(a, b, c, d)) return 0;
    return Math.min(distanceToSegment(a, c, d), distanceToSegment(b, c, d), distanceToSegment(c, a, b), distanceToSegment(d, a, b));
  }
  function expandedRectSegments(item = {}, padding = 0){
    const left = Number(item.x || 0) - padding;
    const top = Number(item.y || 0) - padding;
    const right = Number(item.x || 0) + Number(item.width || 0.24) + padding;
    const bottom = Number(item.y || 0) + Number(item.height || 0.07) + padding;
    const tl = { x: left, y: top }, tr = { x: right, y: top }, br = { x: right, y: bottom }, bl = { x: left, y: bottom };
    return { left, top, right, bottom, edges: [[tl, tr], [tr, br], [br, bl], [bl, tl]] };
  }
  function pointInRect(point, rect){
    return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  }
  function markupStrokeRadius(item = {}){
    return Math.max(0.004, Number(item.size || 2.2) / 200);
  }
  function itemIntersectsPoint(item, point, tolerance = ERASER_RADIUS){
    if (!item || !point) return false;
    if (MARKUP_LINE_TYPES.includes(item.type)) {
      const points = markupLinePoints(item);
      const hitRadius = tolerance + markupStrokeRadius(item);
      if (points.length === 1) return Math.hypot(point.x - points[0].x, point.y - points[0].y) <= hitRadius;
      for (let i = 1; i < points.length; i += 1) {
        if (distanceToSegment(point, points[i - 1], points[i]) <= hitRadius) return true;
      }
      return false;
    }
    if (item.type === 'arrow') {
      const hitRadius = tolerance + markupStrokeRadius({ size: item.size || 2.8 });
      return Object.values(arrowParts(item)).some((part) => (
        distanceToSegment(point, { x: Number(part.x1 || 0), y: Number(part.y1 || 0) }, { x: Number(part.x2 || 0), y: Number(part.y2 || 0) }) <= hitRadius
      ));
    }
    if (item.type === 'text' || item.type === 'sticker') {
      return pointInRect(point, expandedRectSegments(item, tolerance));
    }
    return false;
  }
  function itemIntersectsEraserSegment(item, a, b, tolerance = ERASER_RADIUS){
    if (!item || !a || !b) return false;
    if (Math.hypot(Number(a.x || 0) - Number(b.x || 0), Number(a.y || 0) - Number(b.y || 0)) < 0.0001) return itemIntersectsPoint(item, a, tolerance);
    if (MARKUP_LINE_TYPES.includes(item.type)) {
      const points = markupLinePoints(item);
      const hitRadius = tolerance + markupStrokeRadius(item);
      if (points.length === 1) return distanceToSegment(points[0], a, b) <= hitRadius;
      for (let i = 1; i < points.length; i += 1) {
        if (distanceBetweenSegments(a, b, points[i - 1], points[i]) <= hitRadius) return true;
      }
      return false;
    }
    if (item.type === 'arrow') {
      const hitRadius = tolerance + markupStrokeRadius({ size: item.size || 2.8 });
      return Object.values(arrowParts(item)).some((part) => (
        distanceBetweenSegments(a, b, { x: Number(part.x1 || 0), y: Number(part.y1 || 0) }, { x: Number(part.x2 || 0), y: Number(part.y2 || 0) }) <= hitRadius
      ));
    }
    if (item.type === 'text' || item.type === 'sticker') {
      const rect = expandedRectSegments(item, tolerance);
      return pointInRect(a, rect) || pointInRect(b, rect) || rect.edges.some(([c, d]) => segmentsIntersect(a, b, c, d));
    }
    return false;
  }

  class PhotoMarkup {
    constructor(rootEl, options = {}){
      this.root = rootEl;
      this.options = options;
      this.items = Array.isArray(options.items) ? options.items.map((item) => ({ ...item })) : [];
      this.tool = 'pen';
      this.color = normalizeColor(options.color) || MARKUP_DEFAULT_COLOR;
      this.size = Number(options.size || 1.5) || 1.5;
      this.active = false;
      this.drawing = null;
      this.dragging = null;
      this.erasing = false;
      this.eraserPoints = [];
      this.savedTextRange = null;
      this.polylineId = '';
      this.history = [];
      this.historyIndex = -1;
      this.render();
      this.pushHistory();
    }
    cloneItems(){ return JSON.parse(JSON.stringify(this.items || [])); }
    pushHistory(){
      const snapshot = this.cloneItems();
      const current = JSON.stringify(this.history[this.historyIndex] || null);
      const next = JSON.stringify(snapshot);
      if (current === next) return;
      this.history = this.history.slice(0, this.historyIndex + 1);
      this.history.push(snapshot);
      if (this.history.length > 80) this.history.shift();
      this.historyIndex = this.history.length - 1;
      this.updateHistoryButtons();
    }
    restoreHistory(index){
      if (index < 0 || index >= this.history.length) return false;
      this.historyIndex = index;
      this.items = JSON.parse(JSON.stringify(this.history[this.historyIndex] || []));
      this.renderLayer();
      this.emitChange();
      this.updateHistoryButtons();
      return true;
    }
    undo(){ return this.restoreHistory(this.historyIndex - 1); }
    redo(){ return this.restoreHistory(this.historyIndex + 1); }
    setItems(items = []){
      this.items = Array.isArray(items) ? items.map((item) => ({ ...item })) : [];
      this.history = [];
      this.historyIndex = -1;
      this.renderLayer();
      this.pushHistory();
    }
    setActive(active){
      this.active = !!active;
      this.root.classList.toggle('markup-active', this.active);
      this.layer?.classList.toggle('is-active', this.active);
      this.root.closest('.fm-photo-modal')?.classList.toggle('markup-active', this.active);
      this.dock?.classList.toggle('expanded', this.active);
      this.toggleBtn?.classList.toggle('active', this.active);
      const label = this.active ? 'Done with markup' : 'Markup';
      this.toggleBtn?.setAttribute('aria-label', label);
      this.toggleBtn?.setAttribute('aria-expanded', String(this.active));
      this.toggleBtn?.setAttribute('data-fm-tooltip', label);
      const icon = this.toggleBtn?.querySelector('i');
      if (icon) icon.className = this.active ? 'fas fa-check' : 'fas fa-pen';
      if (!this.active) { this.closePops(); this.showTextControls(''); this.setMore(false); this.finishPolyline(); }
    }
    point(event){
      const rect = this.layer.getBoundingClientRect();
      return {
        x: clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
        y: clamp((event.clientY - rect.top) / Math.max(1, rect.height), 0, 1)
      };
    }
    constrainItem(item = {}){
      if (item.type === 'stroke') {
        item.points = (Array.isArray(item.points) ? item.points : []).map((point) => ({
          x: clamp(Number(point.x || 0), 0, 1),
          y: clamp(Number(point.y || 0), 0, 1)
        }));
      } else if (item.type === 'polyline') {
        item.points = (Array.isArray(item.points) ? item.points : []).map((point) => ({
          x: clamp(Number(point.x || 0), 0, 1),
          y: clamp(Number(point.y || 0), 0, 1)
        }));
      } else if (item.type === 'sticker') {
        item.width = clamp(Number(item.width || 0.12), 0.02, 0.9);
        item.height = clamp(Number(item.height || 0.12), 0.02, 0.9);
        item.x = clamp(Number(item.x || 0), 0, 1 - item.width);
        item.y = clamp(Number(item.y || 0), 0, 1 - item.height);
      } else if (item.type === 'arrow' || item.type === 'rect' || item.type === 'ellipse') {
        item.x1 = clamp(Number(item.x1 || 0), 0, 1);
        item.y1 = clamp(Number(item.y1 || 0), 0, 1);
        item.x2 = clamp(Number(item.x2 || 0), 0, 1);
        item.y2 = clamp(Number(item.y2 || 0), 0, 1);
      } else if (item.type === 'text') {
        const { minWidth, minHeight } = this.textBoxBounds({ x: 0, y: 0 });
        const width = clamp(Number(item.width || minWidth), minWidth, 0.995);
        const height = clamp(Number(item.height || minHeight), minHeight, 0.995);
        item.width = width;
        item.height = height;
        item.x = clamp(Number(item.x || 0), 0, Math.max(0, 0.995 - width));
        item.y = clamp(Number(item.y || 0), 0, Math.max(0, 0.995 - height));
        if (item.naturalWidth != null) item.naturalWidth = clamp(Number(item.naturalWidth || width), minWidth, 0.995);
        if (item.naturalHeight != null) item.naturalHeight = clamp(Number(item.naturalHeight || height), minHeight, 0.995);
      }
      return item;
    }
    textFontPx(size = this.size, heightRatio = null, lineCount = 1){
      if (heightRatio != null) {
        const height = Math.max(1, this.layer?.getBoundingClientRect?.().height || 600);
        const estimatedPadding = 8;
        return Math.max(8, ((Number(heightRatio || 0) * height) - estimatedPadding) / Math.max(1, Number(lineCount || 1) * 1.2));
      }
      const width = Math.max(320, this.layer?.getBoundingClientRect?.().width || 900);
      return Math.max(10, width * (Number(size || 1.5) * TEXT_SIZE_WIDTH_SCALE));
    }
    textSizeFromHeight(heightRatio){
      const rect = this.layer?.getBoundingClientRect?.() || { width: 900, height: 600 };
      const fontPx = Math.max(8, (Number(heightRatio || 0.04) * Math.max(1, rect.height)) / 1.45);
      return Math.max(1.0, fontPx / (Math.max(320, rect.width || 900) * TEXT_SIZE_WIDTH_SCALE));
    }
    textPadding(fontSize = 12){
      const font = Math.max(1, Number(fontSize || 12));
      return {
        x: Math.max(4, font * 0.45),
        y: Math.max(3, font * 0.35),
        totalX: Math.max(8, font * 0.9),
        totalY: Math.max(6, font * 0.7)
      };
    }
    textLines(value = ''){
      const raw = String(value ?? '').replace(/\r/g, '').replace(/\u00a0/g, ' ');
      const lines = raw.split('\n');
      return lines.length ? lines : [''];
    }
    textMeasureContext(fontSize = 12, element = null){
      if (!this.textMeasureCanvas) this.textMeasureCanvas = document.createElement('canvas');
      const ctx = this.textMeasureCanvas.getContext('2d');
      const style = element ? root.getComputedStyle?.(element) : null;
      const weight = cleanText(style?.fontWeight) || '700';
      const family = cleanText(style?.fontFamily) || 'Arial, sans-serif';
      ctx.font = `${weight} ${Math.max(1, Number(fontSize || 12))}px ${family}`;
      return ctx;
    }
    textVisualMetrics(item = {}, options = {}){
      const lines = this.textLines(item.text);
      const fontSize = Math.max(1, Number(options.fontSize || 12));
      const maxContentWidth = Number(options.maxContentWidth || 0);
      const ctx = this.textMeasureContext(fontSize, options.element);
      let longest = 1;
      let lineCount = 0;
      lines.forEach((line) => {
        const text = line || ' ';
        const measured = Math.max(1, ctx.measureText(text).width);
        if (maxContentWidth > 0 && measured > maxContentWidth) {
          const words = text.split(/(\s+)/);
          let current = '';
          words.forEach((part) => {
            const test = current + part;
            if (current && ctx.measureText(test).width > maxContentWidth) {
              longest = Math.max(longest, Math.min(ctx.measureText(current).width, maxContentWidth));
              lineCount += 1;
              current = part.trimStart();
            } else {
              current = test;
            }
          });
          if (current || !words.length) {
            longest = Math.max(longest, Math.min(ctx.measureText(current || ' ').width, maxContentWidth));
            lineCount += 1;
          }
        } else {
          lineCount += 1;
          longest = Math.max(longest, measured);
        }
      });
      lineCount = Math.max(1, lineCount);
      return {
        lines,
        widthPx: longest,
        longest,
        lineCount,
        aspect: 2
      };
    }
    textMetrics(item = {}, options = {}){
      if (options.fontSize || options.maxContentWidth || options.element) return this.textVisualMetrics(item, options);
      const lines = this.textLines(item.text);
      const longest = Math.max(1, ...lines.map((line) => line.length || 1));
      const lineCount = Math.max(1, lines.length);
      return { lines, longest, lineCount, aspect: Math.max(2, (longest * 0.62 + 1.8) / Math.max(1, lineCount * 1.12)) };
    }
    textAspect(item = {}){
      return this.textMetrics(item).aspect;
    }
    textBoxBounds(item = {}){
      const rect = this.layer?.getBoundingClientRect?.() || { width: 900, height: 600 };
      const minHeight = 20 / Math.max(1, rect.height || 600);
      const minWidth = Math.max(40 / Math.max(1, rect.width || 900), (minHeight * 2 * Math.max(1, rect.height || 600)) / Math.max(1, rect.width || 900));
      return {
        rect,
        minWidth,
        minHeight,
        maxWidth: Math.max(minWidth, 0.995 - Number(item.x || 0)),
        maxHeight: Math.max(minHeight, 0.995 - Number(item.y || 0))
      };
    }
    fitTextBoxToContent(item = {}, options = {}){
      const { rect, minWidth, minHeight, maxWidth, maxHeight } = this.textBoxBounds(item);
      const baseMetrics = this.textMetrics(item);
      const fontSize = Number(options.fontSize) || Number(item.fontPx) || this.textFontPx(item.size || 1.5, item.height ?? null, baseMetrics.lineCount);
      const padding = this.textPadding(fontSize);
      const padX = padding.totalX;
      const padY = padding.totalY;
      const rectWidth = Math.max(1, rect.width || 900);
      const rectHeight = Math.max(1, rect.height || 600);
      const unwrappedMetrics = this.textVisualMetrics(item, { fontSize, element: options.element });
      const unwrappedHeightPx = Math.max(20, unwrappedMetrics.lineCount * fontSize * 1.2 + padY);
      // Canvas and contenteditable glyph measurements can differ by a fraction
      // of a pixel. Leave enough room that the final glyph cannot oscillate
      // across a wrapping boundary while the image is being resized.
      const wrapGuardPx = Math.max(3, fontSize * 0.14);
      const desiredWidthPx = Math.max(40, unwrappedMetrics.widthPx + padX + wrapGuardPx, unwrappedHeightPx * 2);
      const naturalWidth = clamp(desiredWidthPx / rectWidth, minWidth, Math.max(minWidth, 0.995));
      const naturalHeight = clamp(unwrappedHeightPx / rectHeight, minHeight, maxHeight);
      const width = clamp(Math.min(naturalWidth, maxWidth), minWidth, maxWidth);
      const isEdgeWrapped = width < naturalWidth - 0.0005;
      const fittedMetrics = isEdgeWrapped
        ? this.textVisualMetrics(item, { fontSize, maxContentWidth: Math.max(1, width * rectWidth - padX), element: options.element })
        : unwrappedMetrics;
      const desiredHeightPx = Math.max(20, fittedMetrics.lineCount * fontSize * 1.2 + padY);
      const height = isEdgeWrapped
        ? clamp(desiredHeightPx / rectHeight, minHeight, maxHeight)
        : naturalHeight;
      item.width = width;
      item.height = height;
      item.naturalWidth = naturalWidth;
      item.naturalHeight = naturalHeight;
      item.naturalWidthPx = desiredWidthPx;
      item.naturalHeightPx = unwrappedHeightPx;
      item.autoFit = true;
      item.fontPx = fontSize;
      delete item.edgeNaturalWidth;
      item.aspect = Math.max(0.1, (width * rectWidth) / Math.max(1, height * rectHeight));
      return { width, height };
    }
    textBoxRenderBox(item = {}){
      const { minWidth, minHeight, maxWidth, maxHeight } = this.textBoxBounds(item);
      return {
        width: item.width != null ? clamp(Number(item.width || minWidth), minWidth, maxWidth) : clamp(0.24, minWidth, maxWidth),
        height: item.height != null ? clamp(Number(item.height || minHeight), minHeight, maxHeight) : null
      };
    }
    applyTextBoxElement(item = {}, el = null){
      const target = el || this.layer?.querySelector?.(`.fm-photo-markup-text[data-markup-id="${item.id}"]`);
      const handle = this.layer?.querySelector?.(`.fm-photo-markup-text-size[data-markup-id="${item.id}"]`);
      const remove = this.layer?.querySelector?.(`[data-markup-delete][data-markup-id="${item.id}"]`);
      if (!target) return;
      const metrics = this.textMetrics(item);
      const { width, height } = this.textBoxRenderBox(item);
      const fontSize = Number(item.fontPx) || this.textFontPx(item.size || 1.5, height, metrics.lineCount);
      const padding = this.textPadding(fontSize);
      target.style.width = `${(width * 100).toFixed(4)}%`;
      target.style.height = height != null ? `${(height * 100).toFixed(4)}%` : '';
      target.style.maxWidth = `${(Math.max(0.12, 0.98 - Number(item.x || 0)) * 100).toFixed(3)}%`;
      const format=this.layer.querySelector(`[data-markup-format][data-markup-id="${item.id}"]`);
      if(format)this.placeFormatBar(format,item,height);
      target.style.fontSize = `${fontSize.toFixed(1)}px`;
      target.style.padding = `${padding.y.toFixed(1)}px ${padding.x.toFixed(1)}px`;
      if (remove) remove.style.left = `${((Number(item.x || 0) + width) * 100).toFixed(4)}%`;
      if (handle && height != null) {
        handle.style.left = `${((Number(item.x || 0) + width) * 100).toFixed(4)}%`;
        handle.style.top = `${((Number(item.y || 0) + height) * 100).toFixed(4)}%`;
      }
    }
    // The formatting bar sits just under its box, or just over it when the box is near the bottom of the surface.
    placeFormatBar(bar, item = {}, height = item.height){
      const { above, left, top } = this.formatBarPlacement(item, height);
      bar.classList.toggle('is-above', above);
      bar.style.left = left;
      bar.style.top = top;
    }
    formatBarPlacement(item = {}, height = item.height, layerHeight = this.layer?.getBoundingClientRect?.().height){
      const h = Math.max(1, layerHeight || 600);
      const bottom = Number(item.y || 0) + Number(height || 0);
      const above = (1 - bottom) * h < 52 && Number(item.y || 0) * h > 52;
      return { above, left: `${(Number(item.x || 0) * 100).toFixed(3)}%`, top: above ? `calc(${(Number(item.y || 0) * 100).toFixed(3)}% - 8px)` : `calc(${(bottom * 100).toFixed(3)}% + 8px)` };
    }
    textBoxFromDiagonal(item = {}, point = {}) {
      const { rect, minWidth, minHeight, maxWidth, maxHeight } = this.textBoxBounds(item);
      const metrics = this.textMetrics(item);
      const fontSize = Number(item.fontPx) || this.textFontPx(item.size || 1.5, item.height ?? null, metrics.lineCount);
      const padding = this.textPadding(fontSize);
      const padX = padding.totalX;
      const padY = padding.totalY;
      const aspect = Math.max(0.1, Number(item.aspect || 0) || this.textAspect(item));
      const surfaceAspect = Math.max(0.1, (rect.height || 600) / Math.max(1, rect.width || 900));
      const rawWidth = Math.max(minWidth, Number(point.x || 0) - Number(item.x || 0));
      const rawHeight = Math.max(minHeight, Number(point.y || 0) - Number(item.y || 0));
      const widthFromCursor = clamp(rawWidth, minWidth, maxWidth);
      const heightFromCursor = clamp(rawHeight, minHeight, maxHeight);
      let width = widthFromCursor;
      let height = width * surfaceAspect / Math.max(0.1, aspect);
      if (height > heightFromCursor) {
        height = heightFromCursor;
        width = height * aspect / surfaceAspect;
      }
      if (width > maxWidth) {
        width = maxWidth;
        height = width * surfaceAspect / Math.max(0.1, aspect);
      }
      if (height > maxHeight) {
        height = maxHeight;
        width = height * aspect / surfaceAspect;
      }
      if (width < minWidth) {
        width = minWidth;
        height = width * surfaceAspect / Math.max(0.1, aspect);
      }
      if (height < minHeight) {
        height = minHeight;
        width = height * aspect / surfaceAspect;
      }
      height = clamp(height, minHeight, maxHeight);
      width = clamp(width, minWidth, maxWidth);
      if (width >= maxWidth - 0.0005) {
        const wrapMetrics = this.textVisualMetrics(item, { fontSize, maxContentWidth: Math.max(1, width * Math.max(1, rect.width || 900) - padX) });
        height = clamp((wrapMetrics.lineCount * fontSize * 1.2 + padY) / Math.max(1, rect.height || 600), minHeight, maxHeight);
      }
      return { width, height };
    }
    textBoxFromResizeDrag(item = {}, point = {}, drag = {}){
      const { rect, minWidth, minHeight, maxWidth, maxHeight } = this.textBoxBounds(item);
      item.fontWidthRatio = Number(item.fontPx || this.textFontPx(item.size)) / Math.max(1,rect.width);
      // Resize the box, not the font: each pointer axis controls its own edge.
      return {
        width: clamp(Number(drag.startWidth || item.width) + (point.x - item.x) - Number(drag.startPointerWidthPx || 0) / rect.width, minWidth, maxWidth),
        height: clamp(Number(drag.startHeight || item.height) + (point.y - item.y) - Number(drag.startPointerHeightPx || 0) / rect.height, minHeight, maxHeight)
      };
    }
    fitTextBoxIntoAvailableWidth(item = {}, fontSize = null){
      const { rect, minWidth, minHeight, maxWidth, maxHeight } = this.textBoxBounds(item);
      if (item.autoFit === false) {
        item.width = clamp(Number(item.width),minWidth,maxWidth);
        item.height = clamp(Number(item.height),minHeight,maxHeight);
        return {width:item.width,height:item.height};
      }
      const baseFont = Number(fontSize) || Number(item.fontPx) || this.textFontPx(item.size || 1.5, item.height ?? null, this.textMetrics(item).lineCount);
      const padding = this.textPadding(baseFont);
      const padX = padding.totalX;
      const padY = padding.totalY;
      const rectWidth = Math.max(1, rect.width || 900);
      const rectHeight = Math.max(1, rect.height || 600);
      const measuredWidth = item.autoFit === true && Number(item.naturalWidthPx) > 0
        ? Number(item.naturalWidthPx) / rectWidth
        : Number(item.naturalWidth || item.edgeNaturalWidth || item.width || minWidth);
      const measuredHeight = item.autoFit === true && Number(item.naturalHeightPx) > 0
        ? Number(item.naturalHeightPx) / rectHeight
        : Number(item.naturalHeight || item.height || minHeight);
      const naturalWidth = clamp(measuredWidth, minWidth, Math.max(minWidth, 0.995));
      const naturalHeight = clamp(measuredHeight, minHeight, maxHeight);
      const nextWidth = clamp(Math.min(naturalWidth, maxWidth), minWidth, maxWidth);
      const isEdgeWrapped = nextWidth < naturalWidth - 0.0005;
      const nextMetrics = isEdgeWrapped
        ? this.textVisualMetrics(item, { fontSize: baseFont, maxContentWidth: Math.max(1, nextWidth * rectWidth - padX) })
        : this.textVisualMetrics(item, { fontSize: baseFont });
      const nextHeight = isEdgeWrapped
        ? clamp((nextMetrics.lineCount * baseFont * 1.2 + padY) / rectHeight, minHeight, maxHeight)
        : naturalHeight;
      if (isEdgeWrapped) item.edgeNaturalWidth = naturalWidth;
      else delete item.edgeNaturalWidth;
      item.width = nextWidth;
      item.height = nextHeight;
      item.naturalWidth = naturalWidth;
      item.naturalHeight = naturalHeight;
      item.fontPx = baseFont;
      item.aspect = Math.max(0.1, (nextWidth * rectWidth) / Math.max(1, nextHeight * rectHeight));
      return { width: item.width, height: item.height };
    }
    refreshTextBoxLayout(){
      if (!this.layer) return;
      this.items.filter((item) => item.type === 'text').forEach((item) => {
        const el = this.layer.querySelector(`.fm-photo-markup-text[data-markup-id="${item.id}"]`);
        const metrics = this.textMetrics(item);
        const fontSize = Number(item.fontPx) || this.textFontPx(item.size || 1.5, item.height ?? null, metrics.lineCount);
        if (item.autoFit === true) this.fitTextBoxToContent(item, { fontSize, element: el });
        else this.fitTextBoxIntoAvailableWidth(item, fontSize);
        this.applyTextBoxElement(item, el);
      });
    }
    closePops(except = null){
      this.dock?.querySelectorAll('.r-proposal-markup-pop.visible').forEach((pop) => {
        if (pop !== except) pop.classList.remove('visible');
      });
    }
    emitChange(){
      if (typeof this.options.onChange === 'function') this.options.onChange(this.items);
    }
    // A text box left empty is removed when it loses focus, and the step that made it is taken back.
    dropEmptyText(id){
      const item = this.items.find((entry) => entry.id === id && entry.type === 'text');
      if (!item || cleanText(item.text) || this.creatingText?.item?.id === id) return;
      this.items = this.items.filter((entry) => entry !== item);
      const previous = this.history[this.historyIndex - 1];
      if (previous && JSON.stringify(previous) === JSON.stringify(this.cloneItems())) {
        this.historyIndex -= 1;
        this.history = this.history.slice(0, this.historyIndex + 1);
        this.updateHistoryButtons();
      } else {
        this.pushHistory();
      }
      if (this.hoveredTextId === id) this.hoveredTextId = '';
      this.renderLayer();
      this.emitChange();
    }
    deleteItem(id){
      this.pushHistory();
      this.items = this.items.filter((item) => item.id !== id);
      this.renderLayer();
      this.pushHistory();
      this.emitChange();
    }
    updateHistoryButtons(){
      if (!this.dock) return;
      const canUndo = this.historyIndex > 0;
      const canRedo = this.historyIndex >= 0 && this.historyIndex < this.history.length - 1;
      this.dock.querySelector('[data-markup-undo]')?.toggleAttribute('disabled', !canUndo);
      this.dock.querySelector('[data-markup-redo]')?.toggleAttribute('disabled', !canRedo);
    }
    render(){
      const doc = this.root.ownerDocument || document;
      ensureMarkupLayerStyles(doc);
      this.layer = doc.createElement('div');
      this.layer.className = `fm-photo-markup-layer${this.active ? ' is-active' : ''}`;
      this.layer.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none"></svg>';
      this.root.appendChild(this.layer);

      this.dock = document.createElement('div');
      const dock = this.options.dock || {};
      this.dock.className = `r-proposal-markupdock ${dock.position || 'dock-top-right'} ${dock.expand || 'expand-down'}`;
      // Labels and the More button show only in the phone viewer's bottom bar (GP-261); the desktop column is icons.
      const label = (key, fallback) => `<span class="r-proposal-markup-label">${escapeHtml(markupText(key, fallback))}</span>`;
      this.dock.innerHTML = `
        <button type="button" class="r-proposal-markup-btn" data-markup-toggle aria-label="Markup" aria-expanded="false" data-fm-tooltip="Markup"><i class="fas fa-pen"></i></button>
        <div class="r-proposal-markup-tools">
          <button type="button" class="r-proposal-markup-tool active" data-markup-tool="pen" data-fm-tooltip="Pen"><i class="fas fa-pen"></i>${label('m_markup_draw', 'Draw')}</button>
          <button type="button" class="r-proposal-markup-tool" data-markup-tool="arrow" data-fm-tooltip="Arrow"><i class="fas fa-arrow-right"></i>${label('m_markup_arrow', 'Arrow')}</button>
          <button type="button" class="r-proposal-markup-tool" data-markup-tool="text" data-fm-tooltip="Text"><i class="fas fa-font"></i>${label('m_markup_text', 'Text')}</button>
          <div style="position:relative" data-markup-size-wrap><button type="button" class="r-proposal-markup-tool" data-markup-size data-fm-tooltip="Size"><span class="r-proposal-markup-tool-size">${this.size.toFixed(1)}x</span></button><div class="r-proposal-markup-pop"><div class="r-proposal-markup-slider"><input type="range" min="1" max="8" step="0.1" value="${this.size}" data-markup-size-range></div></div></div>
          <div style="position:relative" data-markup-color-wrap><button type="button" class="r-proposal-markup-tool swatch" data-markup-color-toggle data-fm-tooltip="Color"><span class="r-proposal-markup-tool-swatch" style="background:${this.color}"></span>${label('m_markup_colour', 'Colour')}</button><div class="r-proposal-markup-pop" data-markup-color-pop>${markupColorPaletteHtml(this.color)}</div></div>
          <button type="button" class="r-proposal-markup-tool" data-markup-tool="eraser" data-fm-tooltip="Eraser"><i class="fas fa-eraser"></i></button>
          <button type="button" class="r-proposal-markup-tool" data-markup-undo data-fm-tooltip="Undo"><i class="fas fa-undo"></i></button>
          <button type="button" class="r-proposal-markup-tool" data-markup-redo data-fm-tooltip="Redo"><i class="fas fa-redo"></i></button>
          <button type="button" class="r-proposal-markup-tool" data-markup-clear data-fm-tooltip="Clear"><i class="fas fa-trash"></i></button>
          <button type="button" class="r-proposal-markup-tool" data-markup-more-toggle aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(markupText('m_markup_more_label', 'More markup tools'))}"><i class="fas fa-ellipsis"></i>${label('m_markup_more', 'More')}</button>
        </div>`;
      this.root.appendChild(this.dock);
      if (this.options.moreHost) this.renderMore(this.options.moreHost);
      this.toggleBtn = this.dock.querySelector('[data-markup-toggle]');
      this.toggleBtn.addEventListener('click', () => this.setActive(!this.active));
      this.dock.querySelector('[data-markup-undo]')?.addEventListener('click', () => this.undo());
      this.dock.querySelector('[data-markup-redo]')?.addEventListener('click', () => this.redo());
      this.dock.querySelector('[data-markup-clear]')?.addEventListener('click', () => this.clearAll());
      this.dock.querySelectorAll('[data-markup-tool]').forEach((btn) => btn.addEventListener('click', () => this.setTool(btn.dataset.markupTool)));
      this.dock.querySelector('[data-markup-more-toggle]')?.addEventListener('click', () => { this.closePops(); this.setMore(!this.moreOpen); });
      const sizePop = this.dock.querySelector('[data-markup-size]')?.nextElementSibling;
      this.dock.querySelector('[data-markup-size]')?.addEventListener('click', () => {
        const shouldShow = !sizePop?.classList.contains('visible');
        this.closePops(sizePop);
        sizePop?.classList.toggle('visible', shouldShow);
      });
      sizePop?.querySelector('input')?.addEventListener('input', (event) => this.setSize(event.target.value));
      const colorPop = this.dock.querySelector('[data-markup-color-toggle]')?.nextElementSibling;
      this.dock.querySelector('[data-markup-color-toggle]')?.addEventListener('click', () => {
        const shouldShow = !colorPop?.classList.contains('visible');
        this.closePops(colorPop);
        colorPop?.classList.toggle('visible', shouldShow);
        this.setMore(false);
      });
      this.bindColorPalette(colorPop);
      this.layer.addEventListener('pointerdown', (event) => this.onDown(event));
      this.layer.addEventListener('pointermove', (event) => {
        if (!this.dragging && !this.creatingText && event.pointerType !== 'touch') this.trackTextHover(event);
        this.onMove(event);
      });
      this.layer.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch' && !this.dragging) this.hideTextControlsSoon(); });
      // Redrawing the layer under the pointer can swallow its pointerleave; the document still sees the pointer go.
      this.docPointerMove = (event) => {
        if (this.hoveredTextId && event.pointerType !== 'touch' && !this.dragging && !this.layer.contains(event.target)) this.hideTextControlsSoon();
      };
      (this.root.ownerDocument || document).addEventListener('pointermove', this.docPointerMove, { passive: true });
      // The box being typed in keeps its controls; on a touch screen focus is the only way to reach them.
      this.layer.addEventListener('focusin', (event) => {
        const id = event.target.closest?.('[data-markup-id]')?.dataset.markupId || '';
        if (id) this.showTextControls(id);
      });
      this.layer.addEventListener('focusout', (event) => {
        // A redraw removing the focused box blurs it on the way out; only a real blur counts.
        if (this.redrawing) return;
        if (event.target.matches?.('.fm-photo-markup-text')) {
          this.textBlurredAt = performance.now();
          this.textBlurredId = event.target.dataset.markupId;
          const id = event.target.dataset.markupId;
          if (!event.relatedTarget?.closest?.(`[data-markup-id="${CSS.escape(id)}"]`)) this.dropEmptyText(id);
        }
        if (event.relatedTarget && this.layer.contains(event.relatedTarget)) return;
        if (!root.matchMedia?.('(hover: none)').matches && this.layer.matches(':hover')) return;
        this.hideTextControlsSoon();
      });
      this.layer.addEventListener('change', event => {
        if(event.target.matches('[data-text-font-size]')) this.formatText(event.target, 'size', Number(event.target.value));
      });
      this.layer.addEventListener('click', (event) => {
        const swatch=event.target.closest?.('[data-text-color]');
        if(swatch && this.active){event.preventDefault();event.stopPropagation();this.formatText(swatch,'color',swatch.dataset.textColor);return;}
        const format=event.target.closest?.('[data-text-format]');
        if(format && this.active){event.preventDefault();event.stopPropagation();this.formatText(format,format.dataset.textFormat);return;}
        const button=event.target.closest?.('[data-markup-delete]');
        if(button && this.active){event.preventDefault();event.stopPropagation();this.deleteItem(button.dataset.markupId);}
      });
      this.keyHandler = (event) => {
        if (!this.active || !(event.ctrlKey || event.metaKey)) return;
        if (event.target?.closest?.('.fm-photo-markup-text')) return;
        const key = cleanText(event.key).toLowerCase();
        if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) this.redo();
          else this.undo();
        } else if (key === 'y') {
          event.preventDefault();
          this.redo();
        }
      };
      window.addEventListener('keydown', this.keyHandler);
      window.addEventListener('pointerup', (event) => this.onUp(event));
      this.renderLayer();
      this.updateHistoryButtons();
    }
    toolButtons(){
      return [...(this.dock?.querySelectorAll('[data-markup-tool]') || []), ...(this.more?.querySelectorAll('[data-markup-tool]') || [])];
    }
    setTool(tool){
      this.closePops();
      this.tool = cleanText(tool) || 'pen';
      if (this.tool !== 'polyline') this.finishPolyline();
      this.toolButtons().forEach((button) => button.classList.toggle('active', button.dataset.markupTool === this.tool));
      // On a phone the More button stands in for the tool picked from its sheet.
      const more = this.dock?.querySelector('[data-markup-more-toggle]');
      const picked = this.more?.querySelector(`[data-markup-tool="${CSS.escape(this.tool)}"] i`);
      more?.classList.toggle('active', !!picked);
      const icon = more?.querySelector('i');
      if (icon) icon.className = picked ? picked.className : 'fas fa-ellipsis';
      this.setActive(true);
    }
    setSize(value){
      this.size = clamp(Number(value) || this.size, 1, 8);
      [this.dock, this.more].forEach((host) => host?.querySelectorAll('[data-markup-size-range]').forEach((input) => {
        if (Number(input.value) !== this.size) input.value = String(this.size);
      }));
      const label = this.dock?.querySelector('.r-proposal-markup-tool-size');
      if (label) label.textContent = `${this.size.toFixed(1)}x`;
      const shown = this.more?.querySelector('[data-markup-size-value]');
      if (shown) shown.textContent = `${this.size.toFixed(1)}x`;
      this.more?.querySelector('[data-markup-size-preview]')?.setAttribute('stroke-width', (this.size * 1.6).toFixed(2));
    }
    async clearAll(){
      const confirmed = !this.items.length || await (root.PlatformUI?.confirm?.((globalThis.PlatformLanguage?.text("markup","m_0b10d3bd82b959","Clear markup from this photo?") ?? "Clear markup from this photo?"), {
        title: (globalThis.PlatformLanguage?.text("markup","m_c382d65e7987e6","Clear markup") ?? "Clear markup"),
        okLabel: 'Clear',
        danger: true
      }) || root.confirm((globalThis.PlatformLanguage?.text("markup","m_0b10d3bd82b959","Clear markup from this photo?") ?? "Clear markup from this photo?")));
      if (confirmed) {
        this.polylineId = '';
        this.items = [];
        this.renderLayer();
        this.pushHistory();
        this.emitChange();
      }
    }
    // The phone's More sheet (GP-261): shapes, timestamp, stickers, colour, line thickness and whatever the host
    // adds (the viewer's tags and comment). It lives in options.moreHost, outside the drawing surface, so it scrolls.
    renderMore(host){
      const doc = host.ownerDocument || document;
      const tool = (name, icon, key, fallback) => `<button type="button" class="fm-markup-more-tool" data-markup-tool="${name}"><i class="${icon}"></i><span>${escapeHtml(markupText(key, fallback))}</span></button>`;
      this.moreScrim = doc.createElement('div');
      this.moreScrim.className = 'fm-markup-more-scrim';
      this.more = doc.createElement('div');
      this.more.className = 'fm-markup-more';
      this.more.setAttribute('role', 'dialog');
      this.more.setAttribute('aria-label', markupText('m_markup_more_label', 'More markup tools'));
      this.more.innerHTML = `
        <div class="fm-markup-more-handle" data-markup-more-handle><span></span></div>
        <div class="fm-markup-more-body">
          ${typeof this.options.onPhotoEdit === 'function' ? `<section class="fm-markup-more-section" data-markup-photo-edit><h4>${escapeHtml(markupText('m_edit_photo', 'Photo'))}</h4><div class="fm-markup-more-grid">
            <button type="button" class="fm-markup-more-tool" data-markup-photo-edit-tool="crop"><i class="fas fa-crop-simple"></i><span>${escapeHtml(markupText('m_edit_crop', 'Crop'))}</span></button>
            <button type="button" class="fm-markup-more-tool" data-markup-photo-edit-tool="rotate"><i class="fas fa-rotate-right"></i><span>${escapeHtml(markupText('m_edit_rotate', 'Rotate'))}</span></button>
            <button type="button" class="fm-markup-more-tool" data-markup-photo-edit-tool="adjust"><i class="fas fa-sliders"></i><span>${escapeHtml(markupText('m_edit_adjust', 'Adjust'))}</span></button>
          </div></section>` : ''}
          <div class="fm-markup-more-grid">
            ${tool('ellipse', 'far fa-circle', 'm_markup_circle', 'Circle')}
            ${tool('rect', 'far fa-square', 'm_markup_rectangle', 'Rectangle')}
            ${tool('polyline', 'fas fa-draw-polygon', 'm_markup_segments', 'Segments')}
            <button type="button" class="fm-markup-more-tool" data-markup-timestamp><i class="far fa-clock"></i><span>${escapeHtml(markupText('m_markup_timestamp', 'Timestamp'))}</span></button>
            ${tool('eraser', 'fas fa-eraser', 'm_markup_eraser', 'Eraser')}
            <button type="button" class="fm-markup-more-tool" data-markup-clear><i class="fas fa-trash"></i><span>${escapeHtml(markupText('m_markup_clear_all', 'Clear all'))}</span></button>
          </div>
          <section class="fm-markup-more-section"><h4>${escapeHtml(markupText('m_markup_stickers', 'Stickers'))}</h4><div class="fm-markup-stickers">${Object.entries(MARKUP_STICKERS).map(([key, sticker]) => {
            const name = markupText(sticker.label[0], sticker.label[1]);
            return `<button type="button" data-markup-sticker="${key}" aria-label="${escapeHtml(name)}">${stickerSvg({ sticker: key })}<span>${escapeHtml(name)}</span></button>`;
          }).join('')}</div></section>
          <section class="fm-markup-more-section"><h4>${escapeHtml(markupText('m_markup_colour', 'Colour'))}</h4><div class="fm-markup-more-colors" data-markup-color-pop>${markupColorPaletteHtml(this.color)}</div></section>
          <section class="fm-markup-more-section"><h4>${escapeHtml(markupText('m_markup_thickness', 'Line thickness'))} <span data-markup-size-value>${this.size.toFixed(1)}x</span></h4><div class="fm-markup-more-size"><svg viewBox="0 0 64 20" aria-hidden="true" style="color:${escapeHtml(this.color)}"><line data-markup-size-preview x1="8" y1="10" x2="56" y2="10" stroke="currentColor" stroke-linecap="round" stroke-width="${(this.size * 1.6).toFixed(2)}"/></svg><input type="range" min="1" max="8" step="0.1" value="${this.size}" data-markup-size-range aria-label="${escapeHtml(markupText('m_markup_thickness', 'Line thickness'))}"></div></section>
          <div class="fm-markup-more-extra" data-markup-more-extra></div>
        </div>`;
      host.append(this.moreScrim, this.more);
      this.more.inert = true;
      this.more.querySelectorAll('[data-markup-tool]').forEach((button) => button.addEventListener('click', () => {
        this.setTool(button.dataset.markupTool);
        this.setMore(false);
      }));
      this.more.querySelector('[data-markup-timestamp]')?.addEventListener('click', () => { this.setMore(false); this.stampTimestamp(); });
      this.more.querySelectorAll('[data-markup-photo-edit-tool]').forEach((button) => button.addEventListener('click', () => {
        this.setMore(false);
        this.options.onPhotoEdit?.(button.dataset.markupPhotoEditTool);
      }));
      this.more.querySelector('[data-markup-clear]')?.addEventListener('click', () => { this.setMore(false); this.clearAll(); });
      this.more.querySelectorAll('[data-markup-sticker]').forEach((button) => button.addEventListener('click', () => {
        this.setMore(false);
        this.placeSticker(button.dataset.markupSticker);
      }));
      this.more.querySelector('[data-markup-size-range]')?.addEventListener('input', (event) => this.setSize(event.target.value));
      this.bindColorPalette(this.more.querySelector('[data-markup-color-pop]'));
      this.moreScrim.addEventListener('click', () => this.setMore(false));
      // Drag the handle down to close, like the viewer's details sheet.
      const handle = this.more.querySelector('[data-markup-more-handle]');
      let drag = null;
      handle.addEventListener('pointerdown', (event) => {
        drag = { id: event.pointerId, y: event.clientY, dy: 0 };
        try { handle.setPointerCapture(event.pointerId); } catch (_) {}
        this.more.classList.add('is-dragging');
      });
      handle.addEventListener('pointermove', (event) => {
        if (drag?.id !== event.pointerId) return;
        drag.dy = Math.max(0, event.clientY - drag.y);
        this.more.style.setProperty('--fm-more-drag', `${drag.dy}px`);
      });
      const drop = (event) => {
        if (drag?.id !== event.pointerId) return;
        const close = drag.dy > 70 || (drag.dy < 6 && event.type === 'pointerup');
        drag = null;
        this.more.classList.remove('is-dragging');
        this.more.style.removeProperty('--fm-more-drag');
        if (close) this.setMore(false);
      };
      handle.addEventListener('pointerup', drop);
      handle.addEventListener('pointercancel', drop);
    }
    setMore(open){
      const next = !!open && !!this.more;
      if (next === !!this.moreOpen && (!this.more || this.more.classList.contains('is-open') === next)) return;
      this.moreOpen = next;
      this.more?.classList.toggle('is-open', next);
      this.moreScrim?.classList.toggle('is-open', next);
      if (this.more) this.more.inert = !next;
      this.dock?.querySelector('[data-markup-more-toggle]')?.setAttribute('aria-expanded', String(next));
      if (next && typeof this.options.onMoreOpen === 'function') this.options.onMoreOpen(this.more.querySelector('[data-markup-more-extra]'));
    }
    // A segmented line takes a point per tap until another tool is picked or its last point is tapped again; one
    // with a single point is dropped.
    finishPolyline(){
      const id = this.polylineId;
      this.polylineId = '';
      if (!id) return;
      const item = this.items.find((entry) => entry.id === id);
      if (item && (item.points || []).length < 2) {
        this.items = this.items.filter((entry) => entry !== item);
        this.pushHistory();
        this.emitChange();
      }
      this.renderLayer();
    }
    // Stamps when the photo was taken (options.timestamp) as a text box in its bottom-left corner.
    stampTimestamp(){
      if (!this.layer) return;
      this.setActive(true);
      const text = cleanText(typeof this.options.timestamp === 'function' ? this.options.timestamp() : this.options.timestamp) || formatDateTime(new Date());
      const rect = this.layer.getBoundingClientRect();
      const fontPx = this.textFontPx(this.size);
      const item = { id: uid('text'), type: 'text', x: 0.03, y: 0.9, text, html: '', color: this.color, size: this.size, fontPx, fontWidthRatio: fontPx / Math.max(1, rect.width), timestamp: true };
      this.fitTextBoxToContent(item, { fontSize: fontPx });
      item.y = clamp(0.97 - Number(item.height || 0.05), 0, 0.995 - Number(item.height || 0.05));
      this.items.push(item);
      this.renderLayer();
      this.pushHistory();
      this.emitChange();
      return item;
    }
    // A sticker lands in the middle of the photo (a little lower for each one already there); drag it into place.
    placeSticker(key){
      if (!this.layer || !MARKUP_STICKERS[key]) return null;
      this.setActive(true);
      const rect = this.layer.getBoundingClientRect();
      const width = clamp(56 / Math.max(1, rect.width), 0.06, 0.3);
      const height = width * Math.max(1, rect.width) / Math.max(1, rect.height);
      const stacked = this.items.filter((entry) => entry.type === 'sticker' && Math.abs(Number(entry.x) - (0.5 - width / 2)) < 0.01).length;
      const item = { id: uid('sticker'), type: 'sticker', sticker: key, color: MARKUP_STICKERS[key].color, x: 0.5 - width / 2, y: clamp(0.5 - height / 2 + stacked * height * 0.6, 0, 1 - height), width, height };
      this.items.push(item);
      this.renderLayer();
      this.pushHistory();
      this.emitChange();
      return item;
    }
    setColor(color){
      this.color = normalizeColor(color) || this.color;
      rememberMarkupColor(this.color);
      this.applyColorToTextSelection(this.color);
      this.dock.querySelector('.r-proposal-markup-tool-swatch').style.background = this.color;
      [this.dock, this.more].forEach((host) => host?.querySelectorAll('[data-markup-color-pop]').forEach((colorPop) => {
        colorPop.innerHTML = markupColorPaletteHtml(this.color);
        this.bindColorPalette(colorPop);
      }));
      const preview = this.more?.querySelector('.fm-markup-more-size svg');
      if (preview) preview.style.color = this.color;
    }
    bindColorPalette(colorPop){
      if (!colorPop) return;
      colorPop.addEventListener('mousedown', (event) => {
        this.saveTextSelection();
        if (!event.target.closest?.('input[type="color"]')) event.preventDefault();
      });
      colorPop.querySelectorAll('[data-markup-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.setColor(btn.dataset.markupColor);
          // A phone's colour button opens a small palette: a pick closes it.
          if (this.dock?.closest?.('.fm-photo-modal.is-mobile') && this.dock.contains(colorPop)) this.closePops();
        });
      });
      colorPop.querySelector('input[type="color"]')?.addEventListener('input', (event) => this.setColor(event.target.value));
    }
    activeTextElement(){
      const selection = root.getSelection?.();
      const node = selection?.anchorNode;
      const el = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      return el?.closest?.('.fm-photo-markup-text') || document.activeElement?.closest?.('.fm-photo-markup-text') || null;
    }
    saveTextSelection(){
      const selection = root.getSelection?.();
      const el = this.activeTextElement();
      if (!selection || !el || selection.rangeCount < 1 || selection.isCollapsed) return;
      if (!el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) return;
      this.savedTextRange = { id: el.dataset.markupId, range: selection.getRangeAt(0).cloneRange() };
    }
    restoreTextSelection(){
      if (!this.savedTextRange?.range) return null;
      const el = this.layer?.querySelector?.(`.fm-photo-markup-text[data-markup-id="${this.savedTextRange.id}"]`);
      if (!el) return null;
      const selection = root.getSelection?.();
      selection?.removeAllRanges();
      selection?.addRange(this.savedTextRange.range);
      return el;
    }
    applyColorToTextSelection(color){
      const selection = root.getSelection?.();
      let el = this.activeTextElement();
      if ((!el || !selection || selection.rangeCount < 1 || selection.isCollapsed) && this.savedTextRange) el = this.restoreTextSelection();
      if (!el || !selection || selection.rangeCount < 1 || selection.isCollapsed) return false;
      if (!el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) return false;
      document.execCommand?.('foreColor', false, color);
      const item = this.items.find((entry) => entry.id === el.dataset.markupId);
      if (item) {
        item.text = editablePlainText(el);
        item.html = sanitizeMarkupHtml(el.innerHTML);
        this.emitChange();
      }
      return true;
    }
    destroy(){
      if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
      if (this.docPointerMove) (this.root.ownerDocument || document).removeEventListener('pointermove', this.docPointerMove);
      clearTimeout(this.textHideTimer);
      this.layer?.remove();
      this.dock?.remove();
      this.more?.remove();
      this.moreScrim?.remove();
    }
    formatText(control, kind, value){
      if(!this.active)return;
      const id=control.closest('[data-markup-id]')?.dataset.markupId;
      const item=this.items.find(entry=>entry.id===id && entry.type==='text');
      if(!item || (kind==='size' && (!Number.isFinite(value)||value<=0)))return;
      if(kind==='colors'){
        const bar=control.closest('[data-markup-format]');
        const open=!bar?.classList.contains('colors-open');
        bar?.classList.toggle('colors-open',open);
        control.setAttribute('aria-expanded',String(open));
        return;
      }
      if(kind==='color' && !normalizeColor(value))return;
      this.pushHistory();
      if(kind==='color'){
        // The whole box takes the colour, including words coloured on their own.
        item.color=normalizeColor(value);
        if(item.html)item.html=sanitizeMarkupHtml(stripMarkupColors(item.html));
        rememberMarkupColor(item.color);
      }
      if(kind==='smaller'||kind==='larger'){value=(Number(item.fontPx)||this.textFontPx(item.size||1.5))+(kind==='larger'?1:-1);kind='size';}
      if(kind==='bold')item.bold=item.bold===false;
      if(kind==='italic')item.italic=!item.italic;
      if(kind==='size'){
        item.fontPx=clamp(value,8,160);
        item.fontWidthRatio=item.fontPx/Math.max(1,this.layer.getBoundingClientRect().width);
      }
      this.hoveredTextId=id;
      this.renderLayer();this.pushHistory();this.emitChange();
    }
    showTextControls(id = ''){
      clearTimeout(this.textHideTimer);
      this.textHideTimer = 0;
      if (id !== this.hoveredTextId) this.layer.querySelectorAll('[data-markup-format].colors-open').forEach((bar) => bar.classList.remove('colors-open'));
      this.hoveredTextId = id;
      this.layer.querySelectorAll('.fm-photo-markup-text').forEach(el=>el.classList.toggle('is-hovered',this.active && !!id && el.dataset.markupId===id));
      this.layer.querySelectorAll('[data-markup-handle^="text-"],[data-markup-delete],[data-markup-format]').forEach(control => control.classList.toggle('text-control-visible',!!id && control.dataset.markupId===id));
    }
    // Leaving a text box hides its controls only after a moment, so a pointer that overshoots the delete button
    // or cuts a corner on the way to the formatting bar keeps them.
    hideTextControlsSoon(delay = 280){
      if (!this.hoveredTextId || this.textHideTimer) return;
      this.textHideTimer = setTimeout(() => {
        this.textHideTimer = 0;
        if (this.layer?.querySelector?.('[data-markup-format].colors-open')) return;
        if (this.layer?.contains?.(document.activeElement) && document.activeElement.matches?.('[data-text-font-size]')) return;
        this.showTextControls('');
      }, delay);
    }
    // The text box a hovering pointer belongs to: the one under it, or the one whose controls are showing while the
    // pointer is within a margin of the box, its handles, delete button or formatting bar.
    trackTextHover(event){
      const id = event.target.closest?.('[data-markup-id]')?.dataset.markupId || '';
      if (id) { this.showTextControls(id); return; }
      const current = this.hoveredTextId;
      if (current && this.pointNearTextControls(current, event.clientX, event.clientY, 22)) {
        clearTimeout(this.textHideTimer);
        this.textHideTimer = 0;
        return;
      }
      this.hideTextControlsSoon(current ? 160 : 0);
    }
    pointNearTextControls(id, x, y, margin = 22){
      const nodes = [...this.layer.querySelectorAll(`[data-markup-id="${CSS.escape(id)}"]`)].filter((node) => node.matches('.fm-photo-markup-text,.text-control-visible'));
      return nodes.some((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin;
      });
    }
    onDown(event){
      if (!this.active) return;
      if (event.target.closest?.('[data-markup-delete],[data-markup-format]')) return;
      const textEl = event.target.closest?.('.fm-photo-markup-text');
      if (textEl && this.tool !== 'eraser') {
        if (event.pointerType === 'touch') this.showTextControls(textEl.dataset.markupId);
        return;
      }
      event.preventDefault();
      const point = this.point(event);
      if (this.tool === 'eraser') {
        const target = event.target.closest?.('[data-markup-id]');
        if (target) this.deleteItem(target.dataset.markupId);
        this.erasing = true;
        this.eraserPoints = [point];
        this.eraseAt(point);
        this.renderLayer();
        return;
      }
      const handle = event.target.closest?.('[data-markup-handle]');
      if (handle) {
        this.layer.setPointerCapture?.(event.pointerId);
        const item = this.items.find((entry) => entry.id === handle.dataset.markupId);
        const box = item?.type === 'text' ? this.textBoxRenderBox(item) : {};
        const rect = this.layer?.getBoundingClientRect?.() || { width: 900, height: 600 };
        this.dragging = {
          id: handle.dataset.markupId,
          kind: handle.dataset.markupHandle,
          offsetX: item?.type === 'text' && handle.dataset.markupHandle === 'text-move' ? point.x - Number(item.x || 0) : 0,
          offsetY: item?.type === 'text' && handle.dataset.markupHandle === 'text-move' ? point.y - Number(item.y || 0) : 0,
          startWidth: Number(box.width || item?.width || 0),
          startHeight: Number(box.height || item?.height || 0),
          startFontPx: Number(item?.fontPx || 0),
          startPointerWidthPx: item?.type === 'text' && handle.dataset.markupHandle === 'text-size' ? Math.max(1, (point.x - Number(item.x || 0)) * Math.max(1, rect.width || 900)) : 0,
          startPointerHeightPx: item?.type === 'text' && handle.dataset.markupHandle === 'text-size' ? Math.max(1, (point.y - Number(item.y || 0)) * Math.max(1, rect.height || 600)) : 0
        };
        if (item?.type === 'sticker') Object.assign(this.dragging, { offsetX: point.x - Number(item.x || 0), offsetY: point.y - Number(item.y || 0) });
        if (handle.dataset.markupHandle === 'joint') Object.assign(this.dragging, { index: Number(handle.dataset.joint) || 0, start: point, moved: false });
        return;
      }
      if (this.tool === 'polyline') {
        let item = this.items.find((entry) => entry.id === this.polylineId && entry.type === 'polyline');
        if (!item) {
          item = { id: uid('line'), type: 'polyline', points: [], color: this.color, size: this.size };
          this.items.push(item);
          this.polylineId = item.id;
        }
        item.points.push(point);
        // The new point follows the finger until it lifts.
        this.dragging = { id: item.id, kind: 'joint', index: item.points.length - 1, start: point, moved: true };
        this.layer.setPointerCapture?.(event.pointerId);
        this.renderLayer();
        return;
      }
      if (this.tool === 'text') {
        const rect = this.layer?.getBoundingClientRect?.() || { width: 900, height: 600 };
        const startWidth = 0.36;
        const startHeight = Math.max(20 / Math.max(1, rect.height || 600), 0.04);
        const item = {
          id: uid('text'),
          type: 'text',
          x: clamp(point.x, 0, Math.max(0, 0.995 - startWidth)),
          y: clamp(point.y, 0, Math.max(0, 0.995 - startHeight)),
          text: '',
          html: '',
          color: this.color,
          size: this.size,
          fontPx: this.textFontPx(this.size),
          fontWidthRatio: this.textFontPx(this.size) / Math.max(1,rect.width),
          width: startWidth,
          height: startHeight,
          naturalWidth: startWidth,
          naturalHeight: startHeight,
          autoFit: false,
          aspect: 4.8
        };
        // A click (not a drag) while a box is being typed in only ends that edit.
        const active = (this.root.ownerDocument || document).activeElement;
        const focusedId = active?.matches?.('.fm-photo-markup-text') && this.layer.contains(active) ? active.dataset.markupId : '';
        const editing = focusedId || (performance.now() - (this.textBlurredAt || 0) < 120 ? this.textBlurredId : '');
        this.items.push(item);
        this.renderLayer();
        this.creatingText = { item, origin: point, moved: false, editing };
        this.layer.setPointerCapture?.(event.pointerId);
        return;
      }
      this.drawing = ['arrow', 'rect', 'ellipse'].includes(this.tool)
        ? { id: uid(this.tool), type: this.tool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, color: this.color, size: this.size }
        : { id: uid('stroke'), type: 'stroke', points: [point], color: this.color, size: this.size };
      this.items.push(this.drawing);
      this.renderLayer();
    }
    onMove(event){
      if (!this.active) return;
      event.preventDefault();
      const point = this.point(event);
      if (this.creatingText) {
        const { item, origin } = this.creatingText;
        const rect = this.layer.getBoundingClientRect();
        if (!this.creatingText.moved && Math.hypot((point.x-origin.x)*rect.width,(point.y-origin.y)*rect.height)<6) return;
        this.creatingText.moved = true;
        const bounds = this.textBoxBounds({x:0,y:0});
        item.width = Math.max(bounds.minWidth,Math.abs(point.x-origin.x));
        item.height = Math.max(bounds.minHeight,Math.abs(point.y-origin.y));
        item.x = Math.min(point.x,origin.x); item.y = Math.min(point.y,origin.y);
        item.naturalWidth = item.width; item.naturalHeight = item.height;
        this.renderLayer(); return;
      }
      if (this.dragging) {
        const item = this.items.find((entry) => entry.id === this.dragging.id);
        if (!item) return;
        if (item.type === 'arrow' || item.type === 'rect' || item.type === 'ellipse') {
          if (this.dragging.kind === 'arrow-start' || this.dragging.kind === 'shape-start') {
            item.x1 = point.x;
            item.y1 = point.y;
          } else if (this.dragging.kind === 'arrow-end' || this.dragging.kind === 'shape-end') {
            item.x2 = point.x;
            item.y2 = point.y;
          }
        } else if (item.type === 'polyline' && this.dragging.kind === 'joint') {
          const rect = this.layer.getBoundingClientRect();
          const start = this.dragging.start || point;
          // A tap on a joint (finishing the line) must not nudge it.
          if (!this.dragging.moved && Math.hypot((point.x - start.x) * rect.width, (point.y - start.y) * rect.height) < 6) return;
          this.dragging.moved = true;
          if (item.points?.[this.dragging.index]) item.points[this.dragging.index] = point;
        } else if (item.type === 'sticker') {
          item.x = point.x - Number(this.dragging.offsetX || 0);
          item.y = point.y - Number(this.dragging.offsetY || 0);
        } else if (item.type === 'text') {
          if (this.dragging.kind === 'text-size') {
            const box = this.textBoxFromResizeDrag(item, point, this.dragging);
            item.width = box.width;
            item.height = box.height;
            item.naturalWidth = box.width;
            item.naturalHeight = box.height;
            item.autoFit = false;
            delete item.naturalWidthPx;
            delete item.naturalHeightPx;
            delete item.edgeNaturalWidth;
          } else if (this.dragging.kind === 'text-move') {
            const bounds = this.textBoxBounds(item);
            const fontSize = Number(item.fontPx) || this.textFontPx(item.size || 1.5, item.height ?? null, this.textMetrics(item).lineCount);
            item.x = clamp(point.x - Number(this.dragging.offsetX || 0), 0, Math.max(0, 0.995 - bounds.minWidth));
            item.y = clamp(point.y - Number(this.dragging.offsetY || 0), 0, Math.max(0, 0.995 - Number(item.height || bounds.minHeight)));
            this.fitTextBoxIntoAvailableWidth(item, fontSize);
            item.y = clamp(item.y, 0, Math.max(0, 0.995 - Number(item.height || bounds.minHeight)));
          }
        }
        this.renderLayer();
        return;
      }
      if (this.erasing) {
        const previous = this.eraserPoints[this.eraserPoints.length - 1] || point;
        this.eraserPoints.push(point);
        this.eraseBetween(previous, point);
        this.renderLayer();
        return;
      }
      if (!this.drawing) return;
      if (this.drawing.type !== 'stroke') {
        this.drawing.x2 = point.x;
        this.drawing.y2 = point.y;
      } else {
        this.drawing.points.push(point);
      }
      this.renderLayer();
    }
    onUp(){
      if (this.creatingText) {
        const {item, moved, editing} = this.creatingText; this.creatingText = null;
        if (editing && !moved) {
          this.items = this.items.filter((entry) => entry !== item);
          const active = (this.root.ownerDocument || document).activeElement;
          if (active?.matches?.('.fm-photo-markup-text') && this.layer.contains(active)) active.blur();
          this.textBlurredAt = 0;
          this.renderLayer();
          this.dropEmptyText(editing);
          return;
        }
        // Drawing the layer again took focus from the box being typed in without a blur: an empty one goes now.
        this.items = this.items.filter((entry) => entry === item || entry.type !== 'text' || cleanText(entry.text));
        this.renderLayer(); this.pushHistory(); this.emitChange();
        this.layer.querySelector(`.fm-photo-markup-text[data-markup-id="${item.id}"]`)?.focus();
        return;
      }
      // Tapping the last point of the line being drawn ends it.
      if (this.dragging?.kind === 'joint' && !this.dragging.moved && this.dragging.id === this.polylineId) {
        const line = this.items.find((entry) => entry.id === this.polylineId);
        if (line && this.dragging.index === (line.points || []).length - 1) {
          this.dragging = null;
          this.finishPolyline();
          return;
        }
      }
      // A rectangle or circle tapped rather than drawn is nothing.
      if (this.drawing && (this.drawing.type === 'rect' || this.drawing.type === 'ellipse')) {
        const box = shapeBox(this.drawing);
        if (box.right - box.left < 0.012 && box.bottom - box.top < 0.012) this.items = this.items.filter((entry) => entry !== this.drawing);
      }
      if (this.drawing || this.dragging || this.erasing) {
        this.drawing = null;
        this.dragging = null;
        this.erasing = false;
        this.eraserPoints = [];
        this.renderLayer();
        this.pushHistory();
        this.emitChange();
      }
    }
    eraseAt(point){
      const before = this.items.length;
      this.items = this.items.filter((item) => !itemIntersectsPoint(item, point));
      return this.items.length !== before;
    }
    eraseBetween(a, b){
      const before = this.items.length;
      this.items = this.items.filter((item) => !itemIntersectsEraserSegment(item, a, b));
      return this.items.length !== before;
    }
    renderLayer(){
      if (!this.layer) return;
      this.items.forEach((item) => this.constrainItem(item));
      const svg = this.layer.querySelector('svg');
      const eraserPath = this.eraserPoints.length > 1
        ? `<path class="fm-photo-markup-path" d="${svgPath(this.eraserPoints)}" style="stroke:rgba(148,163,184,.46);stroke-width:${ERASER_STROKE_WIDTH};stroke-linecap:round;stroke-linejoin:round;pointer-events:none"></path>`
        : '';
      svg.innerHTML = this.items.filter((item) => item.type === 'stroke').map((item) => (
        `<path class="fm-photo-markup-path" data-markup-id="${escapeHtml(item.id)}" d="${svgPath(item.points)}" style="stroke:${escapeHtml(item.color || '#111')};stroke-width:${escapeHtml(String(item.size || 2.2))}"></path>`
      )).join('') + this.items.filter((item) => item.type === 'arrow').map((item) => {
        const parts = arrowParts(item);
        const style = `stroke:${escapeHtml(item.color || '#111')};stroke-width:${escapeHtml(String(item.size || 2.8))}`;
        return Object.values(parts).map((part) => `<line class="fm-photo-markup-arrow" data-markup-id="${escapeHtml(item.id)}" x1="${(part.x1 * 100).toFixed(3)}" y1="${(part.y1 * 100).toFixed(3)}" x2="${(part.x2 * 100).toFixed(3)}" y2="${(part.y2 * 100).toFixed(3)}" style="${style}"></line>`).join('');
      }).join('') + this.items.filter((item) => ['rect', 'ellipse', 'polyline'].includes(item.type)).map((item) => {
        const attrs = `class="fm-photo-markup-path" data-markup-id="${escapeHtml(item.id)}" style="stroke:${escapeHtml(item.color || '#111')};stroke-width:${escapeHtml(String(item.size || 2.2))}"`;
        if (item.type === 'polyline') {
          const points = Array.isArray(item.points) ? item.points : [];
          return `<path ${attrs} d="${svgPath(points.length === 1 ? [points[0], points[0]] : points)}"></path>`;
        }
        const box = shapeBox(item);
        if (item.type === 'rect') return `<rect ${attrs} x="${(box.left * 100).toFixed(3)}" y="${(box.top * 100).toFixed(3)}" width="${((box.right - box.left) * 100).toFixed(3)}" height="${((box.bottom - box.top) * 100).toFixed(3)}"></rect>`;
        return `<ellipse ${attrs} cx="${((box.left + box.right) * 50).toFixed(3)}" cy="${((box.top + box.bottom) * 50).toFixed(3)}" rx="${((box.right - box.left) * 50).toFixed(3)}" ry="${((box.bottom - box.top) * 50).toFixed(3)}"></ellipse>`;
      }).join('') + eraserPath;
      // Every element below is drawn again on each pointer move of a drag. It is born with the classes it ends up
      // with (hovered, controls visible, bar above), and transitions are off while dragging, so nothing animates
      // in again on every frame (GP-238).
      this.layer.classList.toggle('is-dragging', !!(this.dragging || this.creatingText));
      const shownId = this.hoveredTextId || '';
      this.redrawing = true;
      try { this.layer.querySelectorAll('.fm-photo-markup-text,.fm-photo-markup-handle,.fm-photo-markup-text-size,.fm-photo-markup-text-delete,.fm-photo-markup-format,.fm-photo-markup-sticker').forEach((node) => node.remove()); }
      finally { this.redrawing = false; }
      this.items.filter((item) => item.type === 'sticker').forEach((item) => {
        this.layer.insertAdjacentHTML('beforeend', `<div class="fm-photo-markup-sticker" data-markup-id="${escapeHtml(item.id)}" data-markup-handle="sticker-move" style="left:${(Number(item.x || 0) * 100).toFixed(3)}%;top:${(Number(item.y || 0) * 100).toFixed(3)}%;width:${(Number(item.width || 0.12) * 100).toFixed(3)}%;height:${(Number(item.height || 0.12) * 100).toFixed(3)}%">${stickerSvg(item)}</div>`);
      });
      this.items.filter((item) => item.type === 'text').forEach((item) => {
        const metrics = this.textMetrics(item);
        const { width, height } = this.textBoxRenderBox(item);
        const fontSize = Number(item.fontPx) || this.textFontPx(item.size || 1.5, height, metrics.lineCount);
        const padding = this.textPadding(fontSize);
        const heightStyle = height != null ? `height:${(height * 100).toFixed(3)}%;` : '';
        const content = item.html ? sanitizeMarkupHtml(item.html) : escapeMarkupText(item.text || '');
        const placing = this.creatingText?.item?.id === item.id ? ' is-placing' : '';
        const hovered = this.active && shownId && item.id === shownId ? ' is-hovered' : '';
        this.layer.insertAdjacentHTML('beforeend', `<div class="fm-photo-markup-text${placing}${hovered}" data-markup-id="${escapeHtml(item.id)}" contenteditable="true" spellcheck="true" style="left:${(item.x * 100).toFixed(3)}%;top:${(item.y * 100).toFixed(3)}%;width:${(width * 100).toFixed(3)}%;${heightStyle}max-width:${(Math.max(0.12, 0.98 - item.x) * 100).toFixed(3)}%;color:${escapeHtml(item.color || '#111')};font-weight:${item.bold === false ? 400 : 700};font-style:${item.italic ? 'italic' : 'normal'};font-size:${fontSize.toFixed(1)}px;padding:${padding.y.toFixed(1)}px ${padding.x.toFixed(1)}px">${content}</div>`);
      });
      const layerRect = this.layer.getBoundingClientRect();
      this.layer.querySelectorAll('.fm-photo-markup-text').forEach((el) => {
        const item = this.items.find((entry) => entry.id === el.dataset.markupId);
        if (!item || !layerRect.height) return;
        if (item.height != null) return;
        const rect = el.getBoundingClientRect();
        item.height = clamp(rect.height / layerRect.height, 0.03, 0.5);
      });
      this.items.filter((item) => item.type === 'arrow').forEach((item) => {
        this.layer.insertAdjacentHTML('beforeend', `
          <div class="fm-photo-markup-handle" data-markup-id="${escapeHtml(item.id)}" data-markup-handle="arrow-start" style="left:${(Number(item.x1 || 0) * 100).toFixed(3)}%;top:${(Number(item.y1 || 0) * 100).toFixed(3)}%"></div>
          <div class="fm-photo-markup-handle" data-markup-id="${escapeHtml(item.id)}" data-markup-handle="arrow-end" style="left:${(Number(item.x2 || 0) * 100).toFixed(3)}%;top:${(Number(item.y2 || 0) * 100).toFixed(3)}%"></div>
        `);
      });
      const handleHtml = (item, kind, x, y, extra = '') => `<div class="fm-photo-markup-handle${extra}" data-markup-id="${escapeHtml(item.id)}" data-markup-handle="${kind}" style="left:${(Number(x || 0) * 100).toFixed(3)}%;top:${(Number(y || 0) * 100).toFixed(3)}%"></div>`;
      this.items.filter((item) => item.type === 'rect' || item.type === 'ellipse').forEach((item) => {
        this.layer.insertAdjacentHTML('beforeend', handleHtml(item, 'shape-start', item.x1, item.y1) + handleHtml(item, 'shape-end', item.x2, item.y2));
      });
      this.items.filter((item) => item.type === 'polyline').forEach((item) => {
        const points = Array.isArray(item.points) ? item.points : [];
        const drawing = item.id === this.polylineId;
        this.layer.insertAdjacentHTML('beforeend', points.map((point, index) => handleHtml(item, 'joint', point.x, point.y, drawing && index === points.length - 1 ? ' is-last' : '').replace('data-markup-handle="joint"', `data-markup-handle="joint" data-joint="${index}"`)).join(''));
      });
      this.items.filter((item) => item.type === 'text').forEach((item) => {
        const { width, height } = this.textBoxRenderBox(item);
        const shown = shownId && item.id === shownId ? ' text-control-visible' : '';
        const bar = this.formatBarPlacement(item, height, layerRect.height);
        this.layer.insertAdjacentHTML('beforeend', `
          <div class="fm-photo-markup-handle${shown}" data-markup-id="${escapeHtml(item.id)}" data-markup-handle="text-move" style="left:${(Number(item.x || 0) * 100).toFixed(3)}%;top:${(Number(item.y || 0) * 100).toFixed(3)}%"></div>
          <button type="button" class="fm-photo-markup-text-delete${shown}" data-markup-delete data-markup-id="${escapeHtml(item.id)}" aria-label="Delete text box" style="left:${((Number(item.x || 0) + width) * 100).toFixed(3)}%;top:${(Number(item.y || 0) * 100).toFixed(3)}%"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg></button>
          <div class="fm-photo-markup-format${bar.above ? ' is-above' : ''}${shown}" data-markup-format data-markup-id="${escapeHtml(item.id)}" role="toolbar" aria-label="Text formatting" style="left:${bar.left};top:${bar.top}">
            <button type="button" data-text-format="bold" aria-label="Bold" aria-pressed="${item.bold !== false}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h6a3.5 3.5 0 0 1 0 7H7V5Zm0 7h7a3.5 3.5 0 0 1 0 7H7v-7Z"/></svg></button>
            <button type="button" data-text-format="italic" aria-label="Italic" aria-pressed="${!!item.italic}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 5h8M6 19h8M14.5 5l-5 14"/></svg></button>
            <span class="fm-markup-sep" aria-hidden="true"></span>
            <button type="button" data-text-format="colors" aria-label="Text colour" aria-haspopup="true" aria-expanded="false"><span class="fm-markup-swatch" style="background:${escapeHtml(normalizeColor(item.color) || '#111111')}"></span></button>
            <span class="fm-markup-sep" aria-hidden="true"></span>
            <div class="fm-markup-font-size" role="group" aria-label="Text size"><button type="button" data-text-format="smaller" aria-label="Decrease text size"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button><input type="number" data-text-font-size aria-label="Text size" min="8" max="160" step="1" value="${Math.round(Number(item.fontPx)||this.textFontPx(item.size||1.5))}"><button type="button" data-text-format="larger" aria-label="Increase text size"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg></button></div>
            <div class="fm-markup-colors" role="group" aria-label="Text colour">${[...MARKUP_DEFAULT_COLORS, ...markupRecentColors()].map((color) => `<button type="button" data-text-color="${color}" aria-label="${color}" aria-pressed="${color === normalizeColor(item.color)}" style="background:${color}"></button>`).join('')}</div>
          </div>
          <div class="fm-photo-markup-text-size${shown}" data-markup-id="${escapeHtml(item.id)}" data-markup-handle="text-size" aria-hidden="true" style="left:${((Number(item.x || 0) + width) * 100).toFixed(3)}%;top:${((Number(item.y || 0) + height) * 100).toFixed(3)}%"></div>
        `);
      });
      this.showTextControls(this.hoveredTextId);
      this.layer.querySelectorAll('.fm-photo-markup-text').forEach((el) => {
        el.addEventListener('input', () => {
          const item = this.items.find((entry) => entry.id === el.dataset.markupId);
          if (!item) return;
          const previousMetrics = this.textMetrics(item);
          const previousFontSize = Number(item.fontPx) || this.textFontPx(item.size || 1.5, item.height ?? null, previousMetrics.lineCount);
          item.text = editablePlainText(el);
          item.html = sanitizeMarkupHtml(el.innerHTML);
          item.aspect = this.textAspect(item);
          if (item.autoFit !== false) this.fitTextBoxToContent(item, { fontSize: previousFontSize, element: el });
          this.applyTextBoxElement(item, el);
          if (item.autoFit === false && el.scrollHeight > el.clientHeight + 1) {
            const layerHeight = Math.max(1, this.layer?.getBoundingClientRect?.().height || 600);
            item.height = clamp((el.scrollHeight + 2) / layerHeight, Number(item.height) || 0, Math.max(0.02, 0.995 - Number(item.y || 0)));
            this.applyTextBoxElement(item, el);
          }
          this.emitChange();
        });
        el.addEventListener('keydown', (event) => {
          const shortcut = (event.ctrlKey || event.metaKey) && cleanText(event.key).toLowerCase();
          const item = this.items.find((entry) => entry.id === el.dataset.markupId);
          if (shortcut === 'z' && item && !cleanText(item.text)) {
            event.preventDefault();
            this.undo();
            return;
          }
          if ((event.ctrlKey || event.metaKey) && cleanText(event.key).toLowerCase() === 'a') {
            event.preventDefault();
            const range = document.createRange();
            range.selectNodeContents(el);
            const selection = root.getSelection?.();
            selection?.removeAllRanges();
            selection?.addRange(range);
            this.saveTextSelection();
          }
        });
        el.addEventListener('keyup', () => this.saveTextSelection());
        el.addEventListener('mouseup', () => this.saveTextSelection());
        el.addEventListener('blur', () => this.emitChange());
        el.addEventListener('blur', () => this.pushHistory());
      });
    }
  }

  // The shared viewer for photos, videos, PDFs and other files. As a modal it is bounded to a host region (or full
  // screen on a phone); with `host` it renders inline as a carousel (mountMediaCarousel). PDFs are drawn by
  // FirstMatePdf (libraries/pdf-viewer) with its own toolbar and markup dock; the browser's PDF frame is the fallback.
  const VIEWER_STRIP_KEY = 'fm_media_viewer_strip_v1';
  const VIEWER_SIDE_KEY = 'fm_media_viewer_side_v1';
  const DOCUMENT_MARKUP_LAYER = 'document_markup';
  const PDF_VIEWER_SRC = '/libraries/pdf-viewer/firstmate-pdf-viewer.js?v=20261124-gp214';
  const CAROUSEL_COMPACT_WIDTH = 640;
  const STRIP_WINDOW = 160;
  function readPref(key, fallback){
    try { const value = root.localStorage?.getItem(key); return value == null ? fallback : value === '1'; } catch (_) { return fallback; }
  }
  function writePref(key, value){
    try { root.localStorage?.setItem(key, value ? '1' : '0'); } catch (_) {}
  }
  function formatBytes(bytes){
    let value = Number(bytes) || 0;
    if (value <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
  }
  function formatDuration(seconds){
    const total = Math.round(Number(seconds) || 0);
    if (!total || !Number.isFinite(total)) return '';
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function faIcon(value, fallback = 'fa-file-lines'){
    const raw = cleanText(value).split(/\s+/).find((part) => /^fa-[a-z0-9-]+$/.test(part) && !/^fa-(solid|regular|light|brands)$/.test(part)) || '';
    const name = raw || (/^[a-z0-9-]+$/.test(cleanText(value)) && cleanText(value) ? `fa-${cleanText(value)}` : '');
    return /^fa-[a-z0-9-]+$/.test(name) ? name : fallback;
  }
  function itemKey(photo = {}){ return cleanText(photo.media_id || photo.mediaId || photo.id || photo.photo_id || photo.src || photo.url); }
  function fileExtension(photo = {}){
    const name = cleanText(photo.file_name || photo.fileName || photo.name || photo.src || photo.url).split(/[?#]/)[0];
    const match = name.match(/\.([a-z0-9]{2,5})$/i);
    return match ? match[1].toUpperCase() : '';
  }
  function itemMime(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return cleanText(photo.mime_type || photo.mimeType || photo.content_type || photo.contentType || meta.mime_type || meta.content_type).toLowerCase();
  }
  function thumbUrl(photo = {}){
    const kind = mediaKind(photo);
    const id = cleanText(photo.media_id);
    if (id && (kind === 'image' || kind === 'video') && root.PlatformAPI?.media?.thumbnailUrl) return root.PlatformAPI.media.thumbnailUrl(orgId(), id, 320);
    const given = cleanText(photo.thumb || photo.thumbnail_url || photo.thumbnailUrl);
    if (given && !given.startsWith('fm-doc://')) return given;
    return kind === 'image' ? photoUrl(photo, 'original') : '';
  }
  function kindIcon(kind){
    return { image:'fa-image', video:'fa-video', pdf:'fa-file-pdf', audio:'fa-music', document:'fa-file-lines' }[kind] || 'fa-file-lines';
  }
  function kindLabel(kind, photo = {}){
    if (kind === 'image') return (globalThis.PlatformLanguage?.text("markup","m_viewer_kind_photo","Photo") ?? "Photo");
    if (kind === 'video') return (globalThis.PlatformLanguage?.text("markup","m_viewer_kind_video","Video") ?? "Video");
    if (kind === 'pdf') return 'PDF';
    if (kind === 'audio') return (globalThis.PlatformLanguage?.text("markup","m_viewer_kind_audio","Audio") ?? "Audio");
    return fileExtension(photo) || (globalThis.PlatformLanguage?.text("markup","m_viewer_kind_document","Document") ?? "Document");
  }
  function pagesFromLayer(result){
    const data = result?.layer?.data || result?.data || {};
    return data.pages && typeof data.pages === 'object' && !Array.isArray(data.pages) ? data.pages : {};
  }
  async function shortHash(value){
    const raw = String(value ?? '');
    try {
      const bytes = await root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      return [...new Uint8Array(bytes)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (_) {
      let hash = 2166136261;
      for (let i = 0; i < raw.length; i += 1) { hash ^= raw.charCodeAt(i); hash = Math.imul(hash, 16777619); }
      return (hash >>> 0).toString(16).padStart(8, '0');
    }
  }
  // The project document markup key ([a-z0-9_:.-]{1,100}). A generated report keeps one id across re-runs
  // ("customer_report_pdf"), so its key adds a hash of the file it points at and when it was produced: a
  // re-measured report starts clean instead of inheriting markup drawn on the old one.
  async function documentMarkupKey(photo = {}){
    const doc = photo.__document && typeof photo.__document === 'object' ? photo.__document : photo;
    const id = cleanText(doc.id || photo.id || photo.doc_id || photo.document_id);
    const slug = id.toLowerCase().replace(/[^a-z0-9_:.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
    const meta = doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {};
    const generated = !!doc.special || /report/.test(cleanText(doc.source || meta.source).toLowerCase());
    const url = cleanText(doc.url || doc.href || photo.url || photo.src);
    if (slug && !generated && slug === id.toLowerCase()) return slug;
    let path = url;
    try { const parsed = new URL(url, root.location?.href); path = `${parsed.pathname}${parsed.search}`; } catch (_) {}
    if (!slug && !path) return '';
    const identity = [path, cleanText(doc.report_id || doc.order_id || meta.report_id || meta.order_id), cleanText(doc.uploaded_at || doc.created_at || meta.created_at)].join('|');
    return `${slug || 'document'}:${await shortHash(generated ? identity : id)}`.slice(0, 100);
  }
  function errorStatus(error){ return Number(error?.status || error?.statusCode || error?.response?.status) || 0; }

  function documentMarkupStore(photo = {}, options = {}){
    const oid = cleanText(options.orgId) || orgId();
    const mediaId = cleanText(photo.media_id || photo.mediaId);
    const media = root.PlatformAPI?.media;
    const state = { mode: 'saved' };
    const setMode = (mode) => {
      if (state.mode === mode) return;
      state.mode = mode;
      if (typeof options.onMode === 'function') options.onMode(state);
    };
    // Tells the page a document's markup was saved, so a cover drawn from it (the Docs gallery) can redraw.
    const announce = (pages) => {
      try {
        root.dispatchEvent(new CustomEvent('fm:document-markup-saved', { detail: {
          id: cleanText(photo.id),
          documentId: cleanText(photo.__document?.id),
          mediaId,
          pages: pages || {}
        } }));
      } catch (_) {}
    };
    if (oid && mediaId && media?.getMarkup && media?.saveMarkup) {
      return {
        state,
        load: async () => pagesFromLayer(await media.getMarkup(oid, mediaId, DOCUMENT_MARKUP_LAYER).catch(() => null)),
        save: async (pages) => {
          try {
            const result = await media.saveMarkup(oid, mediaId, DOCUMENT_MARKUP_LAYER, { schema: 1, pages: pages || {} }, {
              source: 'document_markup',
              updated_by_name: userName(),
              updated_by_email: userEmail()
            });
            announce(pages);
            return result;
          } catch (error) {
            if (errorStatus(error) === 403) { setMode('readonly'); return null; }
            throw error;
          }
        }
      };
    }
    const api = root.PlatformAPI?.projectDocumentMarkup;
    const projectId = cleanText(options.projectId);
    if (oid && projectId && typeof api?.get === 'function' && typeof api?.save === 'function') {
      const keyPromise = documentMarkupKey(photo);
      let revision = null;
      const readLatest = async () => {
        const result = await api.get(oid, projectId, await keyPromise);
        revision = Number.isInteger(result?.layer?.revision) ? result.layer.revision : null;
        return result;
      };
      return {
        state,
        load: async () => {
          if (!(await keyPromise)) { setMode('unsaved'); return {}; }
          try { return pagesFromLayer(await readLatest()); }
          catch (error) {
            const status = errorStatus(error);
            if (status === 404 || status === 405 || status === 501) setMode('unsaved');
            else if (status === 403) setMode('readonly');
            return {};
          }
        },
        save: async (pages) => {
          if (state.mode !== 'saved') return null;
          const key = await keyPromise;
          const data = { schema: 1, pages: pages || {} };
          const write = () => api.save(oid, projectId, key, data, Number.isInteger(revision) ? { expected_revision: revision } : {});
          try {
            let result;
            try { result = await write(); }
            catch (error) {
              // Someone else saved since this copy loaded: take their revision and write this page set once.
              if (errorStatus(error) !== 409) throw error;
              await readLatest();
              result = await write();
            }
            if (Number.isInteger(result?.layer?.revision)) revision = result.layer.revision;
            announce(pages);
            return result;
          } catch (error) {
            const status = errorStatus(error);
            if (status === 403) { setMode('readonly'); return null; }
            if (status === 404 || status === 405) { setMode('unsaved'); return null; }
            console.warn('Could not save document markup', error);
            throw error;
          }
        }
      };
    }
    state.mode = 'unsaved';
    return { state, load: async () => ({}), save: async () => null };
  }
  // The saved markup of a document's pages ({ "1": [item, ...] }), read from where the viewer keeps it.
  // options: projectId (or project) for a project document that is not a media file, orgId.
  async function loadDocumentMarkupPages(photo = {}, options = {}){
    const project = options.project && typeof options.project === 'object' ? options.project : null;
    const projectId = cleanText(options.projectId) || cleanText(project && (root.Portal?.routeState?.projectId?.(project) || project.platform_project_id || project.base_project_id || project.project_id || project.id));
    try { return (await documentMarkupStore(photo, { projectId, orgId: options.orgId }).load()) || {}; }
    catch (_) { return {}; }
  }
  // The element last pressed, so a viewer opened by tapping a tile can grow out of that tile (GP-261).
  let lastPress = null;
  if (typeof document !== 'undefined') document.addEventListener('pointerdown', (event) => { lastPress = { target: event.target, at: Date.now() }; }, { capture: true, passive: true });
  function reducedMotion(){ return !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; }

  // GP-270: the app's status and navigation bars sit outside the page; while a black full-screen screen is up they are
  // held black too (PhoneFeatures lives in the top page). Returns the release function, or null outside the app.
  function holdDarkSystemBars(){
    let features = null;
    try { features = root.top?.PhoneFeatures || null; } catch (_) {}
    try { return (features || root.PhoneFeatures)?.darkSystemBars?.({ owner: root }) || null; } catch (_) { return null; }
  }

  class MediaViewer {
    constructor(options = {}){
      this.photos = Array.isArray(options.photos) ? options.photos.slice() : [];
      this.index = clamp(Number(options.index || 0), 0, Math.max(0, this.photos.length - 1));
      this.project = options.project || {};
      this.onClose = options.onClose;
      this.onChange = options.onChange;
      this.onOpenProject = options.onOpenProject;
      this.onDeletePhoto = options.onDeletePhoto;
      this.onTagsChange = options.onTagsChange;
      this.onVideoEdit = options.onVideoEdit;
      this.onVideoSaved = options.onVideoSaved;
      this.onPhotoEdited = options.onPhotoEdited;
      this.onRename = options.onRename;
      this.canDelete = options.canDelete;
      // FirstMatePhotoViewer (view-kinds/photo-viewer.js): grows out of its tile on every size and goes with a drag down;
      // no wrapping round at the ends, and no count while more photos may follow (`unended`).
      this.grow = options.grow === true;
      this.loop = options.loop !== false;
      this.unended = options.unended === true;
      this.actions = Array.isArray(options.actions) ? options.actions : [];
      this.indicators = Array.isArray(options.indicators) ? options.indicators : [];
      this.boundsTarget = options.boundsTarget || null;
      this.host = options.host && typeof options.host === 'object' && options.host.nodeType === 1 ? options.host : null;
      this.inline = !!this.host;
      this.embedded = options.embedded === true || this.inline;
      this.projectLinkEnabled = options.projectLinkEnabled !== false;
      this.itemNoun = cleanText(options.itemNoun || 'photo');
      this.collectionNoun = cleanText(options.collectionNoun || (this.itemNoun === 'photo' ? 'photos' : `${this.itemNoun}s`));
      this.title = cleanText(options.title);
      this.toolbar = Array.isArray(options.toolbar) ? options.toolbar.filter(Boolean) : [];
      this.emptyState = options.emptyState && typeof options.emptyState === 'object' ? options.emptyState : null;
      this.renderItem = typeof options.renderItem === 'function' ? options.renderItem : null;
      this.detailsSection = typeof options.details === 'function' ? options.details : null;
      this.canRenameOption = typeof options.canRename === 'function' ? options.canRename : null;
      this.stripOn = this.inline ? true : readPref(VIEWER_STRIP_KEY, true);
      this.sideOpen = this.inline ? options.details !== false : readPref(VIEWER_SIDE_KEY, true);
      this.compact = false;
      this.showToken = 0;
      this.comments = [];
      this.mentions = null;
      this.modalHandle = null;
      this.markupSaveTimer = 0;
      this.pendingMarkupSave = null;
      this.markupSavePromise = Promise.resolve();
      this.pdf = null;
      this.mediaFacts = {};
      this.openOrigin = this.host ? null : this.resolveOrigin(options.origin);
      injectStyles();
      this.renderShell();
      this.show(this.index);
      this.playOpenZoom();
    }
    // Where the viewer was opened from: options.origin (an element or a rect), else the tile pressed a moment ago.
    // Its image, already on screen, stands in for the photo until the full one has loaded.
    resolveOrigin(given){
      let el = given && given.nodeType === 1 ? given : null;
      const givenRect = !el && given && Number.isFinite(Number(given.width)) ? given : null;
      if (!el && !givenRect && lastPress && Date.now() - lastPress.at < 1500) el = lastPress.target?.closest?.('button,a,[role="button"],[data-photo-feed-id]') || lastPress.target;
      if (el?.closest?.('.fm-photo-modal')) return null;
      let img = el ? (el.tagName === 'IMG' ? el : el.querySelector?.('img')) : null;
      if (img && !(img.complete && img.naturalWidth)) img = null;
      const box = (img || el)?.getBoundingClientRect?.() || givenRect;
      if (!box || box.width < 24 || box.height < 24) return null;
      const style = img || el ? root.getComputedStyle?.(img || el) : null;
      return {
        index: this.index,
        rect: { left: box.left, top: box.top, width: box.width, height: box.height },
        src: img ? cleanText(img.currentSrc || img.src) : '',
        aspect: img?.naturalWidth && img?.naturalHeight ? img.naturalWidth / img.naturalHeight : 0,
        radius: parseFloat(style?.borderTopLeftRadius) || 0
      };
    }
    // On a phone the photo grows out of the tile it was opened from while the black backdrop fades in.
    playOpenZoom(){
      const origin = this.openOrigin;
      this.openOrigin = null;
      if (!origin || !this.el || (!this.mobile && !this.grow) || this.inline || reducedMotion() || origin.index !== this.index || mediaKind(this.current()) !== 'image') return;
      const img = this.el.querySelector('[data-photo-img]');
      const placeholder = this.el.querySelector('[data-photo-placeholder]');
      const loading = this.el.classList.contains('image-loading') && placeholder && !placeholder.hidden;
      const target = loading ? placeholder : img;
      if (!target?.animate || (!loading && !(img.complete && img.naturalWidth))) return;
      this.updateBounds();
      const E = target.getBoundingClientRect();
      if (!E.width || !E.height) return;
      let F = { left: E.left, top: E.top, width: E.width, height: E.height };
      if (loading) {
        const aspect = origin.aspect || origin.rect.width / Math.max(1, origin.rect.height);
        const width = Math.min(E.width, E.height * aspect), height = width / aspect;
        F = { left: E.left + (E.width - width) / 2, top: E.top + (E.height - height) / 2, width, height };
      }
      const T = origin.rect;
      const scale = Math.max(T.width / F.width, T.height / F.height);
      const cx = F.left + F.width / 2 - E.left, cy = F.top + F.height / 2 - E.top;
      const tx = T.left + T.width / 2 - E.left - scale * cx, ty = T.top + T.height / 2 - E.top - scale * cy;
      const vw = Math.min(F.width, T.width / scale), vh = Math.min(F.height, T.height / scale);
      const cl = cx - vw / 2, ct = cy - vh / 2;
      const fl = F.left - E.left, ft = F.top - E.top;
      const px = (value) => `${Math.max(0, value).toFixed(2)}px`;
      const from = { transform: `translate(${tx.toFixed(2)}px,${ty.toFixed(2)}px) scale(${scale.toFixed(4)})`, clipPath: `inset(${px(ct)} ${px(E.width - cl - vw)} ${px(E.height - ct - vh)} ${px(cl)} round ${px(origin.radius / scale)})` };
      const to = { transform: 'translate(0px,0px) scale(1)', clipPath: `inset(${px(ft)} ${px(E.width - fl - F.width)} ${px(E.height - ft - F.height)} ${px(fl)} round 0px)` };
      if (loading) { from.filter = 'blur(0px)'; to.filter = 'blur(8px)'; }
      target.style.transformOrigin = '0 0';
      this.el.classList.add('zoom-opening');
      this.zoomingIn = true;
      const done = () => {
        target.style.transformOrigin = '';
        this.zoomingIn = false;
        // The viewer's own fade-in must not start again when the class goes.
        if (this.el) this.el.style.animation = 'none';
        this.el?.classList.remove('zoom-opening');
        if (this.revealAfterZoom) { this.revealAfterZoom = false; this.onImageLoaded(); }
      };
      try { target.animate([from, to], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished.then(done, done); }
      catch (_) { done(); }
    }
    startImageLoading(photo, url){
      const placeholder = this.el?.querySelector?.('[data-photo-placeholder]');
      this.el?.classList.add('image-loading');
      if (!placeholder) return;
      clearTimeout(this.placeholderTimer);
      const fromTile = this.openOrigin?.index === this.index ? this.openOrigin.src : '';
      const thumb = fromTile || thumbUrl(photo);
      if (thumb && thumb !== url) {
        placeholder.classList.remove('is-done');
        if (placeholder.getAttribute('src') !== thumb) placeholder.src = thumb;
        placeholder.hidden = false;
      } else {
        placeholder.hidden = true;
        placeholder.removeAttribute('src');
      }
    }
    // The full image is in: it fades in over the blurred thumbnail, which then goes.
    endImageLoading(immediate = false){
      this.el?.classList.remove('image-loading');
      const placeholder = this.el?.querySelector?.('[data-photo-placeholder]');
      if (!placeholder || placeholder.hidden) return;
      clearTimeout(this.placeholderTimer);
      if (immediate || reducedMotion()) { placeholder.hidden = true; return; }
      placeholder.classList.add('is-done');
      this.placeholderTimer = setTimeout(() => { if (placeholder.classList.contains('is-done')) placeholder.hidden = true; }, 340);
    }
    // The photos either side load while this one is looked at, so paging shows them at once.
    prefetchNeighbours(){
      const n = this.photos.length;
      if (n < 2 || this.closed) return;
      this.prefetched = this.prefetched || new Set();
      this.prefetchImages = this.prefetchImages || [];
      [this.index + 1, this.index - 1].forEach((i) => {
        const photo = this.loop ? this.photos[(i % n + n) % n] : this.photos[i];
        if (!photo || mediaKind(photo) !== 'image' || this.customRenderer(photo, 'image', photoUrl(photo, 'original'))) return;
        [thumbUrl(photo), photoUrl(photo, 'original')].forEach((src) => {
          if (!src || this.prefetched.has(src) || this.prefetched.size > 80) return;
          this.prefetched.add(src);
          const image = new Image();
          image.decoding = 'async';
          image.src = src;
          this.prefetchImages = [...this.prefetchImages.slice(-5), image];
        });
      });
    }
    current(){ return this.photos[this.index] || {}; }
    counter(){ return this.photos.length > 1 && !this.unended ? `${this.index + 1} / ${this.photos.length}` : ''; }
    markEnds(){
      this.el.classList.toggle('at-first', !this.loop && this.index === 0);
      this.el.classList.toggle('at-last', !this.loop && this.index === this.photos.length - 1);
    }
    currentProject(){
      const photo = this.current();
      return (photo.__project && typeof photo.__project === 'object') ? photo.__project : (this.project || {});
    }
    // The phone viewer is black edge to edge: so are the app's bars while it is open (GP-270).
    setDarkBars(dark){
      if (!!dark === !!this.barsDark) return;
      this.barsDark = !!dark;
      if (dark) this.releaseBars = holdDarkSystemBars();
      else { this.releaseBars?.(); this.releaseBars = null; }
    }
    close(){
      if (this.closed) return;
      this.closed = true;
      this.setDarkBars(false);
      this.flushMarkupSave();
      this.modalHandle?.unregister?.();
      this.modalHandle = null;
      this.teardownPdf();
      this.teardownCustom();
      this.markup?.destroy?.();
      this.mentions?.destroy?.();
      this.commentsClosed=true;
      for(const workspace of this.commentWorkspaces?.values() || [])workspace.handle.destroy();
      this.commentWorkspaces?.clear();
      this.layoutObserver?.disconnect?.();
      this.layoutObserver = null;
      this.hostObserver?.disconnect?.();
      this.hostObserver = null;
      if (this.layoutFrame) cancelAnimationFrame(this.layoutFrame);
      if (this.layoutSettleTimer) clearTimeout(this.layoutSettleTimer);
      this.el?.querySelector?.('[data-photo-video]')?.pause?.();
      this.el?.remove();
      window.removeEventListener('keydown', this.keyHandler);
      this.mobileQuery?.removeEventListener?.('change', this.mobileChange);
      window.removeEventListener('resize', this.boundResize);
      root.visualViewport?.removeEventListener?.('resize', this.boundResize);
      document.removeEventListener('fullscreenchange', this.boundResize);
      document.removeEventListener('transitionend', this.boundTransitionEnd, true);
      window.removeEventListener('mousedown', this.boundOutsideDown, true);
      window.removeEventListener('mouseup', this.boundOutsideUp, true);
      window.removeEventListener('pointerdown', this.boundMenuOutside, true);
      window.removeEventListener('fm:project-notes:refreshed', this.boundCommentsRefreshed);
      document.removeEventListener('visibilitychange', this.boundMarkupFlush);
      window.removeEventListener('pagehide', this.boundMarkupFlush);
      if (typeof this.onClose === 'function') this.onClose();
    }
    scheduleMarkupSave(photo = {}, items = []){
      const mediaId = cleanText(photo.media_id);
      if (!mediaId || isVideoMedia(photo)) return;
      this.pendingMarkupSave = {
        orgId: orgId(),
        mediaId,
        items: JSON.parse(JSON.stringify(Array.isArray(items) ? items : []))
      };
      clearTimeout(this.markupSaveTimer);
      this.markupSaveTimer = setTimeout(() => this.flushMarkupSave(), 260);
    }
    flushMarkupSave(){
      clearTimeout(this.markupSaveTimer);
      this.markupSaveTimer = 0;
      const pending = this.pendingMarkupSave;
      this.pendingMarkupSave = null;
      if (!pending?.orgId || !pending?.mediaId) return this.markupSavePromise;
      this.markupSavePromise = this.markupSavePromise
        .catch(() => null)
        .then(() => saveMarkup(pending.orgId, pending.mediaId, pending.items));
      return this.markupSavePromise;
    }
    mediaDisplayName(photo = this.current()){
      return cleanText(photo.label || photo.name || photo.alt || photo.title || photo.file_name || photo.fileName);
    }
    // A photo or video is told by who added it and when, not by its name: the side panel has no name heading and the name
    // waits in its details (GP-499).
    namedInFacts(photo = this.current()){
      const kind = mediaKind(photo);
      return kind === 'image' || kind === 'video';
    }
    // One still called by the file it was uploaded as ("IMG_2041.jpg") is titled by what it is; a name someone gave it
    // stays the header's title.
    nameIsFileName(photo = this.current()){
      if (!this.namedInFacts(photo)) return false;
      const name = this.mediaDisplayName(photo);
      if (!name) return false;
      const file = cleanText(photo.file_name || photo.fileName || photo.metadata?.file_name || photo.metadata?.original_name);
      return name === file || /\.(?=[a-z0-9]*[a-z])[a-z0-9]{2,5}$/i.test(name);
    }
    nounFor(photo = this.current()){
      if (this.itemNoun !== 'photo') return this.itemNoun;
      const kind = mediaKind(photo);
      if (kind === 'video') return 'video';
      if (kind === 'image') return 'photo';
      return 'document';
    }
    canRename(photo = this.current()){
      if (this.canRenameOption) {
        let allowed = false;
        try { allowed = this.canRenameOption({ photo, project: this.currentProject(), viewer: this }) !== false; } catch (_) { allowed = false; }
        if (!allowed) return false;
      }
      if (typeof this.onRename === 'function') return true;
      return !!cleanText(photo.media_id || photo.mediaId) && typeof root.PlatformAPI?.media?.rename === 'function';
    }
    async renameCurrent(){
      const photo = this.current();
      const project = this.currentProject();
      if (typeof this.onRename === 'function') return this.onRename({ photo, project, viewer: this });
      const mediaId = cleanText(photo.media_id || photo.mediaId || photo.id);
      if (!mediaId || typeof root.PlatformAPI?.media?.rename !== 'function') {
        await (root.PlatformUI?.alert?.((globalThis.PlatformLanguage?.text("markup","m_30eddb404541fc","This item cannot be renamed.") ?? "This item cannot be renamed."), { title: (globalThis.PlatformLanguage?.text("markup","m_abcfa0ca6c43d1","Rename unavailable") ?? "Rename unavailable") }) || Promise.resolve());
        return;
      }
      // The side panel renames in place; a phone (or a collapsed panel) asks in a dialog.
      if (!this.mobile && !this.el.classList.contains('side-collapsed') && !this.el.classList.contains('is-narrow') && !this.namedInFacts(photo)) {
        this.startInlineRename();
        return;
      }
      const current = this.mediaDisplayName(photo);
      const entered = await (root.PlatformUI?.prompt?.(((v0) => globalThis.PlatformLanguage?.text("markup","m_7df4ce03bd425a",`Rename this ${v0}`,{v0}) ?? `Rename this ${v0}`)(this.itemNoun), current, {
        title: (globalThis.PlatformLanguage?.text("markup","m_e32e6dab52dcf9","Rename") ?? "Rename"),
        okLabel: 'Save'
      }) ?? Promise.resolve(root.prompt(((v0) => globalThis.PlatformLanguage?.text("markup","m_7df4ce03bd425a",`Rename this ${v0}`,{v0}) ?? `Rename this ${v0}`)(this.itemNoun), current)));
      await this.commitRename(entered);
    }
    async commitRename(entered){
      const photo = this.current();
      const project = this.currentProject();
      const mediaId = cleanText(photo.media_id || photo.mediaId || photo.id);
      const current = this.mediaDisplayName(photo);
      const name = cleanText(entered);
      if (!name || name === current || !mediaId) return;
      try {
        const result = await root.PlatformAPI.media.rename(orgId(), mediaId, name);
        const saved = result?.media && typeof result.media === 'object' ? result.media : {};
        const savedName = cleanText(saved.label || name);
        photo.label = savedName;
        photo.name = savedName;
        photo.alt = savedName;
        photo.file_name = cleanText(saved.file_name) || photo.file_name;
        if (this.current() === photo) this.renderTitles(photo);
        root.dispatchEvent(new CustomEvent('fm:media-renamed', {
          detail: { mediaId, name: savedName, fileName: cleanText(photo.file_name), projectId: this.currentProjectId(project) }
        }));
        root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("markup","m_3f6db6da5ea0aa","Renamed") ?? "Renamed"), ((v0) => globalThis.PlatformLanguage?.text("markup","m_d3b2c48f2159dd",`Now called "${v0}".`,{v0}) ?? `Now called "${v0}".`)(savedName), true);
      } catch (error) {
        await (root.PlatformUI?.alert?.(error?.message || 'Could not rename this item.', { title: (globalThis.PlatformLanguage?.text("markup","m_a9069725fd09b3","Rename failed") ?? "Rename failed") }) || Promise.resolve());
      }
    }
    startInlineRename(){
      const photo = this.current();
      if (!this.canRename(photo)) return;
      if (typeof this.onRename === 'function') { this.renameCurrent(); return; }
      const heading = this.el.querySelector('[data-photo-side-title]');
      if (!heading || heading.querySelector('input')) return;
      const current = this.mediaDisplayName(photo);
      const input = document.createElement('input');
      input.className = 'fmv-rename-input';
      input.value = current;
      input.maxLength = 160;
      input.setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("markup","m_7df4ce03bd425a",`Rename this ${v0}`,{v0}) ?? `Rename this ${v0}`)(this.nounFor(photo)));
      heading.replaceChildren(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const value = input.value;
        this.renderTitles(photo);
        if (save && this.current() === photo) await this.commitRename(value);
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
        event.stopPropagation();
      });
      input.addEventListener('blur', () => finish(true));
    }
    currentProjectId(project = this.currentProject()){
      return cleanText(
        root.Portal?.routeState?.projectId?.(project)
        || project?.platform_project_id
        || project?.base_project_id
        || project?.project_id
        || project?.id
      );
    }
    openVideoEditor(){
      const photo = this.current();
      const project = this.currentProject();
      if (!isVideoMedia(photo)) return;
      if (typeof this.onVideoEdit === 'function') return this.onVideoEdit({ photo, project, viewer: this });
      const editor = root.FirstMateVideoEditor;
      const src = photoUrl(photo, 'original');
      if (!editor?.open || !src) return;
      this.el?.querySelector?.('[data-photo-video]')?.pause?.();
      editor.open({
        src,
        title: photo.label || photo.name || project.title || (globalThis.PlatformLanguage?.text("markup","m_542847040350bb","Edit Video") ?? "Edit Video"),
        fileName: photo.file_name || photo.fileName || photo.label || photo.name || 'video',
        onSave: (file, meta) => this.saveEditedVideo(file, meta)
      });
    }
    // GP-259: crop, rotate and adjust the photo on screen (the markup More sheet). The original stays; the edited copy is
    // saved beside it, with the photo's markup moved onto it, and shown in its place.
    editPhoto(tool = 'crop'){
      const photo = this.current();
      if (!photo || isVideoMedia(photo) || mediaKind(photo) !== 'image') return;
      this.flushMarkupSave();
      const shown = this.el?.querySelector?.('[data-photo-img]');
      const previewSrc = cleanText(shown?.currentSrc || shown?.src) || photoUrl(photo, 'original');
      openPhotoEditor({
        tool,
        src: photoUrl(photo, 'original') || previewSrc,
        previewSrc,
        fileName: photo.file_name || photo.fileName || photo.label || 'photo',
        items: this.markup?.cloneItems ? this.markup.cloneItems() : [],
        onSave: (file, edits, items) => this.saveEditedPhoto(file, edits, items)
      });
    }
    async saveEditedPhoto(file, edits = {}, items = []){
      const photo = this.current();
      const project = this.currentProject();
      if (typeof this.onPhotoEdited === 'function') return this.onPhotoEdited({ file, edits, items, photo, project, viewer: this });
      const oid = orgId();
      const api = root.PlatformAPI;
      try {
        if (!oid || !api) throw new Error('Saving edited photos is not available here.');
        const projectId = this.currentProjectId(project);
        const mediaMetadata = { edited_from_media_id: cleanText(photo.media_id), photo_edits: edits, ...(photo.metadata?.capture ? { capture: photo.metadata.capture } : {}) };
        let saved = null;
        if (projectId && api.projectMedia?.uploadMedia) {
          const result = await api.projectMedia.uploadMedia(oid, projectId, project, file, { source: 'photo_editor_save', label: file.name, thumbnails: true, mediaMetadata });
          saved = result?.photo || null;
        } else if (api.media?.upload) {
          const upload = await api.media.upload(oid, file, { thumbnails: true, metadata: { media_type: 'image', mime_type: file.type, source: 'photo_editor_save', ...mediaMetadata } });
          saved = { ...(api.media.referenceFromUpload?.(upload) || {}), media_type: 'image', mime_type: file.type, label: file.name };
        }
        if (!saved) throw new Error('Could not save the edited photo.');
        if (photo.__project && typeof photo.__project === 'object') saved.__project = photo.__project;
        const mediaId = cleanText(saved.media_id || saved.id);
        if (items.length && mediaId) await saveMarkup(oid, mediaId, items).catch(() => null);
        this.photos.splice(this.index + 1, 0, saved);
        root.dispatchEvent(new CustomEvent('fm:media-photo-edited', { detail: { projectId, mediaId, sourceMediaId: cleanText(photo.media_id), photo: saved } }));
        root.Portal?.ui?.showToast?.(markupText('m_edit_saved', 'Photo saved'), markupText('m_edit_saved_text', 'The edited photo is next to the original.'), true);
        if (!this.closed) await this.show(this.index + 1);
        return saved;
      } catch (error) {
        root.Portal?.ui?.showToast?.(markupText('m_edit_failed', 'Photo not saved'), error?.message || '', false);
        throw error;
      }
    }
    async saveEditedVideo(file, meta = {}){
      const photo = this.current();
      const project = this.currentProject();
      if (typeof this.onVideoSaved === 'function') {
        return this.onVideoSaved({ file, meta, photo, project, viewer: this });
      }
      const oid = orgId();
      const api = root.PlatformAPI;
      if (!oid || !api) throw new Error('Saving edited videos is not available here.');
      const projectId = this.currentProjectId(project);
      let saved = null;
      if (projectId && api.projectMedia?.uploadMedia) {
        const result = await api.projectMedia.uploadMedia(oid, projectId, project, file, {
          source: 'video_editor_save',
          label: file.name,
          mediaMetadata: { edited_from_media_id: cleanText(photo.media_id), video_edits: meta.edits || {} }
        });
        saved = result?.photo || null;
      } else if (api.media?.upload) {
        const upload = await api.media.upload(oid, file, {
          thumbnails: true,
          metadata: {
            media_type: 'video',
            mime_type: file.type || '',
            source: 'video_editor_save',
            edited_from_media_id: cleanText(photo.media_id)
          }
        });
        const reference = api.media.referenceFromUpload?.(upload) || {};
        saved = { ...reference, media_type: 'video', mime_type: file.type || '', label: file.name };
      }
      if (!saved) throw new Error('Could not save the edited video.');
      if (photo.__project && typeof photo.__project === 'object') saved.__project = photo.__project;
      this.photos.splice(this.index + 1, 0, saved);
      root.dispatchEvent(new CustomEvent('fm:media-video-saved', {
        detail: {
          projectId,
          mediaId: cleanText(saved.media_id || saved.id),
          sourceMediaId: cleanText(photo.media_id),
          photo: saved
        }
      }));
      root.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("markup","m_676e32fd36c9d4","Video saved") ?? "Video saved"), (globalThis.PlatformLanguage?.text("markup","m_7e15a23a685ec9","Your edited clip was added to this project.") ?? "Your edited clip was added to this project."), true);
      await this.show(this.index + 1);
      return saved;
    }
    // Files the browser can show in a frame. Anything else gets the "open the original" card instead of a frame
    // that would download it.
    canFramePreview(photo = {}, kind = mediaKind(photo)){
      if (kind === 'pdf') return true;
      const mime = itemMime(photo);
      if (mime.startsWith('text/') || /^(?:application\/(?:json|xml|[\w.-]+\+(?:json|xml))|image\/svg\+xml)$/.test(mime)) return true;
      return ['TXT', 'CSV', 'HTML', 'HTM', 'JSON', 'XML', 'MD', 'SVG', 'LOG'].includes(fileExtension(photo));
    }
    async show(index){
      if (!this.el || this.closed) return;
      if (!this.photos.length) { this.renderEmpty(); return; }
      this.el.classList.remove('is-empty');
      const asked = Number(index) || 0;
      if (!this.loop && this.showToken && (asked < 0 || asked >= this.photos.length)) return;
      this.index = (asked % this.photos.length + this.photos.length) % this.photos.length;
      const token = ++this.showToken;
      const photo = this.current();
      const project = this.currentProject();
      const img = this.el.querySelector('[data-photo-img]');
      const video = this.el.querySelector('[data-photo-video]');
      const frame = this.el.querySelector('[data-media-frame]');
      const audio = this.el.querySelector('[data-media-audio]');
      const fallback = this.el.querySelector('[data-media-fallback]');
      const empty = this.el.querySelector('[data-media-empty]');
      if (empty) empty.hidden = true;
      const kind = mediaKind(photo);
      const url = photoUrl(photo, 'original');
      // A caller-drawn item (item.render, or options.renderItem for what the viewer cannot show itself).
      const custom = this.customRenderer(photo, kind, url);
      const isVideo = !custom && kind === 'video';
      const isImage = !custom && kind === 'image';
      this.mediaFacts = {};
      this.teardownPdf();
      this.teardownCustom();
      if (img) {
        img.hidden = !isImage;
        if (isImage) {
          if (img.getAttribute('src') !== url) {
            img.classList.add('is-loading');
            img.src = url;
            if (!(img.complete && img.naturalWidth)) this.startImageLoading(photo, url);
          }
          img.alt = this.mediaDisplayName(photo);
          if (img.complete && img.naturalWidth) this.onImageLoaded();
        } else {
          img.removeAttribute('src');
          img.classList.remove('is-loading');
          this.endImageLoading(true);
        }
      }
      if (video) {
        video.hidden = !isVideo;
        if (isVideo) {
          video.src = url;
          video.autoplay = true;
          video.load?.();
          const playVideo = () => video.play?.().catch(() => null);
          if (video.readyState >= 2) window.setTimeout(playVideo, 0);
          else video.addEventListener('canplay', playVideo, { once: true });
        } else {
          video.pause?.();
          video.removeAttribute('src');
          video.autoplay = false;
          video.load?.();
        }
      }
      // PDFs mount FirstMatePdf below; the frame is for other previewable files and the PDF fallback.
      const useFrame = !custom && (kind === 'pdf' || kind === 'document') && kind !== 'pdf' && !!url && this.canFramePreview(photo, kind);
      if (frame) {
        frame.hidden = !useFrame;
        if (useFrame) frame.src = url;
        else frame.removeAttribute('src');
      }
      if (audio) {
        audio.hidden = custom || kind !== 'audio';
        if (!custom && kind === 'audio') {
          audio.src = url;
          audio.load?.();
        } else {
          audio.pause?.();
          audio.removeAttribute('src');
          audio.load?.();
        }
      }
      if (fallback) {
        fallback.hidden = !!custom || ['image', 'video', 'audio', 'pdf'].includes(kind) || useFrame;
        fallback.style.setProperty('--fmv-icon', cleanText(photo.color || photo.__document?.color) || '#475467');
        fallback.querySelector('[data-media-fallback-icon]').className = `fas ${faIcon(photo.icon || photo.__document?.icon, kindIcon(kind))}`;
        fallback.querySelector('[data-media-fallback-title]').textContent = this.mediaDisplayName(photo) || `This ${this.nounFor(photo)}`;
        const link = fallback.querySelector('[data-media-fallback-open]');
        if (link) {
          link.hidden = !url;
          link.href = url || '#';
        }
      }
      for (const name of ['image', 'video', 'pdf', 'audio', 'document']) this.el.classList.toggle(`${name}-active`, !custom && kind === name);
      this.el.classList.toggle('custom-active', !!custom);
      this.el.classList.toggle('video-active', isVideo);
      this.el.classList.toggle('non-image-active', !isImage);
      this.el.classList.toggle('flat-active', !isImage && !isVideo);
      this.el.classList.toggle('is-single', this.photos.length < 2);
      this.markEnds();
      if (custom) this.mountCustom(photo, custom);
      else if (kind === 'pdf' && url) this.mountPdf(photo, url, token);
      this.refreshDownloadButtons();
      const deleteButton = this.el.querySelector('[data-photo-delete]');
      if (deleteButton) {
        deleteButton.hidden = typeof this.onDeletePhoto !== 'function' || (this.canDelete !== undefined && (typeof this.canDelete === 'function'
          ? this.canDelete({ photo, project, viewer:this }) === false
          : this.canDelete === false));
      }
      this.refreshActions();
      this.refreshIndicators();
      this.renderDetails();
      requestAnimationFrame(() => this.updateMarkupLayerBounds());
      this.renderTitles(photo);
      this.renderWho(photo);
      this.renderFacts(photo);
      this.renderNote();
      this.renderStrip();
      const mobileCounter = this.el.querySelector('[data-photo-mobile-counter]');
      if (mobileCounter) mobileCounter.textContent = this.counter();
      this.resetZoom?.(false);
      this.renderTags(photo);
      const renameButton = this.el.querySelector('[data-photo-rename]');
      if (renameButton) {
        renameButton.hidden = !cleanText(photo.media_id) || typeof root.PlatformAPI?.media?.rename !== 'function';
        if (typeof this.onRename === 'function') renameButton.hidden = false;
        if (this.canRenameOption) renameButton.hidden = !this.canRename(photo);
      }
      const videoEditDock = this.el.querySelector('[data-video-editdock]');
      if (videoEditDock) videoEditDock.hidden = !isVideo || !root.FirstMateVideoEditor?.isSupported?.() || !url;
      this.markup?.setItems([]);
      this.refreshDownloadButtons();
      if (!isImage) this.markup?.setActive(false);
      this.mountPhotoComments(photo);
      if (photo.media_id && isImage) {
        // A photo its list says nobody drew on is not asked about.
        const items=photo.marked_up===false?[]:await loadMarkup(orgId(),photo.media_id);
        if(this.current()!==photo || token!==this.showToken || !this.el?.isConnected)return;
        this.markup?.setItems(items);
        this.refreshDownloadButtons();
      }
      if (typeof this.onChange === 'function') this.onChange({ photo, index: this.index, project, isVideo, mediaKind:kind });
    }
    renderEmpty(){
      this.showToken += 1;
      this.teardownPdf();
      this.teardownCustom();
      this.renderDetails();
      this.markup?.setActive(false);
      this.markup?.setItems([]);
      this.el.classList.add('is-empty', 'is-single');
      for (const name of ['image', 'video', 'pdf', 'audio', 'document']) this.el.classList.remove(`${name}-active`);
      this.el.classList.add('non-image-active', 'flat-active');
      this.el.classList.remove('video-active', 'has-strip');
      const img = this.el.querySelector('[data-photo-img]');
      if (img) { img.hidden = true; img.removeAttribute('src'); }
      this.endImageLoading(true);
      const video = this.el.querySelector('[data-photo-video]');
      if (video) { video.pause?.(); video.hidden = true; video.removeAttribute('src'); }
      const frame = this.el.querySelector('[data-media-frame]');
      if (frame) { frame.hidden = true; frame.removeAttribute('src'); }
      const audio = this.el.querySelector('[data-media-audio]');
      if (audio) { audio.pause?.(); audio.hidden = true; audio.removeAttribute('src'); }
      const fallback = this.el.querySelector('[data-media-fallback]');
      if (fallback) fallback.hidden = true;
      const videoEditDock = this.el.querySelector('[data-video-editdock]');
      if (videoEditDock) videoEditDock.hidden = true;
      const state = this.emptyState || {};
      const empty = this.el.querySelector('[data-media-empty]');
      if (empty) {
        const actions = Array.isArray(state.actions) ? state.actions.filter(Boolean) : [];
        const title = cleanText(state.title) || ((v0) => globalThis.PlatformLanguage?.text("markup","m_viewer_empty_title",`No ${v0} yet`,{v0}) ?? `No ${v0} yet`)(this.collectionNoun);
        empty.innerHTML = `<i class="fas ${faIcon(state.icon, this.itemNoun === 'photo' ? 'fa-images' : 'fa-folder-open')}"></i><strong>${escapeHtml(title)}</strong>${cleanText(state.body) ? `<span>${escapeHtml(state.body)}</span>` : ''}${actions.length ? `<div class="fmv-empty-actions">${actions.map((action, i) => `<button type="button" class="fmv-toolbtn${action.primary || i === 0 ? ' primary' : ''}" data-media-empty-action="${i}">${action.icon ? `<i class="fas ${faIcon(action.icon, 'fa-plus')}"></i>` : ''}<span>${escapeHtml(typeof action.label === 'function' ? action.label({ viewer:this }) : action.label || '')}</span></button>`).join('')}</div>` : ''}`;
        empty.querySelectorAll('[data-media-empty-action]').forEach((button) => button.addEventListener('click', () => {
          const action = actions[Number(button.dataset.mediaEmptyAction)];
          if (typeof action?.onClick === 'function') action.onClick({ viewer:this, project:this.project });
        }));
        empty.hidden = false;
      }
      const title = this.el.querySelector('[data-photo-title]');
      if (title) title.textContent = this.title || (this.collectionNoun.charAt(0).toUpperCase() + this.collectionNoun.slice(1));
      const icon = this.el.querySelector('[data-media-title-icon]');
      if (icon) { icon.innerHTML = `<i class="fas ${this.itemNoun === 'photo' ? 'fa-images' : 'fa-folder-open'}"></i>`; icon.style.removeProperty('--fmv-icon'); }
      const pager = this.el.querySelector('[data-media-pager]');
      if (pager) pager.hidden = true;
      const strip = this.el.querySelector('[data-media-strip]');
      if (strip) strip.replaceChildren();
      this.stripRange = null;
      this.setSheet(false);
      this.mountPhotoComments(null);
    }
    renderTitles(photo = this.current()){
      if (!this.el || !this.photos.length) return;
      const project = this.currentProject();
      const kind = mediaKind(photo);
      const fileNamed = this.nameIsFileName(photo);
      const name = (fileNamed ? '' : this.mediaDisplayName(photo)) || (fileNamed ? '' : project.title || project.address) || kindLabel(kind, photo);
      const title = this.el.querySelector('[data-photo-title]');
      if (title) title.textContent = name;
      const side = this.el.querySelector('[data-photo-side-title]');
      if (side) {
        side.textContent = name;
        side.parentElement.hidden = this.namedInFacts(photo);
        const renameable = this.canRename(photo);
        side.classList.toggle('can-rename', renameable);
        side.title = renameable ? ((globalThis.PlatformLanguage?.text("markup","m_viewer_click_rename","Click to rename") ?? "Click to rename")) : '';
        const pencil = this.el.querySelector('[data-photo-side-rename]');
        if (pencil) pencil.hidden = !renameable;
      }
      const icon = this.el.querySelector('[data-media-title-icon]');
      if (icon) {
        icon.innerHTML = `<i class="fas ${faIcon(photo.icon || photo.__document?.icon, kindIcon(kind))}"></i>`;
        const color = cleanText(photo.color || photo.__document?.color);
        if (/^#[0-9a-f]{3,8}$/i.test(color)) icon.style.setProperty('--fmv-icon', color); else icon.style.removeProperty('--fmv-icon');
      }
      const counter = this.el.querySelector('[data-photo-counter]');
      if (counter) counter.textContent = this.counter();
      const pager = this.el.querySelector('[data-media-pager]');
      if (pager) pager.hidden = this.photos.length < 2;
      const projectLink = this.el.querySelector('[data-photo-project]');
      if (projectLink) {
        const label = cleanText(project.title || project.address);
        // Opened inside a project, its window already names it: the row is only a way to another project (GP-215).
        const inProject = !!cleanText(this.project?.id || this.project?.title || this.project?.address);
        projectLink.hidden = !label || (!this.projectLinkEnabled && inProject);
        const span = projectLink.querySelector('span');
        if (span) span.textContent = label;
      }
    }
    // Who added an item, or where it came from when nobody did (a report, a generated document).
    sourceOf(photo = {}){
      const doc = photo.__document && typeof photo.__document === 'object' ? photo.__document : photo;
      const meta = doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : (photo.metadata || {});
      const source = cleanText(doc.source || meta.source).toLowerCase();
      const type = cleanText(doc.document_type || doc.type).toLowerCase();
      const typeLabel = cleanText(doc.type_label);
      const kind = mediaKind(photo);
      if (type.includes('report') || source.includes('report')) return { icon: faIcon(doc.icon, 'fa-file-lines'), label: (globalThis.PlatformLanguage?.text("markup","m_viewer_source_report","FirstMate report") ?? "FirstMate report") };
      if (source === 'document_engine') return { icon: faIcon(doc.icon, 'fa-file-signature'), label: typeLabel ? ((v0) => globalThis.PlatformLanguage?.text("markup","m_viewer_source_document_typed",`FirstMate ${v0}`,{v0}) ?? `FirstMate ${v0}`)(typeLabel.toLowerCase()) : (globalThis.PlatformLanguage?.text("markup","m_viewer_source_document","FirstMate document") ?? "FirstMate document") };
      if (source === 'payments_invoice' || type === 'invoice') return { icon: faIcon(doc.icon, 'fa-file-invoice-dollar'), label: (globalThis.PlatformLanguage?.text("markup","m_viewer_source_invoice","FirstMate invoice") ?? "FirstMate invoice") };
      if (typeLabel && photo.__document) return { icon: faIcon(doc.icon, kindIcon(kind)), label: typeLabel };
      return { icon: kindIcon(kind), label: ((v0) => globalThis.PlatformLanguage?.text("markup","m_viewer_source_added",`${v0} added`,{v0}) ?? `${v0} added`)(kindLabel(kind, photo)) };
    }
    renderWho(photo = this.current()){
      const row = this.el.querySelector('[data-photo-user-open]');
      if (!row) return;
      const up = uploader(photo);
      const avatar = row.querySelector('[data-photo-avatar]');
      const name = row.querySelector('[data-photo-uploader]');
      const when = row.querySelector('[data-photo-uploaded]');
      const hasUser = !!(up.name || up.email);
      row.classList.toggle('is-source', !hasUser);
      row.disabled = !hasUser;
      row.style.removeProperty('--fmv-icon');
      if (hasUser) {
        avatar.innerHTML = up.avatar && /^(https?:|\/|data:image\/)/.test(up.avatar) ? `<img src="${escapeHtml(up.avatar)}" alt="">` : escapeHtml((up.name || up.email).slice(0, 1).toUpperCase());
        name.textContent = up.name || up.email;
      } else {
        const source = this.sourceOf(photo);
        avatar.innerHTML = `<i class="fas ${source.icon}"></i>`;
        const color = cleanText(photo.color || photo.__document?.color);
        if (/^#[0-9a-f]{3,8}$/i.test(color)) row.style.setProperty('--fmv-icon', color);
        name.textContent = source.label;
      }
      when.textContent = up.at ? formatDateTime(up.at) : '';
      row.dataset.photoUserId = hasUser ? up.id || '' : '';
      row.dataset.photoUserName = hasUser ? up.name || '' : '';
      row.dataset.photoUserEmail = hasUser ? up.email || '' : '';
      row.dataset.photoUserAvatar = hasUser ? up.avatar || '' : '';
    }
    // The file's own facts (name, upload and taken times, size) sit behind the (i) beside the uploader, not in pills:
    // pills are for tags (GP-499).
    renderFacts(photo = this.current()){
      const host = this.el?.querySelector?.('[data-media-facts]');
      const toggle = this.el?.querySelector?.('[data-media-facts-toggle]');
      if (!host || this.current() !== photo) return;
      const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
      const doc = photo.__document || {};
      const facts = this.mediaFacts || {};
      const up = uploader(photo);
      const L = (key, text) => globalThis.PlatformLanguage?.text("markup", key, text) ?? text;
      const rows = [];
      const fileNamed = this.nameIsFileName(photo);
      const name = this.namedInFacts(photo) && !fileNamed ? this.mediaDisplayName(photo) : '';
      const fileName = cleanText(photo.file_name || photo.fileName || meta.file_name || meta.original_name || (fileNamed ? this.mediaDisplayName(photo) : ''));
      if (name && name !== fileName) rows.push([L("m_viewer_fact_name", "Name"), name]);
      if (fileName) rows.push([L("m_viewer_fact_file_name", "File name"), fileName]);
      if (up.at) rows.push([L("m_viewer_fact_uploaded", "Uploaded"), formatDateTime(up.at)]);
      if (up.takenAt && formatDateTime(up.takenAt)) rows.push([L("m_viewer_fact_taken", "Taken"), formatDateTime(up.takenAt)]);
      if (facts.width && facts.height) rows.push([L("m_viewer_fact_dimensions", "Dimensions"), `${facts.width} × ${facts.height}`]);
      if (facts.duration) rows.push([L("m_viewer_fact_duration", "Length"), formatDuration(facts.duration)]);
      if (facts.pages) rows.push([L("m_viewer_fact_pages", "Pages"), String(facts.pages)]);
      const size = formatBytes(photo.size_bytes || photo.sizeBytes || photo.size || meta.size_bytes || meta.size || doc.size_bytes);
      if (size) rows.push([L("m_viewer_fact_size", "Size"), size]);
      host.innerHTML = rows.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`).join('');
      const open = !!this.factsOpen && rows.length > 0;
      host.hidden = !open;
      if (toggle) {
        toggle.hidden = !rows.length;
        toggle.setAttribute('aria-expanded', String(open));
      }
    }
    toggleFacts(){
      this.factsOpen = !this.factsOpen;
      this.renderFacts();
    }
    renderNote(){
      const note = this.el?.querySelector?.('[data-media-note]');
      if (!note) return;
      const mode = this.pdf && this.pdfMarkup?.enabled ? this.pdfMarkup.mode : 'saved';
      note.hidden = mode === 'saved';
      if (mode === 'readonly') note.innerHTML = `<i class="fas fa-lock"></i><span>${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_markup_read_only","You can see markup on this file, but changes you draw aren't saved.") ?? "You can see markup on this file, but changes you draw aren't saved.")}</span>`;
      else if (mode === 'unsaved') note.innerHTML =`<i class="fas fa-circle-info"></i><span>${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_markup_not_saved","Markup on this file isn't saved. Download it with markup to keep a copy.") ?? "Markup on this file isn't saved. Download it with markup to keep a copy.")}</span>`;
    }
    onImageLoaded(){
      const img = this.el?.querySelector?.('[data-photo-img]');
      if (!img) return;
      // Opening from a tile, the thumbnail finishes growing before the full image replaces it.
      if (this.zoomingIn && img.classList.contains('is-loading')) { this.revealAfterZoom = true; return; }
      img.classList.remove('is-loading');
      this.endImageLoading();
      this.prefetchNeighbours();
      if (img.naturalWidth && mediaKind(this.current()) === 'image') {
        this.mediaFacts = { ...this.mediaFacts, width: img.naturalWidth, height: img.naturalHeight };
        this.renderFacts();
      }
      this.scheduleLayoutRefresh();
    }
    renderStrip(){
      const strip = this.el?.querySelector?.('[data-media-strip]');
      if (!strip) return;
      const show = this.photos.length > 1 && this.stripOn && !(this.mobile && !this.inline);
      this.el.classList.toggle('has-strip', show);
      const toggle = this.el.querySelector('[data-media-strip-toggle]');
      if (toggle) {
        toggle.hidden = this.inline || this.photos.length < 2;
        toggle.setAttribute('aria-pressed', String(!!this.stripOn));
      }
      if (!show) return;
      const n = this.photos.length;
      let range = this.stripRange;
      if (!range || range.n !== n || this.index < range.start + (range.start ? 8 : 0) || this.index >= range.end - (range.end < n ? 8 : 0)) {
        const start = n <= STRIP_WINDOW ? 0 : clamp(this.index - Math.floor(STRIP_WINDOW / 2), 0, n - STRIP_WINDOW);
        range = { n, start, end: Math.min(n, start + STRIP_WINDOW) };
        this.stripRange = range;
        let html = '';
        for (let i = range.start; i < range.end; i += 1) {
          const photo = this.photos[i] || {};
          const kind = mediaKind(photo);
          const src = thumbUrl(photo);
          const color = cleanText(photo.color || photo.__document?.color);
          const label = this.mediaDisplayName(photo) || kindLabel(kind, photo);
          html += `<button type="button" class="fmv-thumb" data-media-thumb="${i}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${/^#[0-9a-f]{3,8}$/i.test(color) ? ` style="--fmv-icon:${color}"` : ''}>${src ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" draggable="false">` : `<span class="fmv-thumb-icon has-ext"><i class="fas ${faIcon(photo.icon || photo.__document?.icon, kindIcon(kind))}"></i>${(kind === 'pdf' ? 'PDF' : fileExtension(photo)) ? `<span class="fmv-thumb-ext">${escapeHtml((kind === 'pdf' ? 'PDF' : fileExtension(photo)).slice(0, 5))}</span>` : ''}</span>`}${kind === 'video' ? '<span class="fmv-thumb-badge"><i class="fas fa-play"></i></span>' : ''}</button>`;
        }
        strip.innerHTML = html;
        strip.querySelectorAll('img').forEach((image) => image.addEventListener('error', () => {
          const button = image.closest('[data-media-thumb]');
          const photo = this.photos[Number(button?.dataset.mediaThumb)] || {};
          image.replaceWith(Object.assign(document.createElement('span'), { className: 'fmv-thumb-icon', innerHTML: `<i class="fas ${kindIcon(mediaKind(photo))}"></i>` }));
        }, { once: true }));
      }
      strip.querySelectorAll('.fmv-thumb.active').forEach((node) => { node.classList.remove('active'); node.removeAttribute('aria-current'); });
      const active = strip.querySelector(`[data-media-thumb="${this.index}"]`);
      if (active) {
        active.classList.add('active');
        active.setAttribute('aria-current', 'true');
        const left = active.offsetLeft - strip.clientWidth / 2 + active.offsetWidth / 2;
        if (strip.scrollTo) strip.scrollTo({ left: Math.max(0, left) });
        else strip.scrollLeft = Math.max(0, left);
      }
    }
    setStrip(on){
      this.stripOn = !!on;
      if (!this.inline) writePref(VIEWER_STRIP_KEY, this.stripOn);
      this.renderStrip();
      this.scheduleLayoutRefresh();
    }
    setSide(open){
      this.sideOpen = !!open;
      if (!this.inline) writePref(VIEWER_SIDE_KEY, this.sideOpen);
      this.applySide();
      this.scheduleLayoutRefresh();
    }
    applySide(){
      if (!this.el) return;
      const narrow = this.el.classList.contains('is-narrow');
      const open = narrow ? !!this.narrowSideOpen : this.sideOpen;
      this.el.classList.toggle('side-collapsed', !this.mobile && !open);
      const info = this.el.querySelector('[data-media-info]');
      if (info) info.setAttribute('aria-pressed', String(this.mobile ? this.el.classList.contains('sheet-open') : open));
      const side = this.el.querySelector('.fm-photo-side');
      if (side && !this.mobile) side.inert = !open;
    }
    toggleInfo(){
      if (this.mobile) { this.setSheet(!this.el.classList.contains('sheet-open')); return; }
      if (this.el.classList.contains('is-narrow')) { this.narrowSideOpen = !this.narrowSideOpen; this.applySide(); return; }
      this.setSide(!this.sideOpen);
    }
    refreshDownloadButtons(){
      if (!this.el) return;
      const kind = mediaKind(this.current());
      const plain = this.el.querySelector('[data-photo-download-plain]');
      const marked = this.el.querySelector('[data-photo-download-markup]');
      // An image offers "with" and "without markup" only when it has markup; otherwise one plain Download.
      const marksImage = kind === 'image' && !!this.markup?.items?.length;
      if (marksImage) {
        if (marked) { marked.hidden = false; marked.innerHTML = `<i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_f3ad10eaad3ccf"," Download") ?? " Download")}`; }
        if (plain) plain.innerHTML = `<i class="far fa-image"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_42f3ea50e49555"," Download without Markup") ?? " Download without Markup")}`;
      } else {
        if (plain) plain.innerHTML = `<i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_f3ad10eaad3ccf"," Download") ?? " Download")}`;
        if (marked) {
          marked.hidden = !(kind === 'pdf' && this.pdf?.download);
          marked.innerHTML = `<i class="fas fa-pen-to-square"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_download_with_markup"," Download with markup") ?? " Download with markup")}`;
        }
      }
      // Marked-up images list "with markup" first (the default download); other files list the plain download first.
      if (plain && marked && plain.parentElement === marked.parentElement) {
        if (marksImage && plain.previousElementSibling !== marked) marked.after(plain);
        else if (!marksImage && marked.previousElementSibling !== plain) plain.after(marked);
      }
    }
    // ---- PDFs ----------------------------------------------------------------------------------------------
    // Where a document's markup lives: the media record's document_markup layer, or (for a project document with
    // no media record) the project document markup store. With neither, or when the store is missing (404) or
    // refuses writes (403), markup is still drawn and downloadable but not kept; the details panel says so.
    documentMarkupStore(photo = {}){
      return documentMarkupStore(photo, {
        projectId: this.currentProjectId(this.currentProject()),
        onMode: (state) => { if (this.pdfMarkup === state) this.renderNote(); }
      });
    }
    async mountPdf(photo, url, token){
      const host = this.el.querySelector('[data-media-pdf]');
      if (!host) return;
      host.hidden = false;
      host.innerHTML = `<div class="fmv-loading"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_opening_document","Opening document…") ?? "Opening document…")}</span></div>`;
      let lib = null;
      try { lib = await loadScriptOnce('FirstMatePdf', PDF_VIEWER_SRC); } catch (_) { lib = null; }
      if (token !== this.showToken || this.closed || !this.el?.isConnected) return;
      if (typeof lib?.mount !== 'function') { this.pdfFallback(url, token); return; }
      const store = this.documentMarkupStore(photo);
      const doc = photo.__document || {};
      const enabled = photo.can_markup !== false && doc.can_markup !== false;
      this.pdfMarkup = Object.assign(store.state, { enabled });
      host.replaceChildren();
      let handle = null;
      try {
        handle = lib.mount(host, {
          url,
          fileName: photoFileName(photo, this.currentProject()),
          title: this.mediaDisplayName(photo),
          initialPage: 1,
          zoom: 'fit-width',
          thumbnails: 'auto',
          markup: { enabled, readOnly: false, load: store.load, save: store.save },
          onReady: ({ pageCount } = {}) => {
            if (token !== this.showToken) return;
            this.mediaFacts = { ...this.mediaFacts, pages: Number(pageCount) || 0 };
            this.renderFacts(photo);
          },
          onPageChange: ({ pageCount } = {}) => {
            if (token !== this.showToken || !pageCount || this.mediaFacts.pages) return;
            this.mediaFacts = { ...this.mediaFacts, pages: Number(pageCount) || 0 };
            this.renderFacts(photo);
          },
          onError: (error) => {
            if (token !== this.showToken) return;
            console.warn('PDF viewer failed; using the browser preview', error);
            this.pdfFallback(url, token);
          }
        });
      } catch (error) {
        console.warn('PDF viewer failed; using the browser preview', error);
        this.pdfFallback(url, token);
        return;
      }
      if (token !== this.showToken) { try { handle?.destroy?.(); } catch (_) {} return; }
      this.pdf = handle || null;
      this.el.classList.add('pdf-viewer-active');
      this.refreshDownloadButtons();
      this.renderNote();
    }
    pdfFallback(url, token){
      if (token !== this.showToken || !this.el) return;
      this.teardownPdf();
      const frame = this.el.querySelector('[data-media-frame]');
      if (frame && url) {
        frame.hidden = false;
        frame.src = `${url}${!url.includes('#') ? '#view=FitH' : ''}`;
      }
      this.refreshDownloadButtons();
    }
    teardownPdf(){
      const handle = this.pdf;
      this.pdf = null;
      this.pdfMarkup = null;
      try { handle?.destroy?.(); } catch (error) { console.warn('Could not close the PDF viewer', error); }
      const host = this.el?.querySelector?.('[data-media-pdf]');
      if (host) { host.replaceChildren(); host.hidden = true; }
      this.el?.classList.remove('pdf-viewer-active');
      this.renderNote();
    }
    async downloadCurrent(withMarkup){
      const photo = this.current();
      const kind = mediaKind(photo);
      try {
        if (kind === 'pdf' && this.pdf?.download) return await this.pdf.download({ withMarkup: !!withMarkup });
        if (withMarkup && kind === 'image') return await downloadPhoto(photo, { withMarkup: true, items: this.markup?.items || [] });
        return await downloadPhoto(photo, { withMarkup: false });
      } catch (error) {
        root.PlatformUI?.alert?.(error?.message || 'Could not download this item.');
      }
    }
    // ---- caller-drawn items and details ------------------------------------------------------------------------
    // item.render(host, context) always draws the item; options.renderItem({ photo, host, ... }) draws only what the
    // viewer cannot show itself (no file, or a file with no preview). Either may return a cleanup function.
    customRenderer(photo = {}, kind = mediaKind(photo), url = ''){
      if (typeof photo.render === 'function') return (host, context) => photo.render(host, context);
      if (!this.renderItem) return null;
      const viewable = !!url && (['image', 'video', 'audio', 'pdf'].includes(kind) || (kind === 'document' && this.canFramePreview(photo, kind)));
      return viewable ? null : (host, context) => this.renderItem({ ...context, host });
    }
    mountCustom(photo, render){
      const host = this.el.querySelector('[data-media-custom]');
      if (!host) return;
      host.hidden = false;
      host.replaceChildren();
      try {
        const cleanup = render(host, { photo, project: this.currentProject(), viewer: this });
        this.customCleanup = typeof cleanup === 'function' ? cleanup : null;
      } catch (error) {
        console.warn('Could not draw this item', error);
        host.hidden = true;
        const fallback = this.el.querySelector('[data-media-fallback]');
        if (fallback) fallback.hidden = false;
      }
    }
    teardownCustom(){
      const cleanup = this.customCleanup;
      this.customCleanup = null;
      try { cleanup?.(); } catch (error) { console.warn('Could not clean up a drawn item', error); }
      const host = this.el?.querySelector?.('[data-media-custom]');
      if (host) { host.replaceChildren(); host.hidden = true; }
      this.el?.classList.remove('custom-active');
    }
    renderDetails(photo = this.current()){
      const host = this.el?.querySelector?.('[data-media-details]');
      if (!host) return;
      host.replaceChildren();
      host.hidden = true;
      if (!this.detailsSection || !this.photos.length) return;
      let content = null;
      try { content = this.detailsSection({ photo, project: this.currentProject(), viewer: this }); } catch (error) { console.warn('Could not render item details', error); }
      if (content && typeof content === 'object' && content.nodeType) host.append(content);
      else if (cleanText(content)) host.innerHTML = String(content);
      else return;
      host.hidden = false;
    }
    // ---- tags ------------------------------------------------------------------------------------------------
    photoTags(photo = {}){
      const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
      return [...new Set([...(Array.isArray(photo.tags) ? photo.tags : []), ...(Array.isArray(meta.tags) ? meta.tags : [])].map(cleanText).filter(Boolean))];
    }
    tagKey(tag){ return cleanText(tag).replace(/^#+/, '').toLowerCase().replace(/[\s_-]+/g, ' ').trim(); }
    // One chip per tag: "Customer Report" and "customer_report" are the same tag, shown once.
    displayTags(photo = {}){
      const groups = new Map();
      this.photoTags(photo).forEach((raw) => {
        const key = this.tagKey(raw);
        if (!key) return;
        const label = cleanText(raw).replace(/^#+/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
        const group = groups.get(key);
        if (!group) groups.set(key, { key, label });
        else if (!/[A-Z]/.test(group.label) && /[A-Z]/.test(label)) group.label = label;
      });
      return [...groups.values()];
    }
    normalizeTags(value){
      const values = Array.isArray(value) ? value : String(value || '').split(',');
      return [...new Set(values.map((tag) => cleanText(tag)
        .replace(/^#+/, '')
        .toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_-]/g, '')
        .replace(/^[_-]+|[_-]+$/g, '')
        .slice(0, 64)).filter(Boolean))].slice(0, 50);
    }
    // The details sheet's tags, and on a phone the same tags in the markup More sheet.
    bindTagsHost(host){
      if (!host) return;
      host.addEventListener('click', (event) => {
        const remove = event.target?.closest?.('[data-photo-tag-remove]');
        if (remove) {
          const key = remove.dataset.photoTagRemove;
          this.setPhotoTags(this.photoTags(this.current()).filter((tag) => this.tagKey(tag) !== key));
          return;
        }
        if (event.target?.closest?.('[data-photo-tag-add]')) {
          const input = host.querySelector('[data-photo-tag-input]');
          this.setPhotoTags([...this.photoTags(this.current()), input?.value || '']).then(refocus);
        }
      });
      // The editor redraws on every change; keep typing in it so several tags go in one after another.
      const refocus = () => host.querySelector('[data-photo-tag-input]')?.focus?.({ preventScroll:true });
      host.addEventListener('keydown', (event) => {
        if (!event.target?.matches?.('[data-photo-tag-input]') || !['Enter', ','].includes(event.key)) return;
        event.preventDefault();
        this.setPhotoTags([...this.photoTags(this.current()), event.target.value || '']).then(refocus);
      });
    }
    renderTags(photo = this.current()){
      this.el?.querySelectorAll?.('[data-photo-tags]').forEach((host) => this.renderTagsInto(host, photo));
      const toggle = this.el?.querySelector?.('[data-photo-tags-toggle]');
      if (toggle) toggle.hidden = !photo || (!this.displayTags(photo).length && !(typeof this.onTagsChange === 'function' && !!cleanText(photo.media_id || photo.mediaId || photo.id)));
    }
    renderTagsInto(host, photo = this.current()){
      const tags = this.displayTags(photo);
      const editable = typeof this.onTagsChange === 'function' && !!cleanText(photo.media_id || photo.mediaId || photo.id);
      host.closest('[data-markup-more-tags]')?.toggleAttribute('hidden', !editable && !tags.length);
      host.innerHTML = `
        ${tags.map((tag) => editable
          ? `<button type="button" class="fm-photo-tag" data-photo-tag-remove="${String(escapeHtml(tag.key))}" title="${(globalThis.PlatformLanguage?.htmlText("markup","m_cc0fe15c22053c","Remove tag") ?? "Remove tag")}"><i class="fas fa-tag"></i>${String(escapeHtml(tag.label))} <i class="fas fa-xmark"></i></button>`
          : `<span class="fm-photo-tag"><i class="fas fa-tag"></i>${escapeHtml(tag.label)}</span>`).join('')}
        ${editable ? `<span class="fm-photo-tag-editor"><input class="fm-photo-tag-input" data-photo-tag-input placeholder="${(globalThis.PlatformLanguage?.htmlText("markup","m_d98fa45e09de02","Add tag") ?? "Add tag")}" maxlength="64" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_a5ea54eaae7cc4","Add media tag") ?? "Add media tag")}"><button type="button" class="fm-photo-tag-add" data-photo-tag-add aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_d98fa45e09de02","Add tag") ?? "Add tag")}"><i class="fas fa-plus"></i></button></span>` : ''}`;
    }
    async setPhotoTags(tagsValue){
      if (typeof this.onTagsChange !== 'function' || this.tagsSaving) return;
      const photo = this.current();
      const previous = this.photoTags(photo);
      const tags = this.normalizeTags(tagsValue);
      photo.tags = tags;
      photo.metadata = { ...(photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {}), tags };
      this.renderTags(photo);
      this.tagsSaving = true;
      try {
        const result = await this.onTagsChange({ photo, tags, viewer:this });
        const saved = result?.media || result;
        if (saved && typeof saved === 'object') {
          photo.tags = this.normalizeTags(saved.tags || saved.metadata?.tags || tags);
          photo.metadata = { ...photo.metadata, ...(saved.metadata || {}), tags:photo.tags };
        }
      } catch (error) {
        photo.tags = previous;
        photo.metadata = { ...(photo.metadata || {}), tags:previous };
        await (root.PlatformUI?.alert?.(error?.message || 'Could not save media tags.') || Promise.resolve());
      } finally {
        this.tagsSaving = false;
        if (this.current() === photo) this.renderTags(photo);
      }
    }
    // ---- carousel API ----------------------------------------------------------------------------------------
    setItems(items = [], options = {}){
      const keep = options.keepSelection !== false;
      const previous = this.photos.length ? this.current() : null;
      const previousKey = previous ? itemKey(previous) : '';
      this.photos = Array.isArray(items) ? items.slice() : [];
      this.stripRange = null;
      if (!this.photos.length) { this.index = 0; this.renderEmpty(); return; }
      let next = clamp(Number(options.index ?? this.index) || 0, 0, this.photos.length - 1);
      if (keep && previousKey) {
        const found = this.photos.findIndex((photo) => itemKey(photo) === previousKey);
        if (found >= 0 && !this.el.classList.contains('is-empty')) {
          // The same item stays on screen: refresh what is around it without reloading the media.
          const same = this.photos[found];
          this.index = found;
          if (same !== previous) Object.assign(previous, same, { __project: same.__project || previous.__project });
          this.photos[found] = previous;
          this.el.classList.toggle('is-single', this.photos.length < 2);
          this.markEnds();
          this.renderTitles(previous);
          this.renderWho(previous);
          this.renderFacts(previous);
          this.renderTags(previous);
          this.refreshActions();
          this.refreshIndicators();
          this.renderDetails(previous);
          this.renderStrip();
          const mobileCounter = this.el.querySelector('[data-photo-mobile-counter]');
          if (mobileCounter) mobileCounter.textContent = this.counter();
          return;
        }
        if (found >= 0) next = found;
      }
      this.show(next);
    }
    select(target){
      if (!this.photos.length) return false;
      let index = -1;
      if (typeof target === 'number') index = target;
      else if (target && typeof target === 'object') index = this.photos.indexOf(target) >= 0 ? this.photos.indexOf(target) : this.photos.findIndex((photo) => itemKey(photo) === itemKey(target));
      else index = this.photos.findIndex((photo) => itemKey(photo) === cleanText(target) || cleanText(photo.id) === cleanText(target));
      if (index < 0 || index >= this.photos.length) return false;
      if (index !== this.index || this.el.classList.contains('is-empty')) this.show(index);
      return true;
    }
    setVisible(visible){
      if (!this.el) return;
      this.el.hidden = !visible;
      if (!visible) {
        this.el.querySelector('[data-photo-video]')?.pause?.();
        this.closeMenu();
        this.setSheet(false);
        this.markup?.setActive(false);
        for (const workspace of this.commentWorkspaces?.values() || []) workspace.handle.setVisible?.(false);
        return;
      }
      this.resize();
    }
    resize(){
      if (!this.el || this.closed) return;
      this.checkCompact();
      this.scheduleLayoutRefresh();
    }
    checkCompact(){
      if (!this.inline || !this.host) return;
      const width = this.host.clientWidth || this.host.getBoundingClientRect().width || 0;
      if (!width) return;
      const compact = width < CAROUSEL_COMPACT_WIDTH;
      this.el.classList.toggle('is-narrow', !compact && width < 860);
      if (compact !== this.compact) {
        this.compact = compact;
        this.mobileChange?.();
      } else this.applySide();
    }
    closeMenu(){
      this.el?.querySelectorAll?.('[data-photo-actions-menu],[data-photo-tags-menu]').forEach((menu) => menu.classList.remove('visible'));
      this.el?.querySelectorAll?.('[data-photo-actions],[data-photo-tags-toggle]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    }
    renderToolbar(){
      const host = this.el?.querySelector?.('[data-media-toolbar]');
      if (!host) return;
      host.innerHTML = this.toolbar.map((button, index) => {
        const label = cleanText(typeof button.label === 'function' ? button.label({ viewer:this }) : button.label);
        return `<button type="button" class="fmv-toolbtn${button.primary ? ' primary' : ''}" data-media-toolbar-btn="${index}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${button.icon ? `<i class="fas ${faIcon(button.icon, 'fa-circle')}"></i>` : ''}<span>${escapeHtml(label)}</span></button>`;
      }).join('');
    }
    renderShell(){
      this.el = document.createElement('div');
      this.el.className = `fm-photo-modal${this.inline ? ' is-inline' : ''}`;
      const sideTitle = escapeHtml(this.project.title || this.project.address || '');
      const factsId = uid('fmvfacts');
      this.el.innerHTML = `
        <div class="fm-photo-modal-shell">
          <div class="fmv-main">
            <div class="fm-photo-top" data-photo-top>
              <span class="fmv-title-icon" data-media-title-icon aria-hidden="true"><i class="fas fa-image"></i></span>
              <div class="fm-photo-title"><strong data-photo-title></strong></div>
              <div class="fm-photo-actions">
                <div class="fmv-toolbar" data-media-toolbar></div><span class="fmv-sep" aria-hidden="true"></span>
                <div class="fmv-pager" data-media-pager hidden><button type="button" data-media-prev aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_previous","Previous") ?? "Previous")}"><i class="fas fa-chevron-left"></i></button><span data-photo-counter></span><button type="button" data-media-next aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_next","Next") ?? "Next")}"><i class="fas fa-chevron-right"></i></button></div>
                <button type="button" class="fm-photo-iconbtn" data-media-strip-toggle aria-pressed="true" title="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_filmstrip","Show filmstrip") ?? "Show filmstrip")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_filmstrip","Show filmstrip") ?? "Show filmstrip")}"><i class="fas fa-film"></i></button>
                <button type="button" class="fm-photo-iconbtn" data-media-info aria-pressed="true" title="${(globalThis.PlatformLanguage?.htmlText("markup","m_mobile_details_label","Details and comments") ?? "Details and comments")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_mobile_details_label","Details and comments") ?? "Details and comments")}"><i class="far fa-comment-dots"></i></button>
                <div class="fm-photo-actions-wrap">
                  <button type="button" class="fm-photo-iconbtn" data-photo-actions aria-haspopup="menu" aria-expanded="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_fd0f574164b88e","Item actions") ?? "Item actions")}"><i class="fas fa-ellipsis"></i></button>
                  <div class="fm-photo-actions-menu" data-photo-actions-menu role="menu">
                    <div data-photo-custom-actions></div>
                    <button type="button" data-photo-rename><i class="fas fa-i-cursor"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_7f5b6c585dabfc"," Rename") ?? " Rename")}</button>
                    <button type="button" data-photo-download-markup><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_f3ad10eaad3ccf"," Download") ?? " Download")}</button>
                    <button type="button" data-photo-download-plain><i class="far fa-image"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_42f3ea50e49555"," Download without Markup") ?? " Download without Markup")}</button>
                    <button type="button" class="danger" data-photo-delete><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_90e27d705bee80"," Delete") ?? " Delete")}</button>
                  </div>
                </div>
                <div class="fm-photo-actions-wrap fm-photo-tags-wrap">
                  <button type="button" class="fm-photo-iconbtn fm-photo-tags-btn" data-photo-tags-toggle aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(markupText('m_markup_tags', 'Tags'))}"><i class="fas fa-tag"></i></button>
                  <div class="fm-photo-tags-menu" data-photo-tags-menu role="dialog" aria-label="${escapeHtml(markupText('m_markup_tags', 'Tags'))}"><h4><i class="fas fa-tag"></i>${escapeHtml(markupText('m_markup_tags', 'Tags'))}</h4><div class="fm-photo-tags" data-photo-tags></div></div>
                </div>
                ${this.inline ? '' : `<button type="button" class="fm-photo-iconbtn" data-photo-close aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_53279632ecc960","Close viewer") ?? "Close viewer")}"><i class="fas fa-times"></i></button>`}
              </div>
            </div>
            <div class="fm-photo-stage" data-photo-stage>
              <img class="fmv-placeholder" data-photo-placeholder alt="" aria-hidden="true" draggable="false" hidden>
              <img data-photo-img alt="" draggable="false">
              <span class="fmv-img-loader" data-photo-loader aria-hidden="true"></span>
              <video data-photo-video hidden controls autoplay playsinline preload="metadata"></video>
              <iframe data-media-frame hidden title="${(globalThis.PlatformLanguage?.htmlText("markup","m_95d2aa503390fe","File preview") ?? "File preview")}"></iframe>
              <div class="fmv-pdf-host" data-media-pdf hidden></div>
              <audio data-media-audio hidden controls preload="metadata"></audio>
              <div class="fm-media-file-fallback" data-media-fallback hidden><i data-media-fallback-icon class="fas fa-file-lines"></i><strong data-media-fallback-title>${(globalThis.PlatformLanguage?.htmlText("markup","m_22899574eaa007","File preview unavailable") ?? "File preview unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("markup","m_b68fe0cee2110f","This file cannot be previewed in the browser.") ?? "This file cannot be previewed in the browser.")}</span><a data-media-fallback-open target="_blank" rel="noopener">${(globalThis.PlatformLanguage?.htmlText("markup","m_237716bb3d8498","Open Original") ?? "Open Original")}</a></div>
              <div class="fmv-empty" data-media-empty hidden></div>
              <div class="fmv-custom-host" data-media-custom hidden></div>
              <button type="button" class="fm-photo-nav prev" data-photo-prev aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_previous","Previous") ?? "Previous")}"><i class="fas fa-chevron-left"></i></button>
              <button type="button" class="fm-photo-nav next" data-photo-next aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_next","Next") ?? "Next")}"><i class="fas fa-chevron-right"></i></button>
              <div class="fmv-zoom" data-media-zoom><button type="button" data-zoom-out aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_zoom_out","Zoom out") ?? "Zoom out")}"><i class="fas fa-minus"></i></button><button type="button" data-zoom-reset title="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_zoom_fit","Fit to screen") ?? "Fit to screen")}">100%</button><button type="button" data-zoom-in aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_zoom_in","Zoom in") ?? "Zoom in")}"><i class="fas fa-plus"></i></button></div>
              <div class="fm-photo-mobile-bar"><button type="button" class="fm-photo-details-btn" data-photo-details aria-expanded="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_mobile_details_label","Details and comments") ?? "Details and comments")}"><i class="fas fa-circle-info"></i>${(globalThis.PlatformLanguage?.htmlText("markup","m_mobile_details","Details") ?? "Details")}<span data-photo-mobile-counter></span></button></div>
              <div class="fm-video-editdock" data-video-editdock hidden>
                <button type="button" class="r-proposal-markup-btn" data-video-edit data-fm-tooltip="Edit Video" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_297d0c5325cbc2","Edit video") ?? "Edit video")}"><i class="fas fa-scissors"></i><span class="fm-video-edit-label">${(globalThis.PlatformLanguage?.htmlText("markup","m_297d0c5325cbc2","Edit video") ?? "Edit video")}</span></button>
              </div>
            </div>
            <div class="fmv-strip" data-media-strip role="listbox" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_filmstrip_label","Filmstrip") ?? "Filmstrip")}"></div>
          </div>
          <div class="fm-photo-sheet-scrim" data-photo-sheet-scrim></div>
          <aside class="fm-photo-side" data-photo-side>
            <div class="fm-photo-sheet-handle" data-photo-sheet-handle><span></span><button type="button" data-photo-sheet-close aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_mobile_hide_details","Hide details") ?? "Hide details")}"><i class="fas fa-chevron-down"></i></button></div>
            <div class="fm-photo-meta">
              <div class="fmv-side-title"><h3 data-photo-side-title></h3><button type="button" class="fmv-rename-btn" data-photo-side-rename hidden aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_e32e6dab52dcf9","Rename") ?? "Rename")}"><i class="fas fa-pen"></i></button></div>
              ${this.projectLinkEnabled ? `<button type="button" class="fm-photo-project-link" data-photo-project><i class="fas fa-folder-open"></i><span>${sideTitle}</span></button>` : `<div class="fm-photo-project-link is-static" data-photo-project><i class="fas fa-folder"></i><span>${sideTitle}</span></div>`}
              <div class="fmv-who-line"><button type="button" class="fm-photo-user-row" data-photo-user-open><span class="fm-photo-avatar" data-photo-avatar></span><span class="fmv-who"><strong data-photo-uploader></strong><span data-photo-uploaded></span></span></button><button type="button" class="fmv-facts-btn" data-media-facts-toggle aria-expanded="false" aria-controls="${factsId}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_facts","File details") ?? "File details")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_facts","File details") ?? "File details")}"><i class="fas fa-circle-info"></i></button></div>
              <dl class="fmv-facts" id="${factsId}" data-media-facts hidden></dl>
              <div class="fmv-pills"><div class="fm-photo-tags" data-photo-tags></div></div>
              <div class="fmv-note" data-media-note hidden></div>
              <div class="fm-photo-indicators" data-photo-indicators></div>
              <div class="fmv-details-extra" data-media-details hidden></div>
            </div>
            <div class="fmv-comments-head"><i class="far fa-comments" aria-hidden="true"></i><strong>${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_comments","Comments") ?? "Comments")}</strong><span class="fmv-count" data-comment-count></span><button type="button" class="fm-photo-iconbtn" data-comment-tools aria-pressed="false" title="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_comment_search","Search and filter comments") ?? "Search and filter comments")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("markup","m_viewer_comment_search","Search and filter comments") ?? "Search and filter comments")}"><i class="fas fa-magnifying-glass"></i></button></div>
            <div class="fm-photo-comments" data-photo-comments></div>
          </aside>
        </div>`;
      if (this.inline) {
        if (root.getComputedStyle?.(this.host).position === 'static') this.host.style.position = 'relative';
        this.host.appendChild(this.el);
      } else {
        document.body.appendChild(this.el);
        this.modalHandle = root.Portal?.modals?.register?.(this.el, {
          id: 'photo-viewer',
          closeOnEscape: true,
          closeOnBackdrop: false,
          onClose: () => this.close()
        }) || null;
      }
      this.renderToolbar();
      this.boundResize = () => this.scheduleLayoutRefresh();
      this.boundTransitionEnd = () => this.scheduleLayoutRefresh();
      this.boundOutsideDown = (event) => this.handleOutsidePointer(event, 'down');
      this.boundOutsideUp = (event) => this.handleOutsidePointer(event, 'up');
      this.boundCommentsRefreshed = (event) => {
        const id = cleanText(event?.detail?.projectId);
        if (id && id === this.commentThreadId) this.updateCommentCount();
      };
      this.boundMenuOutside = (event) => {
        const menu = this.el?.querySelector?.('[data-photo-actions-menu].visible,[data-photo-tags-menu].visible');
        if (!menu || menu.closest('.fm-photo-actions-wrap')?.contains(event.target)) return;
        if (this.mobile && !this.inline && this.el.contains(event.target)) { event.preventDefault(); event.stopPropagation(); }
        this.closeMenu();
      };
      this.updateBounds();
      window.addEventListener('resize', this.boundResize);
      root.visualViewport?.addEventListener?.('resize', this.boundResize);
      document.addEventListener('fullscreenchange', this.boundResize);
      document.addEventListener('transitionend', this.boundTransitionEnd, true);
      window.addEventListener('mousedown', this.boundOutsideDown, true);
      window.addEventListener('mouseup', this.boundOutsideUp, true);
      window.addEventListener('pointerdown', this.boundMenuOutside, true);
      window.addEventListener('fm:project-notes:refreshed', this.boundCommentsRefreshed);
      // GP-259: markup saves as it is drawn; leaving the app (or the page) sends whatever is still waiting at once.
      this.boundMarkupFlush = (event) => { if (event?.type === 'pagehide' || document.visibilityState !== 'visible') this.flushMarkupSave(); };
      document.addEventListener('visibilitychange', this.boundMarkupFlush);
      window.addEventListener('pagehide', this.boundMarkupFlush);
      this.markup = new PhotoMarkup(this.el.querySelector('[data-photo-stage]'), {
        dock: { position: 'dock-bottom-right', expand: 'expand-left' },
        size: 1.5,
        moreHost: this.el.querySelector('.fm-photo-modal-shell'),
        timestamp: () => { const up = uploader(this.current()); return formatDateTime(up.takenAt || up.at); },
        onMoreOpen: (extra) => this.renderMarkupMoreExtra(extra),
        onPhotoEdit: (tool) => this.editPhoto(tool),
        onChange: (items) => {
          const photo = this.current();
          this.scheduleMarkupSave(photo, items);
          this.refreshDownloadButtons();
        }
      });
      this.bindLayoutObserver();
      this.bindMobile();
      this.applySide();
      this.scheduleLayoutRefresh();
      const img = this.el.querySelector('[data-photo-img]');
      img?.addEventListener('load', () => this.onImageLoaded());
      img?.addEventListener('error', () => { img.classList.remove('is-loading'); this.endImageLoading(); });
      const placeholder = this.el.querySelector('[data-photo-placeholder]');
      placeholder?.addEventListener('error', () => { placeholder.hidden = true; });
      // Touch presses show :active on iOS only when the page listens for touches.
      this.el.addEventListener('touchstart', () => {}, { passive: true });
      const video = this.el.querySelector('[data-photo-video]');
      video?.addEventListener('loadedmetadata', () => {
        if (mediaKind(this.current()) !== 'video') return;
        this.mediaFacts = { ...this.mediaFacts, duration: video.duration, width: video.videoWidth, height: video.videoHeight };
        this.renderFacts();
      });
      this.el.querySelector('[data-photo-close]')?.addEventListener('click', () => this.close());
      const actionMenu = () => this.el.querySelector('[data-photo-actions-menu]');
      this.el.querySelector('[data-photo-actions]')?.addEventListener('click', (event) => {
        const open = !actionMenu()?.classList.contains('visible');
        this.closeMenu();
        actionMenu()?.classList.toggle('visible', open);
        event.currentTarget.setAttribute('aria-expanded', String(open));
      });
      // GP-271: Tags beside ⋯ opens the same tag editor as the details sheet, for a photo or a video.
      this.el.querySelector('[data-photo-tags-toggle]')?.addEventListener('click', (event) => {
        const menu = this.el.querySelector('[data-photo-tags-menu]');
        const open = !menu?.classList.contains('visible');
        this.closeMenu();
        if (open) this.renderTags();
        menu?.classList.toggle('visible', open);
        event.currentTarget.setAttribute('aria-expanded', String(open));
      });
      this.bindTagsHost(this.el.querySelector('[data-photo-tags-menu] [data-photo-tags]'));
      this.el.querySelector('[data-photo-rename]')?.addEventListener('click', async () => {
        this.closeMenu();
        await this.renameCurrent();
      });
      this.el.querySelector('[data-photo-download-plain]')?.addEventListener('click', async () => {
        this.closeMenu();
        await this.downloadCurrent(false);
      });
      this.el.querySelector('[data-photo-download-markup]')?.addEventListener('click', async () => {
        this.closeMenu();
        await this.downloadCurrent(true);
      });
      this.el.querySelector('[data-photo-delete]')?.addEventListener('click', async () => {
        this.closeMenu();
        if (typeof this.onDeletePhoto !== 'function') {
          await (root.PlatformUI?.alert?.((globalThis.PlatformLanguage?.text("markup","m_9d84df54ce758c","This photo cannot be deleted from here.") ?? "This photo cannot be deleted from here."), { title: (globalThis.PlatformLanguage?.text("markup","m_fe99e3347c6980","Delete unavailable") ?? "Delete unavailable") }) || Promise.resolve(alert((globalThis.PlatformLanguage?.text("markup","m_9d84df54ce758c","This photo cannot be deleted from here.") ?? "This photo cannot be deleted from here."))));
          return;
        }
        const result = await this.onDeletePhoto(this.current(), this.currentProject());
        if (result?.count !== 0 && !result?.stay && !this.inline) this.close();
      });
      this.el.querySelector('[data-video-edit]')?.addEventListener('click', () => this.openVideoEditor());
      const step = (delta) => { if (this.photos.length > 1) this.show(this.index + delta); };
      this.el.querySelector('[data-photo-prev]').addEventListener('click', () => step(-1));
      this.el.querySelector('[data-photo-next]').addEventListener('click', () => step(1));
      this.el.querySelector('[data-media-prev]')?.addEventListener('click', () => step(-1));
      this.el.querySelector('[data-media-next]')?.addEventListener('click', () => step(1));
      this.el.querySelector('[data-media-strip-toggle]')?.addEventListener('click', () => this.setStrip(!this.stripOn));
      this.el.querySelector('[data-media-info]')?.addEventListener('click', () => this.toggleInfo());
      this.el.querySelector('[data-media-facts-toggle]')?.addEventListener('click', () => this.toggleFacts());
      this.el.querySelector('[data-media-strip]')?.addEventListener('click', (event) => {
        const thumb = event.target?.closest?.('[data-media-thumb]');
        if (thumb) this.show(Number(thumb.dataset.mediaThumb));
      });
      this.el.querySelector('[data-media-toolbar]')?.addEventListener('click', (event) => {
        const button = event.target?.closest?.('[data-media-toolbar-btn]');
        const entry = button ? this.toolbar[Number(button.dataset.mediaToolbarBtn)] : null;
        if (typeof entry?.onClick === 'function') entry.onClick({ viewer:this, photo:this.photos.length ? this.current() : null, project:this.currentProject(), event });
      });
      this.el.querySelector('[data-photo-side-title]')?.addEventListener('click', () => this.startInlineRename());
      this.el.querySelector('[data-photo-side-rename]')?.addEventListener('click', () => this.startInlineRename());
      this.el.querySelector('[data-comment-tools]')?.addEventListener('click', (event) => {
        const side = this.el.querySelector('.fm-photo-side');
        const on = !side.classList.contains('show-comment-tools');
        side.classList.toggle('show-comment-tools', on);
        event.currentTarget.setAttribute('aria-pressed', String(on));
        if (on) setTimeout(() => side.querySelector('.pn-tools input[type=search]')?.focus?.(), 30);
      });
      this.bindTagsHost(this.el.querySelector('[data-photo-side] [data-photo-tags]'));
      if (this.projectLinkEnabled) {
        this.el.querySelector('[data-photo-project]')?.addEventListener('click', () => {
          const project = this.currentProject();
          if (typeof this.onOpenProject === 'function') this.onOpenProject(project);
          else window.Portal?.modules?.request?.openProject?.(project);
          if (!this.inline) this.close();
        });
      }
      this.el.querySelector('[data-photo-user-open]')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const btn = event.currentTarget;
        if (btn.classList.contains('is-source')) return;
        void root.Portal?.PhotoFeed?.openPerson?.({
          id: btn.dataset.photoUserId || '',
          name: btn.dataset.photoUserName || '',
          email: btn.dataset.photoUserEmail || '',
          avatar: btn.dataset.photoUserAvatar || ''
        });
      });

      this.keyHandler = (event) => {
        if (this.closed || this.el.hidden || event.defaultPrevented) return;
        if (this.inline && !this.el.contains(document.activeElement)) return;
        if (event.target?.closest?.('.fm-photo-markup-text,[contenteditable="true"],textarea,input,select,[data-media-pdf]')) return;
        if (this.modalHandle && !this.modalHandle.isTop?.()) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (this.photos.length < 2) return;
          event.preventDefault();
          this.show(this.index + (event.key === 'ArrowLeft' ? -1 : 1));
        } else if (!this.mobile && !event.ctrlKey && !event.metaKey && !event.altKey && ['+', '=', '-', '0'].includes(event.key) && mediaKind(this.current()) === 'image' && !this.el.classList.contains('markup-active')) {
          event.preventDefault();
          this.zoomBy?.(event.key === '0' ? 0 : (event.key === '-' ? 1 / 1.4 : 1.4));
        }
      };
      window.addEventListener('keydown', this.keyHandler);
    }
    // Zoom and gestures. A phone shows the item full screen: swipe or arrows between items, pinch and double-tap
    // zoom, a tap hides the controls, and the details (tags, indicators, comments) in a bottom sheet. On desktop an
    // image zooms with the wheel or a trackpad pinch, a double-click or the zoom control, and pans by dragging.
    // An inline carousel narrower than CAROUSEL_COMPACT_WIDTH behaves like the phone, inside its host.
    bindMobile(){
      const el = this.el, stage = el.querySelector('[data-photo-stage]'), img = el.querySelector('[data-photo-img]');
      this.mobileQuery = this.embedded ? null : (root.matchMedia?.('(max-width: 760px)') || null);
      this.zoom = { s: 1, x: 0, y: 0 };
      const layerNodes = () => [img, this.markup?.layer].filter(Boolean);
      const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      const zoomLabel = el.querySelector('[data-zoom-reset]');
      const clampPan = () => {
        const z = this.zoom, w = img.offsetWidth * z.s, h = img.offsetHeight * z.s;
        const mx = Math.max(0, (w - stage.clientWidth) / 2), my = Math.max(0, (h - stage.clientHeight) / 2);
        z.x = clamp(z.x, -mx, mx); z.y = clamp(z.y, -my, my);
      };
      const apply = (animate) => {
        const z = this.zoom, zoomed = z.s > 1.001;
        const transform = zoomed ? `translate(${z.x}px,${z.y}px) scale(${z.s})` : '';
        layerNodes().forEach((node) => { node.style.transition = animate && !reduced() ? 'transform .24s cubic-bezier(.2,.8,.2,1)' : ''; node.style.transform = transform; });
        el.classList.toggle('is-zoomed', zoomed);
        if (zoomLabel) zoomLabel.textContent = `${Math.round(z.s * 100)}%`;
      };
      this.resetZoom = (animate = true) => {
        if (!this.zoom) return;
        const was = this.zoom.s !== 1;
        this.zoom = { s: 1, x: 0, y: 0 };
        if (zoomLabel) zoomLabel.textContent = '100%';
        if (!was) return;
        apply(animate);
        requestAnimationFrame(() => this.updateMarkupLayerBounds());
      };
      const sync = () => {
        this.mobile = this.inline ? !!this.compact : !!this.mobileQuery?.matches;
        el.classList.toggle('is-mobile', this.mobile);
        el.classList.toggle('is-phone', this.mobile && !this.inline);
        this.setDarkBars(this.mobile && !this.inline);
        if (!this.mobile) { this.setSheet(false); el.classList.remove('chrome-hidden'); this.resetZoom(false); }
        else this.setSheet(el.classList.contains('sheet-open'));
        this.applySide();
        this.renderStrip();
        this.scheduleLayoutRefresh();
      };
      this.mobileChange = sync;
      this.mobileQuery?.addEventListener?.('change', sync);
      // Drawing starts from the fitted photo, never a zoomed one.
      if (this.markup) {
        const setActive = this.markup.setActive.bind(this.markup);
        this.markup.setActive = (active) => {
          if (active) { this.resetZoom(false); if (this.mobile) { this.setSheet(false); el.classList.remove('chrome-hidden'); } }
          return setActive(active);
        };
      }
      const pointers = new Map();
      let gesture = null, lastTap = null, tapTimer = 0;
      const ignore = (target) => !!target?.closest?.('button,a,input,textarea,select,video,audio,iframe,.fm-photo-top,.fm-photo-mobile-bar,.r-proposal-markupdock,.fm-video-editdock,.fm-photo-markup-text,.fm-media-file-fallback,.fmv-zoom,.fmv-empty,[data-media-pdf]');
      const isImage = () => mediaKind(this.current()) === 'image' && !el.classList.contains('is-empty');
      const usable = () => this.mobile && !el.classList.contains('markup-active') && !el.classList.contains('sheet-open') && isImage();
      const deskUsable = () => !this.mobile && !el.classList.contains('markup-active') && isImage();
      const center = (x, y) => { const r = stage.getBoundingClientRect(); return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 }; };
      const zoomAt = (scale, point, animate) => {
        const z = this.zoom, next = clamp(scale, 1, 5), ratio = next / z.s;
        z.x = point.x - (point.x - z.x) * ratio; z.y = point.y - (point.y - z.y) * ratio; z.s = next;
        if (next === 1) { z.x = 0; z.y = 0; }
        clampPan(); apply(animate);
        if (next === 1) requestAnimationFrame(() => this.updateMarkupLayerBounds());
      };
      this.zoomBy = (factor) => {
        if (!isImage()) return;
        if (!factor) { this.resetZoom(true); return; }
        zoomAt(this.zoom.s * factor, { x: 0, y: 0 }, true);
      };
      el.querySelector('[data-zoom-in]')?.addEventListener('click', () => this.zoomBy(1.4));
      el.querySelector('[data-zoom-out]')?.addEventListener('click', () => this.zoomBy(1 / 1.4));
      el.querySelector('[data-zoom-reset]')?.addEventListener('click', () => this.zoomBy(0));
      stage.addEventListener('wheel', (event) => {
        if (!deskUsable() || ignore(event.target)) return;
        event.preventDefault();
        if (!event.ctrlKey && this.zoom.s > 1 && Math.abs(event.deltaX) > 0.5) {
          this.zoom.x -= event.deltaX; this.zoom.y -= event.deltaY; clampPan(); apply(false);
          return;
        }
        const speed = event.ctrlKey ? 0.012 : 0.0018;
        zoomAt(this.zoom.s * Math.exp(-clamp(event.deltaY, -120, 120) * speed * (event.deltaMode === 1 ? 16 : 1)), center(event.clientX, event.clientY), false);
      }, { passive: false });
      stage.addEventListener('dblclick', (event) => {
        if (!deskUsable() || ignore(event.target)) return;
        event.preventDefault();
        if (this.zoom.s > 1) this.resetZoom(true); else zoomAt(2.5, center(event.clientX, event.clientY), true);
      });
      const handleTap = (x, y) => {
        const now = Date.now(), point = center(x, y);
        if (lastTap && now - lastTap.t < 300 && Math.hypot(point.x - lastTap.x, point.y - lastTap.y) < 40) {
          clearTimeout(tapTimer); lastTap = null;
          if (this.zoom.s > 1) this.resetZoom(true); else zoomAt(2.5, point, true);
          return;
        }
        lastTap = { t: now, x: point.x, y: point.y };
        clearTimeout(tapTimer);
        tapTimer = setTimeout(() => { lastTap = null; if (!this.inline) el.classList.toggle('chrome-hidden'); }, 300);
      };
      stage.addEventListener('pointerdown', (event) => {
        if (ignore(event.target)) return;
        if (!this.mobile) {
          // Desktop: drag pans a zoomed image.
          if (!deskUsable() || this.zoom.s <= 1 || event.button !== 0) return;
          pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          try { stage.setPointerCapture(event.pointerId); } catch (_) {}
          gesture = { type: 'pan', x: event.clientX, y: event.clientY, zx: this.zoom.x, zy: this.zoom.y };
          el.classList.add('is-panning');
          event.preventDefault();
          return;
        }
        if (!usable()) return;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        try { stage.setPointerCapture(event.pointerId); } catch (_) {}
        const pts = [...pointers.values()];
        if (pts.length === 2) {
          gesture = { type: 'pinch', dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, s: this.zoom.s, x: this.zoom.x, y: this.zoom.y, mid: center((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2) };
        } else if (pts.length === 1) {
          gesture = { type: 'one', x: event.clientX, y: event.clientY, zx: this.zoom.x, zy: this.zoom.y, dx: 0, dy: 0, moved: false };
        }
      });
      stage.addEventListener('pointermove', (event) => {
        if (!gesture || !pointers.has(event.pointerId)) return;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (gesture.type === 'pan') {
          this.zoom.x = gesture.zx + event.clientX - gesture.x; this.zoom.y = gesture.zy + event.clientY - gesture.y;
          clampPan(); apply(false);
          return;
        }
        const pts = [...pointers.values()];
        if (gesture.type === 'pinch' && pts.length >= 2) {
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), mid = center((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
          const next = clamp(gesture.s * dist / gesture.dist, 1, 5), ratio = next / gesture.s;
          this.zoom = { s: next, x: mid.x - (gesture.mid.x - gesture.x) * ratio, y: mid.y - (gesture.mid.y - gesture.y) * ratio };
          clampPan(); apply(false);
          return;
        }
        if (gesture.type !== 'one') return;
        gesture.dx = event.clientX - gesture.x; gesture.dy = event.clientY - gesture.y;
        if (Math.hypot(gesture.dx, gesture.dy) > 8) gesture.moved = true;
        if (this.zoom.s > 1) { this.zoom.x = gesture.zx + gesture.dx; this.zoom.y = gesture.zy + gesture.dy; clampPan(); apply(false); return; }
        if (this.grow && gesture.moved && (gesture.away || (gesture.dy > 0 && gesture.dy > Math.abs(gesture.dx) && !gesture.across))) {
          gesture.away = true;
          img.style.transition = 'none';
          img.style.transform = `translate(${gesture.dx}px,${Math.max(0, gesture.dy)}px) scale(${Math.max(.7, 1 - Math.max(0, gesture.dy) / 1400)})`;
          if (this.markup?.layer) this.markup.layer.style.opacity = '0';
          return;
        }
        if (gesture.moved) gesture.across = true;
        if (gesture.moved && this.photos.length > 1 && Math.abs(gesture.dx) > Math.abs(gesture.dy)) {
          img.style.transition = 'none';
          img.style.transform = `translateX(${gesture.dx}px)`;
          img.style.opacity = String(Math.max(.4, 1 - Math.abs(gesture.dx) / Math.max(1, stage.clientWidth)));
          if (this.markup?.layer) this.markup.layer.style.opacity = '0';
        }
      });
      const end = (event) => {
        if (!pointers.has(event.pointerId)) return;
        pointers.delete(event.pointerId);
        if (!gesture) return;
        if (gesture.type === 'pan') { gesture = null; el.classList.remove('is-panning'); return; }
        if (gesture.type === 'pinch') {
          if (!pointers.size) { gesture = null; if (this.zoom.s < 1.06) { this.zoom.s = 1.0001; this.resetZoom(true); } }
          else { const [p] = [...pointers.values()]; gesture = { type: 'one', x: p.x, y: p.y, zx: this.zoom.x, zy: this.zoom.y, dx: 0, dy: 0, moved: true }; }
          return;
        }
        const g = gesture; gesture = null;
        const restore = (animate) => {
          img.style.transition = animate && !reduced() ? 'transform .22s cubic-bezier(.2,.8,.2,1),opacity .22s ease' : '';
          img.style.transform = ''; img.style.opacity = '';
          if (this.markup?.layer) this.markup.layer.style.opacity = '';
        };
        if (this.zoom.s > 1) { if (!g.moved) handleTap(event.clientX, event.clientY); return; }
        if (g.away) { if (g.dy > 90 && event.type !== 'pointercancel') this.close(); else restore(true); return; }
        if (g.moved && this.photos.length > 1 && Math.abs(g.dx) > 56 && Math.abs(g.dx) > Math.abs(g.dy) * 1.2 && event.type !== 'pointercancel' && (this.loop || this.photos[this.index + (g.dx < 0 ? 1 : -1)])) {
          const dir = g.dx < 0 ? 1 : -1;
          restore(false);
          this.show(this.index + dir);
          // The next photo slides in: its blurred thumbnail while the full image loads.
          const placeholder = el.querySelector('[data-photo-placeholder]');
          const incoming = el.classList.contains('image-loading') && placeholder && !placeholder.hidden ? placeholder : img;
          if (!reduced()) incoming.animate?.([{ transform: `translateX(${dir * 48}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
          return;
        }
        restore(true);
        if (!g.moved && event.type !== 'pointercancel') handleTap(event.clientX, event.clientY);
      };
      ['pointerup', 'pointercancel'].forEach((name) => stage.addEventListener(name, end));
      // The details sheet: the Details button opens it; the handle (or dragging it down), the scrim or Escape closes it.
      el.querySelector('[data-photo-details]')?.addEventListener('click', () => this.setSheet(!el.classList.contains('sheet-open')));
      el.querySelector('[data-photo-sheet-close]')?.addEventListener('click', () => this.setSheet(false));
      el.querySelector('[data-photo-sheet-scrim]')?.addEventListener('click', () => this.setSheet(false));
      const handle = el.querySelector('[data-photo-sheet-handle]');
      let sheetDrag = null;
      handle?.addEventListener('pointerdown', (event) => {
        if (!this.mobile || event.target.closest('button')) return;
        sheetDrag = { id: event.pointerId, y: event.clientY, dy: 0 };
        try { handle.setPointerCapture(event.pointerId); } catch (_) {}
        el.classList.add('sheet-dragging');
      });
      handle?.addEventListener('pointermove', (event) => {
        if (sheetDrag?.id !== event.pointerId) return;
        sheetDrag.dy = Math.max(0, event.clientY - sheetDrag.y);
        el.style.setProperty('--fm-sheet-drag', `${sheetDrag.dy}px`);
      });
      const dropSheet = (event) => {
        if (sheetDrag?.id !== event.pointerId) return;
        const close = sheetDrag.dy > 90;
        sheetDrag = null;
        el.classList.remove('sheet-dragging');
        el.style.removeProperty('--fm-sheet-drag');
        if (close) this.setSheet(false);
      };
      handle?.addEventListener('pointerup', dropSheet);
      handle?.addEventListener('pointercancel', dropSheet);
      el.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        if (this.markup?.moreOpen) { event.preventDefault(); event.stopPropagation(); this.markup.setMore(false); return; }
        const menu = el.querySelector('[data-photo-actions-menu].visible,[data-photo-tags-menu].visible');
        if (menu) { event.preventDefault(); event.stopPropagation(); this.closeMenu(); return; }
        if (el.classList.contains('sheet-open')) { event.preventDefault(); event.stopPropagation(); this.setSheet(false); }
      }, true);
      sync();
    }
    // The markup More sheet's own part on a phone: the photo's tags (the same editor as the details sheet) and a way
    // to comment, which opens the details sheet at its composer.
    renderMarkupMoreExtra(extra){
      if (!extra || !this.el) return;
      if (!extra.dataset.ready) {
        extra.dataset.ready = '1';
        extra.innerHTML = `<section class="fm-markup-more-section" data-markup-more-tags><h4>${escapeHtml(markupText('m_markup_tags', 'Tags'))}</h4><div class="fm-photo-tags" data-photo-tags></div></section><section class="fm-markup-more-section" data-markup-more-comments><button type="button" class="fm-markup-more-comment" data-markup-more-comment><i class="far fa-comment"></i><span>${escapeHtml(markupText('m_markup_add_comment', 'Comment on this photo'))}</span><span data-markup-more-comment-count></span></button></section>`;
        this.bindTagsHost(extra.querySelector('[data-photo-tags]'));
        extra.querySelector('[data-markup-more-comment]')?.addEventListener('click', () => this.commentFromMarkup());
      }
      this.renderTagsInto(extra.querySelector('[data-photo-tags]'), this.current());
      const count = extra.querySelector('[data-markup-more-comment-count]');
      if (count) count.textContent = cleanText(this.el.querySelector('[data-comment-count]')?.textContent);
      const comments = this.el.querySelector('[data-photo-comments]');
      extra.querySelector('[data-markup-more-comments]')?.toggleAttribute('hidden', !comments || !!comments.querySelector('.fmv-comments-off'));
    }
    commentFromMarkup(){
      this.markup?.setMore(false);
      this.setSheet(true);
      setTimeout(() => {
        if (!this.el?.classList.contains('sheet-open')) return;
        this.el.querySelector('.fm-photo-side .pn-composer [contenteditable="true"],.fm-photo-side .pn-composer textarea')?.focus?.();
      }, 340);
    }
    setSheet(open){
      if (!this.el) return;
      const next = !!open && !!this.mobile;
      this.el.classList.toggle('sheet-open', next);
      this.el.querySelector('[data-photo-details]')?.setAttribute('aria-expanded', String(next));
      const side = this.el.querySelector('.fm-photo-side');
      if (side) side.inert = this.mobile ? !next : this.el.classList.contains('side-collapsed');
      if (this.mobile) this.el.querySelector('[data-media-info]')?.setAttribute('aria-pressed', String(next));
    }
    refreshActions(){
      const host = this.el?.querySelector?.('[data-photo-custom-actions]');
      if (!host) return;
      const photo = this.current();
      const project = this.currentProject();
      const visible = this.actions.filter((action) => action && (typeof action.visible !== 'function' || action.visible({ photo, project, viewer: this }) !== false));
      host.innerHTML = visible.map((action, index) => {
        const label = typeof action.label === 'function' ? action.label({ photo, project, viewer: this }) : action.label;
        const icon = typeof action.icon === 'function' ? action.icon({ photo, project, viewer: this }) : action.icon;
        const className = typeof action.className === 'function' ? action.className({ photo, project, viewer: this }) : action.className;
        return `<button type="button" class="${escapeHtml(className || '')}" data-photo-custom-action="${index}">${icon ? `<i class="fas fa-${escapeHtml(cleanText(icon).replace(/^fa-/, ''))}"></i>` : '<i class="fas fa-circle-dot"></i>'} ${escapeHtml(label || 'Action')}</button>`;
      }).join('');
      host.querySelectorAll('[data-photo-custom-action]').forEach((button) => {
        button.addEventListener('click', async () => {
          const action = visible[Number(button.dataset.photoCustomAction || 0)];
          if (typeof action?.onClick !== 'function' || button.disabled) return;
          button.disabled = true;
          const pendingLabel = typeof action.pendingLabel === 'function' ? action.pendingLabel({ photo: this.current(), project: this.currentProject(), viewer: this }) : action.pendingLabel;
          if (pendingLabel) button.innerHTML = `<i class="fas fa-circle-notch fa-spin"></i> ${escapeHtml(pendingLabel)}`;
          try {
            await action.onClick({ photo: this.current(), project: this.currentProject(), viewer: this });
          } finally {
            button.disabled = false;
            this.closeMenu();
            this.refreshActions();
          }
        });
      });
    }
    refreshIndicators(options = {}){
      const host = this.el?.querySelector?.('[data-photo-indicators]');
      if (!host) return;
      const photo = this.current();
      const project = this.currentProject();
      const context = { photo, project, viewer: this };
      const visible = this.photos.length ? this.indicators.filter((indicator) => indicator && (typeof indicator.visible !== 'function' || indicator.visible(context) !== false)) : [];
      host.innerHTML = visible.map((indicator) => {
        const label = typeof indicator.label === 'function' ? indicator.label(context) : indicator.label;
        const detail = typeof indicator.detail === 'function' ? indicator.detail(context) : indicator.detail;
        const icon = typeof indicator.icon === 'function' ? indicator.icon(context) : indicator.icon;
        const tone = typeof indicator.tone === 'function' ? indicator.tone(context) : indicator.tone;
        const pulse = cleanText(options.pulseId) && cleanText(options.pulseId) === cleanText(indicator.id);
        return `<div class="fm-photo-indicator ${escapeHtml(tone || '')}${pulse ? ' pulse' : ''}" data-photo-indicator="${escapeHtml(indicator.id || '')}"><div class="fm-photo-indicator-icon"><i class="fas fa-${escapeHtml(icon || 'circle-info')}"></i></div><div><strong>${escapeHtml(label || 'Status')}</strong>${detail ? `<span>${escapeHtml(detail)}</span>` : ''}</div></div>`;
      }).join('');
    }
    handleOutsidePointer(event, phase){
      if (this.embedded || this.inline) return;
      if (this.modalHandle && !this.modalHandle.isTop?.()) return;
      if (!this.el || this.el.contains(event.target)) return;
      // Layout controls around the viewer (the project window's details tray and its toggle) change its room, not what
      // it shows: a click there leaves it open, and above the window, which raises itself on the press (GP-215).
      if (event.target?.closest?.('[data-media-viewer-keep]')) {
        if (phase === 'down') setTimeout(() => { if (!this.closed) this.modalHandle?.bringToFront?.(); }, 0);
        return;
      }
      const rect = this.el.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      if (!outside) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      if (phase === 'down') {
        this.outsidePointerDown = true;
        return;
      }
      if (this.outsidePointerDown) this.close();
      this.outsidePointerDown = false;
    }
    layoutTarget(){
      if (this.inline) return this.host;
      return this.boundsTarget
        || document.getElementById('mainPanels')
        || document.querySelector('.main-panels')
        || document.querySelector('.main')
        || document.body;
    }
    bindLayoutObserver(){
      this.layoutObserver?.disconnect?.();
      if (typeof root.ResizeObserver !== 'function') return;
      this.layoutObserver = new root.ResizeObserver(() => {
        if (this.inline) this.checkCompact();
        this.scheduleLayoutRefresh();
      });
      const target = this.layoutTarget();
      if (target) this.layoutObserver.observe(target);
      const stage = this.el?.querySelector?.('[data-photo-stage]');
      if (stage && stage !== target) this.layoutObserver.observe(stage);
    }
    scheduleLayoutRefresh(){
      if (!this.el?.isConnected || this.closed) return;
      if (this.layoutFrame) cancelAnimationFrame(this.layoutFrame);
      this.layoutFrame = requestAnimationFrame(() => {
        this.layoutFrame = 0;
        this.updateBounds();
        requestAnimationFrame(() => this.updateMarkupLayerBounds());
      });
      if (this.layoutSettleTimer) clearTimeout(this.layoutSettleTimer);
      this.layoutSettleTimer = setTimeout(() => {
        this.layoutSettleTimer = 0;
        if (!this.el?.isConnected || this.closed) return;
        this.updateBounds();
        requestAnimationFrame(() => this.updateMarkupLayerBounds());
        try { this.pdf?.resize?.(); } catch (_) {}
      }, 180);
    }
    updateBounds(){
      if (!this.el) return;
      if (this.inline) { this.checkCompact(); return; }
      // A phone shows the item full screen, over the project window's header.
      if (this.mobile) {
        Object.assign(this.el.style, { top: '0px', left: '0px', width: `${window.innerWidth}px`, height: `${window.innerHeight}px` });
        return;
      }
      const target = this.layoutTarget();
      const rect = target.getBoundingClientRect();
      const top = Math.max(0, rect.top);
      const left = Math.max(0, rect.left);
      const width = Math.max(280, rect.width || window.innerWidth - left);
      const height = Math.max(280, rect.height || window.innerHeight - top);
      Object.assign(this.el.style, {
        top: `${top}px`,
        left: `${left}px`,
        width: `${width}px`,
        height: `${height}px`
      });
      const narrow = width < 900;
      if (narrow !== this.el.classList.contains('is-narrow')) {
        this.el.classList.toggle('is-narrow', narrow);
        this.narrowSideOpen = false;
        this.applySide();
      }
    }
    updateMarkupLayerBounds(){
      const stage = this.el?.querySelector?.('[data-photo-stage]');
      const img = this.el?.querySelector?.('[data-photo-img]');
      const layer = this.markup?.layer;
      if (!stage || !img || !layer) return;
      if (this.zoom && this.zoom.s !== 1) return;
      const stageRect = stage.getBoundingClientRect();
      const imgRect = img.getBoundingClientRect();
      if (!stageRect.width || !stageRect.height || !imgRect.width || !imgRect.height) return;
      Object.assign(layer.style, {
        inset: 'auto',
        left: `${Math.max(0, imgRect.left - stageRect.left)}px`,
        top: `${Math.max(0, imgRect.top - stageRect.top)}px`,
        width: `${Math.max(1, imgRect.width)}px`,
        height: `${Math.max(1, imgRect.height)}px`
      });
      this.markup.refreshTextBoxLayout?.();
    }
    updateCommentCount(){
      const el = this.el?.querySelector?.('[data-comment-count]');
      if (!el) return;
      const id = this.commentThreadId;
      const notes = id ? (root.Portal?.ProjectNotes?.all?.({ id }) || []) : [];
      el.textContent = notes.length ? String(notes.length) : '';
    }
    mountPhotoComments(photo){
      const host=this.el.querySelector('[data-photo-comments]');
      if(!host || this.commentsClosed)return;
      this.commentWorkspaces=this.commentWorkspaces || new Map();
      const mediaId=photo ? cleanText(photo.media_id || photo.mediaId) : '';
      // A project document that is not a media file (an invoice, a delivered report) is discussed by its
      // project and document id: the opener passes comment_document (GP-68).
      const target=!mediaId && photo?.comment_document && typeof photo.comment_document==='object' ? photo.comment_document : null;
      const commentDocument=target && cleanText(target.project_id) && cleanText(target.document_id) ? {project_id:cleanText(target.project_id),document_id:cleanText(target.document_id),title:cleanText(target.title)} : null;
      const threadId=mediaId ? 'photo:'+mediaId : commentDocument ? `document:${commentDocument.project_id}:${commentDocument.document_id}` : '';
      this.commentThreadId=threadId;
      for(const workspace of this.commentWorkspaces.values())workspace.handle.setVisible?.(false);
      host.replaceChildren();
      const tools=this.el.querySelector('[data-comment-tools]');
      if(tools)tools.hidden=!threadId;
      this.updateCommentCount();
      if(!photo)return;
      const noun=this.nounFor(photo);
      const offCard=(icon,title,body)=>{host.innerHTML=`<div class="fmv-comments-off"><i class="${icon}"></i><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span></div>`;};
      if(!threadId){
        const body={
          photo:(globalThis.PlatformLanguage?.text("markup","m_viewer_comments_after_save_photo","Comments open once this photo is saved to the project.") ?? "Comments open once this photo is saved to the project."),
          video:(globalThis.PlatformLanguage?.text("markup","m_viewer_comments_after_save_video","Comments open once this video is saved to the project.") ?? "Comments open once this video is saved to the project."),
          file:(globalThis.PlatformLanguage?.text("markup","m_viewer_comments_after_save_file","Comments open once this file is saved to the project.") ?? "Comments open once this file is saved to the project.")
        }[noun] || (globalThis.PlatformLanguage?.text("markup","m_viewer_comments_after_save_document","Comments open once this document is saved to the project.") ?? "Comments open once this document is saved to the project.");
        offCard('far fa-comment-dots',(globalThis.PlatformLanguage?.text("markup","m_viewer_comments_unavailable","No comments here yet") ?? "No comments here yet"),body);
        return;
      }
      const notes=root.Portal?.ProjectNotes;
      if(!notes?.mount){offCard('fas fa-triangle-exclamation',(globalThis.PlatformLanguage?.text("markup","m_viewer_comments_failed","Comments couldn't load") ?? "Comments couldn't load"),(globalThis.PlatformLanguage?.text("markup","m_viewer_comments_failed_body","Close and reopen this viewer to try again.") ?? "Close and reopen this viewer to try again."));return;}
      const workspaceKey=mediaId || threadId;
      let workspace=this.commentWorkspaces.get(workspaceKey);
      if(!workspace){
        const node=document.createElement('div');node.className='fmv-comments-node';
        host.append(node);
        const handle=notes.mount(node,{project:mediaId ? {id:threadId,commentMediaId:mediaId} : {id:threadId,commentDocument},kind:'photo-comments',commentNoun:noun,onPosted:message=>{
          const project=photo.__project || this.project || {};
          if(mediaId)root.Portal?.PhotoFeed?.trackActivity?.({type:'photo_commented',summary:'Commented on media',actor_name:userName(),actor_email:userEmail(),target:{media_id:mediaId,photo_id:photoId(photo),project_id:this.currentProjectId(project),project_title:project.title || project.address || '',project_address:project.address || ''},metadata:{comment_id:message?.id || '',mention_count:message?.mention_users?.length || 0}},{source:'photo_comments'});
          this.onChange?.({photo,comment:message});
        }});
        workspace={node,handle};this.commentWorkspaces.set(workspaceKey,workspace);
        Promise.resolve(handle?.ready).then(()=>{if(this.commentThreadId===threadId)this.updateCommentCount();}).catch(()=>{});
      }else{host.append(workspace.node);workspace.handle.refresh().then(()=>this.updateCommentCount()).catch(()=>{});}
    }
    mentionUserFromChip(chip){
      return {
        id: cleanText(chip?.dataset?.photoMentionUser),
        name: cleanText(chip?.dataset?.photoMentionName),
        email: cleanText(chip?.dataset?.photoMentionEmail),
        avatar: cleanText(chip?.dataset?.photoMentionAvatar)
      };
    }
    positionMentionCard(chip){
      const card = chip?.querySelector?.('.fm-photo-mention-card');
      if (!chip || !card) return;
      const rect = chip.getBoundingClientRect();
      card.classList.add('visible');
      const cardRect = card.getBoundingClientRect();
      const width = cardRect.width || 260;
      const height = cardRect.height || 74;
      let left = rect.left;
      let top = rect.top - height - 8;
      if (top < 8) top = rect.bottom + 8;
      if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
      left = Math.max(8, left);
      top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
    }
    hideMentionCard(chip){
      chip?.querySelector?.('.fm-photo-mention-card')?.classList.remove('visible');
    }
    openMentionUser(chip){
      const user = this.mentionUserFromChip(chip);
      if (!user.id && !user.email && !user.name) return;
      void root.Portal?.PhotoFeed?.openPerson?.(user);
    }
    bindMentionInteractions(rootEl){
      rootEl.querySelectorAll('[data-photo-mention-user]').forEach((chip) => {
        chip.addEventListener('mouseenter', () => this.positionMentionCard(chip));
        chip.addEventListener('focus', () => this.positionMentionCard(chip));
        chip.addEventListener('mouseleave', () => this.hideMentionCard(chip));
        chip.addEventListener('blur', () => this.hideMentionCard(chip));
        chip.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.openMentionUser(chip);
        });
        chip.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          this.openMentionUser(chip);
        });
      });
    }

  }

  function openMediaViewer(options = {}){
    return new MediaViewer(options);
  }

  // Backward-compatible photo entry point. Photo callers retain the same defaults.
  function openPhotoViewer(options = {}){
    return openMediaViewer(options);
  }

  // The viewer inline in a host element (no modal, no outside-click close): the stage, a filmstrip underneath and a
  // compact header with optional toolbar buttons. Below CAROUSEL_COMPACT_WIDTH of host width it behaves like the
  // phone viewer (details in a bottom sheet inside the host); wider, details and comments sit in a right column.
  function mountMediaCarousel(host, options = {}){
    if (!host || host.nodeType !== 1) throw new Error('mountMediaCarousel needs a host element.');
    const viewer = new MediaViewer({ ...options, photos: Array.isArray(options.photos) ? options.photos : (Array.isArray(options.items) ? options.items : []), host, embedded: true });
    return {
      viewer,
      setItems: (items, opts = { keepSelection: true }) => viewer.setItems(items, opts),
      select: (indexOrId) => viewer.select(indexOrId),
      setVisible: (visible) => viewer.setVisible(visible),
      resize: () => viewer.resize(),
      destroy: () => viewer.close(),
      get index(){ return viewer.index; },
      current: () => (viewer.photos.length ? viewer.current() : null)
    };
  }

  // A photo marked up in place (GP-259's camera: the pen on a session thumbnail), with the phone viewer's bottom row
  // and More sheet. Fills `host`; the photo fits inside, shown blurred from `placeholder` until `src` has loaded.
  // Done hands the items to onDone (the format saveMarkup takes) and Cancel calls onCancel; the caller saves and
  // removes it (destroy()).
  // ---------------------------------------------------------------- photo editor (GP-259)
  // Crop, rotate a quarter turn at a time, and adjust brightness, contrast, saturation and warmth with live sliders.
  // Opened from the phone markup's More sheet; Save bakes the edits into a new JPEG (the original stays) and hands it
  // to options.onSave(file, edits, items) with the photo's markup moved onto the edited picture.
  const PHOTO_ADJUSTMENTS = [
    ['brightness', 'fas fa-sun', 'm_edit_brightness', 'Brightness'],
    ['contrast', 'fas fa-circle-half-stroke', 'm_edit_contrast', 'Contrast'],
    ['saturation', 'fas fa-droplet', 'm_edit_saturation', 'Saturation'],
    ['warmth', 'fas fa-temperature-half', 'm_edit_warmth', 'Warmth']
  ];
  const PHOTO_CROP_RATIOS = [['free', 0, 'm_edit_crop_free', 'Free'], ['square', 1, 'm_edit_crop_square', 'Square'], ['4:3', 4 / 3, '', '4:3'], ['3:4', 3 / 4, '', '3:4'], ['16:9', 16 / 9, '', '16:9']];
  /** The colour adjustments on raw RGBA pixels, the same for the live preview and the saved photo. Values -100..100. */
  function adjustPhotoPixels(data, adjust = {}){
    const b = (Number(adjust.brightness) || 0) / 100, c = (Number(adjust.contrast) || 0) / 100;
    const s = (Number(adjust.saturation) || 0) / 100, w = (Number(adjust.warmth) || 0) / 100;
    if (!b && !c && !s && !w) return data;
    const factor = c >= 0 ? 1 + c * 1.4 : 1 + c * 0.85;
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i += 1) lut[i] = ((i + b * 90) - 128) * factor + 128;
    const sat = 1 + s, warmR = w * 26, warmB = -w * 26;
    for (let i = 0; i < data.length; i += 4) {
      let r = lut[data[i]], g = lut[data[i + 1]], bl = lut[data[i + 2]];
      if (sat !== 1) { const gray = 0.299 * r + 0.587 * g + 0.114 * bl; r = gray + (r - gray) * sat; g = gray + (g - gray) * sat; bl = gray + (bl - gray) * sat; }
      data[i] = r + warmR; data[i + 1] = g; data[i + 2] = bl + warmB;
    }
    return data;
  }
  /** Markup items moved onto the edited photo: turned `turns` quarter turns clockwise, then cut to `crop` (0..1). */
  function transformMarkupItems(items = [], turns = 0, crop = { x: 0, y: 0, w: 1, h: 1 }, aspect = 1){
    const q = ((Number(turns) || 0) % 4 + 4) % 4;
    const turn = (x, y) => { let px = x, py = y; for (let i = 0; i < q; i += 1) { const nx = 1 - py; py = px; px = nx; } return [px, py]; };
    const map = (x, y) => { const [rx, ry] = turn(Number(x) || 0, Number(y) || 0); return [(rx - crop.x) / crop.w, (ry - crop.y) / crop.h]; };
    const inside = (xs, ys) => Math.max(...xs) > 0 && Math.min(...xs) < 1 && Math.max(...ys) > 0 && Math.min(...ys) < 1;
    const out = [];
    for (const source of Array.isArray(items) ? items : []) {
      const item = JSON.parse(JSON.stringify(source || {}));
      const xs = [], ys = [];
      if (Array.isArray(item.points)) item.points = item.points.map((point) => { const [x, y] = map(point.x, point.y); xs.push(x); ys.push(y); return { ...point, x, y }; });
      if (item.x1 != null && item.y1 != null && item.x2 != null && item.y2 != null) {
        const [x1, y1] = map(item.x1, item.y1), [x2, y2] = map(item.x2, item.y2);
        Object.assign(item, { x1, y1, x2, y2 }); xs.push(x1, x2); ys.push(y1, y2);
      }
      if (item.x != null && item.y != null && item.width != null && item.height != null) {
        const [ax, ay] = map(item.x, item.y), [bx, by] = map(Number(item.x) + Number(item.width), Number(item.y) + Number(item.height));
        const left = Math.min(ax, bx), top = Math.min(ay, by);
        // A box keeps its own shape on screen (text stays upright); only where it sits moves. `aspect` is the
        // original photo's width over its height, for the box's size in the turned picture's units.
        const ratio = Number(aspect) > 0 ? Number(aspect) : 1;
        const width = (q % 2 ? Number(item.width) * ratio : Number(item.width)) / crop.w;
        const height = (q % 2 ? Number(item.height) / ratio : Number(item.height)) / crop.h;
        const cx = (ax + bx) / 2, cy = (ay + by) / 2;
        Object.assign(item, { x: cx - width / 2, y: cy - height / 2, width, height });
        delete item.naturalWidth; delete item.naturalHeight;
        xs.push(left, Math.max(ax, bx)); ys.push(top, Math.max(ay, by));
      }
      if (xs.length && !inside(xs, ys)) continue;
      out.push(item);
    }
    return out;
  }
  function loadPhotoImage(src){
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('The photo could not be loaded for editing.'));
      img.src = src;
    });
  }
  function photoEditorStyles(doc = document){
    if (doc.getElementById('fm-photo-editor-style')) return;
    const style = doc.createElement('style');
    style.id = 'fm-photo-editor-style';
    style.textContent = `
.fm-pe{position:fixed;inset:0;z-index:2147483400;display:flex;flex-direction:column;background:#000;color:#fff;font-family:inherit;animation:fmPeIn .2s ease-out;-webkit-tap-highlight-color:transparent}
.fm-pe.leaving{animation:fmPeOut .16s ease-in forwards}
.fm-pe *{box-sizing:border-box}
.fm-pe-bar{flex:none;display:flex;align-items:center;gap:10px;padding:calc(var(--fm-window-safe-top,env(safe-area-inset-top,0px)) + 8px) 12px 8px}
.fm-pe-bar strong{flex:1;text-align:center;font-size:16px}
.fm-pe-bar button{height:38px;padding:0 16px;border:0;border-radius:999px;background:rgba(255,255,255,.12);color:#fff;font:inherit;font-size:14px;font-weight:700;cursor:pointer;transition:transform .12s ease,opacity .2s ease}
.fm-pe-bar button:active{transform:scale(.94)}
.fm-pe-bar [data-pe-save]{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fm-pe-bar button:disabled{opacity:.5}
.fm-pe-stage{position:relative;flex:1;min-height:0;display:grid;place-items:center;padding:18px;touch-action:none;overflow:hidden}
.fm-pe-box{position:relative;line-height:0;transition:transform .24s cubic-bezier(.2,.8,.2,1)}
.fm-pe-box.turning{transform:rotate(90deg) scale(.86)}
.fm-pe-box.turning-back{transform:rotate(-90deg) scale(.86)}
.fm-pe-box canvas{display:block;max-width:100%;max-height:100%}
.fm-pe-crop{position:absolute;inset:0;pointer-events:none}
.fm-pe-frame{position:absolute;border:2px solid #fff;box-shadow:0 0 0 9999px rgba(0,0,0,.55);pointer-events:auto;touch-action:none;cursor:move}
.fm-pe-frame::before,.fm-pe-frame::after{content:'';position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,transparent calc(33.3% - .5px),rgba(255,255,255,.45) calc(33.3% - .5px),rgba(255,255,255,.45) calc(33.3% + .5px),transparent calc(33.3% + .5px),transparent calc(66.6% - .5px),rgba(255,255,255,.45) calc(66.6% - .5px),rgba(255,255,255,.45) calc(66.6% + .5px),transparent calc(66.6% + .5px));opacity:0;transition:opacity .2s ease}
.fm-pe-frame::after{background:linear-gradient(transparent calc(33.3% - .5px),rgba(255,255,255,.45) calc(33.3% - .5px),rgba(255,255,255,.45) calc(33.3% + .5px),transparent calc(33.3% + .5px),transparent calc(66.6% - .5px),rgba(255,255,255,.45) calc(66.6% - .5px),rgba(255,255,255,.45) calc(66.6% + .5px),transparent calc(66.6% + .5px))}
.fm-pe[data-tool=crop] .fm-pe-frame::before,.fm-pe[data-tool=crop] .fm-pe-frame::after{opacity:1}
.fm-pe:not([data-tool=crop]) .fm-pe-frame{pointer-events:none}
.fm-pe-handle{position:absolute;width:34px;height:34px;margin:-17px 0 0 -17px;pointer-events:auto;touch-action:none}
.fm-pe-handle::before{content:'';position:absolute;left:9px;top:9px;width:16px;height:16px;border:4px solid #fff;border-radius:2px}
.fm-pe-handle[data-pe-handle=tl]{left:0;top:0}.fm-pe-handle[data-pe-handle=tl]::before{border-right:0;border-bottom:0}
.fm-pe-handle[data-pe-handle=tr]{left:100%;top:0}.fm-pe-handle[data-pe-handle=tr]::before{border-left:0;border-bottom:0}
.fm-pe-handle[data-pe-handle=bl]{left:0;top:100%}.fm-pe-handle[data-pe-handle=bl]::before{border-right:0;border-top:0}
.fm-pe-handle[data-pe-handle=br]{left:100%;top:100%}.fm-pe-handle[data-pe-handle=br]::before{border-left:0;border-top:0}
.fm-pe:not([data-tool=crop]) .fm-pe-handle{display:none}
.fm-pe-loader{position:absolute;left:50%;top:50%;width:30px;height:30px;margin:-15px;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;border-radius:50%;animation:fmPeSpin .8s linear infinite}
.fm-pe-loader[hidden]{display:none}
.fm-pe-panel{flex:none;min-height:96px;padding:6px 14px 4px;display:none;animation:fmPeUp .22s cubic-bezier(.2,.8,.2,1)}
.fm-pe[data-tool=crop] [data-pe-panel=crop],.fm-pe[data-tool=rotate] [data-pe-panel=rotate],.fm-pe[data-tool=adjust] [data-pe-panel=adjust]{display:block}
.fm-pe-chips{display:flex;gap:8px;overflow-x:auto;padding:4px 0 8px;scrollbar-width:none}
.fm-pe-chips::-webkit-scrollbar{display:none}
.fm-pe-chip{flex:none;display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 14px;border:1px solid rgba(255,255,255,.2);border-radius:999px;background:transparent;color:#fff;font:inherit;font-size:13px;font-weight:600;cursor:pointer;transition:background .16s ease,color .16s ease,transform .12s ease}
.fm-pe-chip:active{transform:scale(.94)}
.fm-pe-chip[aria-pressed=true]{background:#fff;color:#101828;border-color:#fff}
.fm-pe-chip small{font-size:11px;opacity:.7;font-variant-numeric:tabular-nums}
.fm-pe-rotate{display:flex;justify-content:center;gap:14px;padding:6px 0}
.fm-pe-rotate button{display:flex;flex-direction:column;align-items:center;gap:6px;width:96px;padding:10px 0;border:0;border-radius:16px;background:rgba(255,255,255,.1);color:#fff;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;transition:transform .12s ease}
.fm-pe-rotate button i{font-size:20px}
.fm-pe-rotate button:active{transform:scale(.92)}
.fm-pe-slider{display:flex;align-items:center;gap:12px;padding:6px 2px}
.fm-pe-slider input{flex:1;accent-color:#fff;height:28px}
.fm-pe-slider output{width:42px;text-align:right;font-size:13px;font-variant-numeric:tabular-nums;color:rgba(255,255,255,.8)}
.fm-pe-reset{border:0;background:none;color:rgba(255,255,255,.75);font:inherit;font-size:13px;font-weight:600;padding:6px;cursor:pointer}
.fm-pe-tabs{flex:none;display:flex;justify-content:space-around;padding:6px 8px calc(var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px)) + 8px);border-top:1px solid rgba(255,255,255,.08)}
.fm-pe-tabs button{flex:1;max-width:120px;display:flex;flex-direction:column;align-items:center;gap:5px;padding:8px 0;border:0;border-radius:14px;background:none;color:rgba(255,255,255,.65);font:inherit;font-size:12px;font-weight:600;cursor:pointer;transition:color .16s ease,background .16s ease}
.fm-pe-tabs button i{font-size:18px}
.fm-pe-tabs button[aria-selected=true]{color:#fff;background:rgba(255,255,255,.12)}
@keyframes fmPeIn{from{opacity:0}}@keyframes fmPeOut{to{opacity:0}}@keyframes fmPeUp{from{opacity:0;transform:translateY(8px)}}@keyframes fmPeSpin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.fm-pe,.fm-pe-panel,.fm-pe-box{animation:none;transition:none}}
`;
    doc.head.append(style);
  }
  /**
   * openPhotoEditor({ src, previewSrc, tool: 'crop'|'rotate'|'adjust', items, onSave(file, edits, items), onClose(saved) })
   * shows at once on the photo already on screen (previewSrc) and loads the full photo (src) for saving.
   */
  function openPhotoEditor(options = {}){
    const doc = document;
    photoEditorStyles(doc);
    const el = doc.createElement('div');
    el.className = 'fm-pe';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', markupText('m_edit_title', 'Edit photo'));
    const tab = (key, icon, textKey, fallback) => `<button type="button" role="tab" data-pe-tab="${key}"><i class="${icon}" aria-hidden="true"></i><span>${escapeHtml(markupText(textKey, fallback))}</span></button>`;
    el.innerHTML = `
      <header class="fm-pe-bar"><button type="button" data-pe-cancel>${escapeHtml(markupText('m_edit_cancel', 'Cancel'))}</button><strong>${escapeHtml(markupText('m_edit_title', 'Edit photo'))}</strong><button type="button" data-pe-save>${escapeHtml(markupText('m_edit_save', 'Save'))}</button></header>
      <div class="fm-pe-stage"><div class="fm-pe-box"><canvas></canvas><div class="fm-pe-crop"><div class="fm-pe-frame" data-pe-frame>${['tl', 'tr', 'bl', 'br'].map((h) => `<span class="fm-pe-handle" data-pe-handle="${h}"></span>`).join('')}</div></div></div><span class="fm-pe-loader" hidden></span></div>
      <div class="fm-pe-panel" data-pe-panel="crop"><div class="fm-pe-chips">${PHOTO_CROP_RATIOS.map(([key, , textKey, fallback]) => `<button type="button" class="fm-pe-chip" data-pe-ratio="${key}" aria-pressed="${key === 'free'}">${escapeHtml(textKey ? markupText(textKey, fallback) : fallback)}</button>`).join('')}<button type="button" class="fm-pe-reset" data-pe-crop-reset>${escapeHtml(markupText('m_edit_reset', 'Reset'))}</button></div></div>
      <div class="fm-pe-panel" data-pe-panel="rotate"><div class="fm-pe-rotate"><button type="button" data-pe-rotate="-1"><i class="fas fa-rotate-left" aria-hidden="true"></i>${escapeHtml(markupText('m_edit_rotate_left', 'Rotate left'))}</button><button type="button" data-pe-rotate="1"><i class="fas fa-rotate-right" aria-hidden="true"></i>${escapeHtml(markupText('m_edit_rotate_right', 'Rotate right'))}</button></div></div>
      <div class="fm-pe-panel" data-pe-panel="adjust"><div class="fm-pe-chips">${PHOTO_ADJUSTMENTS.map(([key, icon, textKey, fallback]) => `<button type="button" class="fm-pe-chip" data-pe-adjust="${key}" aria-pressed="false"><i class="${icon}" aria-hidden="true"></i>${escapeHtml(markupText(textKey, fallback))} <small data-pe-value="${key}">0</small></button>`).join('')}<button type="button" class="fm-pe-reset" data-pe-adjust-reset>${escapeHtml(markupText('m_edit_reset', 'Reset'))}</button></div><label class="fm-pe-slider"><input type="range" min="-100" max="100" step="1" value="0" data-pe-range aria-label="${escapeHtml(markupText('m_edit_amount', 'Amount'))}"><output data-pe-output>0</output></label></div>
      <nav class="fm-pe-tabs" role="tablist">${tab('crop', 'fas fa-crop-simple', 'm_edit_crop', 'Crop')}${tab('rotate', 'fas fa-rotate-right', 'm_edit_rotate', 'Rotate')}${tab('adjust', 'fas fa-sliders', 'm_edit_adjust', 'Adjust')}</nav>`;
    doc.body.append(el);
    const $ = (sel) => el.querySelector(sel);
    const canvas = $('canvas'), box = $('.fm-pe-box'), stage = $('.fm-pe-stage'), frame = $('[data-pe-frame]'), range = $('[data-pe-range]');
    const state = { turns: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, ratio: 0, adjust: { brightness: 0, contrast: 0, saturation: 0, warmth: 0 }, active: 'brightness', base: null, img: null, closed: false, frameRequest: 0 };
    let previewImage = null;
    const turned = () => state.turns % 2 === 1;
    const natural = () => ({ w: previewImage?.naturalWidth || 4, h: previewImage?.naturalHeight || 3 });
    const rotatedSize = () => { const n = natural(); return turned() ? { w: n.h, h: n.w } : n; };
    // The picture as it is turned, at the size it shows, kept so a slider only repaints colours.
    function drawBase(){
      if (!previewImage) return;
      const rs = rotatedSize(), rect = stage.getBoundingClientRect();
      const fit = Math.min((rect.width - 36) / rs.w, (rect.height - 36) / rs.h, 1.5);
      const scale = Math.min(fit * Math.min(root.devicePixelRatio || 1, 2), 1600 / Math.max(rs.w, rs.h));
      canvas.width = Math.max(1, Math.round(rs.w * scale)); canvas.height = Math.max(1, Math.round(rs.h * scale));
      canvas.style.width = `${Math.round(rs.w * fit)}px`; canvas.style.height = `${Math.round(rs.h * fit)}px`;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(state.turns * Math.PI / 2);
      const n = natural(), dw = (turned() ? canvas.height : canvas.width), dh = (turned() ? canvas.width : canvas.height);
      ctx.drawImage(previewImage, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      state.base = ctx.getImageData(0, 0, canvas.width, canvas.height);
      void n;
      paint();
    }
    function paint(){
      if (!state.base) return;
      cancelAnimationFrame(state.frameRequest);
      state.frameRequest = requestAnimationFrame(() => {
        const out = new ImageData(new Uint8ClampedArray(state.base.data), state.base.width, state.base.height);
        adjustPhotoPixels(out.data, state.adjust);
        canvas.getContext('2d').putImageData(out, 0, 0);
      });
      placeFrame();
    }
    function placeFrame(){
      const c = state.crop;
      Object.assign(frame.style, { left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%` });
    }
    function setTool(tool){
      el.dataset.tool = ['crop', 'rotate', 'adjust'].includes(tool) ? tool : 'crop';
      el.querySelectorAll('[data-pe-tab]').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.peTab === el.dataset.tool)));
    }
    function syncAdjust(){
      el.querySelectorAll('[data-pe-adjust]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.peAdjust === state.active)));
      PHOTO_ADJUSTMENTS.forEach(([key]) => { const value = el.querySelector(`[data-pe-value="${key}"]`); if (value) value.textContent = String(state.adjust[key]); });
      range.value = String(state.adjust[state.active]);
      $('[data-pe-output]').textContent = String(state.adjust[state.active]);
    }
    // Crop: drag a corner to resize, inside the frame to move; a ratio keeps the frame's shape in photo pixels.
    function fitRatio(crop, anchor){
      if (!state.ratio) return crop;
      const rs = rotatedSize(), target = state.ratio * rs.h / rs.w; // width / height in 0..1 units
      let { x, y, w, h } = crop;
      if (w / h > target) w = h * target; else h = w / target;
      if (w > 1) { w = 1; h = w / target; } if (h > 1) { h = 1; w = h * target; }
      if (anchor?.includes('l')) x = crop.x + crop.w - w;
      if (anchor?.includes('t')) y = crop.y + crop.h - h;
      return { x: Math.max(0, Math.min(1 - w, x)), y: Math.max(0, Math.min(1 - h, y)), w, h };
    }
    let drag = null;
    frame.addEventListener('pointerdown', (event) => {
      if (el.dataset.tool !== 'crop') return;
      event.preventDefault();
      const handle = event.target.closest('[data-pe-handle]')?.dataset.peHandle || 'move';
      const rect = canvas.getBoundingClientRect();
      drag = { id: event.pointerId, handle, x: event.clientX, y: event.clientY, start: { ...state.crop }, rect };
      try { frame.setPointerCapture(event.pointerId); } catch (_) {}
    });
    frame.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      const dx = (event.clientX - drag.x) / drag.rect.width, dy = (event.clientY - drag.y) / drag.rect.height, s = drag.start, min = 0.08;
      let { x, y, w, h } = s;
      if (drag.handle === 'move') { x = Math.max(0, Math.min(1 - w, s.x + dx)); y = Math.max(0, Math.min(1 - h, s.y + dy)); }
      else {
        if (drag.handle.includes('l')) { x = Math.max(0, Math.min(s.x + s.w - min, s.x + dx)); w = s.x + s.w - x; }
        if (drag.handle.includes('r')) w = Math.max(min, Math.min(1 - s.x, s.w + dx));
        if (drag.handle.includes('t')) { y = Math.max(0, Math.min(s.y + s.h - min, s.y + dy)); h = s.y + s.h - y; }
        if (drag.handle.includes('b')) h = Math.max(min, Math.min(1 - s.y, s.h + dy));
      }
      state.crop = drag.handle === 'move' ? { x, y, w, h } : fitRatio({ x, y, w, h }, drag.handle);
      placeFrame();
    });
    const endDrag = (event) => { if (drag?.id === event.pointerId) drag = null; };
    frame.addEventListener('pointerup', endDrag);
    frame.addEventListener('pointercancel', endDrag);
    el.querySelectorAll('[data-pe-ratio]').forEach((button) => button.addEventListener('click', () => {
      const entry = PHOTO_CROP_RATIOS.find(([key]) => key === button.dataset.peRatio);
      state.ratio = entry ? entry[1] : 0;
      el.querySelectorAll('[data-pe-ratio]').forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
      if (state.ratio) {
        const centred = fitRatio({ x: 0, y: 0, w: 1, h: 1 });
        state.crop = { ...centred, x: (1 - centred.w) / 2, y: (1 - centred.h) / 2 };
      }
      placeFrame();
    }));
    $('[data-pe-crop-reset]').addEventListener('click', () => { state.ratio = 0; state.crop = { x: 0, y: 0, w: 1, h: 1 }; el.querySelectorAll('[data-pe-ratio]').forEach((other) => other.setAttribute('aria-pressed', String(other.dataset.peRatio === 'free'))); placeFrame(); });
    // Rotate: a quarter turn per tap, animated, the crop turning with the picture.
    el.querySelectorAll('[data-pe-rotate]').forEach((button) => button.addEventListener('click', () => {
      const direction = Number(button.dataset.peRotate) > 0 ? 1 : -1;
      box.classList.add(direction > 0 ? 'turning' : 'turning-back');
      setTimeout(() => {
        state.turns = (state.turns + direction + 4) % 4;
        const c = state.crop;
        state.crop = direction > 0 ? { x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - (c.x + c.w), w: c.h, h: c.w };
        box.style.transition = 'none';
        box.classList.remove('turning', 'turning-back');
        drawBase();
        void box.offsetWidth; box.style.transition = '';
      }, 200);
    }));
    // Adjust: pick what to change, then slide; the picture follows the finger.
    el.querySelectorAll('[data-pe-adjust]').forEach((button) => {
      button.addEventListener('click', () => { state.active = button.dataset.peAdjust; syncAdjust(); });
      button.addEventListener('dblclick', () => { state.adjust[button.dataset.peAdjust] = 0; syncAdjust(); paint(); });
    });
    range.addEventListener('input', () => { state.adjust[state.active] = Number(range.value) || 0; syncAdjust(); paint(); });
    $('[data-pe-adjust-reset]').addEventListener('click', () => { PHOTO_ADJUSTMENTS.forEach(([key]) => { state.adjust[key] = 0; }); syncAdjust(); paint(); });
    el.querySelectorAll('[data-pe-tab]').forEach((button) => button.addEventListener('click', () => setTool(button.dataset.peTab)));
    const close = (saved = false) => {
      if (state.closed) return;
      state.closed = true;
      root.removeEventListener('resize', drawBase);
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 170);
      try { options.onClose?.(saved); } catch (_) {}
    };
    const keys = (event) => { if (event.key === 'Escape' && !state.closed) { event.preventDefault(); event.stopPropagation(); close(false); } };
    el.addEventListener('keydown', keys);
    $('[data-pe-cancel]').addEventListener('click', () => close(false));
    root.addEventListener('resize', drawBase);
    const edited = () => state.turns || state.crop.x > 0.001 || state.crop.y > 0.001 || state.crop.w < 0.999 || state.crop.h < 0.999 || PHOTO_ADJUSTMENTS.some(([key]) => state.adjust[key]);
    // Save: the full photo, turned, cut and coloured, as a new JPEG.
    $('[data-pe-save]').addEventListener('click', async () => {
      if (!edited()) { close(false); return; }
      const save = $('[data-pe-save]');
      save.disabled = true;
      $('.fm-pe-loader').hidden = false;
      try {
        const full = state.img || await loadPhotoImage(options.src || options.previewSrc);
        const n = { w: full.naturalWidth, h: full.naturalHeight };
        const rw = state.turns % 2 ? n.h : n.w, rh = state.turns % 2 ? n.w : n.h;
        const scale = Math.min(1, 4096 / Math.max(rw * state.crop.w, rh * state.crop.h));
        const out = doc.createElement('canvas');
        out.width = Math.max(1, Math.round(rw * state.crop.w * scale)); out.height = Math.max(1, Math.round(rh * state.crop.h * scale));
        const ctx = out.getContext('2d', { willReadFrequently: true });
        ctx.scale(scale, scale);
        ctx.translate(-rw * state.crop.x, -rh * state.crop.y);
        ctx.translate(rw / 2, rh / 2);
        ctx.rotate(state.turns * Math.PI / 2);
        ctx.drawImage(full, -n.w / 2, -n.h / 2, n.w, n.h);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (PHOTO_ADJUSTMENTS.some(([key]) => state.adjust[key])) {
          const pixels = ctx.getImageData(0, 0, out.width, out.height);
          adjustPhotoPixels(pixels.data, state.adjust);
          ctx.putImageData(pixels, 0, 0);
        }
        const blob = await new Promise((resolve, reject) => out.toBlob((value) => value ? resolve(value) : reject(new Error('The edited photo could not be made.')), 'image/jpeg', 0.92));
        const base = cleanText(options.fileName || 'photo').replace(/\.[a-z0-9]{2,5}$/i, '') || 'photo';
        const file = new File([blob], `${base}-edited.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
        const edits = { rotate: state.turns * 90, crop: { ...state.crop }, adjust: { ...state.adjust } };
        const items = transformMarkupItems(options.items || [], state.turns, state.crop, n.w / Math.max(1, n.h));
        close(true);
        await options.onSave?.(file, edits, items);
      } catch (error) {
        save.disabled = false;
        $('.fm-pe-loader').hidden = true;
        root.Portal?.ui?.showToast?.(markupText('m_edit_failed', 'Photo not saved'), error?.message || '', false);
      }
    });
    setTool(options.tool);
    syncAdjust();
    placeFrame();
    // The photo on screen shows at once; the full one is loaded for saving behind it.
    $('.fm-pe-loader').hidden = false;
    loadPhotoImage(options.previewSrc || options.src).then((img) => {
      if (state.closed) return;
      previewImage = img;
      $('.fm-pe-loader').hidden = true;
      requestAnimationFrame(drawBase);
    }).catch(() => { $('.fm-pe-loader').hidden = true; });
    if (options.src && options.src !== options.previewSrc) loadPhotoImage(options.src).then((img) => { state.img = img; }).catch(() => null);
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    return { element: el, close: () => close(false), state };
  }

  function mountQuickMarkup(host, options = {}){
    if (!host || host.nodeType !== 1) throw new Error('mountQuickMarkup needs a host element.');
    injectStyles();
    const el = document.createElement('div');
    el.className = 'fm-photo-modal is-inline is-mobile fm-quick-markup';
    el.innerHTML = `
      <div class="fm-photo-modal-shell"><div class="fmv-main"><div class="fm-photo-stage" data-photo-stage>
        <img class="fmv-placeholder" data-photo-placeholder alt="" aria-hidden="true" draggable="false" hidden>
        <img data-photo-img alt="" draggable="false">
        <span class="fmv-img-loader" aria-hidden="true"></span>
        <button type="button" class="fm-photo-iconbtn fm-quick-markup-cancel" data-quick-markup-cancel aria-label="${escapeHtml(markupText('m_markup_cancel', 'Cancel'))}"><i class="fas fa-times"></i></button>
      </div></div></div>`;
    if (root.getComputedStyle?.(host).position === 'static') host.style.position = 'relative';
    host.appendChild(el);
    const stage = el.querySelector('[data-photo-stage]');
    const img = el.querySelector('[data-photo-img]');
    const placeholder = el.querySelector('[data-photo-placeholder]');
    const editor = new PhotoMarkup(stage, {
      items: Array.isArray(options.items) ? options.items : [],
      color: options.color,
      size: 1.5,
      dock: { position: 'dock-bottom-right', expand: 'expand-left' },
      moreHost: el.querySelector('.fm-photo-modal-shell'),
      timestamp: options.timestamp || (() => formatDateTime(new Date()))
    });
    // The layer covers exactly the fitted photo.
    const fit = () => {
      const stageRect = stage.getBoundingClientRect(), imgRect = img.getBoundingClientRect();
      if (!imgRect.width || !imgRect.height) return;
      Object.assign(editor.layer.style, { inset: 'auto', left: `${imgRect.left - stageRect.left}px`, top: `${imgRect.top - stageRect.top}px`, width: `${imgRect.width}px`, height: `${imgRect.height}px` });
      editor.refreshTextBoxLayout?.();
    };
    const observer = typeof root.ResizeObserver === 'function' ? new root.ResizeObserver(() => requestAnimationFrame(fit)) : null;
    observer?.observe(stage);
    const loaded = () => {
      img.classList.remove('is-loading');
      el.classList.remove('image-loading');
      placeholder.classList.add('is-done');
      setTimeout(() => { placeholder.hidden = true; }, 340);
      requestAnimationFrame(() => { fit(); editor.renderLayer(); });
    };
    img.addEventListener('load', loaded);
    img.addEventListener('error', loaded);
    const src = cleanText(options.src) || cleanText(options.placeholder);
    const thumb = cleanText(options.placeholder);
    img.src = src;
    if (!(img.complete && img.naturalWidth)) {
      img.classList.add('is-loading');
      el.classList.add('image-loading');
      if (thumb && thumb !== src) { placeholder.src = thumb; placeholder.hidden = false; }
    } else requestAnimationFrame(loaded);
    editor.setActive(true);
    // Its check button is Done here, not "stop marking up".
    const done = editor.toggleBtn.cloneNode(true);
    editor.toggleBtn.replaceWith(done);
    editor.toggleBtn = done;
    done.setAttribute('aria-label', markupText('m_markup_done', 'Done'));
    let finished = false;
    const finish = (items) => {
      if (finished) return;
      finished = true;
      if (Array.isArray(items)) options.onDone?.(items);
      else options.onCancel?.();
    };
    done.addEventListener('click', () => { editor.setMore(false); finish(editor.cloneItems()); });
    el.querySelector('[data-quick-markup-cancel]').addEventListener('click', () => finish(null));
    return {
      editor,
      items: () => editor.cloneItems(),
      destroy(){ finished = true; observer?.disconnect(); editor.destroy(); el.remove(); }
    };
  }

  function proposalDockHtml(){
    return `
      <div class="r-proposal-markupdock" id="rProposalMarkupDock">
        <button type="button" class="r-proposal-markup-btn" id="rProposalMarkupToggle" data-fm-tooltip="Markup"><i class="fas fa-pen"></i></button>
        <div class="r-proposal-markup-tools">
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupEraser" data-fm-tooltip="Eraser"><i class="fas fa-eraser"></i></button>
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupArrow" data-fm-tooltip="Arrow"><i class="fas fa-arrow-right"></i></button>
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupText" data-fm-tooltip="Text"><i class="fas fa-font"></i></button>
          <div style="position:relative">
            <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupSize" data-fm-tooltip="Size"><span class="r-proposal-markup-tool-size">2.2x</span></button>
            <div class="r-proposal-markup-pop" id="rProposalMarkupSizePop">
              <div class="r-proposal-markup-slider"><input type="range" min="1" max="8" step="0.1"></div>
            </div>
          </div>
          <div style="position:relative">
            <button type="button" class="r-proposal-markup-tool swatch" id="rProposalMarkupColor" data-fm-tooltip="Color"><span class="r-proposal-markup-tool-swatch"></span></button>
            <div class="r-proposal-markup-pop" id="rProposalMarkupColorPop">
              ${markupColorPaletteHtml('#111111')}
            </div>
          </div>
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupUndo" data-fm-tooltip="Undo"><i class="fas fa-undo"></i></button>
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupRedo" data-fm-tooltip="Redo"><i class="fas fa-redo"></i></button>
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupClear" data-fm-tooltip="Clear page"><i class="fas fa-trash"></i></button>
          <button type="button" class="r-proposal-markup-tool" id="rProposalMarkupClose" data-fm-tooltip="Close markup"><i class="fas fa-times"></i></button>
        </div>
      </div>`;
  }

  root.FirstMateMarkup = {
    PhotoMarkup,
    openPhotoEditor,
    transformMarkupItems,
    adjustPhotoPixels,
    MediaViewer,
    PhotoViewer: MediaViewer,
    openMediaViewer,
    openPhotoViewer,
    mountMediaCarousel,
    mountQuickMarkup,
    loadMarkup,
    saveMarkup,
    loadComments,
    saveComments,
    downloadPhoto,
    downloadPhotoZip,
    renderPhotoWithMarkupBlob,
    drawMarkupItems,
    markupFontsReady,
    loadDocumentMarkupPages,
    photoUrl,
    uploader,
    formatDateTime,
    proposalDockHtml,
    markupColorPaletteHtml,
    rememberMarkupColor,
    markupDefaultColors: MARKUP_DEFAULT_COLORS.slice(),
    markupDefaultColor: MARKUP_DEFAULT_COLOR,
    PHOTO_MARKUP_LAYER,
    PHOTO_COMMENTS_LAYER,
    DOCUMENT_MARKUP_LAYER
  };
})();

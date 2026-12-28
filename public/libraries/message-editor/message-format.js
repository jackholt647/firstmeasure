/* public/libraries/message-editor/message-format.js
 *
 * A message as it is stored, and as it arrives (docs/architecture/message-editor.md). Pure: the editor in the browser and
 * the senders on the server (v1/email/message-html.ts) read the same file, so what is drawn is what is sent.
 *
 * A message is stored as plain text. Some of it stands for something else, and nothing but these is read as markup:
 *   {{first_name}}                     a value, filled for each customer
 *   [label](https://…)                 a link                       (email)
 *   **[label](https://…)**             a button, alone on its line  (email)
 *   ![words](https://…)                a picture                    (email)
 * An address may be a value ({{link}}). Joining the `raw` of every part gives the stored text back, byte for byte.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMMessageFormat = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const VALUE = '\\{\\{\\s*[^{}\\r\\n]+?\\s*\\}\\}';
  const LABEL = '(?:\\\\.|[^\\[\\]\\\\\\r\\n])';
  const ADDRESS = `(?:(?:https?:\\/\\/|mailto:|tel:)|${VALUE})(?:${VALUE}|[^\\s()<>{}])*`;
  const PLAIN = new RegExp(`(${VALUE})`, 'g');
  const RICH = new RegExp(`!\\[(${LABEL}*)\\]\\((${ADDRESS})\\)|\\*\\*\\[(${LABEL}+)\\]\\((${ADDRESS})\\)\\*\\*|\\[(${LABEL}+)\\]\\((${ADDRESS})\\)|(${VALUE})`, 'g');
  const keyOf = (raw) => raw.slice(2, -2).trim();
  const unescape = (label) => label.replace(/\\([\\[\]])/g, '$1');
  const escapeLabel = (label) => String(label ?? '').replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&');
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** The parts of a stored message: { type: 'text'|'value'|'link'|'button'|'picture', raw, key?, label?, url? }. */
  function parse(text, { rich = false } = {}) {
    const source = String(text ?? ''), parts = [];
    let at = 0;
    for (const match of source.matchAll(rich ? RICH : PLAIN)) {
      if (match.index > at) parts.push({ type: 'text', raw: source.slice(at, match.index) });
      const raw = match[0];
      if (!rich) parts.push({ type: 'value', raw, key: keyOf(raw) });
      else if (match[2]) parts.push({ type: 'picture', raw, label: unescape(match[1]), url: match[2] });
      else if (match[4]) {
        const alone = /(?:^|[\r\n])$/.test(source.slice(0, match.index)) && /^(?:$|[\r\n])/.test(source.slice(match.index + raw.length));
        if (alone) parts.push({ type: 'button', raw, label: unescape(match[3]), url: match[4] });
        else parts.push({ type: 'text', raw: '**' }, { type: 'link', raw: raw.slice(2, -2), label: unescape(match[3]), url: match[4] }, { type: 'text', raw: '**' });
      }
      else if (match[6]) parts.push({ type: 'link', raw, label: unescape(match[5]), url: match[6] });
      else parts.push({ type: 'value', raw, key: keyOf(raw) });
      at = match.index + raw.length;
    }
    if (at < source.length) parts.push({ type: 'text', raw: source.slice(at) });
    return parts;
  }
  const write = {
    value: (key) => `{{${key}}}`,
    link: (label, url) => `[${escapeLabel(label)}](${url})`,
    button: (label, url) => `**[${escapeLabel(label)}](${url})**`,
    picture: (label, url) => `![${escapeLabel(label)}](${url})`
  };
  /** The values a message uses, each once, in order. */
  const valuesIn = (text) => [...new Set([...String(text ?? '').matchAll(PLAIN)].map((match) => keyOf(match[0])))];
  /** Values put in. `values` is a map or (key) -> string; undefined leaves the value as it is written. */
  function fill(text, values) {
    const read = typeof values === 'function' ? values : (key) => Object.prototype.hasOwnProperty.call(values || {}, key) ? values[key] : undefined;
    return String(text ?? '').replace(PLAIN, (raw) => { const value = read(keyOf(raw)); return value === undefined || value === null ? raw : String(value); });
  }

  // A customer's own words never become markup: the characters markup is made of travel as private ones until it is read.
  const MARKS = '[]()!*\\', HIDDEN = 0xe900;
  const protect = (value) => String(value ?? '').replace(/[[\]()!*\\]/g, (c) => String.fromCharCode(HIDDEN + MARKS.indexOf(c)));
  const reveal = (value) => String(value ?? '').replace(/[\ue900-\ue906]/g, (c) => MARKS[c.charCodeAt(0) - HIDDEN]);

  const safeAddress = (value) => { const url = reveal(value).trim(); return /^(?:https?:\/\/|mailto:|tel:)[^\s<>"]+$/i.test(url) ? url : ''; };
  const safePicture = (value) => { const url = safeAddress(value); return /^https?:/i.test(url) ? url : ''; };

  /** What a program that shows only plain text gets. A message with no markup is returned as it is. */
  function plain(text) {
    return reveal(parse(text, { rich: true }).map((part) => {
      if (part.type === 'picture') return part.label;
      if (part.type === 'button') return `${part.label}: ${part.url}`;
      if (part.type === 'link') return part.label === part.url ? part.url : `${part.label} (${part.url})`;
      return part.raw;
    }).join(''));
  }

  // One look for an email, used by the editor and the sender. Inline, because mail programs drop style sheets.
  const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(String(value ?? '').trim()) ? String(value).trim() : fallback;
  function onColor(hex) {
    const part = (at) => { const c = parseInt(hex.slice(at, at + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5) > 0.4 ? '#111111' : '#ffffff';
  }
  /** look: { name, logo, primary } */
  function styles(look = {}) {
    const primary = color(look.primary, '#2563eb');
    return {
      page: `margin:0;padding:24px 12px;background:#f2f4f7;font-family:${FONT}`,
      sheet: 'max-width:600px;margin:0 auto',
      card: `background:#ffffff;border-top:4px solid ${primary};border-radius:10px;padding:26px 28px 30px`,
      brand: 'margin:0 0 20px;font-size:18px;line-height:1.3;font-weight:700;color:#101828',
      logo: 'display:block;max-height:44px;max-width:200px;height:auto;width:auto;border:0',
      body: 'font-size:16px;line-height:1.55;color:#1d2939;overflow-wrap:anywhere;word-break:normal',
      link: `color:${onColor(primary) === '#ffffff' ? primary : '#1d2939'};text-decoration:underline`,
      button: `display:inline-block;margin:6px 0;padding:12px 22px;border-radius:8px;background:${primary};color:${onColor(primary)};font-weight:700;line-height:1.25;text-decoration:none`,
      picture: 'display:block;max-width:100%;height:auto;margin:6px 0;border:0;border-radius:8px',
      foot: 'padding:16px 28px 0;font-size:12.5px;line-height:1.5;color:#667085;text-align:center'
    };
  }
  const lines = (html) => html.replace(/\r\n?|\n/g, '<br>');
  /** Words, with any web address in them made a link. */
  function wordsHtml(value, style) {
    return reveal(value).split(/(https?:\/\/[^\s<>"]+)/g).map((piece, at) => {
      if (at % 2 === 0) return lines(escapeHtml(piece));
      const tail = (/[.,!?:;'\])]+$/.exec(piece) || [''])[0], url = tail ? piece.slice(0, -tail.length) : piece;
      return `<a href="${escapeHtml(url)}" style="${style.link}">${escapeHtml(url)}</a>${escapeHtml(tail)}`;
    }).join('');
  }
  /** The words of a filled-in email as HTML. */
  function bodyHtml(text, look) {
    const style = styles(look);
    // Whatever is next to it, text between markup is read whole, so an address a value filled in is still one link.
    const parts = [];
    for (const part of parse(text, { rich: true })) {
      const last = parts[parts.length - 1], kind = ['text', 'value'].includes(part.type) ? 'text' : part.type;
      if (kind === 'text' && last?.type === 'text') last.raw += part.raw; else parts.push({ ...part, type: kind });
    }
    return parts.map((part) => {
      if (part.type === 'text') return wordsHtml(part.raw, style);
      const url = part.type === 'picture' ? safePicture(part.url) : safeAddress(part.url), label = escapeHtml(reveal(part.label));
      if (!url) return label;
      if (part.type === 'picture') return `<img src="${escapeHtml(url)}" alt="${label}" style="${style.picture}">`;
      return `<a href="${escapeHtml(url)}" style="${part.type === 'button' ? style.button : style.link}">${label}</a>`;
    }).join('');
  }
  /** A whole email: the company's name or logo, the message, and what goes under it. */
  function emailHtml(text, look = {}, { footer = '' } = {}) {
    const style = styles(look), logo = safePicture(look.logo), name = escapeHtml(look.name);
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="${style.page}"><div style="${style.sheet}"><div style="${style.card}">`
      + (logo ? `<div style="${style.brand}"><img src="${escapeHtml(logo)}" alt="${name}" style="${style.logo}"></div>` : name ? `<div style="${style.brand}">${name}</div>` : '')
      + `<div style="${style.body}">${bodyHtml(text, look)}</div></div>${footer ? `<div style="${style.foot}">${wordsHtml(footer, style)}</div>` : ''}</div></body></html>`;
  }

  // A carrier's count: GSM-7 is 160 characters, 153 a part once split; anything else 70, then 67.
  const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');
  const GSM_EXTRA = new Set('^{}\\[~]|€\f');
  function smsCount(value) {
    const text = String(value ?? '');
    if (!text) return { characters: 0, segments: 0, unicode: false, perSegment: 160 };
    let size = 0, unicode = false;
    for (const c of text) { if (GSM_EXTRA.has(c)) size += 2; else if (GSM.has(c)) size += 1; else { unicode = true; break; } }
    if (unicode) size = text.length;
    const one = unicode ? 70 : 160, part = unicode ? 67 : 153, per = size > one ? part : one;
    return { characters: [...text].length, segments: Math.max(1, Math.ceil(size / per)), unicode, perSegment: per };
  }

  return { parse, write, valuesIn, fill, protect, reveal, plain, styles, bodyHtml, emailHtml, smsCount, escapeHtml };
});

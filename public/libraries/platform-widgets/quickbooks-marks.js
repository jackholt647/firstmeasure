/* The "In QuickBooks" mark beside an invoice, payment or cost (docs/architecture/quickbooks.md, "The mark in Money").
 *
 *   FirstMateQuickBooksMarks.keys(kind, record)       what a row may be called in QuickBooks: kind 'invoice', 'payment', 'expense' or 'receipt'
 *   FirstMateQuickBooksMarks.load(orgId, keys)  ->    { [key]: { state:'synced'|'failed', url } }, empty when QuickBooks isn't connected
 *   FirstMateQuickBooksMarks.of(marks, kind, record)  that row's mark, or null
 *   FirstMateQuickBooksMarks.badge(mark)              the small logo for a row, or ''
 *   FirstMateQuickBooksMarks.words(mark)              what it says in words
 *
 * It is an extra to what the screen shows, so it is read after the screen is drawn and a read that fails shows nothing.
 */
(function(root){
  'use strict';
  if (root.FirstMateQuickBooksMarks) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const script = document.currentScript?.src || `${location.origin}/libraries/platform-widgets/quickbooks-marks.js`;
  const LOGO = new URL('../service-icons/quickbooks.svg', script).href.replace(/\?.*$/, '');
  // Not connected is remembered for a while: most screens would only ask to be told so again.
  const off = new Map();

  function keys(kind, record){
    const id = clean(record?.id);
    if (!id) return [];
    if (kind === 'payment') { const outside = clean(record.metadata?.quickbooks_payment_id); return outside ? [`payment_in:${outside}`] : [`payment:${id}`]; }
    // A supplier's bill and a job expense are both costs here, and different records in QuickBooks.
    if (kind === 'expense') return [`bill:${id}`, `expense:${id}`];
    return kind === 'invoice' || kind === 'receipt' ? [`${kind}:${id}`] : [];
  }

  async function load(orgId, wanted){
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags, list = [...new Set(wanted)];
    if (!orgId || !list.length || flags?.has?.('platform', 'quickbooks') !== true || Date.now() < (off.get(orgId) || 0)) return {};
    const parts = [];
    for (let at = 0; at < list.length && parts.length < 5; at += 200) parts.push(list.slice(at, at + 200));
    const read = async (part) => {
      const response = await (root.PlatformAPI?.fetch || root.fetch)(`/v1/integrations/organizations/${encodeURIComponent(orgId)}/quickbooks/marks?ids=${encodeURIComponent(part.join(','))}`, { credentials:'same-origin' });
      if (!response.ok) return {};
      const result = await response.json();
      if (!result.connected) off.set(orgId, Date.now() + 300000);
      return result.marks || {};
    };
    try { return Object.assign({}, ...await Promise.all(parts.map(read))); } catch { return {}; }
  }

  const of = (marks, kind, record) => keys(kind, record).map((key) => marks?.[key]).find(Boolean) || null;
  const words = (mark) => mark?.state === 'failed' ? 'Not accepted by QuickBooks' : mark ? 'In QuickBooks' : '';
  const badge = (mark) => mark ? `<img class="fm-qbm" src="${esc(LOGO)}" alt="${esc(words(mark))}" data-fm-tooltip="${esc(words(mark))}" width="14" height="14" style="flex:none;width:14px;height:14px;border-radius:50%;vertical-align:-2px${mark.state === 'failed' ? ';filter:grayscale(1);opacity:.55' : ''}">` : '';

  root.FirstMateQuickBooksMarks = { keys, load, of, words, badge };
})(window);

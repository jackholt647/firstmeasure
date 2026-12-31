/**
 * FMFind: one search over everything that can go on a slide (docs/architecture/presentation-visuals.md, "Finding things").
 *
 * The person's search box and the assistant's search tool both call this, so they find the same things in the same
 * order. An item is { id, kind, name, about?, trades?, tags?, terms?, brand?, own? }. The company's own trades come
 * first; what belongs only to other trades is returned apart, for the closed "Other trades" part of the list.
 * No DOM, no network: also required by the server.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMFind = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const plain = (value) => String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const words = (value) => plain(value).split(' ').filter(Boolean);
  /** "shingles" finds "shingle", "siding" finds "side"-nothing: only plain plurals are folded. */
  const stem = (word) => (word.length > 3 && word.endsWith('es') && /(s|x|z|ch|sh)es$/.test(word) ? word.slice(0, -2) : word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

  /** One letter wrong, missing, added or swapped, in a word long enough for that to be a slip. */
  function near(a, b) {
    if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    const rest = (x, y) => a.slice(i + x) === b.slice(i + y);
    return rest(1, 1) || rest(1, 0) || rest(0, 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(2, 2));
  }
  function hit(word, text) {
    let best = 0;
    for (const other of text) {
      if (other === word) return 1;
      if (other.startsWith(word) && word.length > 1) best = Math.max(best, .8);
      else if (word.length > 3 && other.includes(word)) best = Math.max(best, .5);
      else if (near(word, other)) best = Math.max(best, .4);
    }
    return best;
  }
  const FIELDS = [['name', 10], ['brand', 7], ['tags', 6], ['terms', 6], ['trades', 5], ['about', 2]];
  /** 0 when a word of the search is nowhere in the item. */
  function score(item, query, names) {
    const asked = words(query).map(stem);
    if (!asked.length) return 1;
    let total = 0;
    const text = FIELDS.map(([field, weight]) => {
      const value = field === 'trades' ? arr(item.trades).map((id) => `${id} ${(names && names[id]) || ''}`) : item[field];
      return [arr(Array.isArray(value) ? value : [value]).flatMap(words).map(stem), weight];
    });
    for (const word of asked) {
      const best = Math.max(...text.map(([list, weight]) => hit(word, list) * weight));
      if (!best) return 0;
      total += best;
    }
    return total / asked.length + (plain(item.name).startsWith(plain(query)) ? 5 : 0);
  }
  /**
   * find(items, { query, trades, kinds, tags, names }) -> { items, others }
   * `trades`: the company's own. An item with no trade suits everyone. `others` is what only another trade would use.
   */
  function find(items, options) {
    const { query = '', trades = [], kinds = [], tags = [], names = {} } = options || {};
    const mine = new Set(arr(trades)), rows = [];
    arr(items).forEach((item, index) => {
      if (kinds.length && !kinds.includes(item.kind)) return;
      if (tags.length && !tags.every((tag) => arr(item.tags).includes(tag))) return;
      const points = score(item, query, names);
      if (!points) return;
      const place = arr(trades).findIndex((id) => arr(item.trades).includes(id));
      const other = arr(item.trades).length > 0 && place < 0 && mine.size > 0;
      // The company's first trade a little before its second; what it made itself before what came with FirstMate.
      rows.push({ item, other, index, points: points + (place >= 0 ? 3 - Math.min(place, 10) * .1 : 0) + (item.own ? 1.5 : 0) + (item.recent ? 1 : 0) });
    });
    rows.sort((a, b) => b.points - a.points || a.index - b.index);
    return { items: rows.filter((row) => !row.other).map((row) => row.item), others: rows.filter((row) => row.other).map((row) => row.item) };
  }
  return { find, score };
});

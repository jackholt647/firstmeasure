/**
 * FMFind: one search over everything that can go on a slide (docs/architecture/presentation-visuals.md, "Finding things").
 *
 * The person's search box and the assistant's search tool both call this, so they find the same things in the same
 * order. An item is { id, kind, name, about?, trades?, tags?, terms?, choices?, brand?, own? }. The company's own trades
 * come first; what belongs only to other trades is returned apart, for the closed "Other trades" part of the list.
 * `slide` is what it is for: { text, estimate: [names of what the estimate lets the customer choose], here: [ids on it] }.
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
  const FIELDS = [['name', 10], ['brand', 7], ['choices', 7], ['tags', 6], ['terms', 6], ['trades', 5], ['about', 2]];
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
  // Words every slide and estimate has: they say nothing about what fits.
  const COMMON = new Set('a an and are as at be before after but by can do for from get have here how i if in is it its just like make me more my new no not of on one or our out see so than that the their them there these they this to up us was we what when where which who why will with work you your choose choice option pick add slide project job home house customer company 1 2 3 4 5'.split(' '));
  const telling = (value) => [...new Set(words(value).map(stem))].filter((word) => word.length > 2 && !COMMON.has(word));
  /** How well an item suits a slide, from its words and what the estimate has. 0: nothing says so. Under 3 is chance. */
  function fit(item, slide) {
    const about = slide || {}, said = telling(about.text), sold = telling(arr(about.estimate).join(' '));
    if (arr(about.here).includes(item.id) || !(said.length || sold.length)) return 0;
    const text = [['name', 3], ['choices', 3], ['tags', 2], ['terms', 2]].map(([field, weight]) => [arr(Array.isArray(item[field]) ? item[field] : [item[field]]).flatMap(words).map(stem), weight]);
    const points = (word) => Math.max(0, ...text.map(([list, weight]) => (list.includes(word) ? weight : 0)));
    const total = said.reduce((sum, word) => sum + points(word), 0) + sold.reduce((sum, word) => sum + points(word), 0) * 1.2;
    // A thing with many words would otherwise match everything a little.
    return total / Math.max(1, Math.sqrt(text.reduce((sum, [list]) => sum + list.length, 0) / 12));
  }
  /**
   * find(items, { query, trades, kinds, tags, names, slide, recent }) -> { items, others }
   * `trades`: the company's own. An item with no trade suits everyone. `others` is what only another trade would use.
   */
  function find(items, options) {
    const { query = '', trades = [], kinds = [], tags = [], names = {}, slide = null, recent = [] } = options || {};
    const mine = new Set(arr(trades)), asked = !!plain(query), rows = [];
    arr(items).forEach((item, index) => {
      if (kinds.length && !kinds.includes(item.kind)) return;
      if (tags.length && !tags.every((tag) => arr(item.tags).includes(tag))) return;
      const points = score(item, query, names);
      if (!points) return;
      const place = arr(trades).findIndex((id) => arr(item.trades).includes(id));
      const other = arr(item.trades).length > 0 && place < 0 && mine.size > 0;
      // The company's first trade a little before its second; what it made itself before what came with FirstMate.
      rows.push({ item, other, index, points: points + (place >= 0 ? 3 - Math.min(place, 10) * .1 : 0) + (item.own ? 1.5 : 0) + (item.recent || arr(recent).includes(item.id) ? 1 : 0) + (slide ? Math.min(fit(item, slide), 6) * (asked ? .3 : 1) : 0) });
    });
    rows.sort((a, b) => b.points - a.points || a.index - b.index);
    return { items: rows.filter((row) => !row.other).map((row) => row.item), others: rows.filter((row) => row.other).map((row) => row.item) };
  }
  /**
   * What a person sees before typing: a few that fit this slide, the last few they used, then everything of the kind in
   * order. arrange(items, options as in find + { few }) -> { fits, recent, items, others }
   */
  function arrange(items, options) {
    const opts = Object.assign({}, options, { query: '' }), few = opts.few || 4, all = find(items, Object.assign({}, opts, { slide: null }));
    const fits = opts.slide ? all.items.map((item, at) => ({ item, at, points: fit(item, opts.slide) })).filter((row) => row.points >= 3).sort((a, b) => b.points - a.points || a.at - b.at).slice(0, few).map((row) => row.item) : [];
    const used = arr(opts.recent).map((id) => all.items.find((item) => item.id === id) || all.others.find((item) => item.id === id)).filter((item) => item && !fits.includes(item)).slice(0, few);
    return { fits, recent: used, items: all.items, others: all.others };
  }
  return { find, arrange, fit, score };
});

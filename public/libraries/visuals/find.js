/**
 * FMFind: one search over everything that can go on a slide (docs/architecture/presentation-visuals.md, "Finding things").
 *
 * The person's search box and the assistant's search tool both call this, so they find the same things in the same
 * order. An item is { id, kind, name, about?, trades?, tags?, terms?, choices?, materials?, brand?, own? }. The company's own trades
 * come first; what belongs only to other trades is returned apart, for the closed "Other trades" part of the list.
 * `slide` is what it is for: { text, estimate: [names of what the estimate lets the customer choose], here: [ids on it] }.
 * `things` makes that list from what the platform has, so there is one of it. No DOM, no network: also required by the server.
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
  const FIELDS = [['name', 10], ['brand', 7], ['choices', 7], ['tags', 6], ['terms', 6], ['materials', 5], ['trades', 5], ['about', 2]];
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
    const made = arr(item.materials).flatMap(words).map(stem); // the products in it: the estimate names them, and their number says nothing
    const points = (word) => Math.max(0, ...text.map(([list, weight]) => (list.includes(word) ? weight : 0)), made.includes(word) ? 2 : 0);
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
  /** Words people look a widget up by, beside its name and what its definition says. */
  const WIDGET_TERMS = {
    'doc.line_items': ['prices', 'estimate', 'scope', 'total', 'table'], 'doc.payment_schedule': ['payments', 'deposit', 'terms'], 'doc.pay_now': ['payment', 'card', 'checkout', 'deposit'],
    'doc.signature': ['sign', 'accept', 'approve', 'contract', 'agreement'], 'doc.choice_group': ['options', 'pick'], 'doc.qr': ['code', 'scan', 'link'], 'doc.photo_grid': ['photos', 'pictures', 'gallery', 'before', 'after'],
    'doc.photo_carousel': ['photos', 'pictures', 'gallery', 'slideshow'], 'doc.media_popup': ['photo', 'video', 'zoom'], 'doc.audio': ['sound', 'voice', 'recording'], 'doc.measurement_report': ['measurements', 'roof', 'report', 'area'],
    'doc.layers_diagram': ['layers', 'diagram'], 'doc.financing': ['monthly', 'loan', 'payments'], 'doc.money_metrics': ['money', 'totals'], 'doc.form_field': ['form', 'question', 'input']
  };
  // A photo or a video is media, and a visualization is offered set by set.
  const APART = new Set(['doc.photo', 'doc.video', 'doc.visual']);
  const offered = (widget) => !!widget && String(widget.id || '').startsWith('doc.') && !APART.has(widget.id) && widget.offer !== false;
  const drop = (row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined && value !== null && value !== ''));
  const widgetThing = (widget) => drop({ id: widget.id, kind: 'widget', name: widget.title || widget.id, about: widget.about || widget.description, icon: widget.icon, trades: widget.trades, tags: widget.tags, terms: [...arr(widget.terms), ...arr(WIDGET_TERMS[widget.id])], widget: widget.id });
  /** A widget that comes with something in it (tabs with their pages): it stands in for the bare one it `covers`. */
  const starterThing = (starter) => drop({ ...widgetThing({ ...starter, id: `starter:${starter.id}`, title: starter.name }), widget: undefined, starter: starter.id, covers: starter.widget || `doc.${starter.id}` });
  function partThings(part) {
    return arr(part.presets).map((preset) => {
      const title = String(part.title || ''), label = String(preset.label || preset.title || preset.id);
      return drop({
        id: `${part.id}:${preset.id}`, kind: 'choice', name: !label || title === label || part.presets.length < 2 ? title || label : `${title}: ${label.charAt(0).toLowerCase()}${label.slice(1)}`, about: part.description, icon: part.icon,
        trades: part.trades, tags: [...arr(part.tags), 'choices', 'prices'], terms: [...arr(part.terms), 'options', 'price', 'upgrade', 'good better best'], part: part.id, preset: preset.id
      });
    });
  }
  /** Every slide of the library's decks. One that opens or closes a deck, or says the same as another, is offered once. */
  function slideThings(decks) {
    const seen = new Set();
    return arr(decks).flatMap((deck) => arr(deck.data && deck.data.layout && deck.data.layout.pages).filter((page) => !page.popup).map((page, index, all) => {
      const name = String(page.name || '').trim() || `${deck.data.name} ${index + 1}`;
      const said = []; // Its titles find it as well as its name does.
      const read = (nodes) => arr(nodes).forEach((node) => {
        if (node.type === 'text') { const words = arr(node.props && node.props.blocks).flatMap((block) => arr(block.runs)).map((run) => run.text || '').join(''); if (words.length > 2 && words.length < 60) said.push(words); }
        read(node.children);
      });
      read(page.children);
      const same = index === 0 || index === all.length - 1 ? `${plain(name)}|${arr(deck.data.trades).join(' ')}` : `${plain(name)}|${plain(said.join(' '))}`;
      if (seen.has(same)) return null;
      seen.add(same);
      return drop({ id: `slide:${deck.id}:${page.id}`, kind: 'slide', name, detail: deck.data.name, icon: 'fa-desktop', trades: deck.data.trades, tags: deck.data.tags, terms: [...arr(deck.data.terms), ...said.slice(0, 12)], deck: deck.id, page: page.id });
    }).filter(Boolean));
  }
  /**
   * Everything that can be added to a slide, as one list: the picker draws it and the assistant's search reads it.
   * things({ visuals: rows of the library, parts: FMDocParts.list(), decks: presentation_deck entries,
   *          widgets: FMDocWidgets.list(), buttons: { next, back } names or false }) -> items for find() and arrange()
   * kinds: visual_set (visual_material, visual_scene as given) | choice { part, preset } | slide { deck, page } | button { button } | widget { widget }
   */
  function things(sources) {
    const { visuals, parts, decks, widgets, starters, buttons } = sources || {}, ready = arr(starters).map(starterThing), covered = new Set(ready.map((item) => item.covers)), names = Object.assign({ next: 'Next button', back: 'Back button' }, buttons);
    return [
      ...arr(visuals), ...arr(parts).flatMap(partThings), ...slideThings(decks),
      ...(buttons === false ? [] : ['next', 'back'].map((button) => ({ id: `button:${button}`, kind: 'button', name: names[button], icon: 'fa-arrow-pointer', terms: ['click', 'link'], button }))),
      ...ready, ...arr(widgets).filter((widget) => offered(widget) && !covered.has(widget.id)).map(widgetThing)
    ];
  }
  /**
   * What a part called `name` most likely wears, so a counter starts as a countertop and a roof as shingles. `rows` are
   * materials ({ id, sort, trades }), `trades` the ones it is for, `vocabulary` each trade's own words ({ roofing: ['Roof', …] }).
   * A sort that is the word itself; then, of what the trade that uses the word lists and the sorts with the word in them,
   * the one there is most of. A name that says nothing (a driveway, "Area") gets paint, which anything can wear and which
   * claims nothing; with `known`, null.
   */
  function wears(name, rows, trades, vocabulary, known) {
    const said = words(name).map(stem), all = arr(rows).filter((row) => row && row.sort), lexicon = vocabulary || {}, own = arr(trades);
    const sorted = [...all.filter((row) => arr(row.trades).some((trade) => own.includes(trade))), ...all.filter((row) => !arr(row.trades).some((trade) => own.includes(trade)))];
    const same = (word, sort) => { const key = plain(sort).split(' ').map(stem); return key.length === 1 && (key[0] === word || (word.length > 3 && key[0].startsWith(word))); };
    const listed = (trade) => { for (const word of arr(lexicon[trade]).flatMap(words).map(stem)) { const row = sorted.find((entry) => arr(entry.trades).includes(trade) && same(word, entry.sort)); if (row) return row; } return null; };
    for (const word of said) { const row = sorted.find((entry) => same(word, entry.sort)); if (row) return row; }
    const many = (row) => all.filter((entry) => entry.sort === row.sort).length;
    const speaks = Object.keys(lexicon).filter((trade) => arr(lexicon[trade]).flatMap(words).map(stem).some((word) => said.includes(word))), mine = speaks.filter((trade) => own.includes(trade)).map(listed).find(Boolean);
    if (mine) return mine;
    const close = [...speaks.map(listed),
      ...sorted.filter((row) => plain(row.sort).split(' ').map(stem).some((word) => word.length > 3 && said.includes(word)))].filter(Boolean);
    const most = (list) => list.reduce((best, row) => (!best || many(row) > many(best) ? row : best), null);
    if (close.length) return most(close);
    return known ? null : sorted.find((row) => row.id === row.sort && /_paint$/.test(row.sort)) || sorted.find((row) => /^(house|wall)_paint$/.test(row.sort)) || most(sorted);
  }

  return { find, arrange, fit, score, things, offered, widgetThing, wears };
});

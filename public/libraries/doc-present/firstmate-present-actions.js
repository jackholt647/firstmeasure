/**
 * FMPresentActions: what a tap on a slide can do (docs/architecture/presentation-visuals.md, "Taps").
 *
 * One list, read by the player (what to run), the editor (what to offer and ask for), the assistant's tools and the
 * server's checks. `node.props.action` is { type, ...fields }. A widget runs one for something inside itself by sending
 * `fmdp:action` from its element: el.dispatchEvent(new CustomEvent('fmdp:action', { bubbles: true, detail: action })).
 *
 * Field kinds: slide (a slide's id) · popup (a pop-up's id) · nodes (elements on this slide) · visual (a doc.visual
 * element) · command (what to tell it) · media (an element that plays) · url · file (media ref) · number · text.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMPresentActions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();

  const ACTIONS = [
    { type: 'open', name: 'Open a pop-up', icon: 'fa-window-restore', fields: { page: { kind: 'popup', required: true } } },
    { type: 'close', name: 'Close the pop-up', icon: 'fa-xmark', fields: {} },
    { type: 'visual', name: 'Move the 3D view', icon: 'fa-cube', fields: { node: { kind: 'visual', required: true }, command: { kind: 'command', required: true } } },
    { type: 'show', name: 'Show or hide', icon: 'fa-eye', fields: { nodes: { kind: 'nodes', required: true }, mode: { kind: 'text', options: ['toggle', 'show', 'hide', 'only'] }, effect: { kind: 'text', options: ['rise', 'flip', 'fade'] } } },
    { type: 'next', name: 'Next', icon: 'fa-arrow-right', fields: {} },
    { type: 'back', name: 'Back', icon: 'fa-arrow-left', fields: {} },
    { type: 'first', name: 'First slide', icon: 'fa-backward-step', fields: {} },
    { type: 'goto', name: 'Go to a slide', icon: 'fa-arrow-turn-down', fields: { page: { kind: 'slide', required: true } } },
    { type: 'link', name: 'Open a link', icon: 'fa-link', fields: { url: { kind: 'url', required: true } } },
    { type: 'file', name: 'Open a file', icon: 'fa-file', fields: { file: { kind: 'file', required: true } } },
    /** `at`: from this second of it, playing; without it, play or pause. */
    { type: 'play', name: 'Play or pause', icon: 'fa-play', fields: { node: { kind: 'media', required: true }, at: { kind: 'number' } } },
    /** Another presentation, over this one; closing it comes back to this slide. */
    { type: 'presentation', name: 'Play a presentation', icon: 'fa-desktop', fields: { module: { kind: 'presentation', required: true } } },
    /** The host's own (sign, send). */
    { type: 'custom', name: 'Sign or send', icon: 'fa-signature', fields: { name: { kind: 'text', required: true } } }
  ];
  const get = (type) => ACTIONS.find((action) => action.type === type) || null;

  /** A pop-up is a page that says how it opens. It is made in the same editor and is never one of the slides. */
  const POPUPS = [
    { style: 'window', name: 'Window', icon: 'fa-window-maximize', w: .62, h: .72 },
    { style: 'side', name: 'Side panel', icon: 'fa-table-columns', w: .38, h: 1 },
    { style: 'bottom', name: 'From the bottom', icon: 'fa-window-minimize', w: 1, h: .5 },
    { style: 'full', name: 'Whole screen', icon: 'fa-expand', w: 1, h: 1 },
    { style: 'beside', name: 'Beside what was tapped', icon: 'fa-comment', w: .3, h: .34 }
  ];
  const popupOf = (page) => (obj(page).popup && typeof obj(page).popup === 'object' ? page.popup : null);
  const slides = (doc) => arr(obj(doc).pages).filter((page) => !popupOf(page));
  const popups = (doc) => arr(obj(doc).pages).filter(popupOf);
  /** A pop-up's size in points: its own, or its style's share of the slide. */
  function popupSize(page, paper) {
    const popup = obj(popupOf(page)), style = POPUPS.find((entry) => entry.style === popup.style) || POPUPS[0];
    const fit = (value, share, whole) => Math.round(Math.max(120, Math.min(whole, Number(value) || whole * share)));
    return { style: style.style, w: fit(popup.w_pt, style.w, paper.w_pt), h: fit(popup.h_pt, style.h, paper.h_pt) };
  }
  /** Every action of an element: its own, and those of what is inside its widget (a hotspot, an answer, a chapter). */
  function actionsOf(node) {
    const found = [];
    (function look(value, key) {
      if (Array.isArray(value)) value.forEach((entry) => look(entry, ''));
      else if (value && typeof value === 'object') { if (key === 'action' && text(value.type)) found.push(value); else Object.keys(value).forEach((name) => look(value[name], name)); }
    })({ action: obj(obj(node).props).action, config: obj(obj(node).props).config }, '');
    return found;
  }
  const walk = (nodes, fn) => arr(nodes).forEach((node) => { fn(node); walk(obj(node).children, fn); });
  /** The pop-ups a page opens, in the order they are met. */
  function opens(page) {
    const ids = [];
    walk(obj(page).children, (node) => actionsOf(node).forEach((action) => { if (action.type === 'open' && text(action.page) && !ids.includes(action.page)) ids.push(action.page); }));
    return ids;
  }
  /**
   * Which slide a pop-up hangs under: the first that opens it, by itself or through another pop-up; one nothing opens
   * stays with the slide it stands after. Map of pop-up id to slide id.
   */
  function owners(doc) {
    const pages = arr(obj(doc).pages), byId = new Map(pages.map((page) => [page.id, page])), owner = new Map();
    const reach = (from, slide) => opens(from).forEach((id) => { const page = byId.get(id); if (page && popupOf(page) && !owner.has(id)) { owner.set(id, slide.id); reach(page, slide); } });
    slides(doc).forEach((slide) => reach(slide, slide));
    let last = slides(doc)[0];
    pages.forEach((page) => { if (!popupOf(page)) last = page; else if (!owner.has(page.id) && last) owner.set(page.id, last.id); });
    return owner;
  }
  const popupsOf = (doc, slideId) => { const owner = owners(doc); return popups(doc).filter((page) => owner.get(page.id) === slideId); };
  /**
   * A copy of an element's props with its actions rewritten: `change(action)` returns the action, another one, or null
   * to take it away. Null when nothing changed.
   */
  function rewrite(node, change) {
    let touched = false;
    const visit = (value, key) => {
      if (Array.isArray(value)) return value.map((entry) => visit(entry, ''));
      if (!value || typeof value !== 'object') return value;
      if (key === 'action' && text(value.type)) { const next = change(value); if (next !== value) touched = true; return next; }
      return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, visit(entry, name)]));
    };
    const props = obj(obj(node).props), next = Object.assign({}, props);
    if (props.action) next.action = visit(props.action, 'action');
    if (props.config) next.config = visit(props.config, 'config');
    return touched ? next : null;
  }
  const SAFE_LINK = /^(https?:\/\/|mailto:|tel:|sms:)/i;
  const safeLink = (value) => (SAFE_LINK.test(text(value)) ? text(value) : '');

  /** What is wrong with an action where it is; one sentence, or ''. */
  function problem(action, doc) {
    const entry = get(text(obj(action).type));
    if (!entry) return `There is no action ${text(obj(action).type) || 'given'}. Actions: ${ACTIONS.map((item) => item.type).join(', ')}.`;
    for (const [name, field] of Object.entries(entry.fields)) {
      const value = action[name];
      if (field.required && (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length))) return `${entry.name} needs ${name}.`;
      if (value === undefined) continue;
      if (field.kind === 'slide' && !slides(doc).some((page) => page.id === value)) return `There is no slide ${value}.`;
      if (field.kind === 'popup' && !popups(doc).some((page) => page.id === value)) return `There is no pop-up ${value}.`;
      if (field.kind === 'url' && !safeLink(value)) return 'A link starts with https://, mailto:, tel: or sms:.';
      if (field.options && !field.options.includes(value)) return `${name} is one of ${field.options.join(', ')}.`;
    }
    return '';
  }
  /**
   * When a slide is shown, as somebody writes it: words the estimate must have ("gutters"), or its total ("over $10,000",
   * "under 5k"). The page keeps the condition; `ruleWords` says it back, or null for a rule written another way.
   */
  const TOTAL = /^(over|above|more than|at least|under|below|less than)\s*\$?\s*([\d.,]*\d)\s*(k?)$/i;
  function ruleOf(words) {
    const said = text(words).trim().slice(0, 80), total = TOTAL.exec(said);
    if (!said) return undefined;
    if (!total) return { match: 'all', rules: [{ field: 'estimate.text', operator: 'contains', value: said }] };
    const cents = Math.round(Number(total[2].replace(/,/g, '')) * (total[3] ? 1000 : 1) * 100);
    return { match: 'all', rules: [{ field: 'estimate.total_cents', operator: /^(under|below|less)/i.test(total[1]) ? 'less_than' : 'greater_than', value: /^at/i.test(total[1]) ? cents - 1 : cents }] };
  }
  function ruleWords(when) {
    const rules = Array.isArray(obj(when).rules) ? when.rules : [], rule = obj(rules[0]);
    if (rules.length !== 1) return null;
    if (rule.field === 'estimate.text' && rule.operator === 'contains') return text(rule.value);
    if (rule.field !== 'estimate.total_cents' || !['greater_than', 'less_than'].includes(rule.operator)) return null;
    const cents = Number(rule.value), least = rule.operator === 'greater_than' && cents % 100 === 99;
    return `${rule.operator === 'less_than' ? 'under' : least ? 'at least' : 'over'} $${((least ? cents + 1 : cents) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }
  return { ACTIONS, POPUPS, ruleOf, ruleWords, get, problem, slides, popups, popupOf, popupSize, popupsOf, owners, opens, actionsOf, rewrite, safeLink };
});

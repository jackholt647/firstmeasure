/**
 * FMPresentActions: what a tap on a slide can do (docs/architecture/presentation-visuals.md, "Taps").
 *
 * One list, read by the player (what to run), the editor (what to offer and ask for), the assistant's tools and the
 * server's checks. `node.props.action` is { type, ...fields }. A widget runs one for something inside itself by sending
 * `fmdp:action` from its element: el.dispatchEvent(new CustomEvent('fmdp:action', { bubbles: true, detail: action })).
 *
 * Field kinds: slide (a slide's id) · popup (a pop-up's id) · nodes (elements on this slide) · visual (a doc.visual
 * element) · command (what to tell it) · url · file (media ref) · text.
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
    { type: 'show', name: 'Show or hide', icon: 'fa-eye', fields: { nodes: { kind: 'nodes', required: true }, mode: { kind: 'text', options: ['toggle', 'show', 'hide', 'only'] } } },
    { type: 'next', name: 'Next', icon: 'fa-arrow-right', fields: {} },
    { type: 'back', name: 'Back', icon: 'fa-arrow-left', fields: {} },
    { type: 'first', name: 'First slide', icon: 'fa-backward-step', fields: {} },
    { type: 'goto', name: 'Go to a slide', icon: 'fa-arrow-turn-down', fields: { page: { kind: 'slide', required: true } } },
    { type: 'link', name: 'Open a link', icon: 'fa-link', fields: { url: { kind: 'url', required: true } } },
    { type: 'file', name: 'Open a file', icon: 'fa-file', fields: { file: { kind: 'file', required: true } } },
    { type: 'play', name: 'Play or pause', icon: 'fa-play', fields: { node: { kind: 'nodes', required: true } } },
    /** Another presentation, over this one; closing it comes back to this slide. */
    { type: 'presentation', name: 'Play a presentation', icon: 'fa-display', fields: { module: { kind: 'presentation', required: true } } },
    /** The host's own (sign, send). */
    { type: 'custom', name: 'Custom', icon: 'fa-bolt', fields: { name: { kind: 'text', required: true } } }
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
  return { ACTIONS, POPUPS, get, problem, slides, popups, popupOf, popupSize, safeLink };
});

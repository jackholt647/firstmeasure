/* public/libraries/platform-offline/contracts/presentations.js
 *
 * Presenting an estimate without a connection (docs/architecture/offline.md, "Presentations").
 *
 * A presentation that was prepared (opened once, or "Ready for offline" on the Present card) opens from the device: its
 * slides, their pictures, 3D and the videos on them. The player is FirstMate's own code, which is on the device already.
 *
 *   - `prefetch`: every open draft of a kept project, its presentation, and every picture its slides name. Videos are
 *     larger than a picture may be, so the page names them (PlatformOffline.keepFiles, apps/documents/project.js).
 *   - A choice is queued: the option shows as chosen everywhere, and the prices stay the last ones the server gave, marked
 *     (`prices_waiting`). The device never works a price out.
 *   - A slide left out for this customer, and a drawing kept as a photo, are queued.
 *
 * Starting a presentation that was never prepared, sending one and signing need a connection.
 */
(function () {
  'use strict';

  const BASE = '/v1/document-modules/organizations/:org';
  const ONE = BASE + '/presentations/:presentation';
  const PREPARED = 12;                                   // drafts of one project whose presentation is downloaded ahead
  const enc = encodeURIComponent;
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const text = (value) => String(value == null ? '' : value).trim();
  const list = (value) => (Array.isArray(value) ? value : []);
  const base = (ctx) => `/v1/document-modules/organizations/${enc(ctx.org)}`;
  const oneUrl = (ctx) => `${base(ctx)}/presentations/${enc(ctx.params.presentation)}`;
  const known = async (ctx) => { const saved = await ctx.saved(oneUrl(ctx)); return saved && isObject(saved.presentation) ? saved.presentation : null; };

  // ---------------------------------------------------------------------------------------------------------
  // What a presentation shows
  // ---------------------------------------------------------------------------------------------------------

  const PICTURE = /^\/v1\/(?:platform\/organizations\/[^/]+\/media\/[^/]+\/file|config-library\/assets\/[0-9a-f]{64})(?:\?|$)/;
  /** Every picture the slides and what is on them name, by address. A video is the page's to name. */
  function pictures(presentation) {
    const found = new Set();
    const look = (value, video) => {
      if (typeof value === 'string') { if (!video && PICTURE.test(value)) found.add(value); return; }
      if (Array.isArray(value)) { value.forEach((entry) => look(entry, video)); return; }
      if (!isObject(value)) return;
      const moving = video || /^video\//.test(text(value.content_type || value.mime_type || value.type));
      Object.values(value).forEach((entry) => look(entry, moving));
    };
    look(presentation.layout); look(presentation.widgetData); look(presentation.org); look(presentation.offered);
    return [...found];
  }

  const open = (options) => list(options && options.presentations).filter((entry) => isObject(entry) && entry.frozen !== true && text(entry.id));

  // ---------------------------------------------------------------------------------------------------------
  // Choices
  // ---------------------------------------------------------------------------------------------------------

  const choiceOf = (body) => (isObject(body) && body.input === 'selections' && isObject(body.value) && text(body.value.item_id) ? body.value : null);
  const groupsOf = (presentation) => list(presentation && isObject(presentation.offered) ? presentation.offered.groups : null);
  const extrasOf = (presentation) => list(presentation && isObject(presentation.offered) ? presentation.offered.optional : null);
  /** What the choice a change is about is now: the chosen option of its group, or whether the extra is on. */
  function chosen(presentation, value) {
    if (text(value.group_id)) { const group = groupsOf(presentation).find((entry) => text(entry && entry.id) === text(value.group_id)); const option = list(group && group.options).find((entry) => entry && entry.selected === true); return option ? text(option.id) : ''; }
    const extra = extrasOf(presentation).find((entry) => text(entry && entry.id) === text(value.item_id));
    return !!(extra && extra.selected === true);
  }
  const wanted = (value) => (text(value.group_id) ? text(value.item_id) : value.selected !== false);
  /** The presentation with a choice made, and its prices as the server last gave them. */
  function withChoice(presentation, value) {
    const offered = isObject(presentation.offered) ? presentation.offered : {};
    const next = text(value.group_id)
      ? { groups: groupsOf(presentation).map((group) => (text(group && group.id) === text(value.group_id) ? Object.assign({}, group, { options: list(group.options).map((option) => Object.assign({}, option, { selected: text(option.id) === text(value.item_id) })) }) : group)) }
      : { optional: extrasOf(presentation).map((entry) => (text(entry && entry.id) === text(value.item_id) ? Object.assign({}, entry, { selected: wanted(value) }) : entry)) };
    return Object.assign({}, presentation, { offered: Object.assign({}, offered, next), prices_waiting: true });
  }

  // ---------------------------------------------------------------------------------------------------------
  // Slides left out for this customer
  // ---------------------------------------------------------------------------------------------------------

  const ids = (value) => list(value).map(text).filter(Boolean);
  const asMap = (value) => Object.fromEntries(ids(value).map((id) => [id, true]));
  const without = (presentation, hidden) => Object.assign({}, presentation, {
    hidden_slides: hidden,
    kept_back: [...list(presentation.kept_back).filter((entry) => entry && entry.why !== 'customer' && !hidden.includes(text(entry.id))), ...hidden.map((id) => ({ id, why: 'customer' }))]
  });

  const onPresentation = (ctx, change) => [{
    match: 'GET ' + ONE,
    when: (m) => m.presentation === ctx.params.presentation,
    apply: (json) => (json && isObject(json.presentation) ? Object.assign({}, json, { presentation: change(json.presentation) }) : json)
  }];
  const prepared = async (ctx) => { const presentation = await known(ctx); if (!presentation) throw new Error('This presentation is not on the device'); if (presentation.frozen === true) throw new Error('A sent presentation is not changed'); return presentation; };

  FMOffline.contracts.add({
    id: 'presentations',
    // Pictures of the library's materials and products (visuals): kept like any picture that was seen.
    files: ['GET /v1/config-library/assets/:asset'],
    prefetch: [
      {
        url: (ctx) => `/v1/documents/organizations/${enc(ctx.org)}/projects/${enc(ctx.project)}/documents`,
        each: (json, ctx) => list(json && json.documents).filter((document) => isObject(document) && text(document.id) && text(document.status || 'draft').toLowerCase() === 'draft').slice(0, PREPARED).map((document) => ({
          url: `${base(ctx)}/documents/${enc(document.id)}/presentation`,
          each: (options) => open(options).slice(0, 1).map((entry) => ({ url: `${base(ctx)}/presentations/${enc(entry.id)}`, each: (answer) => (answer && isObject(answer.presentation) ? pictures(answer.presentation) : []) }))
        }))
      }
    ],
    writes: [
      {
        id: 'presentation.choice',
        match: 'PATCH ' + ONE + '/inputs',
        when: (ctx) => !!choiceOf(ctx.body),
        kind: 'patch',
        scope: (ctx) => 'presentation:' + ctx.params.presentation,
        records: (ctx) => [ctx.params.presentation],
        label: () => FMOffline.label('sync_presentation_choice', 'Choice in a presentation', ''),
        respond: async (ctx) => ({ presentation: withChoice(await prepared(ctx), choiceOf(ctx.body)) }),
        effects: (ctx) => onPresentation(ctx, (presentation) => withChoice(presentation, choiceOf(ctx.body))),
        conflict: {
          current: oneUrl,
          pick: (json, ctx) => ({ doc: { choice: chosen(json && json.presentation, choiceOf(ctx.body)) }, revision: Number(json && json.presentation && json.presentation.revision) || 0 }),
          fields: () => ['choice'],
          mine: (ctx) => ({ choice: wanted(choiceOf(ctx.body)) }),
          send: (ctx, merged, revision) => {
            const value = choiceOf(ctx.body);
            return { expectedRevision: revision, input: 'selections', value: text(value.group_id) ? { group_id: text(value.group_id), item_id: text(merged.choice) } : { item_id: text(value.item_id), selected: merged.choice === true } };
          }
        }
      },
      {
        id: 'presentation.slides',
        match: 'PATCH ' + ONE + '/slides',
        when: (ctx) => isObject(ctx.body) && Array.isArray(ctx.body.hidden),
        kind: 'patch',
        scope: (ctx) => 'presentation:' + ctx.params.presentation,
        records: (ctx) => [ctx.params.presentation],
        label: () => FMOffline.label('sync_presentation_slides', 'Slides for this customer', ''),
        respond: async (ctx) => ({ presentation: without(await prepared(ctx), ids(ctx.body.hidden)) }),
        effects: (ctx) => onPresentation(ctx, (presentation) => without(presentation, ids(ctx.body.hidden))),
        conflict: {
          current: oneUrl,
          pick: (json) => ({ doc: { hidden: asMap(json && json.presentation && json.presentation.hidden_slides) }, revision: Number(json && json.presentation && json.presentation.revision) || 0 }),
          fields: () => ['hidden'],
          mine: (ctx) => ({ hidden: asMap(ctx.body.hidden) }),
          send: (_ctx, merged, revision) => ({ expectedRevision: revision, hidden: Object.keys(merged.hidden || {}).filter((id) => merged.hidden[id] === true) })
        }
      },
      {
        // The server draws the slide with the strokes over it and keeps the picture with the project's photos.
        id: 'presentation.drawing',
        match: 'POST ' + ONE + '/drawings',
        when: (ctx) => isObject(ctx.body) && Array.isArray(ctx.body.strokes) && ctx.body.strokes.length > 0,
        kind: 'action',
        scope: (ctx) => 'presentation-drawing:' + ctx.params.presentation,
        records: () => [],
        label: () => FMOffline.label('sync_presentation_drawing', 'Drawing on a slide', ''),
        respond: () => ({ media_id: '', title: '', waiting: true }),
        effects: () => []
      }
    ]
  });
  FMOffline.presentations = { pictures, withChoice, without };
})();

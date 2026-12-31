# Incremental refresh: background updates patch, never redraw

GP-398. Apps re-read their data in the background: a poll (`setInterval`, a self-rescheduling `setTimeout`), a refetch
on focus or `visibilitychange`, a realtime event, or a `fm:*:refresh` event another app sent. What such a refresh
changes on screen is only what changed in the data. It never rebuilds a list, panel or app from its template
(`root.innerHTML = render()`, `replaceChildren(...)`, a top-level `render()`), because a rebuild:

- closes whatever the person has open (a dropdown, a menu, a popover, a tooltip, an inline editor);
- loses scroll, focus, the caret, a selection and hover;
- flickers, restarts animations, reloads images and iframes, and stops audio and video;
- does work for nothing: most refreshes find nothing new.

Patching visual symptoms one by one (restore the scroll, reopen the menu) is a losing game. Diff the data, then
insert, remove or change only the rows, cards and fields that differ.

## The rules

1. **Compare data first.** Keep what the refresh last applied and compare the new read with it, per record: by id,
   and by `revision` or a key of only the fields that are drawn. If nothing differs, touch nothing. Leave out what
   changes on every read without meaning anything: signed URL query strings, read timestamps, "x ago" labels, the
   order of results read in parallel. A refresh that finds no change does no DOM work.
2. **Patch what changed.** A new record is inserted where it belongs, a missing one is removed, a changed one is
   updated in place (its text, attributes, values), and everything else stays the same node. Use the app's own
   per-row and per-card renderers, or `PlatformUI.patchChildren` (below) over the region's markup. Never set
   `innerHTML` on a list, panel or app root from a background refresh.
3. **Leave what the person is using alone.** While an input in the region has focus, or a menu, popover or dialog
   the region owns is open, either defer the refresh to the next tick or patch around it so that node survives.
4. **One redraw per change.** No "loading" render followed by a data render on a background refresh; a background
   read shows no spinner.

A whole-region redraw stays fine for something the person just did (switching a view, opening a tab, their own
save that changes the layout). The rule is about updates nobody asked for at that moment.

## `PlatformUI.patchChildren(target, html, options)`

`public/libraries/platform-ui/platform-ui.js`, loaded on every portal page. Brings `target`'s children to `html`
in place:

- a node whose markup is unchanged is left as it is (listeners, focus, scroll and any open menu inside it survive);
- `options.key(node)` returns a node's key (a row's id): keyed nodes are matched wherever they moved, so a reordered
  row is moved, not rebuilt;
- a changed node gets its attributes and children updated; an input keeps what is being typed while it has focus;
- a node whose identity changed (another tag, or different `data-*` values, which controls read when they are
  clicked) is swapped whole;
- every node inserted or swapped is handed to `options.added(node)` once it is in the page, so the app binds its
  controls on that node only; nodes already bound are never bound again;
- custom elements (`app-slot`, widgets) draw their own content: they are kept, or swapped when their attributes
  change, never filled from the html. Mark any other script-owned element `data-patch-opaque`;
- `options.keep(node)` leaves a node the html does not have (a menu the app opened inside `target`) where it is;
- `options.preserve` lists attributes the app sets itself after drawing (`inert`, a carousel's marks): they are
  not part of identity and are never reset.

Binders that look for controls with `root.querySelectorAll(...)` miss the root itself; when binding an added node,
pass a root that includes it (see `bindingRoot` in `apps/materials/project.js`). `FirstMateWidgets.reconcile`
(`platform-widgets/runtime.js`) is the same idea for widget lists.

Test: `tests/platform-ui-patch-browser.test.mjs` (with `CHROME_PATH`).

## Where it is applied

- Operations (`apps/materials/project.js`, `refreshWorkspace`): compares lists by id and drawn fields (archived
  lists dropped as the tab drops them), categories, and documents without URL signatures; does nothing when nothing
  changed or a menu is open (`workspaceHasOpenMenu`); otherwise `syncMaterialsGrid`, `syncTopBar` and
  `syncResourceHeader` patch their regions, and the rail redraws only for new or removed lists or changed
  documents.
- Financials, Invoices (`refreshInPlace`), Contacts (`patchResults`) and Equipment (`patchFleet`): a background read
  shows no loading state and compares the drawn data (link signatures and read times left out) with what was last
  drawn; nothing changed, nothing touched; otherwise the app's markup is patched by row id and only added nodes are
  bound (each app's binder takes a scope). Financials waits while settings, filters or a hover card is open and keeps
  the payments widget inside its `data-patch-opaque` host. A failed background read keeps what is drawn. (GP-404)
- Docs (`apps/docs/project.js`, Company Documents): keyed on drawn tile fields; documents are updated in the shared
  gallery in place with `set` (`view-kinds/photo-gallery.js`, `FirstMatePhotoGallery.mount`), keeping search, scroll and
  size. Documents & workflows (`documents/program-panel.js`): the 10 s freshness poll is quiet and patches the
  shown instance (`patchShown`). (GP-408)
- Stats (`drawMain`, cards signed with `data-card-sig`), People lists (`list-page.js` keyed rows and `kit.patch` in
  `people-kit.js`, used by branches, short lists and the Overview) and People Overview presence (`paintOnline`, the
  online count only). (GP-409)
- Partners conversation (patched by `data-message-id`, the last view kept on an error) and the Photos feed's posts
  layout (`patchFeedPostCard`, `paintComments`; a card whose composer has focus or whose react menu is open waits).
  (GP-410)

- Scheduling (`apps/scheduling/app.js`, `applyBackgroundSchedule`, GP-400): focus, visibility, the 30 s timer, other
  apps' `fm:*` events and showing the tab again load with `background`: no loading render; the read is compared with what
  is drawn (a data key without URL signatures or read times, the shell markup, the view) and nothing is touched when
  nothing changed. Otherwise the shell is patched (rows keyed by their `data-*-id`, the calendar mounts
  `data-patch-opaque`), `bind(nodes)` binds only inserted nodes, and the calendars draw again only when their data or
  view changed. The patch waits while a menu, editor or placement is in use. The calendars then patch their own mount
  (below).
- The shared calendar (`platform-schedule-view`, GP-411): Month, Week, 4 Day, Day (`renderProjectRangeScheduler`) and the
  Timeline's scroll surface (`renderGanttScheduler`) drawn again in the same view (renderer, mode, dates, Timeline
  scale) go through `patchScheduleMount`: marks the renderer sets after drawing are cleared, `patchChildren` keys chips
  by event id (bars, slots and Timeline rows by date or item), and everything after drawing runs again. Each render
  binds through its own `AbortSignal` (`listenerSignal`, `ganttSignal`) and aborts the previous render's listeners, so a
  kept chip is bound once and answers with the new data; `bindOncePerRender` replaces the old `data-*-bound` marks, which
  were part of a node's identity. A host that marks library nodes uses a class and a `WeakSet`, never a `data-*` mark
  (Scheduling's keyboard placement). Routing's resource grids (`renderResourceDayScheduler`, `renderResourceTimeScheduler`,
  `renderDailyTeam`) still draw their mount again. The project Schedule panel (`apps/project-schedule/panel.js`) keeps the
  calendar's mount for the same view, patches the panel around it (`replaceSchedulePanelHtml`) and binds only the
  inserted nodes (`scheduleBindingScope`). The Channels Files tab updates its gallery with `setItems`; the People entity
  window draws its summary into a detached node and patches it in (`kit.patch`).

The GP-398 audit of every other background refresher, and the sub-issues that fix them, are on GP-398 in Tracker.

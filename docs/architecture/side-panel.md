# Side panel

`public/libraries/side-panel/side-panel.js`: what a row opens, beside the list
it came from. Use it instead of a dialog when the list should stay in sight.

```js
const panel = FirstMateSidePanel.open(host, {
  id, label, header, actions, width,
  mount(body, panel){ /* draw */ return { refresh, destroy }; },
  onClose(reason){}
});
```

- **It belongs to the app's area** (`host`), not the page: the app's header and
  the docked assistant stay where they are and stay usable. `host` must not
  scroll itself; it holds the element that does.
- **Wide or narrow is the area's width**, not the window's. From 720 px it
  comes in from the right; below that it comes up over the area, and dragging
  its header down puts it away.
- **One per area.** Opening another swaps it in place, without closing and
  opening again. `FirstMateSidePanel.of(host)` is the open one.
- **Styles.** Its stylesheet loads with the first panel. A screen that will open
  one calls `FirstMateSidePanel.ensureStyles()` when it loads, or the first panel
  shows unstyled for a moment.
- **Closing.** The X, Escape and the drag close it, and focus goes back to what
  opened it. A menu, form or window over the panel takes Escape first.
  `onClose` says why: `close`, `escape`, `swipe`, `replaced` or `host` (the
  screen went away). Change the route on the first three only.
- **Making room.** While one is open the area has the class `fmsp-open` and its
  width in `--fmsp-w`.
- `panel.header(html, label)` (the label when its name is only known now) and `panel.actions(html)` patch what is there. Escape
  what they say.

`mount`'s `destroy` runs after the panel has left: stop watches and listeners
there. Movement is off for someone who asked for less of it.

Payroll opens it with `ctx.panel` ([Payroll app](payroll-app.md)). Run
`tests/payroll-app-browser.test.mjs` and
`tests/payroll-app-people-browser.test.mjs` in `public/v1` for changes here.

// libraries/apps/scheduling/event-blocks.js
// The appointment editor's blocks (docs/architecture/flows.md, "The appointment editor"): the flow `schedule_event`
// (config library `flow_template/schedule_event`) names each part of the editor as a `module` block over this file,
// `options.part` saying which:
//
//   title       the item's name, its project and address, when it is and All day   (the head)
//   when        Start and End, and Recurring for a calendar event                   (the head)
//   recurrence  how it repeats, its billing per visit, or the series it is part of  (the head)
//   details     what to know about it (read-only, locked, part of another item, not saved), its type, the description
//   customer    sharing with the customer, the confirmation and the customer's own scheduling
//   who         who goes (and what the work needs), and the equipment
//   project     the project search, for a calendar event without one
//
// The style (`event_editor`, flows/styles/event-editor.js) draws the window, × and the footer (the item's actions and
// Save); the host (Scheduling, app.js) plays the flow and keeps the item being edited, its drafts and its writers. The
// parts share that one item: the host hands `ctx.services.event` to every block, and each part is drawn from it
// (`part(name)` → its markup) and wired by the host once every part is on the page.
const clean = (value) => String(value ?? '').trim();

/** The setup-step module contract (flows/blocks/module.js): `options.part` names the piece. */
export function mount(el, ctx){
  const editor = ctx?.services?.event;
  const part = clean(ctx?.block?.options?.part);
  if (!editor) { el.textContent = ''; return { valid: () => true }; }
  el.insertAdjacentHTML('beforeend', editor.part(part));
  return { valid: () => true, refresh(){}, destroy(){} };
}
export default mount;

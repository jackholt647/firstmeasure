# Appointment booking

`availability.js` owns the public and staff calendar, mobile day strip, and time
slots. Hosts supply transport and submission; the picker never saves a booking.

```js
target.classList.add('fm-availability');
target.innerHTML = FirstMateAvailability.markup({ submitLabel: 'Create event' });
const picker = FirstMateAvailability.mount(target, {
  loadAvailability: async date => ({ slots: await fetchSlots(date) }),
  onChange: slot => { /* null clears a stale selection */ }
});
// On upstream input changes: picker.refresh(); on removal: picker.destroy().
```

Slots use `available`, `start_at` (or public `start`), and `label`. Requests carry
a generation token, so changing dates or removing the widget invalidates stale
responses. The surrounding form owns the submit action. The public forms embed
(`libraries/forms-embed`) mounts this picker for its appointment block and loads
slots from the form-scoped, credential-free availability endpoint.

Load `booking.js` to call `FirstMateBooking.open({orgId, projectId?, onBooked?})`
from any authenticated portal surface. It lazily loads the shared picker and the
flow library. **The pop-up is a flow** (GP-325, [flows](../../../docs/architecture/flows.md#the-new-appointment-pop-up-gp-325)):
`flow_template/appointment_new` in the config library holds its steps (type,
project, new project, time, created), their words and order; each piece is a
`module` block over `booking-blocks.js` (`options.part`); the dialog, progress,
footer, sheets and the phone's back are the flow style `booking_dialog`
(`libraries/flows/styles/booking-dialog.js`). `booking.js` is the flow's host.
An organization's own copy of the flow (the flow editor) plays instead of the
library's; another block (a note, say) added to a step is drawn there. On a page
**Create event** is in the style's footer. On a
phone (720 px or narrower when it opens) the dialog is a stepped flow: pick an
appointment type (or Custom, or New type when the person can manage the
catalog) → search for the project, or type an address and use it without one
(skipped when the caller passes `lockProject`) → duration, day and time with
**Create event**. Previous/Next sit in the footer, and the Advanced sheet (this
appointment's name, location, departments, staffing, recurrence) opens from the
top right of any step; it never saves a type. New type is its own full-height
**New appointment type** sheet (`configuration.js` `typeMode`): a type name and
the type's settings, never an appointment name. **Save type** adds it to the
catalog for everyone, then the booking continues with that type chosen; Cancel
leaves the appointment as it was. Each type says whether it **needs a project**
(`requires_project`, a switch in Settings and in the New appointment type sheet;
sales and production types do by default, and a type saved before the switch
existed is read that way when it belongs to the sales or production department
or counts as sales or project work, unless it meets at the company office). For
such a type the Project step offers neither No project nor a bare address, and
the server refuses to book it without a project (`appointment_project_required`).
The New project step's address uses Google's own address suggestions (the
portal's Places library; the list is moved into the dialog), and its name and
phone share a row with email under them, as in the project's details tray. With
New project showing, the footer keeps Previous on the left and New project with a
narrow Next on the right. Help marks (`?`) are buttons beside a label,
never inside it, and open their bubble on tap (hover too, with a mouse). Wider screens keep the one-page form. Pass `steps:true|false`
to force either layout. Pass `typeIds` (appointment type ids, the ids of the
catalog's presets) to offer only those types, with no Custom or New type, and to
keep the type when the appointment's own settings change (canvassing passes the
branch's `appointment_type_ids`, the types bookable at a door; GP-658). With
exactly one the type is chosen already: a phone starts at the next step (the
type step is passed over, and neither Previous, the progress nor the summary's
type chip leads back to it), and a page shows the type locked. Ids the catalog no
longer has are dropped; when none is left every type is offered as usual. Staff
can choose a project or lead with the shared searchable selector, or book without
a project and link one later from the calendar event editor. The server
chooses an available resource and the configured duration. The full-day calendar checks a whole month in one
`POST .../preview/days` (`loadAvailabilityDays`; GP-471, docs/architecture/schedule-events.md "Appointment slots"),
and a picker whose host has no batch call asks one date at a time. Each time shows how many could go then (`free`). A
person booking a type nobody can staff yet (no crews or subcontractors, no one of its department: the preview's
`staffing[].unstaffed`, and `teams` counts groups and outside companies) still sees every time and books it
unassigned; a note above the times says so, with a Setup pill that plays the workforce setup
(`operations.workforce.setup`, which starts at how many when who does the work is answered) where it can play (the
dialog closes for it and opens again after); never Scheduling's Crew settings. A company whose company profile says it
does the work itself (`workforce: just_me`, read from `company-profile.profile`) is never shown the crews note (GP-143). A customer's booking (forms) never takes an unassigned time (GP-85). Its authenticated
`POST /v1/appointments/organizations/:orgId/book` requires CSRF, the appointment
slots capability, and schedule/project editing permission (schedule management
is required for appointments without a project). It checks the project
branch, acquires a capacity hold, and calls the existing scheduling domain writer.
The event ID makes retries for the same project/time idempotent. Existing hold and
domain-writer concurrency guarantees apply; this adds no distributed booking lock.

The same operation is published as `scheduling.appointment.book` with a project
or organization target and typed `event_id`/`start_at` input. The assistant's
`flows_play` tool (flow `appointment_new`, docs/architecture/flows.md "Playing a flow
from the assistant") only opens the dialog, filled in; it does not invoke a booking.

Verification: `appointment-booking.test.ts`, `appointment-booking-browser.test.mjs`,
the flows_play cases in `assistant-api.test.ts`, `appointment-widgets.test.ts`, and the publication suite.

The shared `FirstMateProjectSelector.mount(host, {orgId, projectId?, onChange})`
component lives in `libraries/project-selector/project-selector.js`. It uses the
existing bounded server search (12 results), debounces typing, discards stale
responses, supports arrow keys/Enter/Escape, and keeps six recently selected IDs
in user/organization-scoped session storage. `value`, `setDisabled()` and
`destroy()` allow reuse by other forms without loading every project.

`configuration.js` provides presets and independent department, delivery, recurrence, staffing and arrival-window controls. See [appointment planning](../../../docs/architecture/appointment-planning.md) for the catalog and engine contracts.

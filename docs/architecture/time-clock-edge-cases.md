# Time clock edge cases

What the time clock does when people use it imperfectly, so timesheets stay
trustworthy without a complicated system. The clock itself, what it publishes
and how pay reads it are in [pay rules, Time clock](pay-rules.md#time-clock);
the screens are in [timesheets](timesheets.md); offline taps are in
[offline, Crew time clock](offline.md#crew-time-clock).

Code: `public/v1/workforce/clock-out-review.ts` (the rules),
`workforce/crew_notifications.ts` (`remindLongShifts`, the minute sweep, and the
pushes), `workforce/crew_storage.ts` (overlap guard, open-shift refusal),
`workforce/crew_api.ts` and `payroll/api.ts` (routes), `payroll/timesheets.ts`
(flags and the approval guard). Tests: `public/v1/tests/time-clock-edge-cases.test.ts`
and the reminder part of `tests/crew-notifications.test.ts`.

What we copied from others (Jobber, Housecall Pro, QuickBooks Time, Connecteam
help docs, December 2026): remind at the end of the scheduled work or after a
number of hours; close a shift left open at an hour limit and mark it, never
silently pick a time; a worker's change to their own time is a request with the
original kept beside it, which an approver approves, edits or rejects, with a
reason to reject; approval and pay are a lock that a later change goes around
as a correction; one open shift per person; offline punches keep the phone's
time. Jobber has no automatic clock-out, so a forgotten timer there runs until a
manager stops it; we did not copy that.

## Settings

Every rule is an organization setting under the Time Clock feature
(`crew.time_clock`, `platform/capability_defs.ts`). Unset is off (a number's
0, a choice's first option, which is the cautious one). The defaults are config
library data (`capability_defaults/platform`), never code:

| Setting | Proposed library default | What it does |
|---|---|---|
| `crew.clock_reminder_hours` | 10 | Hours after clock-in when a person still clocked in is asked "Did you forget to clock out?". Also from when a Clock out tap asks whether they stopped earlier. |
| `crew.clock_reminder_after_schedule_minutes` | 30 | Minutes after the end of the person's last timed visit of the day when they are asked, if that comes first. |
| `crew.auto_clock_out_hours` | 16 | Hours after clock-in when the clock closes a shift by itself and flags it. 0 never closes a shift. |
| `crew.clock_out_claim_auto_accept` | `location` | `location`: a claimed stop time is taken without an approver when the location tracker shows the person leaving the job then. `never` (unset): always an approver. |
| `crew.clock_out_claim_tolerance_minutes` | 15 | How close to the claimed time the tracker must show them leaving. |
| `crew.far_from_job_meters` | 300 | A clock-in (or clock-out) farther than this from the shift's project is marked on the timesheet. Never blocks clocking. 0 marks nothing. |

The defaults go into the dev config library with
`tools/config-library/cli.mjs` and reach the checked-in snapshot by the usual
export; the snapshot is never edited by hand.

## Forgotten clock-outs

**Asked.** The work scheduler's minute tick (`remindLongShifts`) looks at every
open shift. Past the reminder (hours, or minutes after the scheduled end, which
ever comes first) the person gets one push, preference `crew.clock_reminder`:
"Did you forget to clock out?" / "You have been on the clock since 7:02 AM. Tap
to clock out, or say when you stopped." A tap opens My timesheets. One push per
shift (a stable notification id).

**Answered while still clocked in.** Once the shift is past the reminder hours
(`ask_stop_at` on the time clock read), Clock out on Today, My timesheets or the
New button first asks "Did you forget to clock out?": *Clock out now*, or *I
stopped at* a time (and an optional note). The second sends the clock-out with
`metadata.stopped_at` (and `stop_note`): the clock-out is recorded as tapped,
then the stop time is claimed. Cancel clocks nothing. A clock-in refused because
an earlier shift is still open (`time_clock_already_active`, with
`details.open_shift`) asks the same question about that shift, closes it and
clocks in.

**Answered later.** On a shift of their own that is closed and not approved, the
person can say when they stopped (`POST /crew/me/time-clock/shifts/:id/stopped-at`,
My timesheets: *Say when you stopped*, *Wrong clock-out time?*). Small overages
count: any stop time earlier than the recorded clock-out can be claimed. A stop
time must be after clock-in, before the recorded clock-out, and not before the
person's own last punch (a break they started later says they were still
there).

**Accepted on its own** when the organization allows it and the location tracker
(`crew.location_tracking`) shows the person last at the job, and first away from
it, within the tolerance of the claimed time (`judgeStop`). The job is the
shift's project, or where they clocked in when it has none; "at the job" is the
tracker's geofence. Seen at the job well after the claimed time, or gone well
before it (claiming more time than location shows), contradicts the claim;
anything less certain is no data. Both go to an approver with what location
showed.

**Otherwise an approver decides** (Payroll or Timesheets › Timesheets, *End
times to decide* at the top of Needs approval, `apps/payroll/time-claims.js`;
`POST /timesheets/:id/clock-out-review`,
published `payroll.timesheet.clockOutDecide`): "Chris Field was clocked out at
11:40 PM but says they stopped at 4:30 PM (forgot to clock out)", the person's
note and what location showed, with *Approve 4:30 PM*, *Edit and approve* (any
time after clock-in and not in the future) and *Keep 11:40 PM* (rejects the
claim, a note is required and the person is told). A manager's ordinary *Fix*
of the shift also settles it, with their end time.

**Nothing is approved on an unconfirmed end.** While a review is open the shift
keeps the time the clock recorded and its `approval_status` reads
`clock_out_review` (derived from the review, never stored), so it is listed under
Timesheets › Needs approval with its reason ("Says they stopped at 4:30 PM (forgot
to clock out)", "Clocked out automatically; end time to decide"), is not counted
as `pending` and is no pay rule's `approved`. Its Approve button reads *Decide end time*,
bulk approval leaves it out and the server refuses it
(`timesheet_clock_out_review_open`). A settled stop time moves the shift's end,
trims its breaks to it (a break never ended runs to the new end), adds a
`corrected` audit entry with `reason: forgot_clock_out` and leaves the shift
pending ordinary approval, so the published clock and the pay rules see an
ordinary corrected shift. The original clock-out event is never changed.

**Nobody answers.** At `crew.auto_clock_out_hours` after clock-in the clock
closes the shift at exactly that moment (not when the sweep happened to run, and
never before the person's last punch), ends a running break there, records the
clock-out event with `automatic: true, reason: auto_clock_out`, opens a review
waiting for the person and pushes "You were clocked out automatically". The
person's time clock read lists it in `stop_questions`, and My timesheets asks
until they answer. The approver sees it in *End times to decide* straight away
("was clocked out automatically at 11:02 PM, 16 hours after clocking in, and has
not said when they stopped") and can set the end without waiting. It is never
paid on the automatic time unless someone keeps it.

### The record

`metadata.clock_out_review` on the shift (`crew_time_shifts.metadata_json`),
returned as `clock_out_review` on every timesheet row:

```json
{
  "status": "open | accepted | approved | rejected",
  "reason": "claimed | auto_closed",
  "auto_closed": true,
  "auto_clock_out_hours": 16,
  "recorded_out_at": "2026-12-05T04:02:00.000Z",
  "claimed_out_at": "2026-12-04T21:30:00.000Z",
  "claimed_at": "2026-12-05T13:10:00.000Z",
  "claimed_note": "Left the Haddad job, forgot to clock out",
  "evidence": {
    "result": "supports | contradicts | no_data",
    "reason": "left_at_claimed_time | at_work_later | left_earlier | never_left | never_at_work | no_points | no_work_place | tracking_off | device_tap",
    "work_place": "project | clock_in | ",
    "radius_meters": 150, "tolerance_minutes": 15,
    "last_at_work_at": "…", "first_away_at": "…", "points": 42
  },
  "decided_by_user_id": "…", "decided_at": "…", "decided_out_at": "…", "decision_note": "…"
}
```

`open` with an empty `claimed_out_at` is a shift the clock closed that waits for
the person. `accepted` was taken without an approver (location, or a late
offline tap). The shift's audit (`timesheet.audit`, published as
`time_shift_changes`) gains `corrected` entries with `reason: forgot_clock_out`
(`automatic: true` when accepted on its own) and `clock_out_kept` when an
approver kept the recorded time.

Pushes: `crew.clock_reminder` ("Did you forget to clock out?", "You were
clocked out automatically"), `crew.timesheet` ("Stop time approved", "Stop time
not accepted" with the note). Words are `crew` language keys `cnt_*`; the
screens use `cst_*`/`cts_*` (crew) and `ts_*` (payroll).

## Other cases

Handled:

- **Clock-in without clock-out across days.** Reminded, closed at the hour
  limit, flagged. A new clock-in while the old shift is open asks when it
  stopped (above). Timesheet rows carry `overnight` (ends on a later day than it
  started), `days_open` and, for an open shift, *Open 2 days*.
- **Two phones.** One open shift per person: a second clock-in is refused with
  the open shift (already so; the refusal now names it).
- **Offline taps late or out of order.** Taps are sent in order per person and
  recorded at the phone's time when that can be true (`deviceClockTime`,
  [offline](offline.md#crew-time-clock)). New: an offline clock-out that arrives
  after the automatic clock-out closed the shift is the person's real clock-out
  and is taken as their stop time (`lateDeviceClockOut`, evidence `device_tap`)
  when it falls inside the shift.
- **Clocking in far from the job.** Location and distance were already recorded
  and published. The timesheet now marks it by the organization's
  `crew.far_from_job_meters` (`far_from_job` on the row) instead of a fixed
  300 m in the screen. It never blocks clocking; pay rules can still select on
  `clock_in.distance_to_project_meters`.
- **Edits after approval or after a pay run.** Unchanged and kept: changing an
  approved shift sends it back to pending, and pay that was already posted is
  never edited; the pay engine posts the difference as a held correction
  ([pay rules, Corrections](pay-rules.md#corrections)). A person cannot claim a
  stop time on an approved shift (`time_shift_already_approved`); a manager can
  still fix it.
- **Overlapping shifts.** A correction or an approved stop time that would make
  two shifts of the same person overlap is refused (`time_shift_overlaps`, with
  the other shift).
- **Breaks.** A break still running at clock-out (by tap, claim or the automatic
  clock-out) ends there; a new end time trims breaks to it.
- **Time zones and daylight saving.** Times are stored as instants and durations
  are worked out from instants, so a shift over a clock change is its real
  length. Which day a shift belongs to and whether it is overnight use the zone
  the phone reported at clock-in, else the organization's.
- **Deleting time.** There is no delete. A shift that should not be paid is
  rejected with a note; it stays in the record and its audit.

Deliberately deferred:

- **Forgot to clock in** (claiming time before the clock-in). A manager fixes it
  with *Fix*; a person's request for more time is a separate flow.
- **Automatic break deductions** and required-break rules. Those are pay rules,
  and vary by state.
- **Blocking a clock-in far from the job** or geofenced automatic clock-in/out.
  We mark it; we do not stop work.
- **An approval lock by date range** (QuickBooks Time style). Our lock is per
  shift approval plus the pay engine's corrections.
- **Notifying the approver** of each new stop time. The count shows in
  Timesheets; a push to managers can follow if it is missed.
- **Reviews outside the dates shown.** *End times to decide* lists the shifts in
  the Timesheets date range (this week and last by default).

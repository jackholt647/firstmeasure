# Platform Celebrations Library

Browser-only effects for small/large celebration moments.

Load in Platform before `platform-notifications.js`:

```html
<script src="../libraries/platform-celebrations/platform-celebrations.js"></script>
```

API:

- `PlatformCelebrations.loadConfig(orgId, branchId)` reads branch module `project_configuration`.
- `PlatformCelebrations.configure({ mode })` sets `mode`: `on`, `small_only`, or `off`.
- `PlatformCelebrations.celebrate('small' | 'large', { force, text, devices })` plays the effect. `force: true` ignores branch settings for settings-page previews. `text` shows a centered toast explaining why the celebration happened.
- `PlatformCelebrations.indicator()` plays the short notification indicator sound. Platform notifications use this when a new visible notification arrives.
- `PlatformCelebrations.sound('ding' | 'chime' | 'indicator')` plays a named sound. A notification's `sound` field (set by the notify automation's Sound) picks the one its arrival plays; the default new-lead rules play `ding`.
- `PlatformCelebrations.playsHere(notification)` is false when the notification's `celebration.devices` (for example `["desktop"]`) leaves out this page's device type, read as App experience reads it (`FirstMateEmbeddableApps.device()`). `celebrate(size, { devices })` skips the same way.
- `PlatformCelebrations.fromNotification(notification)` reads `notification.celebration.size` or `notification.context.celebration.size`.

Workflow:

- Backend triggers create lightweight `kind: "celebration"` notifications. Include `celebration.text` when the user should see why the effect fired, for example `"Bill's job was just sold."`.
- `platform-notifications.js` consumes those notifications, calls `PlatformCelebrations.fromNotification()`, marks them completed, and hides them from the visible bell list.
- Default branch behavior is `mode: "on"`. `small_only` demotes large effects to small. `off` suppresses all trigger-driven celebrations.

Delivery version 2 notifications (every notification made today) keep their bell row: a celebration plays beside it,
once, on the first page of that person's that claims it. A celebration for other devices is left for them; one more
than 30 minutes old is claimed without playing. When a celebration plays, its own sound replaces the arrival sound.
Default rules: `platform_notify_new_lead*` ding for the roles they notify; `platform_celebrate_sold_job` plays a large
celebration on desktop for everyone when a sale is won (`opportunity.won`).

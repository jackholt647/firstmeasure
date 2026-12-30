# Platform project file map

This map points to the FirstMeasure files used for the Pioneer Puffin feed and synthetic-data work. It is stored on branch `codex/pioneer-puffin-feed-photos`; use that branch when following these links.

| Purpose | File |
| --- | --- |
| The one photo and file gallery | [`public/libraries/view-kinds/photo-gallery.js`](../public/libraries/view-kinds/photo-gallery.js) |
| Shared photo data, the media picker and the trash | [`public/libraries/apps/photos/feed.js`](../public/libraries/apps/photos/feed.js) |
| Frontend asset versions | [`public/libraries/apps/firstmate-apps-manifest.js`](../public/libraries/apps/firstmate-apps-manifest.js) |
| Users tab profile photo behavior | [`public/libraries/apps/settings/company.js`](../public/libraries/apps/settings/company.js) |
| Synthetic feed activity seed | [`public/v1/scripts/seed-pioneer-puffin-activity.mjs`](../public/v1/scripts/seed-pioneer-puffin-activity.mjs) |
| Synthetic document, invoice, expense, message, call, and proposal examples | [`public/v1/scripts/seed-pioneer-puffin-feed-coverage.mjs`](../public/v1/scripts/seed-pioneer-puffin-feed-coverage.mjs) |
| Synthetic project media seed | [`public/v1/scripts/seed-pioneer-puffin-project-media.mjs`](../public/v1/scripts/seed-pioneer-puffin-project-media.mjs) |
| Gallery browser test | [`public/v1/tests/photo-gallery-browser.test.mjs`](../public/v1/tests/photo-gallery-browser.test.mjs) |
| Deployment overview | [`DEPLOYMENT.md`](../DEPLOYMENT.md) |
| Latest dev deployment record | [`deploy/digitalocean/development-feed-notes-project-media-20261007.md`](../deploy/digitalocean/development-feed-notes-project-media-20261007.md) |
| Current list preview rollout record | [`deploy/digitalocean/development-feed-list-media-20261007.md`](../deploy/digitalocean/development-feed-list-media-20261007.md) |
| Current Feed follow-up rollout record | [`deploy/digitalocean/development-feed-note-toggle-project-photos-20261007.md`](../deploy/digitalocean/development-feed-note-toggle-project-photos-20261007.md) |
| Current Feed coverage rollout record | [`deploy/digitalocean/development-feed-coverage-20261007.md`](../deploy/digitalocean/development-feed-coverage-20261007.md) |

The Photos app is at <https://dev.1m8.ai/portal/?tab=photos_feed&photosView=photos>; `activity` and `team` are its other two views ([feed views](architecture/feed-views.md)). The readiness endpoint is <https://dev.1m8.ai/v1/health/ready>.

The latest verified Feed code release on all three dev frontend roles is `26ff3b3d51f5e7004fb1bf3df1c8978111601b01`. This map is documentation only and does not require a dev deployment.

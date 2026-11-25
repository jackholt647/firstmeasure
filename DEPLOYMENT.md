# FirstMeasure: local development and production deployment

**Development (dev.1m8.ai) ships only through the dev push router:** commit, then
`node tools/dev-push/submit.mjs --wait` ([dev lanes](docs/architecture/dev-lanes.md)).
The router merges, runs the second-scale checks (tests and the type check are opt-in with `--regression`), builds one release from git and
activates every dev role together. Per-task rollout scripts, SSH activations on
dev hosts, `deploy/digitalocean/development-*.md` rollout records and pointer
lines in this file for dev releases are retired; release records live in the
router (`https://dev.1m8.ai/__dev-push/status.json`). The pointer lines below
are history. Production is unchanged.

> **Production gate: config library (since canonical `aff309c4`, 2026-10-28).**
> A production release from canonical after `aff309c4` needs production's
> configuration documents (`capability_presets`, `capability_signup_preset`,
> `app_flag_defaults` in the platform configuration store) exported into the
> config library snapshot (`public/v1/config-library/snapshot/`) first;
> otherwise production ignores them and these operator routes refuse: capability
> presets, the signup preset, `PUT /v1/internal/admin/app-flag-defaults`.
> Production reads the snapshot only; there is no production write path. See
> [the config library](docs/architecture/config-library.md#production-not-built).

November 24 App Studio content host (host configuration, not a release): [dev's web node answers `1m8usercontent.com` with the app frame document and nothing else; no certificate yet, so the setting stays off](deploy/digitalocean/development-usercontent-host-20261124.md).

October 27 measure-internal dev lane: [dev.1m8.ai serves the measure editor from branch `lane/measure-internal` on dev legacy, shipped in about a minute with `tools/dev-push/lanes/measure-internal/ship.mjs`](deploy/digitalocean/development-measure-internal-lane-20261027.md); per-task rollouts of editor files to dev legacy are no longer served.

October 27 Visual recovery: [committed Docs, Photos upload/search, Operations badges, camera and markup; live conflict audit and permanent development activation](deploy/digitalocean/development-visual-recovery-20261027.md) records release `c9d694e1` on development legacy and web.

October 27 Project details tray: [project contact, address and measurements move into a left tray that launches report orders](deploy/digitalocean/development-project-details-tray-20261027.md) records release `0bf560cd` on development legacy and web.

October 27 Project reports: [mobile ordering recovery, report family icons and Operations Documents](deploy/digitalocean/development-mobile-order-recovery-20261026.md) records verified development release `82fa4dc6`.

October 26 Project reports and ordering: [Documents includes roof PDFs and XML, defaults to loose gallery icons, and empty Measurements offers the shared report ordering workflow](deploy/digitalocean/development-project-reports-20261026.md) records release `a730ce84` on development legacy and web.

October 26 Project reports and ordering: [Documents includes roof PDFs and XML, defaults to loose gallery icons, and empty Measurements offers the shared report ordering workflow](deploy/digitalocean/development-project-reports-20261026.md) records release `a730ce84` on development legacy and web.

October 27 Messages fallback: [independent Messages switch, bell fallback for tags, and Operations report prefill/copy fixes](deploy/digitalocean/development-messages-fallback-20261027.md) records verified development release `943d9542`.

October 27 Operations setup: [shared scope/proposal workflow, optional setup checklist, global Equipment offer and tutorial](deploy/digitalocean/development-operations-setup-20261027.md) records verified development release `1b28c1df` on worker, compatibility and web.

October 26 Project reports and ordering: [Documents includes roof PDFs and XML, defaults to loose gallery icons, and empty Measurements offers the shared report ordering workflow](deploy/digitalocean/development-project-reports-20261026.md) records release `a730ce84` on development legacy and web.

>>=======
October 23 tutorial artifact uploads on dev: [the API takes over tutorial projects PHP created, so artifact uploads and editor saves into them stop failing with EACCES](deploy/digitalocean/development-tutorial-storage-20261023.md) records branch `claude/gracious-goldberg-157f74` commit `865ee7bf` on production `6e8093f7`; not on production.

October 27 production hotfix `71bf98a2`: [1M8-248 Customers tab Impersonate follows the user record, not the profile email](deploy/digitalocean/production-hotfix-20261027aa.md) on all roles; no production data changed; rollback is `fc31553b`.

October 27 1M8-248 on dev: [Customers tab impersonation finds the sign-in identity through the user record, so users whose profile email differs from their sign-in email no longer fail with identity_not_found](deploy/digitalocean/development-impersonate-user-20261027.md) records `b49136e1` on `claude/impersonate-by-user-1m8-248` (from `production-live`). Not a regression; code not on production; no production data changed.

October 26 production hotfix `fc31553b`: [1M8-246 onboarding asks for the person's and the company's name again](deploy/digitalocean/production-hotfix-20261026z.md) on all roles; no production data changed; rollback is `fe807b75`.

October 26 1M8-246 on dev: [onboarding asks for the person's and the company's name again (every signup since October 20 was "Your Company")](deploy/digitalocean/development-company-name-20261026.md) records `66c4d0c4` on `claude/company-name-20261026` (from `production-live`). Code not on production; production repair is a dry run only.

October 26 production hotfix `fe807b75`: [1M8-244 sign-in email kept equal to the user record and 1M8-245 adding a person never replaces a member or the owner](deploy/digitalocean/production-hotfix-20261026y.md) on all roles; rollback is `3c2c21da`.

October 26 1M8-245 on dev: [adding a person never replaces a member, and whole-record user writes keep the owner and the last super admin; What The Hail Roofing's owner restored on production (data only)](deploy/digitalocean/development-admin-guard-20261026.md) records `ef1e3db5` on `claude/admin-guard-20261026` (from `codex/hotfix-20261026x`). Code not on production.

October 26 1M8-244 sign-in email: [Proven Roofing's owner identity repaired in production (identity email matched to the user record); the users PATCH now keeps a user's email equal to their sign-in email](deploy/digitalocean/development-identity-email-20261026.md) records branch `claude/identity-mismatch-1m8-244` (`de3d8c6d`, on `codex/hotfix-20261026x`), the production data repair and its backup, 50 other affected users, and the development rollout. Code not on production.

October 23 Signup form embeddable on dev: [the app's own signup form runs on the websites from one script tag, with an exact-origin allowlist on /v1/platform/auth/*](deploy/digitalocean/development-signup-embed-20261023.md) records `c17c3797` (1M8-240); websites not switched yet.

October 23 Signup language on dev: [No Country or Language dropdowns, signups never refused, and the visitor's language handed from landing page (?lang + fm_lang cookie) through login, signup, onboarding and the organization in all 17 packs](deploy/digitalocean/development-signup-language-20261023.md) records `e7144481` and `52df0758` (1M8-240) on worker, legacy and web; the website droplets still need handoff.js.

October 23 Signup lists on dev: [Country and Language are styled lists limited to Ben's 21 operating countries and their languages, the phone placeholder is the chosen calling code's own example, and signups choosing another country are refused](deploy/digitalocean/development-signup-lists-20261023.md) records release `eef3b3fa` (1M8-240), cut from `codex/hotfix-20261023o`.

October 23 1M8-242 on dev: [imported accounts show their logo on reports (the editor context preferred the legacy relative key over the platform logo URL)](deploy/digitalocean/development-legacy-logos-20261023.md) records release `712de6b4` on worker, legacy and web. Not on canonical or production.

October 23 Phone picker rework on dev: [Ben's 21 operating countries only, the number in each country's national format as it is typed (no "Saved as" line), and a styled calling-code list](deploy/digitalocean/development-phone-countries-rework-20261023.md) records releases `ab63b371` and `ffbdfc29` (1M8-240), cut from `codex/release-20261023m`.

October 23 European login billboard on dev: [every visitor gets the main host's `https://1m8.ai/billboards/login/` (eu.1m8.ai never published it and showed "Not Found"), with a branded fallback panel when the billboard is missing](deploy/digitalocean/development-login-billboard-eu-20261023.md) records `f4c4600e` on `claude/kind-ishizaka-2fffa9`, cut from production `6e8093f7`, on legacy and web (pool unreachable). Not on production.

October 22-23 Phone country codes on dev: [the calling-code picker offers the 52 served countries (detected first), formats the number for the chosen country as it is typed and previews the international number](deploy/digitalocean/development-phone-countries-20261022.md) records release `01f5e5c2` (1M8-240), cut from `codex/hotfix-20261023g`, on worker, legacy and web (pool unreachable); on October 23 the deleted 1M8-239 minimal signup was removed from dev so it shows production's signup form with the picker.

October 23 1M8-238 customer users' order counts on dev: [the internal Customers tab counts each user's orders instead of the 0 stored at signup](deploy/digitalocean/development-user-order-count-20261023.md) records branch `claude/customer-user-order-count-20261023` (`51384eaa`, on `codex/hotfix-20261023f`) and the verified development rollout. Not on production.

October 22 People and Settings access on dev: [admins can suspend, archive and revoke other super admins while the owner and the last super admin stay protected (also on the server), and Settings is hidden from people it has no page for](deploy/digitalocean/development-users-settings-20261022.md) records release `e9bfef63` (1M8-235/236), cut from `codex/hotfix-20261023e`, and the verified four-role development rollout.

October 22 1M8-225 Customers tab on dev: [customer pages read their organizations in batched queries and full summaries are compacted per batch, so a page no longer queues about 1,600 reads on the compatibility pool and a Country sort no longer exhausts a worker heap](deploy/digitalocean/development-customers-batch-20261022.md) records hotfix branch `claude/customers-batch-reads-20261022` (`e3db0de0`, on `codex/release-20261022b`) and the verified four-role development rollout. Not on production.

October 22 RELEASE CANDIDATE on dev: [`codex/release-candidate-20261022` combines the five Linear fix branches (billing, portal, accounts, Europe and 1M8-228, editor paste and pitch shortcut) on production `8c908166`; tests match production's and it awaits the team click-through](deploy/digitalocean/development-release-candidate-20261022.md). Not on production.

October 21 Customer billing fixes on dev: [an order placed while adding funds is submitted after payment (market revision sent, priced from the shown quote, paid sessions with tax credited, mismatches held for review), the top-up page uses the organization's currency, and the statement counts refunds apart from payments](deploy/digitalocean/development-billing-topup-20261021.md) records releases `14a6e3de` and `039723d8` (1M8-198, 1M8-200, 1M8-218) and the verified development rollout. Not on canonical yet.

October 21 Portal regressions on dev: [1M8-202/205/206/208/210/211 and the platform sync gate (report tab highlight, cancelled-order layout and status, stale Processing summaries, drafts, contact placeholder, impersonation Settings row)](deploy/digitalocean/development-portal-regressions-20261021.md) records session-branch release `41b65307` on legacy, web and pool; not on canonical yet.

October 21 Add another account, ordering permission, password visibility on dev: [adding a second account works again, people without order_reports get no New Report or mobile +, and every password field has a show/hide button](deploy/digitalocean/development-account-access-20261021.md) records release `78a839d1` (1M8-223/227/221) and the verified four-role development rollout.

October 21 Customer portal accounts on dev: [admins no longer show as viewers, a tab opened as another account stops instead of showing the active account's orders, per-organization browser caches, invitations open the inviting company (and tell the inviter when the person already has an account), activation codes, the invite level and photo button, and round avatars](deploy/digitalocean/development-account-fixes-20261021.md) records release `61402f23` (1M8-201/203/204/207/209/212/213) and the verified four-role development rollout.

October 22 1M8-230 (recent orders missing from customer portals): [the portal listed a platform mirror that production stopped writing at the 10/20 release; candidate commit `41b65307` already fixes it and is on dev, production still lacks it; this adds a behavioral test](deploy/digitalocean/development-1m8-230-20261022.md). No dev rollout needed.

October 22 Organization country of record (1M8-228): [every organization stores a country (signup, backfill, staff edit) usable by feature-flag country rules; production needs the backfill run at release](deploy/digitalocean/development-org-country-20261022.md) records release `a41a95c3` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the dev backfill.

October 21 Customer country tracking (1M8-228): [the internal customer list, detail and queue cards show customer and order countries, with country filter and sort](deploy/digitalocean/development-customer-country-20261021.md) records release `39e25f28` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

October 21 Europe report pricing: [EUR 25 residential and EUR 40 per commercial/multifamily structure, VAT included, EUR 5 gutters, US rush tiers in euros on a European clock, all in the operator pricing policy](deploy/digitalocean/development-europe-pricing-20261021.md) records release `cd556525` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

October 21 Europe signup: [signup chooses country (billing profile), phone calling code and language; wizard and project-type prices follow the account currency; operator-only commercial profile reassignment](deploy/digitalocean/development-europe-signup-20261021.md) records release `45143009` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

October 22 RELEASE CANDIDATE on dev: [`codex/release-candidate-20261022` combines the five Linear fix branches (billing, portal, accounts, Europe and 1M8-228, editor paste and pitch shortcut) on production `8c908166`; tests match production's and it awaits the team click-through](deploy/digitalocean/development-release-candidate-20261022.md). Not on production.

October 21 Customer billing fixes on dev: [an order placed while adding funds is submitted after payment (market revision sent, priced from the shown quote, paid sessions with tax credited, mismatches held for review), the top-up page uses the organization's currency, and the statement counts refunds apart from payments](deploy/digitalocean/development-billing-topup-20261021.md) records releases `14a6e3de` and `039723d8` (1M8-198, 1M8-200, 1M8-218) and the verified development rollout. Not on canonical yet.

October 21 Portal regressions on dev: [1M8-202/205/206/208/210/211 and the platform sync gate (report tab highlight, cancelled-order layout and status, stale Processing summaries, drafts, contact placeholder, impersonation Settings row)](deploy/digitalocean/development-portal-regressions-20261021.md) records session-branch release `41b65307` on legacy, web and pool; not on canonical yet.

October 21 Add another account, ordering permission, password visibility on dev: [adding a second account works again, people without order_reports get no New Report or mobile +, and every password field has a show/hide button](deploy/digitalocean/development-account-access-20261021.md) records release `78a839d1` (1M8-223/227/221) and the verified four-role development rollout.

October 21 Customer portal accounts on dev: [admins no longer show as viewers, a tab opened as another account stops instead of showing the active account's orders, per-organization browser caches, invitations open the inviting company (and tell the inviter when the person already has an account), activation codes, the invite level and photo button, and round avatars](deploy/digitalocean/development-account-fixes-20261021.md) records release `61402f23` (1M8-201/203/204/207/209/212/213) and the verified four-role development rollout.

October 22 Organization country of record (1M8-228): [every organization stores a country (signup, backfill, staff edit) usable by feature-flag country rules; production needs the backfill run at release](deploy/digitalocean/development-org-country-20261022.md) records release `a41a95c3` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the dev backfill.

October 21 Customer country tracking (1M8-228): [the internal customer list, detail and queue cards show customer and order countries, with country filter and sort](deploy/digitalocean/development-customer-country-20261021.md) records release `39e25f28` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

October 21 Europe report pricing: [EUR 25 residential and EUR 40 per commercial/multifamily structure, VAT included, EUR 5 gutters, US rush tiers in euros on a European clock, all in the operator pricing policy](deploy/digitalocean/development-europe-pricing-20261021.md) records release `cd556525` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

October 21 Europe signup: [signup chooses country (billing profile), phone calling code and language; wizard and project-type prices follow the account currency; operator-only commercial profile reassignment](deploy/digitalocean/development-europe-signup-20261021.md) records release `45143009` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

October 21 PRODUCTION HOTFIX: [`10d8d525` serves project artifacts byte for byte, so projects with saved undo history open again ("Load Error: Failed to fetch")](deploy/digitalocean/production-hotfix-artifact-encoding-20261020.md); compatibility and all six web nodes, verified.

October 20 PRODUCTION RELEASE: [canonical `31f87be5` is live on compatibility, the worker and all six web nodes (platform, Full House and the roof 3D viewer off), with the 10-minute PDF sync changeover issue and rollback](deploy/digitalocean/production-release-20261020.md). Production now runs the canonical branch.

October 20 Production release staging: [release `31f87be5` installed on compatibility and the worker, the web nodes' installer replaced and the platform index prepared; nothing activated](deploy/digitalocean/production-release-staging-20261020.md).

October 20 Original roof report layout on dev: [roof-only PDFs keep the production titles and page order; the Full House layout applies only with Full House pages](deploy/digitalocean/development-pdf-original-layout-20261020.md) records release `128d7f2b` and the verified development rollout.

October 20 Production release gates on dev: [the roof 3D viewer behind `firstmeasure.roof_model_viewer` (Full House always shows it) and the signup sandbox limited to development hosts](deploy/digitalocean/development-release-gates-20261020.md) records release `067deb12` and the verified four-role development rollout.

October 21 Europe signup: [signup chooses country (billing profile), phone calling code and language; wizard and project-type prices follow the account currency; operator-only commercial profile reassignment](deploy/digitalocean/development-europe-signup-20261021.md) records release `45143009` on branch `claude/lucid-yonath-777e5b` (not yet canonical) and the verified development rollout.

>>>>>>> origin/codex/consolidated-firstmeasure-20260923
October 26 Live layer: [browser files saved on the dev sync droplet are served by dev.1m8.ai at once and swapped into every open dev page; NGINX live folder, restricted receiver and check timer on dev web](deploy/digitalocean/development-live-layer-20261026.md) records release `d74f3b99` on the development worker, legacy and web and the host changes.

October 25 Customer portal payment step: [Next Steps asks for a payment still due (amount, opening the document on its Pay task, or whom to contact when online payment is off) instead of calling the documents complete](deploy/digitalocean/development-portal-payment-step-20261025.md) records release `3f4a7277` on the development worker, legacy and web.

October 24 Request security: [every /v1/firstmeasure, /v1/internal and /v1/communications route declares who may call it and refuses anonymous callers, identity only from a verified session or signed service request, PHP signs its Node calls, and credentialed CORS only for our own origins](deploy/digitalocean/development-request-security-20261024.md) records release `57a9aa43` on the development worker, legacy and web (pool down).

October 24 My Projects can open on the map: [an Open on the map app option (map_first) that makes Map the default and first view, New project under the empty map's message, and a search that finds no project offers Create a new project for the typed address, looked up with Google at once](deploy/digitalocean/development-projects-map-first-20261024.md).

October 24 MVP platform and the projects map: [a signup sandbox MVP platform configuration (My Projects, My Contacts, Feed; Photos, Customer Portal, Materials, Documents, Reports; no Scheduling) and a Map view in My Projects](deploy/digitalocean/development-mvp-platform-20261024.md) records releases `cc9144c3`, `6e50be65` and `2e9c8da3` on the development worker, legacy and web.

October 23 Session replay pages: [pages never recorded, sessions filtered by page, next and previous event, idle that ignores pointer jitter, and stylesheets no longer lost when a page closes](deploy/digitalocean/development-session-replay-pages-20261023.md) records release `05ea7fc3` on the development worker, legacy and web.

October 23 Session replay, who is recorded: [a platform mode plus rules for people and organizations, set only by platform administrators, replacing the organization capability](deploy/digitalocean/development-session-replay-targeting-20261023.md) records release `5675967d` and the verified development rollout to worker, legacy and web.

October 22 Materials ordering: [Email, Purchase order and Shopping list tabs, Mark as ordered, per-supplier sending, purchase order and shopping list documents, and the last list deletes](deploy/digitalocean/development-materials-ordering-20261022.md) records releases `3d45f7cc` and `29562fd1` on worker, legacy and web (the pool host was unreachable).

October 23 Presentation Accept & sign, preview and send: [Accept & sign signs in person beside the contract on the presenter route, Open what they see opens a portal preview that cannot sign, accept or pay, and the presentation and workflow send one way](deploy/digitalocean/development-presentation-sign-send-20261023.md) records release `dd017b86` on worker, legacy and web (pool was unreachable).

October 22 Document history: [every document save is a revision (checkpoints plus structural diffs) with who made it, lifecycle steps cut their own, and a History panel compares, views and restores versions](deploy/digitalocean/development-document-history-20261022.md) records releases `390437ef` and `97553a98` on worker, legacy and web (pool unreachable).

October 22 Edit manually as sent: [the estimate opens exactly as it will be sent, with its data values typed into in place and totals recomputed, and text edits kept as live overrides](deploy/digitalocean/development-edit-as-sent-20261022.md) records releases `4cf68f77`, `8e453240` and `f1018f8a` and the development rollout (pool not updated: unreachable).

October 22 Work order documents, scheduling off, assignment states: [labor lists written out as work_order documents, the Project tab with scheduling switched off, and honest assignment states](deploy/digitalocean/development-labor-workorders-20261022.md) records release `c52ecca5` on worker, compatibility and web (pool unreachable) and the browser verification.

October 22 Default materials and labor from a measurement report: [Settings › Reports defaults published as a fallback scope artifact when no document is signed](deploy/digitalocean/development-measurement-defaults-20261022.md) records releases `96b87085` (four roles) and `2b6d6db1` (legacy and web; the dev pool node was unreachable).

October 22 Estimate structures: [a report's structures can be turned off, one can be added by hand from the measurements its kind of work needs, and an estimate can price them together or one section each](deploy/digitalocean/development-estimate-structures-20261022.md) records release `c8ecbce6` on legacy and web and the follow-up `043364fc` on worker, legacy and web (materials and required work follow the document's structures after signing; pool was unreachable).

October 22 Estimate workflow photos and rich text: [the photo picker shows and assigns library photos and uploads, thumbnails fall back to the original image, and block descriptions use the shared rich text editor and render formatted](deploy/digitalocean/development-estimate-photos-richtext-20261022.md) records release `77d8a040` on worker, legacy and web (pool was unreachable).

October 22 Session replay upload pacing: [binary chunk uploads every 20 seconds, every 2 while someone follows live, with measured client, network, server and disk costs](deploy/digitalocean/development-session-replay-pacing-20261022.md) records release `01f2acc5` and the verified four-role development rollout.

October 22 Session replay search for coding agents: [access keys and an MCP endpoint so Claude Code or Codex can question the session replays remotely](deploy/digitalocean/development-session-replay-agent-20261022.md) records release `177d54df` and the verified four-role development rollout.

October 22 Session replay archives: [finished sessions are re-packed on the server against vocabularies shared across sessions and organizations, losslessly, with a dry run and archived bytes in the viewer's Storage panel](deploy/digitalocean/development-session-replay-archive-20261022.md) records release `db5f246c`, the measured compression and the dry run over the dev sessions.

October 22 Session replay search: [recordings indexed on the server into screens, elements, clicks with their outcomes, friction and on-screen text, with tools a language model uses to question them](deploy/digitalocean/development-session-replay-search-20261022.md) records release `59106e51` and the verified four-role development rollout.

October 22 Session replay: [pages record as DOM snapshots plus changes for organizations a platform administrator switches on, with a replay viewer, live diagnostics and storage cost](deploy/digitalocean/development-session-replay-20261022.md) records releases `21521b99` and `49241e4a` and the verified development rollouts.

October 19 Full-house customer wall numbers: [the customer summary, CSV and Summary.pdf show the exterior summary for full-house orders, and a Full House order whose references fail to copy is cancelled with its refund](deploy/digitalocean/development-fh-customer-walls-20261019.md) records releases `41c43b98` and `42ca4abc` and the verified development rollout.

October 19-20 Full-house production points: [a full house is scored at submission as roof points plus twice a wall-complexity proxy, and the drafter sees only a stopwatch until then](deploy/digitalocean/development-full-house-points-20261020.md) records releases `7c811330` and `03d57cc1` and the verified development rollouts.

October 19-20 Full-house staff fixes: [the browser API base is the public origin, embedded QA and manager sign-off show and send the full-house checks, approval adopts the newest reviewed PDF revision, plus Full House badges and qualified-only reservation lists](deploy/digitalocean/development-full-house-staff-fixes-20261019.md) records release `c1240ed1` on all four development roles.

October 21 Editor paste and pitches: [pasting no longer leaves duplicate stacked lines on shared edges (1M8-226) and K toggles pitch labels (1M8-191)](deploy/digitalocean/development-paste-pitch-20261021.md) records release `a8154fde` and the verified development rollout.

October 22 Exterior PDF rework and roof materials: [four elevations on one page each, roof-style two-column tables, chimney caps, trim and no soffit z-fighting, dimension context with an org toggle, roof materials and a textured cover](deploy/digitalocean/development-report-roof-20261022.md) records release `60552c1d` and the verified development rollout.

October 21 Exterior report fixes: [front-facing cover, readable elevations, each face counted and labelled once, real opening areas, unassigned-material warning and a resizable configuration tray](deploy/digitalocean/development-report-fixes-20261021.md) records release `a6f649b3` and the verified development rollout.

October 21 Pane divider drags at 60 fps: [views re-lay out once per frame and the 2D plan is not rebuilt until release](deploy/digitalocean/development-pane-resize-20261021.md) records release `0f066dc4` and the verified development rollout.

October 21 Resoffit box select and exact snapping: [drag-select roof-contact lines in Resoffit, near-level grades place exactly level, and plane-mode corners land exactly on nearby edges](deploy/digitalocean/development-resoffit-box-snap-20261021.md) records release `0a3a740d` and the verified development rollout.

October 20 Wall undo survives a reload: [a reload that resumes the browser's newer local model also resumes its own undo history, instead of jumping back to the last Save (and past a reset)](deploy/digitalocean/development-local-undo-history-20261020.md) records release `77bc9692` and the verified development rollout.

October 20 A delete only removes: [deleting a line never refills an opening from loose wire or revives deleted points, and a hung save no longer silently blocks Ctrl+S](deploy/digitalocean/development-delete-only-removes-20261020.md) records release `d5928a33` and the verified development rollout. Failed saves show their reason (`5f45f385`).

October 19 Editor toolbar runaway: [an idle full-house editor no longer queues an ever-growing number of toolbar layout passes (50k+ a second and climbing)](deploy/digitalocean/development-toolbar-loop-20261019.md) records release `7c49b06e` and the verified development rollout.

October 19-20 Full-house editor fixes: [Resoffit closes like a dropdown, base pitch follows leaning walls, pushing a wall in makes a recess, and deleting a line keeps neighbouring walls](deploy/digitalocean/development-editor-fixes-20261020.md) records releases `9e823e59`, `d7c5eaaf` and `58249cdc` and the verified development rollouts.

October 19 Survey-station clean-up on every rebuild: [Resoffit, Wallless, line moves and nudges no longer bring back measured-roof load-bearing points](deploy/digitalocean/development-station-cleanup-20261019.md) records release `600d2b21` and the verified development rollout.

October 19 From Roof survey stations: [straight eave and side runs with flashing strips no longer keep load-bearing survey points](deploy/digitalocean/development-survey-stations-20261019.md) records release `220f7be0` and the verified development rollout.

October 19 Storage and refresh on dev: [commit `3a85b3fe` (the production storage fixes as re-implemented in canonical, batched card summaries, the artifact catalog and durable imagery retries) merged onto dev's live files and nothing else](deploy/digitalocean/development-storage-scaling-20261019.md) records release `70770aae` and the verified four-role development rollout.

October 19 Base pitch: [a pitched base face no longer snaps back when an attached wall folds by a sliver](deploy/digitalocean/development-base-pitch-20261019.md) records release `3e6e03c0` and the verified development rollout.

October 19 Partial payouts and payroll history: [work orders paid out in parts with Cancel the rest and the organization's confirmation method, payroll type and membership history, split rule previews, the work roster, reports for dates and final pay on removal](deploy/digitalocean/development-payroll-closeout-20261019.md) records release `d63d657f` (assignees and workforce schema version 3), the per-host generated files and the verified four-role development rollout.

October 19 Forward certification: [one payments gate, the two-step Forward checkout, voids and refunds through Forward, and the fixes found testing on dev](deploy/digitalocean/development-forward-cert-20261019.md) records releases `dd213586`, `0655b0a9`, `e5d8475a`, `dd704773` and `6fed67a7`, the host merges and the verified four-role development rollouts; [Forward certification](docs/forward-certification.md) holds the evidence and what is left.

October 19 Plane-mode arcs on rotated walls: [a closing paste no longer turns an existing arc's samples into points](deploy/digitalocean/development-plane-arcs-rotated-20261019.md) records release `10212b7a` and the verified development rollout.

October 19 Plane-mode stickers and arcs: [an opened door loses its face, a closing paste fills, deleting an arc removes it whole](deploy/digitalocean/development-plane-arcs-20261019.md) records release `8b7f87c2` and the verified development rollout.

October 19 Sticker typing with Shift: [Shift+W/D/G types a selected face; Ctrl is left to the browser](deploy/digitalocean/development-sticker-shift-20261019.md) records release `180c64a0` and the verified development rollout.

October 19 Curved copy/paste, Resources media viewer and plane Auto-step: [pasted curves keep their definition, the reworked media viewer with server-side frame extraction (ffmpeg on dev hosts) and plane Auto-step](deploy/digitalocean/development-full-house-curves-resources-20261019.md) records release `700b8d54` and the verified development rollout.

October 19 Full-house speed pass: [no shader recompiles per redraw, early-exit occlusion, a passive 2D plan during 3D gestures, an exact wall composition key, draw memos and cheaper previews](deploy/digitalocean/development-full-house-speed-20261019.md) records release `f709807f`, the measurements and the verified development rollout.

October 11 Feed Settings: [Search, categories and descriptions](deploy/digitalocean/development-feed-settings-ui-20261011.md) records the Settings UI update, browser/visual checks and development rollout.

October 19 Pay sheets, payables and People gaps: [the pay sheet editor, payroll bills through payables with reimbursements settled once, export templates, archive and restore, branch membership and words, and outside company onboarding](deploy/digitalocean/development-people-payroll-gaps-20261019.md) records release `c255dda3` (payroll schema version 6), the host merges, the per-host generated files and the verified four-role development rollout.

October 11 Feed: [Terminology and workflow context](deploy/digitalocean/development-feed-terminology-flexibility-20261011.md) records the focused activity/catalog update, checks, development rollout and scope limits.

October 19 Route lock-down: [platform routes stay inside the caller's organizations, the raw global document and the credits ledger need billing management, and the balance needs report ordering or billing](deploy/digitalocean/development-route-gates-20261019.md) records release `65634240`, the host merges and the verified four-role development rollout with owner and orderer checks.

October 19 E-sign seal: [executed agreements are sealed, independently timestamped and recorded in an append-only signing ledger, with a public verify page](deploy/digitalocean/development-esign-seal-20261019.md) records release `36b12df9`, its checks and the verified four-role development rollout.

October 19 Full-house engine fixes: [wall edits survive roof changes and typed values after orbiting, drawing never writes the model, the kernel keeps holes and unique region ids, and base sketch edits keep their points](deploy/digitalocean/development-full-house-fixes-20261019.md) records release `ff9ad1c9`, what was left uncommitted, the checks and the verified development rollout.

October 16 CRM: [the CRM tab with views, worklists, the lead drawer, sources and spend, the funnel, cancellation windows and industry presets, and the system diagram on dev](deploy/digitalocean/development-crm-20261016.md) records what shipped from `claude/crm-20261016`, the checks and the development rollout.

October 15 Payroll and My pay: [the Payroll rebuild and People worker classification, the widget catalog revalidated, and My pay with reimbursements protected from deductions and optional pay run approval](deploy/digitalocean/development-payroll-rebuild-20261015.md) records releases `57c8a2ea`, `07544bd5` and `81df90e7` (payroll schema version 5), the host merges and the verified development rollouts.

October 15 Schedule roster: [who is on each schedule event and its warnings, from the assignee roster](deploy/digitalocean/development-schedule-roster-20261015.md) records release `7888eda4`, the host merges and the verified development rollout.

October 14 Branches and closeout: [branches and regions, labor finalization and closeout, projected earnings and People by branch](deploy/digitalocean/development-branches-closeout-20261014.md) records release `58b3e015`, what was removed, the host merges and the verified development rollout.

October 16 New leads: [a lead may arrive with no scope, projects start only through receiveLead or createProject, intake scopes, and lead.received rules notify and queue the call](deploy/digitalocean/development-new-leads-20261016.md) records what shipped from `claude/new-leads-20261016`, the checks and the verified development rollout.

October 15 Contacts and opportunities: [contacts are records of their own, every lead source calls receiveLead, scope categories and sale outcomes, merge, and the legacy CRM removed](deploy/digitalocean/development-contacts-crm-20261015.md) records what shipped from `claude/contacts-opportunities-20261015` (not yet on the canonical branch), the migration and the verified development rollout.

October 15 Settings search: [group results by destination](deploy/digitalocean/development-settings-grouping-20261015.md) records compact match summaries, People route synchronization, tests and the verified development rollout.

October 15 Settings search: [navigation-aware relevance ranking](deploy/digitalocean/development-settings-ranking-20261015.md) records the ranking rules, regression tests and verified development rollout.

October 14 Settings search and assignment: [automatic UI-derived search and the larger, overlap-filtered assignment menu](deploy/digitalocean/development-settings-search-assignment-20261014.md) records the changes, tests and verified development rollout.

October 14 Report preview: [Settings › Reports shows every page of the customer and internal PDFs beside the settings](deploy/digitalocean/development-report-preview-20261014.md) records what changed, checks and the verified development rollout.

October 14 Project Reports tab: [the header no longer keeps a stale report tab strip highlighting Model & photos](deploy/digitalocean/development-report-tabs-20261014.md) records the cause, the fix, checks and the verified development rollout.

October 14 Report settings: [two columns beside the sample report, descriptions as tooltips, and Project Scopes as a Configuration subtab](deploy/digitalocean/development-report-settings-20261014.md) records what changed, checks and the verified development rollout.

October 14 Project custom fields and photo fields: [custom fields on the right of Overview and photo fields as thumbnail tiles with the project media picker](deploy/digitalocean/development-cover-photo-tile-20261014.md) records what changed, checks and the verified development rollout.

October 13 People and assignees: [the assignee base, pay by role and type, field homes and the People settings category](deploy/digitalocean/development-people-20261015.md) records what changed, what was removed, checks and the verified development rollout.

October 13 Pay cadence and time clock: [flexible pay schedules, salary, pay defaults, group splits, the time clock as published data and the payroll screens](deploy/digitalocean/development-pay-cadence-20261013.md) records what changed, what was removed, checks and the verified development rollout.

October 13 Pay rules: [pay rules, pay plans and derived earnings](deploy/digitalocean/development-pay-rules-20261013.md) records the new pay model, what was removed, checks and the verified development rollout.

October 12 FirstMeasure development scaling: [incremental project refresh, artifact metadata and durable imagery](deploy/digitalocean/development-firstmeasure-storage-scaling-20261012.md) records the source changes, verification and required staged activation. Catalog reads remain gated until every writer is upgraded and reconciled. No production activation is included.

October 12 Suppliers: [supplier records, the Price Book Suppliers tab, supplier ordering and project projections](deploy/digitalocean/development-suppliers-20261012.md) records the model, the ordering and projection behaviour, what is still a placeholder, checks and verified development rollouts.

October 12 Project ordering and entry: [Order Materials dialog, instant line entry and line item sources](deploy/digitalocean/development-project-ordering-entry-20261012.md) records the behaviour, the one backend field, checks and verified development rollouts.

October 12 Notes separation: [Independent Notes and project conversations](deploy/digitalocean/development-notes-separation-20261012.md) records mandatory separation, pinned and live content filtering, checks and verified development rollout.

October 12 Notes filters: [Select All and Deselect All](deploy/digitalocean/development-notes-filter-toggle-20261012.md) records selection-aware labels and actions, browser checks and verified development rollout.

October 12 Channels: [Bold profile names](deploy/digitalocean/development-channels-bold-names-20261012.md) records the font-reset correction, rendered conversation and thread checks, and verified development rollout.

October 12 reply participants: [Channels and Feed photos](deploy/digitalocean/development-reply-participants-20261012.md) records recent participant summaries, visibility-aware counts, tests and the verified development rollout.

October 12 Photo comments: [Project Notes parity](deploy/digitalocean/development-photo-comments-notes-20261012.md) records the shared photo workspace, media-scoped authorization, retained historical comments, checks and verified development rollout.

October 12 Notes author selections: [Checked defaults and composer fade](deploy/digitalocean/development-notes-gifs-audiences-20261012.md#author-checkbox-and-composer-gap-follow-up) records checkbox-only filters, Select All, a fixed Filters label and verified development publication.

October 12 Notes picker follow-up: [Modal layer, compact replies and author search](deploy/digitalocean/development-notes-gifs-audiences-20261012.md#picker-layer-follow-up) records the real picker regression, clearer filters and verified frontend-only development rollout.

October 12 Notes GIFs and filters: [Channels picker parity and typed advanced audiences](deploy/digitalocean/development-notes-gifs-audiences-20261012.md) records author filters, compact composer styling, membership-based visibility, access checks and verified development rollout.

October 12 Compact Notes and Crew audit: [Composer placement, user previews and terminology-aware audiences](deploy/digitalocean/development-notes-compact-audience-audit-20261012.md) records the UI refinements, explicit field-app eligibility, long-term audience-model findings, checks and development rollout.

October 12 Note sending and active replies: [Enter sends, archive-aware counts and bounded reply lines](deploy/digitalocean/development-note-enter-active-replies-20261012.md) records the keyboard behavior, historical count correction, immediate composer closure, checks and development rollout.

October 12 Notes toolbar and formatting: [Add Reply gating and shared active controls](deploy/digitalocean/development-notes-toolbar-formatting-20261012.md) records Activity toolbar parity, persistent red formatting indicators, browser checks and verified development publication.

October 12 Project Note replies: [Rich composer and compact reply cards](deploy/digitalocean/development-project-note-replies-20261012.md) records Enter-to-send, reply actions, draft preservation, browser checks and verified development publication.

October 12 Activity labels: [Complete bold event labels, name-only previews and expandable notes](deploy/digitalocean/development-project-activity-labels-20261012.md) records the consistent emphasis, See more links, checks and development rollout.

October 12 Project Notes: [Direct audience changes, field crew and readable archives](deploy/digitalocean/development-project-note-audiences-20261012.md) records the tighter cards, summary hover verification, access checks and staged development rollout.

October 11 Channels: [Enter sends and Shift+Enter adds a new line](deploy/digitalocean/development-channels-enter-send-20261011.md) records the composer shortcuts, browser verification and development rollout.

October 12 Activity follow-up: [Compact toolbar, upload batches and visible user and note activity](deploy/digitalocean/development-project-activity-followup-20261012.md) records the corrected Notes population, preview layer, automatic updates and development rollout.

October 12 project Activity: [Readable actions, user previews and corrected filters](deploy/digitalocean/development-project-activity-readable-20261012.md) records the frontend changes, focused verification and development rollout.

October 11 Project Notes refinements: [Inline editing, archives and department audiences](deploy/digitalocean/development-project-notes-refinements-20261011.md) records the updated tray behavior, department enforcement, checks and development rollout.

October 12 Phone marketing: [Website call tracking and SMS broadcast infrastructure](deploy/digitalocean/development-phone-marketing-20261012.md) records setup screens, shared data/actions/events, additive PostgreSQL schema, tests and verified development rollout.

October 11 Project Notes: [Composer parity and note cards](deploy/digitalocean/development-project-notes-composer-20261011.md) records the browser changes, development publication and validation.

October 11 Feed settings: [Automatic-post description](deploy/digitalocean/development-feed-settings-copy-20261011.md) records the exact copy replacement and verified development rollout.

October 12 Reputation onboarding: [Business signup, authorization and remediation](deploy/digitalocean/development-reputation-onboarding-20261012.md) records the guided flow without billing, publication contracts, tests and development rollout.

October 11 GIF drafts: [Attach before sending in Channels and Feed](deploy/digitalocean/development-gif-drafts-20261011.md) records staging, removable previews, failure retention and the verified dev rollout.

October 11 Project preview: [Cover fallback and internal contact actions](deploy/digitalocean/development-project-preview-cover-actions-20261011.md) records the verified development rollout, tests, exact-project data observation and rollback paths.

October 11 Phone Settings: [Voicemail drop, dialing pools and reputation monitoring](deploy/digitalocean/development-phone-extensions-20261011.md) records the original staging and checks; the [October 12 activation and publication record](deploy/digitalocean/development-phone-publication-20261012.md) records the resolved access blocker, coordinated dev rollout and live trigger verification.

October 11 GIF picker: [Hide creator profile overlays](deploy/digitalocean/development-gif-overlay-20261011.md) records the shared picker setting, hover/selection verification and development rollout.

October 11 Project preview contact details: [Tags and contact priority fields](deploy/digitalocean/development-project-preview-contact-priority-20261011.md) records the checks and verified development rollout.

October 10 GIF loading: [Scrollbar resize loop fix](deploy/digitalocean/development-gif-loading-fix-20261010.md) records the reproduction, timeout recovery, regression checks and verified development rollout.

October 12 Project resource types: [removal, resizable columns and action header](deploy/digitalocean/development-project-categories-20261012.md) records the new archive writer, its limits, checks and verified development rollout.

October 11 Project resource rows: [one-line rows, drag ordering and collapsible lists](deploy/digitalocean/development-project-list-rows-20261011.md) records the row contract, list header changes, checks and verified development rollout.

October 10 Project resource lists: [dense line-item rows](deploy/digitalocean/development-project-list-density-20261010.md) records the layout tiers, checks and verified development rollout.

October 10 Priority field owners: [shared contact, user and resource priorities](deploy/digitalocean/development-priority-owners-20261010.md) records the owner architecture, verified development rollout and rollback baselines.

October 10 shared pickers: [Widget-owned GIF and emoji pickers](deploy/digitalocean/development-shared-pickers-20261010.md) records Channels consumption, compact popovers, preserved Feed composer changes, and verified development rollout.

October 10 Feed: [Permissions and auto-save](deploy/digitalocean/development-feed-permissions-autosave-20261010.md) records the settings redesign, verified three-app-role development rollout, and October 11 correction that the report worker is not a Feed deployment dependency.

October 10 Project preview contact card: [Conditional primary label and icon actions](deploy/digitalocean/development-project-preview-contact-icons-20261010.md) records the checks and verified development rollout.

October 10 Project preview: [Configured priority fields and optional cover](deploy/digitalocean/development-project-preview-priority-20261010.md) records the shared resolver integration, checks, and development rollout.

October 10 Project workspace: [published scope artifacts, compact rail and full-height resource panes](deploy/digitalocean/development-project-scope-work-20261010.md) records the terminology change, development rollout, validation and rollback.

October 10 Priority fields: [shared quick-display fields and published calculations](deploy/digitalocean/development-priority-fields-20261010.md) records the architecture, GitHub feature commit, verified development rollout and prior role paths.

October 9 resource custom fields: [Users, organizational groups and platform phone assignments](deploy/digitalocean/development-resource-custom-fields-20261009.md) records shared typed owners, protected phone issuance references, frontend handoff and verified four-role development rollout.

October 9 Channels profiles: [User summary on avatar and @mention hover](deploy/digitalocean/development-channels-user-summary-hover-20261009.md) records the Platform Widgets integration, GitHub commits, development rollout, verification, and rollback.

October 9 My Contacts follow-up: [Linked spouse and employer profiles plus Docs](deploy/digitalocean/development-contact-relationships-docs-20261009.md) records the expanded relationship flow, contact documents, verified development rollout and rollback.

October 9 My Contacts: [Contact window, relationships, tags and time zones](deploy/digitalocean/development-contact-window-20261009.md) records the feature changes, follow-up guard, verification, development rollout and rollback.

October 9 Channels composer: [Controls inside the message box](deploy/digitalocean/development-channels-composer-20261009.md) records the GitHub commit, staged frontend checks, verified development rollout and rollback.

October 12 SMS registration: [Single submission and consent form cleanup](deploy/digitalocean/development-sms-single-submit-20261012.md) records the latest development release and verification.

October 12 SMS registration: [Additional campaign numbers and form refinement](deploy/digitalocean/development-sms-multiple-numbers-20261012.md) records the latest development release and verification. [Texting policies and review workflow](deploy/digitalocean/development-sms-policies-20261012.md) records the preceding release.

October 11 SMS registration final review: [Simplified fields and submission verification](deploy/digitalocean/development-sms-final-review-20261011.md) records the copy cleanup, removed final checkbox, focused tests, and verified development rollout.

October 9 project primary images: [Satellite default and selected covers](deploy/digitalocean/development-project-primary-20261009.md) records the unified primary-image displays and verified development rollout.

October 9 project photos: [Typed cover and reference-photo fields](deploy/digitalocean/development-project-cover-20261009.md) records the shared Photo custom-field cover, validation and verified development rollout.

October 8 Call Center: [Personal, caller and manager views](deploy/digitalocean/development-call-center-modes-20261008.md) records the three screens, multi-list power dialing, manager lead controls and verified development rollout.

October 12 Feed photo navigation: [Open selected photos in the project window](deploy/digitalocean/development-feed-project-photo-20261012.md) records the shared Feed click change, regression coverage and verified development rollout.

October 12 Feed preloading: [Load before the bottom and hide document hydration notice](deploy/digitalocean/development-feed-prefetch-20261012.md) records the continuous scrolling adjustment and development verification.

October 12 Feed scrolling: [Retained pagination position and expandable Posts notes](deploy/digitalocean/development-feed-scroll-notes-20261012.md) records the scroll fix, end status, note controls and development verification.

October 11 Feed images: [Missing-thumbnail fallback across list and Posts](deploy/digitalocean/development-feed-photo-fallback-20261011.md) records the small-photo handling, cached fallback fix and development verification.

October 11 table editing: [Retain table controls after insertion](deploy/digitalocean/development-feed-table-selection-20261011.md) records the shared editor fix, regression and development rollout.

October 10 Feed editor: [Mentions, table controls and shared GIF/emoji picker integration](deploy/digitalocean/development-feed-editor-layout-20261010.md) records source locations, validation and development rollout.

October 9 Feed List: [Day panels, named appointments, and project cover placeholders](deploy/digitalocean/development-feed-list-day-panel-20261009.md) records the development rollout, validation, and file locations.

October 8 Feed stability: [Stable tile layouts, Posts tools, and Settings > Feed](deploy/digitalocean/development-feed-stability-settings-20261008.md) records the latest development rollout and file locations.

October 8 Feed posts: [Inline comments, media tools, composer and tile stability](deploy/digitalocean/development-feed-posts-polish-20261008.md) records the follow-up development rollout, validation and rollback baselines. [Employee posts, department audiences, and Posts settings](deploy/digitalocean/development-feed-groups-20261008.md) records the preceding rollout.

October 8 header trays: [Reset placement after close](deploy/digitalocean/development-header-tray-reset-20261008.md) records docked reopening, retained drafts, browser regressions, and the verified development rollout.

October 8 international roof pricing: [Prices, exchange rates and launch expediting](deploy/digitalocean/development-international-roof-pricing-20261008.md) records €25/€50 roof reports, €5 gutters, rounded USD equivalents, the admin re-enable switch and verified development rollout.

October 7 call center: [Supervisor controls, automatic dialing and AI notes](deploy/digitalocean/development-call-center-assistance-20261007.md) records the reusable agent analysis library, validation, UI handoff and verified four-role development rollout.

October 11 phone second pass: [Texting, voicemail, and conference controls](deploy/digitalocean/development-phone-second-pass-20261011.md) records shared composer/recipient improvements, synthetic conversations, individual conference controls, recording findings, verification, and the development-only rollout.

October 11 oversized incoming MMS: [Read-only groups and explicit private replies](deploy/digitalocean/development-oversized-mms-20261011.md) records complete incoming membership/media, safe private replies, typed publications, verification and development rollout continuity.

October 9 phone group texting: [Tray and modal group MMS](deploy/digitalocean/development-phone-group-text-20261009.md) records multi-contact selection, image/group replies, focused verification and the development-only frontend rollout.

October 9 group MMS: [Telnyx backend and publication contracts](deploy/digitalocean/development-group-mms-20261009.md) records explicit group threads, images, delivery safety, typed data/actions, development rollout continuity and remaining live-delivery requirements.

October 9 FirstMate SMS registration: [Pioneer Puffin carrier-registration pilot](deploy/digitalocean/development-sms-registration-pilot-20261009.md) records scoped real Low Volume Mixed onboarding, encrypted legal details, the development rollout, and the remaining real-delivery activation requirements.

October 9 SMS registration default: [Low Volume Mixed](deploy/digitalocean/development-sms-low-volume-default-20261009.md) records the default change, focused tests, and verified development rollout across web, pool, and compatibility.

October 9 additional test phones: [Development conference test destinations](deploy/digitalocean/development-test-phones-20261009.md) records approved direct dialing, the conference test-phone picker and the verified development-only rollout.

October 9 conference calls: [Add people to active calls](deploy/digitalocean/development-conference-20261009.md) records teammate/external invitations, participant controls, current-development integration, verification and the development-only rollout.

October 9 phone workspace: [Calls layout, badges, optional audio, and group-safe routing](deploy/digitalocean/development-phone-workspace-20261009.md) records the verified development-only rollout and the remaining true group-MMS decision.

October 8 shared trays: [Unified tray headers and tabs](deploy/digitalocean/development-tray-shell-20261008.md) records the AI Assistant, To Do, and Phone tray shell, phone workspace entry repair, focused browser checks, and development-only rollout.

October 8 modal phone: [Phone workspace and call history](deploy/digitalocean/development-phone-modal-20261008.md) records the Windows-managed modal, browser validation, development-only rollout, and release handoff.

October 8 Communications samples: [Pioneer Puffin call history, scripts, follow-ups, lists, and History repair](deploy/digitalocean/development-pioneer-puffin-calls-20261008.md) records the additive development schema repair and verified sample data.

October 8 phone tray: [Contact actions, country picker, and texting polish](deploy/digitalocean/development-phone-tray-polish-20261008.md) records the verified development-only rollout and subsequent release handoff.

October 7 phone tray: [Call, Text, and Contacts](deploy/digitalocean/development-phone-tabs-20261007.md) records the redesigned tray, sender restrictions, validation, and verified development-only rollout.

October 7 Feed follow-up: [Wrapped note toggles and project Photos link](deploy/digitalocean/development-feed-note-toggle-project-photos-20261007.md) records the latest verified development rollout. [List photo previews and long notes](deploy/digitalocean/development-feed-list-media-20261007.md) records the preceding rollout. [Notes, member portraits, and project photos](deploy/digitalocean/development-feed-notes-project-media-20261007.md) records the earlier Pioneer Puffin media repair and Feed changes.

October 7 development availability: [Object-storage readiness timeout mitigation](deploy/digitalocean/incident-20261007-development-503.md) records the captured intermittent 503, effective timeout/cache overrides, unchanged application release and development-only verification.

October 7 FirstMeasure localization correction: [Complete UI paths and responsive Billing](deploy/digitalocean/development-firstmeasure-localization-correction-20261007.md) records the expanded translation inventory, all sixteen corrective language sets, rendered German/Japanese verification, and the verified development rollout.

October 6 FirstMeasure languages: [Language completion and development verification](deploy/digitalocean/development-firstmeasure-localization-20261006.md) records the sixteen completed language sets, catalog loading and report vocabulary fixes, validation, and verified four-role development rollout.

October 6 FirstMeasure contact shortcuts: [Local contact links and loading header](deploy/digitalocean/development-firstmeasure-contact-links-20261006.md) records device-client links when Communications is disabled and suppression of the Money value pill throughout project loading.

October 6 automation fixes: [Documents-signed proposals and list templates](deploy/digitalocean/development-automation-fixes-20261006.md) records the sales-pipeline signature fix, list positions in action templates, repaired notification tests, and a rollout that reached web, pool and compatibility but not the worker, whose disk is full.

October 6 automations: [One authoring contract](deploy/digitalocean/development-automation-contracts-20261006.md) records typed actions, shared conditions, sequences, multi-action rules, agent dry runs, pushing template changes to running instances, validation and the four-role development rollout.

October 6 document templates: [Margin-fitted template regions](deploy/digitalocean/development-document-templates-20261006.md) records the rebuilt seeded layouts, the Docs tab workflow and theme fixes, validation and the four-role development rollout.

October 6 payroll: [Data, actions and shared widgets](deploy/digitalocean/development-payroll-publication-20261006.md) records the 19 typed exports, 41 operations, 12 widgets, permission and browser validation, and the verified four-role development rollout.

October 6 agent to-dos: [Live interactive task widget](deploy/digitalocean/development-todo-widget-20261006.md) records the registered chat widget, color cues, completion/editing, permission checks and development verification.


October 6 lead import: [Durable intake and agent-managed lead sources](deploy/digitalocean/development-lead-import-20261006.md) records unique inbox fixes, Connections webhooks/API polling, delivery review, public signed fixtures and the four-role development verification.


October 6 to-dos: [Agent publications and header tray](deploy/digitalocean/development-todos-20261006.md) records the published Work operations, independently configurable global To Do menu, validation and development rollout.

October 6 forms assistant: [Forms assistant, widgets and style](deploy/digitalocean/development-forms-assistant-20261006.md) records the shared-assistant AI tab, the form preview and submissions widgets, form activity, the four-role development rollout and what remains to exercise.

October 6 Company information: [Language and measurements](deploy/digitalocean/development-company-language-20261006.md) records the in-card selectors, preserved defaults, browser verification and development rollout.

October 5 forms: [Block-based forms on document modules](deploy/digitalocean/development-forms-20261005.md) records the forms library, editor and public embed, the four-role development rollout alongside other sessions, and what remains to exercise.

October 5 FirstMeasure defaults: [Settings and module visibility](deploy/digitalocean/development-firstmeasure-settings-defaults-20261005.md) records disabled signup modules, Channels-dependent translation, personal sidebar controls and development verification.

October 5 Connections UI: [Full-height assistant and visible hover buttons](deploy/digitalocean/development-connections-layout-20261005.md) records independent scrolling, compact spacing, native browser checks and verified development rollout.

October 5 development tools: [Connected company fixtures and unassigned projects](deploy/digitalocean/development-connected-company-20261005.md) records balanced company data, reusable team resources, populated channels and No board visibility.

October 5 Connections: [External connections and shared agent setup](deploy/digitalocean/development-external-connections-20261005.md) records secure credentials, shared publications, Instant Full Org verification and the four-role development rollout.


October 5 development tools: [Compact dropdown and batch amounts](deploy/digitalocean/development-tools-dropdown-20261005.md) records the anchored panel, dismissal behavior, two-column switches and configurable generation amounts.

October 5 Brand Kit: [Palette regeneration and persistent color dragging](deploy/digitalocean/development-brand-palette-20261005.md) records both layouts, interaction fixes and verified development activation.


October 5 development tools: [Header panel and synthetic data](deploy/digitalocean/development-synthetic-data-20261005.md) records the sandbox-only controls, eight selectable generators, isolated library and verified fresh-org workflow.

October 5 Channels: [Unread badges, Edit Sections alignment and Messages alerts](deploy/digitalocean/development-channels-linear-20261005.md) records PLA-24, PLA-31 and PLA-32, isolated API/browser verification and the four-role development rollout.

October 5 Instant Full Org: [Roofing estimate test pack and native materials integration](deploy/digitalocean/development-instant-roofing-20261005.md) records four document styles/workflows, member navigation defaults, live signing verification and the development PDF runtime repair.

October 5 material UI: [Original color-coded material grid](deploy/digitalocean/development-native-materials-20261005.md) records removal of the replacement panel and restoration of native editing and price-book controls.

October 5 Scope: [Restored context widgets and material-list review](deploy/digitalocean/development-scope-restoration-20261005.md) records the restored workspace, document material integration and responsive development rollout.

October 4 ordering: [Capture layout and submission lock](deploy/digitalocean/development-order-capture-20261004.md) records full-height capture, scoped ordering notices and verified development rollout.


October 4 multi-day appointments: [Duration shortcuts and start/end calendars](deploy/digitalocean/development-appointment-ranges-20261005.md) records the crew-aware range picker, responsive verification and development rollout.


October 4 appointment UI: [Compact booking and Settings-only administration](deploy/digitalocean/development-appointment-ui-20261004.md) records the responsive redesign, focused browser checks and verified development rollout.


October 3 materials: [Document-owned calculations, amendments and deliveries](deploy/digitalocean/development-materials-calculus-20261003.md) records the architecture, validation and verified development rollout.

October 3 partner invitations: [Named onboarding, invitation history and polished link/QR sharing](deploy/digitalocean/development-partner-invitations-20261003.md) records required-email invitations, Subcontractor sandbox defaults, tracking and the verified development rollout.

October 3 appointment defaults: [Instant Full Org types and company office](deploy/digitalocean/development-appointment-defaults-20261003.md) records day-based installations, quarterly maintenance, meeting defaults and verified development rollout.


October 3 appointment planning: [Presets, departments and project booking](deploy/digitalocean/development-appointment-presets-20261003.md) records the configurable availability engine and verified development rollout.


October 3 phone defaults: [Automatic mock onboarding for Instant Full Org](deploy/digitalocean/development-phone-defaults-20261003.md) records enabled development phones, retained SMS capture, recipient restrictions and hosted verification.

October 3 project widgets: [Reusable full-height trays and Activity timeline](deploy/digitalocean/development-project-activity-widgets-20261003.md) records the global widget registration, compact Activity redesign, checks and verified development rollout.


October 3 appointment booking: [Searchable project selection and standalone appointments](deploy/digitalocean/development-appointment-booking-followup-20261003.md) records optional project assignment, the reusable selector and verified development rollout.

October 2 appointment booking: [Global availability widget and development rollout](deploy/digitalocean/development-appointment-booking-20261002.md) records the shared public/staff picker, assistant entry point and verified deployment.

October 2 project details: [Synchronized fields, consistent pills, Notes styling and report header scope](deploy/digitalocean/development-project-details-sync-20261002.md) records the verified development update.

October 2 Overview workflows: [Report entry, default trays and project actions](deploy/digitalocean/development-project-workflow-complete-20261002.md) records the verified workflow, flat details, responsive layout and independent project autosave.

October 2 project opening: [Initial Schedule tab and compact contact dropdown](deploy/digitalocean/development-project-schedule-opening-20261002.md) records correct initial scheduling visibility and compact contact fields.

October 2 project identity: [Early headers, all-contact titles and contact shortcuts](deploy/digitalocean/development-project-dropdown-polish-20261002.md) records shared opening headers, title options, flat dropdowns and communications shortcuts.

October 2 project header: [Editable identity, header tags and restore animation](deploy/digitalocean/development-project-header-identity-20261002.md) records the project details dropdown, anchored stage selection and smooth minimized restoration.

October 2 partner assignments: [Configurable partner organizations and exposed teams](deploy/digitalocean/development-partner-assignments-20261002.md) records group-type setup, privacy controls, scheduling validation and the verified development rollout.

October 2 project tabs: [Earlier headers and animated tab reveal](deploy/digitalocean/development-project-tab-reveal-20261002.md) records the loading scrollbar fix, shared tray styling, parent metadata reuse and independent header/content rendering.

October 2 project opening follow-up: [Complete initial header and controls](deploy/digitalocean/development-project-opening-chrome-20261002.md) records matching two-row chrome, immediate placement controls, tray affordances and preserved startup placement.

October 2 project opening: [Immediate project chrome and prioritized loading](deploy/digitalocean/development-project-opening-20261002.md) records cache reuse, concurrent startup, selected-tab mounting and verified development rollout.

October 2 measurements: [Roof viewer and development ordering](deploy/digitalocean/development-measurements-viewer-20261002.md) records the verified development release, sample availability and rollback.


October 1 collaboration: [Sharing filters, channel invitations and Partners polish](deploy/digitalocean/development-collaboration-polish-20261001.md) records the native controls, shared header styling, browser tests and verified development rollout.

September 30 phone interaction: [Keypad sounds, inline readiness and number editing](deploy/digitalocean/development-phone-tones-20260930.md) records saved tone preferences, subtle checks, bottom errors and deletion/focus fixes.

September 30 collaboration: [Native project, contact and channel sharing views](deploy/digitalocean/development-collaboration-native-ui-20260930.md) records the integrated filters, UI checks and verified development rollout.

September 30 phone refresh: [Reload-safe phone identity and shared minimized chrome](deploy/digitalocean/development-phone-refresh-style-20260930.md) records the refresh conflict fix, standard window controls, validation and development rollout.

September 30 phone sizing: [Compact minimized and floating phone](deploy/digitalocean/development-phone-size-20260930.md) records project-height parity, simplified controls and the smaller dialer.

September 30 phone connection: [Automatic connection and close cleanup](deploy/digitalocean/development-phone-autoconnect-20260930.md) records the browser lifecycle, queued call behavior, validation and development rollout.

September 30 calling polish: [Branded phone tray, Call Center and shared headers](deploy/digitalocean/development-phone-polish-20260930.md) records the visual pass, responsive interaction fixes, bootstrap correction and development verification.

September 30 Full Structure: [Orbital video ordering with the eight-photo fallback](deploy/digitalocean/development-orbital-video-20260930.md) records the capture flow, server limits, the technician-editor gap, validation, development rollout and rollback.

September 30 phone: [Global phone tray and mock development onboarding](deploy/digitalocean/development-phone-tray-20260930.md) records standalone Call Center, call controls, safe test transport, validation and rollout.

September 30 app groups: [Configurable sub-apps and shared headers](deploy/digitalocean/development-app-groups-20260930.md) records the development rollout, settings, source preservation, verification and rollback.

September 30 Channels round 3: [Clear-on-open badges, document-style lists and compact reminders](deploy/digitalocean/development-channels-linear-round3-20260930.md) records sequential development verification, repeated Linear rescans, native checks and rollback.

September 30 Channels follow-ups: [Reopened reply, list and reminder fixes](deploy/digitalocean/development-channels-linear-followups-20260930.md) records sequential development verification, preserved preferences, native browser checks and rollback.

September 30 Scheduling: [QA fixes across global and project schedules](deploy/digitalocean/development-scheduling-qa-20260930.md) records the concurrency-safe project writes, recurrence and multi-crew fixes, validation, development rollout and rollback.

September 30 Scheduling follow-up: [QA rounds 5-7](deploy/digitalocean/development-scheduling-qa-followup-20260930.md) records the placement, drag-safety, Month, Timeline and project-window fixes, validation, development rollout and rollback.

September 30 sidebar: [Instant collapsed-menu tooltips](deploy/digitalocean/development-sidebar-tooltips-20260930.md) records the development rollout, immediate labels, checks and rollback.

September 30 Feed: [Distinct layouts and Channels-backed posts/comments](deploy/digitalocean/development-feed-posts-20260930.md) records the five views, per-artifact permissions, hidden Feed channel, validation and development rollout.

September 30 Project chrome: [Visible tray icons, placement pickers and joined note controls](deploy/digitalocean/development-project-chrome-fix-20260930.md) records the static-loader/layout fix, iframe tooltip correction, browser validation and development rollout.

September 29 notifications: [Autosave, compact controls and time picker](deploy/digitalocean/development-notification-autosave-20260929.md) records the verified development rollout, defaults reset, browser checks and rollback.

September 30 Project trays: [Shared Notes, Channels, Activity and global project agent](deploy/digitalocean/development-project-trays-20260930.md) records the development rollout, split-notes feature flag, validation and rollback.

September 29 personal sidebar: [Adaptive, locked and forced display modes](deploy/digitalocean/development-sidebar-behavior-20260929.md) records the development rollout, immediate collapse, per-user persistence and verification.

September 29 Channels settings: [Sidebar gear, autosave and implicit FirstMate](deploy/digitalocean/development-channels-settings-assistant-20260929.md) records the development rollout, hidden recap prompts, validation and rollback.

September 30 Contacts: [Profile photos, managed tags and typed relationships](deploy/digitalocean/development-contacts-library-20260930.md) records the development rollout, server validation, shared media library and browser checks.

September 29 huddle effects: [GPU quality model and soft background edges](deploy/digitalocean/development-channels-effects-quality-20260929.md) records the verified development rollout, model comparison, adaptive fallback and hosted call checks.

September 29 Brand Kit: [Shared editor, autosave and custom color picker](deploy/digitalocean/development-brand-kit-20260929.md) records the development rollout, logo/font controls, audited picker coverage, hosted browser checks and rollback.

September 29 Projects and Contacts: [Feed style parity and scope-derived columns](deploy/digitalocean/development-portal-style-parity-20260929.md) records the development-only styling, preserved controls, field choices, verification and rollback.

September 29 Project split view: [Content-owned rails and dockable tabs](deploy/digitalocean/development-project-split-layout-20260929.md) records the development prototype, code-only rollback flags, focused embedded boot and verified rollout.

September 29 Scope Sets: [Loading, FirstMeasure values and regeneration](deploy/digitalocean/development-scope-sets-20260929.md) records the development-only frontend fix, verification and rollback.

September 29 My Projects: [View controls and column choices](deploy/digitalocean/development-project-view-controls-20260929.md) records the verified development-only frontend rollout and rollback.

September 29 Project header: [Two-by-three controls beside responsive tabs](deploy/digitalocean/development-project-header-grid-20260929.md) records the verified development-only rollout and resize, draft and window regression checks.

September 29 project channels: [Open the associated project from titles and menus](deploy/digitalocean/development-channels-project-link-20260929.md) records the verified development-only rollout and hosted browser checks.

September 29 Project windows: [Independent projects, two-row chrome and compact minimization](deploy/digitalocean/development-project-windows-v2-20260929.md) records the verified development-only rollout, retained drafts and hosted browser checks.

September 29 Contact window: [Shared placements and modal identity icons](deploy/digitalocean/development-contact-window-icons-20260929.md) records the verified development-only frontend rollout and rollback.

September 29 Projects List: [Board and stage grouping](deploy/digitalocean/development-project-list-groups-20260929.md) records the verified development-only frontend rollout, browser checks and rollback.

September 29 Channels Linear: [Livia issue fixes and follow-up verification](deploy/digitalocean/development-channels-linear-20260929.md) records all thirteen issues, sequential development rollouts, scoped validation and rollback.

September 29 Channels: [Managers, public discovery, rich paste and GIF sharing](deploy/digitalocean/development-channels-members-paste-20260929.md) records the verified development rollout, message controls, authorization/browser checks, GIPHY beta setup and role-aware rollback.

September 29 Project Modal: [Shared window placements and custom chrome](deploy/digitalocean/development-project-window-20260929.md) records modal, dock, float, workspace/full-screen, minimize and header integration, validation and development rollout.

September 29 Projects stages: [Remove manual movement hint](deploy/digitalocean/development-project-stage-space-20260929.md) records the verified development-only frontend rollout and rollback.

September 29 huddle polish: [Compact calls, admin lifecycle and shared Files gallery](deploy/digitalocean/development-channels-huddle-polish-20260929.md) records the verified development rollout, audio/effects/browser checks, recording limitations and rollback.

September 29 notification runtime: [Programmable delivery and bounded background repair](deploy/digitalocean/development-notification-runtime-20260929.md) records the verified development rollout, PostgreSQL and browser checks, and rollback.

September 29 mentions: [Conversation members and external channel tag notices](deploy/digitalocean/development-channels-mentions-20260929.md) records the verified development rollout, API/browser checks and rollback.

September 29 huddles: [Global workspace huddle windows](deploy/digitalocean/development-channels-global-huddle-20260929.md) records the verified development rollout, browser checks and rollback.

September 29 membership notices: [Gray channel activity lines](deploy/digitalocean/development-channels-system-lines-20260929.md) records the verified development rollout, browser checks and rollback.

September 29 pinned attachments: [Display complete pinned messages](deploy/digitalocean/development-channels-pin-attachments-20260929.md) records the verified development rollout, attachment browser checks and rollback.

September 29 keyboard formatting: [Tab indentation and nested list fidelity](deploy/digitalocean/development-channels-tab-20260929.md) records the verified development rollout, browser checks and rollback.

September 29 thread replies: [Also send a reply to the channel](deploy/digitalocean/development-channels-thread-broadcast-20260929.md) records the development rollout, shared message behavior, API/browser/PostgreSQL verification and rollback.

September 29 Channels header: [Remove New assistant conversation](deploy/digitalocean/development-channels-assistant-button-20260929.md) records the verified development rollout and rollback.

September 29 unread counts: [Unread badges beside each channel and direct conversation](deploy/digitalocean/development-channels-unreads-20260929.md) records the development rollout, hosted browser verification and rollback.

September 29 Channels quotes: [Preserve multiline quote formatting when sending](deploy/digitalocean/development-channels-quotes-20260929.md) records the development rollout, blank-line and quote-boundary regression checks, hosted browser verification and rollback.

September 29 Channels people picker: [Compact searchable multi-select and clear list icons](deploy/digitalocean/development-channels-people-20260929.md) records the development rollout, 500-user browser verification, mobile checks and rollback.

September 29 Channels settings: [Open settings within Channels with Back](deploy/digitalocean/development-channels-settings-20260929.md) records the development-only embedded settings flow, draft preservation, browser verification and rollback.

September 29 channel recaps: [Private FirstMate conversations beside Channels](deploy/digitalocean/development-channel-assistant-20260929.md) records the development rollout, shared tray, per-user channel context, permission checks, hosted browser verification and rollback.

September 29 scheduling polish: [Header filters, Timeline and project parity](deploy/digitalocean/development-scheduling-polish-20260929.md) records the development-only four-file frontend release, browser verification against hosted scripts and rollback.

September 29 compact notification UI: [Grouped state buttons and inline Advanced](deploy/digitalocean/development-notification-compact-20260929.md) records the development-only UI update and hosted browser verification.

September 29 notification controls: [Messaging, Silent/Alerting and Advanced placement](deploy/digitalocean/development-notification-controls-20260929.md) records the development rollout, browser/API checks and rollback.

September 29 user menus: [Keep row actions open](deploy/digitalocean/development-users-menu-20260929.md) records the development-only autosave opt-out, browser regression checks and verified rollout.

September 29 presence: [Live channel and project viewers](deploy/digitalocean/development-view-presence-20260929.md) records the development release, shared presence storage, verification and rollback.

September 28 scheduling: [Timeline and equipment assignment confirmation](deploy/digitalocean/development-scheduling-timeline-20260928.md) records the development release, down-equipment confirmation, verification and rollback.

September 28 date/time picker: [Shared form popups across all apps](deploy/digitalocean/development-date-time-picker-20260928.md) records development coverage, deployed browser checks, concurrent Equipment preservation and rollback.

September 28 voice controls: [Shared dictation and recording icons](deploy/digitalocean/development-voice-icons-20260928.md) records the frontend development release, separate Channels actions, validation and rollback.

September 28 window restore: [Restore minimized windows on click](deploy/digitalocean/development-window-restore-20260928.md) records the development-only fix and browser verification.

September 28 test-org samples: [Optional equipment, channels, projects and customers](deploy/digitalocean/development-test-org-samples-20260928.md) records the equipment-first development delivery, latest full-test organization seed, independent sample toggles and verification.

September 28 Equipment Simple: [Fixed fleet feature set](deploy/digitalocean/development-equipment-simple-20260928.md) records the development rollout, effective capabilities, verification, and role-aware rollback. Production is unchanged.

September 28 portal CSRF: [Configured session cookies across platform clients](deploy/digitalocean/development-platform-csrf-20260928.md) records the development-only correction for admin actions blocked by stale production-cookie readers, regression coverage, release baselines and verification.

September 28 equipment schedule: [Shared maintenance events and live fleet status](deploy/digitalocean/development-equipment-schedule-20260928.md) records the development release, synthetic fleet status examples, verification, and rollback. Production is unchanged.

September 28 payment browser: [Streamed Chromium signup and canonical source alignment](deploy/digitalocean/development-payment-browser-20260928.md) records the development workflow, source reconciliation, 100 GB release volume, verification and rollback. Use the global assistant’s **Set up payments** suggestion. Production is unchanged.


September 25 personal left column: [Per-user tab and layout settings](deploy/digitalocean/development-personal-left-column-20260925.md) records the development web release, preservation of concurrent live Brand Kit/resize work, and public verification. Production is unchanged.

September 25 language infrastructure: [Language preferences, translation tooling and live QA tester](deploy/digitalocean/development-language-infrastructure-20260925.md) records the per-role development releases, source preservation, checks and rollback. Shared semantic context authoring continues separately; production is unchanged.

September 25 notifications: [Platform notifications and FirstMate mobile app](deploy/digitalocean/development-notifications-20260925.md) records the development rollout, enabled Test Company Notifications tab, and private Android 1.0.3 download. Browser and role verification passed. Real phone push still requires Firebase/APNs configuration; production is unchanged.

September 25 regional billing: [Persistent signup region, currencies and prices](deploy/digitalocean/development-regional-billing-20260925.md) records final development web release `4c059e5`. Regional backend hashes are verified across all four roles; 42 Linux tests, browser checks, public readiness and asset hashes passed. A live startup-order defect was corrected before completion. Production is unchanged.

September 24 recurring subscriptions: [Automatic billing, configurable tiers and allowances](deploy/digitalocean/development-subscription-service-20260924.md) records billing release `91046fca06b533a381223366db14161ab78779d9`. Stripe checkout, prorated upgrades, cancellation/resumption, saved-card recovery, SMS caps and storage upgrades share the Billing workspace. SMS is $30/1,000 or $100/provisional 5,000 messages, with custom Enterprise. Production is unchanged.

September 24 FirstMeasure billing fit: [History-only scrolling and visible monthly statement](deploy/digitalocean/development-billing-scroll-20260924.md) records `0068a9616c31d82ad74f3f3d1e58771a49ad308c` on development web and compatibility. Five deployed viewport checks confirmed no outer page overflow, independently scrolling history, and visible statement actions. Public readiness and asset hashes passed; production is unchanged.

September 24 cohesive Billing: [Unified billing workspace and monthly statement](deploy/digitalocean/development-billing-workspace-20260924.md) records `3dc59abd3edadbc211ba3e00433d377bb943b1d3` on both development web nodes and compatibility. One responsive customer UI integrates credits, subscriptions, usage, auto-top-up, history and CSV; the FirstMeasure-only fallback is preserved. Fourteen focused checks, deployed browser checks and public hashes/readiness passed. Production is unchanged.

September 24 subscription checkout: [Stripe checkout and prorated add-ons](deploy/digitalocean/development-subscription-checkout-20260924.md) records release `f48e7b2ae384aa162caab106f7dc978913a368b0` on all four development roles. Shared Billing/SMS/Assistant review, immediate incremental payment, recurring collection and verified activation passed browser, PostgreSQL and Stripe sandbox checks. The existing dev webhook now receives subscription/invoice events. Test Company remains on its concurrently reset FirstMeasure defaults; production is unchanged.

September 24 Test Company flags: [Restore FirstMeasure defaults with five test exceptions](deploy/digitalocean/development-test-company-flag-reset-20260924.md) records the development-only data reset for the `notifications@1m8.ai` organization. Both web nodes report the intended effective flags; production is unchanged.

September 24 compact sidebar: [Keep app icons vertically stable during hover expansion](deploy/digitalocean/development-sidebar-height-20260924.md) records development web release `1d995eb7bff07ac6bda83d1ce94f2e9d1debd980` on both serving nodes. The compact logo, New button, and hidden tab row reserve the expanded heights; Chrome confirmed the first six app links retain their positions. Production is unchanged.

September 24 platform billing: [Configurable subscriptions, usage and invoices](deploy/digitalocean/development-platform-billing-20260924.md) records billing source `295f63e9c0a80368a2a94fdc784b52e26ff85b89` and portal entry-point follow-up `adfb2cf324020cd48959d62573beb7be351c9fdc` on development. Test Company operator access is configured; prices and customer enrollment remain empty. The release preserves concurrent mobile, registry and banner work. FirstMeasure billing and production are unchanged. The existing development autoscale image limitation remains.

September 24 mobile report order flow: [Shared Location, Details, Photos and Review pager](deploy/digitalocean/development-mobile-order-flow-20260924.md) records final development web release `252d73ebb6acaa56c4c09a6a5fa31e208d35cd74` on both serving nodes, preserving the concurrent signup sandbox repair. Both scripts and local readiness were verified; production is unchanged.

September 24 signup sandbox: [Shared development storage repair](deploy/digitalocean/development-signup-sandbox-storage-20260924.md) records `0f1fa56445a3b9ae6a0ed023a4c29b640609cf3a` on both serving development web nodes. The builder state API now loads its shared PostgreSQL workflow library; production is unchanged.

September 24 line point placement: [Double-click visible lines without a face](deploy/digitalocean/development-line-doubleclick-20260924.md) records `4d9aa8674197b36be18b4b186c3861d38199506b` on all four development roles. Five new regressions pass; the combined suite passes 493 checks with one independently confirmed existing chimney-selection failure. Both public editor hashes and local role readiness passed. Production is unchanged.

September 24 Test Company Full Structure reports: [Enable the residential pilot flag](deploy/digitalocean/development-test-company-full-reports-20260924.md) records the development-only capability update for Test Company. Effective checks pass on both web nodes, and a development audit found it is the sole enabled organization. Production is unchanged.

September 24 mobile map hint: [Align the pin instruction with the map edge](deploy/digitalocean/development-mobile-map-hint-20260924.md) records development web release `4c42747e06326d54d9d80c95c19be15b72cd0cc2` on both serving nodes. Both passed local readiness; the public map script contains the correction. Production is unchanged.

September 24 Android sidebar: [Remove duplicate native bottom inset](deploy/digitalocean/development-android-sidebar-20260924.md) records development web release `bdefd3f806f88257689f628737c299281eed1346` on both serving nodes. Public readiness reached both; browser and iOS spacing is preserved. The development autoscale image remains historical; production is unchanged.

September 24 driven junction correction: [Measured anchors versus finite depth limits](deploy/digitalocean/development-driven-soffits-junction-20260924.md) records `9098b7dbfcdf1d599c98e44ee8042c5dd85ce6d8` on all four development roles. Measured depths now propagate through junction-limited sides, retaining the maximum-depth constraint and eliminating the sloping support fragments. All 233 focused checks, local readiness and the public script hash passed. The one-script delta preserves `2acb427`; production is unchanged.

September 24 driven soffits: [Measured depths and connected-eave flatness](deploy/digitalocean/development-driven-soffits-20260924.md) records `2acb42780eee33487a08fc1a7e2b17553beeb7b2` on all four development roles. The default-on advanced setting applies on the next From Roof rebuild; disabling retains the legacy calculation. All 233 focused tests and public script hashes passed. The two-script delta preserves `d885489`; production is unchanged.

September 24 Android test download: [Restore the private APK and mobile service setting on the second development web node](deploy/digitalocean/development-mobile-download-repair-20260924.md) records the repair for the intermittent App download link. The autoscale image still needs corresponding provisioning before a future replacement or scale-out; production is unchanged.

September 23 global assistant: [Central instructions and user memory](deploy/digitalocean/development-global-assistant-20260923.md) records development release `d885489a08e42dacedfa9b8fc4e9275db005bc44` on compatibility, worker and both serving web nodes. Both public instances reported the release with enforced development isolation, and live GPT-6 Luna calls completed from both. The development autoscale image remains historical; production is unchanged.

September 23 rectangle selection: [Point-buffer updates and shared picking](deploy/digitalocean/development-marquee-selection-20260923.md) records `33969f09f82127ea94e4bca6f9b5c8d63bb97819` on all development roles. Point-only rectangles update marker buffers and SVG markers without rebuilding geometry. All 510 combined checks passed; public script hashes and local role readiness are verified. Public readiness alternates between this release and `a66efdc`, recorded as unresolved backend routing/runtime drift. The three-script delta preserves `9ca5242`; production is unchanged.

September 23 shared overlay allowance: [Six pixels for lines and points](deploy/digitalocean/development-overlay-depth-six-20260923.md) records `9ca524208bd8d86826ffac40405065fdd108b3ba` on all development roles. Both use six pixels, with point markers retaining higher drawing order. All 52 focused checks and public verification passed. The one-script delta preserves `9d132fa`; production is unchanged.

September 23 production tutorial submission: [Multipart upload proxy repair](deploy/digitalocean/production-tutorial-multipart-20260923.md) records the targeted `3fa1f34b865983953ab0024c92bfca45be2747e3` web hotfix. All six production web nodes passed local readiness and a 100-request public fleet check; compatibility and worker roles retain the previous release.

September 23 line depth adjustment: [Ten-pixel line allowance](deploy/digitalocean/development-line-depth-ten-20260923.md) records `9d132fad68ba53563d172c24224305c156380d81` on all development roles. Lines use ten pixels; points retain four. All 52 focused checks and public hash/readiness verification passed. The one-script delta preserves `8a322e2`; production is unchanged.

September 23 overlay depth: [Roof-contact lines and markers](deploy/digitalocean/development-overlay-depth-20260923.md) records `8a322e205537b165ef2d99f44a8bb898e26d590d` on all development roles. Lines and point-anchor visibility use a four-pixel camera-depth allowance with normal occlusion retained. All 52 focused checks passed, including Chrome WebGL tests and regressions that fail against the previous code. Public hash/readiness verified; the one-script delta preserves `a66efdc`. Production is unchanged.

September 23 production curriculum save: [Targeted tutorial directory permission repair](deploy/digitalocean/production-curriculum-save-20260923.md) records the compatibility-role ACL correction. No application release changed.

September 23 spline invariants: [Preserve analytic curves through reconstruction](deploy/digitalocean/development-spline-invariants-20260923.md) records `1291c36f5f38012dad495c6d998e8db5695081f5` on all development roles. Shared curve recognition and guarded sketch/import paths keep evaluated samples out of editable geometry. All 467 focused checks passed; public hashes and role readiness verified. The four-script delta preserves `7138ad6`; production is unchanged.

September 23 AI anchors: [Edge and center placement](deploy/digitalocean/development-exterior-ai-anchors-20260923.md) records `ed6d7ed6957809420ba513791c0107b3ecb904a3` on all three development roles. New placement runs support left/center/right and top/center/bottom anchors with percentage offsets, including exact bottom-zero garage alignment while retaining physical aspect ratio. All 87 focused tests, PHP lint, public hashes and readiness passed. The three-file delta preserves `d1dc861` and the private PHP API override; production is unchanged.

September 23 AI aspect sizing: [Width-based opening shapes](deploy/digitalocean/development-exterior-ai-aspect-20260923.md) records `d1dc861aa99315b97e90a24af80d4795c86a91e1` on all three development roles. New placements derive physical height from percentage width and opening aspect ratio, preserving square shapes independently of hidden wall height. All 86 focused tests, PHP lint, public hashes and readiness passed. The three-file delta preserves `7a5daa9` and the private PHP API override; production is unchanged.

September 23 AI access and captures: [Private API bridge and continuous face borders](deploy/digitalocean/development-exterior-ai-access-20260923.md) records `7a5daa9c0f35ee5a85e393190610e3a218be0a38` on all three development roles. PHP project requests use the existing private development web API to avoid intermittent public route-not-found responses. Keep the compatibility PHP pool override during future releases. AI failures show above the table, and captures retain visible coplanar face boundaries. Browser regression, PHP lint, hashes, readiness and a live Sol response passed. This two-file delta preserves `ff8e94a`; production is unchanged.

September 23 soffit display: [Opaque occlusion and empty-click deselection](deploy/digitalocean/development-soffit-depth-20260923.md) records `ff8e94a3a66dc6dea5694705df968e91d4c3e36b` on all development roles. Opaque soffits use depth testing with the existing one-pixel bias; Resoffit misses clear unmodified selection. Ten editor checks, one selection regression and two Chrome WebGL tests passed. Public hashes/readiness are verified. The two-script delta preserves `1535481`; production is unchanged.

September 23 sticker wire correction: [Independent fill recalculation](deploy/digitalocean/development-sticker-wire-preservation-20260923.md) records `1535481284d21a6b1d6efd3a08071e6ee0bad249` on all development roles. Corrects `6fce7d7`: reconstructed sticker fill no longer consumes source wire, curve deletion tests the actual curve rather than its endpoint chord, and internal authored segments participate in fill reconstruction. All 461 focused checks passed; public hashes and role readiness are verified. The two-script delta preserves `8582050`; production is unchanged.

September 23 AI photo labels: [Elevation names in Stickers](deploy/digitalocean/development-exterior-ai-photo-labels-20260923.md) records `85820504dc5f700758257f17cb53f664511a83dc` on development. Photo choices show Front, Back, Left side, Right side or corner direction before filenames, honoring manual report assignments. Browser and label checks passed; public hash and activation readiness passed on all roles. This one-script delta preserves `6fce7d7`; production is unchanged.

September 23 opening boundaries: [Preserve wires and rebuild closed faces](deploy/digitalocean/development-door-boundary-delete-20260923.md) records `6fce7d7f2cadb8454c154afb86e11fe5796ad160` on all development roles. Deleting an opening edge preserves remaining wire and rebuilds the feature through a closing coplanar curve. All 459 focused checks passed; both public hashes and role readiness are verified. The two-script delta preserves `66c0cd1`; production is unchanged.

September 23 spline previews: [Visible curves during paste](deploy/digitalocean/development-spline-paste-preview-20260923.md) records `66c0cd14f12afa8b8a673bb97530f8ecc98ba071` on all development roles. Paste preview draws analytic curves as well as control points. Both focused renderer checks passed, inside and outside plane mode; public hash and role readiness are verified. This one-script delta preserves `02ccd8a`; production is unchanged.

September 23 AI placements: [Percentage-based editable stickers](deploy/digitalocean/development-exterior-ai-placements-20260923.md) records `02ccd8a43ddd5e056618db2a2fa03be3ed98fb45` on development. Counts + placements returns face-relative rectangles and creates typed stickers in one undoable edit. Both request styles, history, validation and undo/redo pass 85 focused tests. The four-file delta preserves `27b4997`; production is unchanged.

September 23 plane integrity: [Selection, spline controls and line clipboard](deploy/digitalocean/development-plane-integrity-20260923.md) records `27b499736c25dae868743ab10b55f459a922c405` on all development roles. Entering a face plane deselects the source, analytic spline controls remain editable, line copy/paste preserves edges and curves, and Exit Plane works. All 519 focused checks passed; public hashes and role readiness are verified. This four-script delta preserves `06540fa`; production is unchanged.

September 23 wide AI captures: [100-degree orbit FOV](deploy/digitalocean/development-exterior-ai-wide-20260923.md) records `06540fabe7c9d9fba19f4746222a84a7fb92f1d1` on all development roles. New eight-view captures fit at 100° vertical FOV; saved runs preserve their original lens for replay and AI metadata. Four focused checks, public hash and readiness passed. This one-script delta preserves `9dc5476`; production is unchanged.

September 23 plane guides: [Upright grids and selected-line overlays](deploy/digitalocean/development-plane-guide-20260923.md) records `9dc5476ddc1646aab12ffc4c268f1ed3b4cd7ee2` on all development roles. Plane grids align to projected world-up; selected plane lines draw the white selection overlay independently of endpoint selection. All 395 wall-drafting checks passed; public asset hash and role readiness are verified. This one-script delta preserves the complete `be04d36` runtime. Production is unchanged.

September 23 measurement controls: [Compact display buttons](deploy/digitalocean/development-measurement-buttons-20260923.md) records `be04d368ac308b4ea533dbfd1402078fdf43576e` on all development roles. All, Moving and Off are connected dark toolbar buttons with gold selection and descriptive tooltips. All 64 wall-mode checks and an isolated Chrome layout check passed; public hashes and role readiness are verified. This two-script delta preserves the complete `bd46f13` runtime. Production is unchanged.

September 23 FOV compensation: [Stable framing and slider dragging](deploy/digitalocean/development-exterior-fov-compensation-20260923.md) records `bd46f13dda3bfcc183c9cfeecfb224e78275fc49` on all development roles. FOV changes compensate camera distance around the orbit target; slider pointer capture and a fixed-width readout stabilize dragging. Nine focused checks, including a browser drag test, public hash and readiness passed. The one-script delta preserves `52e3e76`; production is unchanged.

September 23 camera FOV: [ISO perspective slider](deploy/digitalocean/development-exterior-fov-20260923.md) records `52e3e76ea4c0af3659e0f98d05dd0ccbc7761278` on all development roles. A 15–100 degree slider at the end of the 3D controls appears on the existing ISO/perspective side. Eight focused checks, public hash and role readiness passed. The one-script delta preserves the complete `a436c5e` runtime. Production is unchanged.

September 23 curve nudges: [Held-arrow geometry batching and curve controls](deploy/digitalocean/development-nudge-geometry-20260923.md) records `a436c5eb94903434dedaff1fc9ab7d7cdb55c54c` on all development roles. Held wall/plane nudges accumulate distance with lightweight point previews, then publish one pending geometry transaction. Curve definitions and boundary controls follow endpoint movement; placed geometry restores selection. Unrelated faces skip slide normalization. All 509 focused tests passed, plus 64 final wall-mode checks; role readiness and all four public asset hashes passed. This delta preserves the complete `ebcfb8b` runtime. Production is unchanged.

September 23 sticker sorting: [Sortable face counts](deploy/digitalocean/development-exterior-ai-stickers-sort-20260923.md) records `ebcfb8b3af3f0d96bc02a122c706ba3f6384ea60` on all development roles. W/D/G headers sort highest first, toggle direction, and keep unknown counts last. Browser tests, public asset hash and role readiness passed. This one-script delta preserves the complete `df21902` runtime. Production is unchanged.

September 23 photo wheel correction: [Controls-only photo zoom](deploy/digitalocean/development-photo-wheel-controls-20260923.md) records `df21902fb2cdd4a2db1b27f7829aaf8ba617360c` on all development roles. Only hovering the Photo reference control panel routes wheel input to the photo; scrolling over the image or model canvas zooms the model. Both browser checks, public hash and readiness passed. This one-script delta preserves the complete `b7b759c` runtime. Production is unchanged.

September 23 photo wheel zoom: [Hover to zoom the reference](deploy/digitalocean/development-photo-wheel-20260923.md) records `ad5c325fc4406ed4db71c56f2e7ef3037cb1a073` on all development roles. Wheel over the photo or its panel zooms the reference, preserving cursor anchoring and model zoom elsewhere. Both browser checks, public hash and readiness passed. This one-script delta preserves the complete `55e5497` runtime. Production is unchanged.

September 23 AI stickers: [Configurable face opening counts](deploy/digitalocean/development-exterior-ai-stickers-20260923.md) records initial `95cce15`, prompt follow-up `55e5497` and final highlight release `b7b759cf7d848b9e5dc1dfccad2593ebc8026bf9` on development. Rotation/Stickers sub-tabs offer Luna, Sol and Astra, all-face or asynchronous per-face counts, manual photo/view inputs, clickable face rows and persistent browser history. A live Luna run returned all 34 visible faces; model accuracy remains experimental. Focused checks, PHP lint, public hashes and readiness passed. Row selection opens opaque mode; live selection was verified. The final delta preserves `ad5c325`, including concurrent nudge and photo zoom work. Production is unchanged.

September 23 nudge performance: [Latest-state rendering and snapshots](deploy/digitalocean/development-nudge-render-20260923.md) records `900b2158b332e5e4698fc72c46c7dd44b4386d55` on all development roles. Nudge bursts update 2D and selection feedback while full 3D rebuilds, backups and final history snapshots wait for 180 ms idle. Instrumented tests confirm 20 steps produce one settled rebuild/backup and preserve grouped undo. 470 focused checks passed, with 63 wall-mode checks repeated after the final optimization. Public hashes/readiness passed. This three-script delta preserves the complete `95cce15` runtime; production is unchanged.

September 23 repeated Move: [Preserve cancellation until placement](deploy/digitalocean/development-repeat-m-20260923.md) records verified release `794ef7c9f31483048bd63ec77cf2fa1d025caf1e`, retained in the current development runtime. Repeated M does not commit or restart single-direction moves; Escape restores the initial geometry and clicking creates one undo entry. All 407 focused checks passed. Production is unchanged.

September 23 Luna sampling: [Ten parallel calls and grouped choices](deploy/digitalocean/development-exterior-ai-sample-20260923.md) records `b897412d541be2613a23951e0a02b67a191f517f` on development. Ask Luna x10 reuses saved captures, preserves each response and groups equivalent camera choices. The one live ten-call sample returned View 2 ten times with no failures. Five focused tests, PHP lint, public hash and readiness passed. This two-file delta preserves the complete `44a3693` runtime; production is unchanged.

September 23 midpoint styling: [Roof-style blue ticks](deploy/digitalocean/development-line-center-ticks-20260923.md) records `44a3693faeba00222662bfc7dd34f011216eeb4b` on all development roles. Line centers use cyan perpendicular ticks in SVG and 3D, with constant screen size and unchanged snapping. All 389 editor checks pass; public hash and readiness passed. This one-script delta preserves the complete `1762b2a` runtime. Production is unchanged.

September 23 plane nudging: [Upright arrows and grouped undo](deploy/digitalocean/development-plane-nudge-20260923.md) records `1762b2a37b5ee7dd5d4edf6245f557c6cc7f0f58` on all development roles. Plane nudges use upright view directions and consecutive nudges share undo/redo across direction and step changes. All 450 focused checks pass; public hashes and readiness passed. This two-script delta preserves the complete `31f1f62` runtime. Production is unchanged.

September 23 AI replay: [Saved captures and full-response logging](deploy/digitalocean/development-exterior-ai-replay-20260923.md) records `31f1f62a5b09b48e36415d7b6601f0936a8484e6` on all development roles. Capture once, then Ask Luna repeatedly with identical images/context; full responses are logged and saved in per-capture history. Jev was deferred because it is text-only. Four focused tests, PHP lint, public asset hash and role readiness passed. This two-file delta preserves the complete `d5140bc` runtime; production is unchanged.

September 23 DSM visibility: [Ground picker visibility restoration](deploy/digitalocean/development-dsm-visibility-20260923.md) records `d5140bc5f217cc16f857fa4bfe480c1d4d57b9dc` on all development roles. DSM picking restores prior image visibility on completion or cancellation and explicitly reports completion. All 61 wall-mode checks pass; public asset hashes and readiness passed. This two-script delta preserves the full `b81e79c` runtime. Production is unchanged.

September 23 line centers: [Midpoint markers and snapping](deploy/digitalocean/development-line-centers-20260923.md) records `b81e79c92a37d910423e630d8aab110bfad5e95a` on all development roles. Line centers defaults on beside Face centers and controls virtual markers plus midpoint snapping for wall, base and drawing-plane editing. 1,095 of 1,097 checks pass; the two known curved-eave failures remain. Public asset hashes and readiness passed. This six-script delta preserves the complete `eef4fdc` AI midpoint runtime. Production is unchanged.

September 23 AI midpoint selection: [Adjacent views and manual rotation](deploy/digitalocean/development-exterior-ai-midpoint-20260923.md) records `eef4fdc683d8c3b068a0688133e278044386cd4b` on all development roles. Luna can select one of eight views or the exact midpoint between adjacent views; each saved view has a rotate button. Focused tests, PHP lint, public asset hash and role readiness passed. This two-file delta preserves the complete `f0ec2e4` runtime; production is unchanged.

September 23 point selection: [Multi-point nudging and Q ownership](deploy/digitalocean/development-selection-nudge-20260923.md) records `f0ec2e4ede04eb195c18c379d91ffde9a58a83b9` on all development roles. Partial point selections nudge together along their own connected edges in one undo operation; Q keeps draft-local IDs bound to the selected face. The two-file delta preserves the full `f9cc71f` runtime. 1,090 of 1,092 checks pass, with only the two previously documented curved-eave failures. Public asset hashes and readiness are verified. Production is unchanged.

September 23 experimental AI orbit: [Eight textured front candidates](deploy/digitalocean/development-exterior-ai-orbit-20260923.md) records `f9cc71f335a41cf9bbe4422009fe63e03f27578d` on all development roles. AI now captures eight fitted views 45 degrees apart, six feet above grade, and asks Luna low reasoning to select a numbered image. The live house run selected View 2 at 43% confidence, visually consistent with the front elevation but not an exact pose. All 85 selected checks, public hashes and readiness passed. The four-file delta preserves the complete `0642b848` runtime; production is unchanged.

September 23 line arching: [Spline editing of existing lines](deploy/digitalocean/development-line-arch-20260923.md) records `0642b848b03dcfde922c86360839a39ead92b0d4` on all development roles. A curves a selected line through multiple clicked points with symmetric and midpoint snapping; Enter, double-click or A finishes, Escape cancels. Actual face boundaries and draft graphs retain the spline for extrusion. New arch checks pass; the expanded suite has two verified pre-existing curved-eave failures. Public asset hashes/readiness passed; browser loading timeouts prevented the live interaction check. The five-file delta preserves the full `a9392d0` runtime; production is unchanged.

September 23 experimental AI camera: [Luna front-view matching](deploy/digitalocean/development-exterior-ai-camera-20260923.md) records `a9392d0d46c367e9e88d5960a6481cadd1f7e9d3` on development. The narrow AI tab uses GPT-6 Luna low reasoning for initial camera position and up to three refinements, with local screenshot history/export. Owner-only development access and a private server key keep the experiment isolated. Live pipeline and automated checks passed; the first real-house match remained low confidence. Production is unchanged.

September 23 DSM chimney tops: [Flat caps at the footprint maximum](deploy/digitalocean/development-chimney-dsm-top-20260923.md) records `5fc5918fc042ebabd1ea67defab50a2861025de7` on all development roles. From Roof uses the highest valid DSM pixel within each chimney footprint for its flat top, retaining the one-foot fallback when no usable height rises above the roof. All 1,058 relevant tests passed, with captured-house From Roof assertions and public asset/readiness verification. This one-file editor delta preserves the complete `4588f07` runtime. Production is unchanged.

September 23 DSM ground sampling: [Pick flat grade from the DSM](deploy/digitalocean/development-dsm-ground-sampling-20260923.md) records `4588f07769e7a995b1042c93bbafd19e66e65538` on all development roles. Grade > DSM shows the DSM and lets a clicked ground point set flat grade and update the base and attached walls in one undo step. Supported automatic ground planes remain the initial default. All 1,049 relevant checks passed; final handler checks, public asset hashes, readiness and live picking/cancellation smoke checks passed. This four-file editor delta preserves the complete `5f1ea33` publication runtime. Production is unchanged.

September 23 publication architecture: [Data, code, actions and native builders](deploy/digitalocean/development-publication-architecture-20260923.md) records `5f1ea338f6ce3707c7374884f79de20f5529bff1` on all development roles. This deploys inherited architecture `4a3c46c` plus its completed builder, dependency, authorization and measurement integration. Linux build, publication tests and authenticated cross-app development smoke checks passed. All 226 internal editor files remain identical to the prior `974f20e` runtime. Production is unchanged; preserve this combined runtime baseline.

September 23 canonical wall geometry: [Shared source, mesh and boundary](deploy/digitalocean/development-canonical-wall-geometry-20260923.md) records `974f20e6639bbe4a4a1011bd69d67cd20edf0ef6` on all development roles. Generated wall coordinates and filled regions now match their editable boundaries; overlapping strips use planar union, extrusion follows canonical contacts, and divider movement follows changing wall profiles. 1,038 relevant checks passed; public assets and readiness are verified. This is a five-file editor delta from `ccc45af`; architecture `4a3c46c` and concurrent platform work remain undeployed. Preserve this runtime baseline.

September 23 planar editing: [Shared sketch movement](deploy/digitalocean/development-planar-editing-20260923.md) records `ccc45af009b25a99af8ce46315f624dc42442c1b` on all development roles. Connected sketch intersections prevent diagonal remnants after Q; ordinary line M/nudge share planar ownership and allow outline expansion. All 1,032 relevant checks pass, with public assets/readiness verified. This is a two-file editor delta; architecture `4a3c46c` remains undeployed. Preserve this runtime baseline.

September 23 soffit highlight correction: [One shared contact line](deploy/digitalocean/development-soffit-line-alignment-20260923.md) records `90c6a3c9831c4935bc9b0d64a5f67e995e26146a` on all development roles. Red highlights and picking now use the continuous wall boundary; 1,026 relevant checks pass. This was a two-file editor delta; architecture commit `4a3c46c` remains undeployed. Preserve this runtime baseline.

September 23 generated boundary follow-up: [Near-straight roof-contact edges](deploy/digitalocean/development-wall-boundary-noise-20260923.md) records `0dbd848b4684350e1735b62ba116df65cbd152cd` on all development roles. The captured-house front edge no longer exposes roof-triangle clipping stations; roof-contact meshes and deliberate points are retained. 1,024 relevant checks and live browser/HTTP verification passed. Preserve this runtime baseline.

September 23 wall drawing: [Continuous generated edges and drawing beyond outlines](deploy/digitalocean/development-wall-drawing-20260923.md) records `5960ca6257dfadabee2816d68ce7484f130fedce` on all three development roles, based on the consolidated `ac96d0c` runtime. Public assets and readiness are verified. Generated straight runs no longer expose source subdivision points; point and curve drawing can extend beyond face outlines while retaining deliberate anchors. Preserve this runtime baseline.

> **Directory move pending (September 23):** The physical canonical checkout is
> still `C:/Users/jackh/Code/2026/FirstMeasure`. Windows blocked the move because
> multiple Codex helpers hold this directory open. `FirstMate Platform` paths
> below describe the intended destination; it does not exist yet. No alias or
> duplicate was created. See [rename status and completion](docs/canonical-rename-status.md).


September 22 Resoffit leftovers: [Consumed sketch masks and retained stations](deploy/digitalocean/development-resoffit-ghosts-20260922.md) records `03c76e5d5c4cb02f50940503691e7a640c353720` on development. Resoffit keeps source masks synchronized with moved sketch nodes, repairs stale masks on reload, and keeps retained stations on the replacement faces. All 911 tests pass. Preserve this baseline.

September 22 selection performance: [Cached geometry and turret contact picking](deploy/digitalocean/development-selection-performance-20260922.md) records `59fc259934108ff238d7664d5843a25e1e02058e` on all three development roles. Selection reuses unchanged geometry, avoids duplicate same-layer redraws and saves, and picks the displayed merged roof-contact lines. All 908 tests pass. Preserve this baseline.

September 22 zero-depth Resoffit: [Collapsed chimney returns](deploy/digitalocean/development-resoffit-zero-20260922.md) records `1730b0ea934dfca700e1f246738868f57e10e2e3` on all three development roles. Micrometre-width chimney returns collapse correctly at zero depth instead of triggering a false wall reversal. All 902 tests and a live two-edge zero-depth edit pass. Preserve this baseline.

September 22 finite tower junctions: [Roof-plane-constrained soffits](deploy/digitalocean/development-soffit-plane-junction-20260922.md) records `9aa47ca76f3411dc2f6b5c69e9078177f970310a` on all three development roles. From Roof reconciles the tower side contacts, limits adjoining setbacks at measured roof ends, and removes unsupported flashing wings. All 894 tests and live editor verification pass. Preserve this baseline.

September 22 turret Resoffit follow-up: [Adjoining depths and roof-sheet continuity](deploy/digitalocean/development-resoffit-turrets-20260922.md) records `20b08ab6a68df26ef5521244fd4bcbb2f27ce3a3` on all three development roles. Turret edits reconcile adjacent planes, remove consumed short returns, retain lower roof contacts and render continuous roof-contact highlights. All 887 tests, 75 saved-house depth cases and live editor checks pass. Preserve this baseline.

September 22 additive line selection: [Shift miss and rectangle preservation](deploy/digitalocean/development-shift-selection-20260922.md) records `6e0163edef2db805c2d618dc2312cec870df03b7` on all three development roles. Shift line misses no longer fall through to faces or other layers, and additive rectangles preserve existing lines. All 862 editor and geometry tests pass. Preserve this baseline.

September 22 exact roof-edge snapping: [Contact tolerance for sequential extrusion](deploy/digitalocean/development-chimney-snap-20260922.md) records `da6f7094b847ad14f1ed69969d3bbb46b40be627` on all three development roles. A 2 mm outer-edge contact tolerance removes the sliver after snapping a side to its roof edge and then extruding the front. All 856 tests and four fresh saved-house snap sequences pass. Preserve this baseline.

September 22 chimney editing: [Selection and sequential roof-bound extrusion](deploy/digitalocean/development-chimney-edit-20260922.md) records `0a8957121da0933d2e98f552c67c62ac834763b2` on all three development roles. Selection retains chimney exposure; side-then-front extrusion follows lower roof contacts across both chimneys. All 852 Node checks and fresh saved-model checks pass. Saved project metadata is unchanged. Preserve this baseline.

September 22 Resoffit: [Selected soffit depth editing](deploy/digitalocean/development-resoffit-20260922.md) records `a13f0d95c67f602682420bec95ba3fc38f530c2b` on all three development roles. Shared corners retain neighboring planes, roof-contact lines are red-orange, Shift-empty selection is preserved, and repeated edits retain exact edge selections. Final 839 Node checks and live turret UI checks pass. Saved project metadata is unchanged. Preserve this baseline.

September 22 shallow soffit follow-up: [Minimum clearance for lower roof layers](deploy/digitalocean/development-layer-clearance-20260922.md) records `453277465a814dd3bb1079fdd105ae4ca3cb4abb` on all three development roles. The saved house is rebuilt at 1.5 feet while affected walls retain the deeper clearance required by lower roofs. All 825 selected tests and four saved-model checks pass. Preserve this baseline.

September 22 chimney shell follow-up: [Roof clipping, wall alignment and chimney exposure](deploy/digitalocean/development-chimney-shell-20260922.md) records `4a773213df4bd219c8a053825a8dbfb1a1bbf8a0` on all three development roles. The house was rebuilt and saved with roof-bounded wall tops, no overlapping chimney-junction panels, and continuous chimney sides above the lower caps. All 814 selected tests and the three new regressions against the saved dev state pass. Preserve this baseline.

September 22 chimney soffit follow-up: [Attached contacts and layered setbacks](deploy/digitalocean/development-chimney-soffits-20260922.md) records `c6953cd9c9034697fab031d15cc6544c9ebefa68` on all three development roles. Both chimney junctions were rebuilt and saved; 811 tests pass, including physical-contact and soffit-depth regressions missing from the earlier gap checks. Preserve this baseline.

September 22 layered roof generation: [Chimney, turret and foundation fixes](deploy/digitalocean/development-roof-layers-20260922.md) records `11b13e0e444c7af901381bcf4e6e67e8017f80d8` on all three development roles. The saved house was rebuilt and verified with zero ground gaps; 807 tests pass. Development NGINX temporary-directory ownership was also repaired so saves and large imagery downloads work. Preserve this baseline.

September 22 mobile apps: [Development mobile hosts and private downloads](deploy/digitalocean/development-mobile-apps-20260922.md) records `af30bfaac0af4d5605a5c00524ebc75c25be1aa5` on all development roles (App download defaults off; Test Company is opted in), preserving the concurrent `18a81ab` wall/plane editor release. Android and iPhone simulator CI passed; physical iPhone distribution awaits Apple signing. Production is unchanged.

September 21 PHP release compatibility: [Prevent mixed portal releases](deploy/digitalocean/development-php-release-compatibility-20260921.md) records the development correction for stale PHP pages mixed with new JavaScript. PHP-serving NGINX hosts must use resolved release filenames; refresh PHP-FPM on both web and compatibility activation and rollback. Organization data and flags were unchanged. The production fast path's switch reloads PHP-FPM the same way ([Production run fast path](#production-run-fast-path-no-node-change)).

September 21 co-branding default: [Standard FirstMeasure sidebar branding](deploy/digitalocean/development-cobrand-default-20260921.md) records `9ee0e68ba5c8671468d121629ac97be00e7336c6` on development. Co-branding is default-on without expanded apps; saved organization opt-outs remain respected. Production is unchanged.

September 21 complete local development sync: [Platform, localization and exterior release](deploy/digitalocean/development-complete-local-20260921.md) records `2325b63c541aec4eb785a8998f2d11a752755d47` on all three development roles. Preserve this complete baseline. Production is unchanged; rollout capabilities remain default-off.

September 18 textured ground imagery: [Flat image ground](deploy/digitalocean/development-image-ground-20260918.md) records `3240bc71374eb13dc65852c81a12f26e033fd8c6`. Enabled imagery remains visible as a lightweight flat ground plane beneath the textured model.

September 18 garage trim: [Garage sticker trim shortcut](deploy/digitalocean/development-garage-trim-20260918.md) records `cf2f2d99bd18aeafc104360ed5c8fb654b714fd2`. T adds garage trim instead of entering geometry Flip; top and side trim preserve recess depth.

September 18 opaque imagery performance: [Exclude reference imagery from visibility raycasts](deploy/digitalocean/development-image-occlusion-20260918.md) records `c21d3dc6426c1f54360d897b44d8501a40be5b41`. Dense DSM and tile meshes no longer enter per-point and per-label occlusion checks.

September 18 copied sticker alignment: [Explicit sticker face copies](deploy/digitalocean/development-copy-snap-20260918.md) records `4b82d3564e580233785462df2012a33443286c75`. Copy excludes coincident unselected wall patches so pasted windows retain cross-wall alignment and trim.

September 18 shared sticker placement: [Copy groups, snapping and trim](deploy/digitalocean/development-sticker-shared-20260918.md) records `47d4779dce649c5f9224b7efbfa700adc1bdd2c2`. New and copied stickers share placement and trim paths; groups keep their dimensions and spacing.

September 18 roof trim controls: [Eaves, Rakes and opt-in defaults](deploy/digitalocean/development-roof-trim-options-20260918.md) records `9d5ae2be91dbea3c50798ea42ea6292977ae1470`. Unset trim is zero; explicit saved heights remain.

September 18 trim contact: [Stop at existing trim](deploy/digitalocean/development-trim-stop-20260918.md) records `f4af452c4556d5b0fa288fe5fc0688047a9c85a3`. New strips stop across their full width at saved wall trim and generated window/door trim.

September 18 multi-point cuts: [Batch H/V](deploy/digitalocean/development-multi-axis-20260918.md) records `6500d2fb9d1cddf30a7173c046d14e1adde7b487`. Selected points preview and commit cuts together with one undo step.

September 18 sticker ownership: [Move and delete cleanup](deploy/digitalocean/development-sticker-lifecycle-20260918.md) records `f605ec2e2185bf07172ee35825aa8d96ec07cf70`. Sticker anchors follow their face; Delete removes sticker wires while preserving deliberate wall cuts.

September 18 vertical cut commit: [Split wall validation](deploy/digitalocean/development-axis-commit-20260918.md) records `565faf923e73c909e438a3e3b2348c646f91f228`. Cuts retain both valid wall pieces and cannot trap controls after a rejected commit.

September 18 trim units: [Typed widths in inches](deploy/digitalocean/development-trim-inches-20260918.md) records `957a20c52f04bfdece4df9e3e770da223601dfc5`. The T trim tool reads inches and displays in.

September 18 opening cuts: [V through trim](deploy/digitalocean/development-cut-trim-20260918.md) records `8d5ae5d37e2e53c72c9528b69632b3f7661d0912`. Window-corner cuts use the adjoining wall and ignore trim.

September 18 sticker trim: [Opening snapping and placed trim cycling](deploy/digitalocean/development-sticker-trim-20260918.md) records `598146a875939f3710ed33deb59a88d119708e1b`. Snapping ignores trim; T cycles placed window and door trim without moving them.

September 18 downward extrusion: [Preserved sketch connections](deploy/digitalocean/development-edge-down-20260918.md) records `68bc6c78fc269710d2263355b718c49109f8dfbe`. E keeps unselected sketch and loose edges fixed and connects each original endpoint to its clone.

September 18 edge motion: [Measured moves and step extrusion](deploy/digitalocean/development-edge-motion-20260918.md) records `8cc783db5112c7b2f9d085b9ebad5d46e9f254ec`. Multi-wall edge chains accept typed distances; E preserves front edges with new connections.

September 18 soffit default: [24-inch default](deploy/digitalocean/development-soffit-default-20260918.md) records `03616a26140b9013e34f28ca2046e79d69d013ae`. New Auto generation uses 2 ft; saved choices are preserved.

September 18 corner cleanup: [Generated corner welding](deploy/digitalocean/development-corner-weld-20260918.md) records `06b984f518dc4b17bed771a400289648a8f35dfb`. Floor and roof joins are reconciled separately using original roof-corner references, retaining real steps and independent wall/base editing.

September 18 wall/base editing: [Independent wall edges](deploy/digitalocean/development-wall-base-detach-20260918.md) records `313e9de52398a367c3f9b159cae0963131bc22b1`. Wall-bottom Delete and Move leave the base in place, including multi-edge moves. Previous fixes are retained.

September 18 offset cleanup: [Soffit overlaps at every depth](deploy/digitalocean/development-soffit-offsets-20260918.md) records `0edd665db8157b2f31e73a71015ecd5ad7f5504f`. Embedded overlap returns are removed before insetting; 0.2, 1, 1.5 and 2 ft regressions pass. Previous editor changes are retained.

September 18 generated wall seams: [Flashing junction cleanup](deploy/digitalocean/development-flashing-seam-20260918.md) records `c21a7a8fb9f8ef433e239edebf6fd3f986d1fe99`. Roof-connected millimetre drift is aligned before merging, removing duplicate-looking internal wall seams. Prior editor and roof-fitting changes are retained.

September 18 roof editing: [Move and Extrude roof fitting](deploy/digitalocean/development-roof-move-fit-20260918.md) records `e35244102a4f7c6e8fc952287d9f5ee7b225b2b6`. Both tools fit measured roof surfaces and snap to finite eaves; M preserves connected walls. Complete editor and skylight changes are retained.

September 18 skylights: [Textured roof skylights](deploy/digitalocean/development-skylight-textures-20260918.md) records local verification and the development-only rendering delta.

September 18 wall repair: [Foundation corner tracing](deploy/digitalocean/development-wall-hole-20260918.md) records `af50a6f11117c9cd208d9d42c6af1efc43f75848`. Foundation tracing retains actual wall endpoints so repaired strips remain supported during the second generation pass.

September 18 complete editor sync: [Consolidated local features](deploy/digitalocean/development-complete-editor-sync-20260918.md) records `b77f3943131657b76e10429c2082ed1cb25fdd52` on all dev roles. Tab cycling, performance tools/optimizations, trim-follow and report improvements are now included. All 65 public editor scripts and 89 runtime/asset files were verified against the reconciled local source. Preserve this complete baseline in subsequent releases.

September 18 initial grade: [Hidden flat grade](deploy/digitalocean/development-flat-grade-20260918.md) records `3ca9f780538614c3ab78a6f7bc11118faa0e6fe1`. Wall projects start with hidden flat grade, preserving explicit saved grade choices. The concurrent exterior training release is retained.

September 18 exterior visibility: [Opaque depth ordering](deploy/digitalocean/development-opaque-depth-20260918.md) records `c6963cea9c6bc4165c56b022021933ab7838b9d7`. Development now includes the local line, marker and label occlusion helpers, stronger selected-line depth bias, and grade/base depth separation. One browser runtime file changes; saved geometry is preserved.

September 18 deeper soffits: [Overlap alignment](deploy/digitalocean/development-deeper-soffits-20260918.md) records `f188c0ebd40d32c2112b6a212158bc2886428e28` on all three development roles. Shared wall alignment preserves the deeper overhang rather than choosing the longer roof edge, and clipped return joins stay closed. The current training and Resources releases are retained. Two browser geometry files changed; production and access settings are unchanged.

September 18 exterior training: [Development training support](deploy/digitalocean/development-exterior-training-20260918.md) records source-aware practice scope, isolated references, wall editing and ungraded completion. Development only; production is unchanged.

Operational handoff for Codex and maintainers. Baseline: September 8, 2026, after production cutover, provider repairs, and successful final database validation. Verify current inventory and configuration before acting. This guide is not an instruction to deploy automatically.

September 18 development: [Soffit cleanup and foundation outlines](deploy/digitalocean/development-soffit-foundation-20260918.md) records `1bb13aee8795eb2ef8ea872541e2ac30eb5a385b` on all three development roles. Foundations follow cleaned inset wall outlines; collapsed roof returns and chimney-covered gaps close correctly. The previous soffit-overlap fix is included. Four browser geometry files changed; experimental access and production are unchanged.

September 16 development follow-up: [Rendered exterior preview](deploy/digitalocean/development-rendered-preview-20260916.md)
records `397ab55d6af2ef881c962be629d8223af3266100` on all three development roles.
Adds an optional Rendered mode with bundled 2K PBR assets, HDR reflections,
modeled opening details, lighting controls and 4K export. Source remains on
`codex/exterior-trim-controls`; this is a presentation demo, separate from measured geometry.

September 16 development follow-up: [textured finish colors](deploy/digitalocean/development-finish-color-render-20260916.md)
records `de6235dfdd1a7464c70349ebe887fe7855963a42` on all three development roles.
Finish colors use consistent color conversion with or without 3D tiles, preserving
texture shading and selection cues. Source remains on `codex/exterior-trim-controls`.

September 16 development follow-up: [sticker shortcut correction](deploy/digitalocean/development-sticker-shortcuts-20260916.md)
records `3bf6dab5e60a1cf12b710e7afe357cad493b1803` on all three development roles.
L now divides stickers and toggles direction; D is restored for doors.
Roof Parallel Lines and Face Lock retain their existing L shortcut.

September 16 development follow-up: [grouped sticker divisions](deploy/digitalocean/development-sticker-divisions-20260916.md)
records `c0faba77b5fec96a22760e069155ed914e814402` on all three development roles.
D divides windows/doors into linked sections with dashed, deletable seams;
copy/paste preserves the relationship and reports count the combined opening once.
The selected section determines the starting direction; each cut crosses the whole sticker.
Source remains on `codex/exterior-trim-controls`; preserve it in later releases.

September 16 development follow-up: [multi-face extrusion](deploy/digitalocean/development-multi-extrusion-20260916.md)
records `770d80ca598917d152b06e8c023f9eec01e530a9` on all three development roles.
E extrudes complete selected faces and stickers by a shared distance along each
face's own normal, with atomic preview/cancel/undo and combined neighbor cleanup.
The trim, chimney and palette changes are retained on `codex/exterior-trim-controls`.

September 16 development follow-up: [finish color palette](deploy/digitalocean/development-finish-palette-20260916.md)
records `1c3fc2fe458b7b0daee8d288a902353a670a2d13` on all three development roles.
Common, project and recent finish colors are open swatch palettes; custom colors
can be reused without changing the material. This retains the trim/chimney release.
Source remains on `codex/exterior-trim-controls`; preserve it in later releases.

September 16 development follow-up: [trim controls, material filters, and chimney tops](deploy/digitalocean/development-trim-materials-20260916.md)
records `fc6c83129db9ef87205c537de1834f6aa8dadfa7` on all three development roles.
Source is on `codex/exterior-trim-controls`; retain these changes when building
subsequent releases from the concurrent `codex/internal-exteriors` checkout.
Trim cycles and selections are repaired, material filters are available, roof trim
wins coplanar depth ties, and chimney tops get a plain report-excluded default.
The experimental allowlist and production are unchanged.

September 16 development follow-up: [base appearance and report exclusion](deploy/digitalocean/development-base-display-20260916.md)
records `7eb21f3ae0020980c50513d0c662391bfe85d009` on all three development roles.
The default base uses plain concrete gray in textured mode and is omitted from
the exterior report's diagrams and pages. Production and access settings are unchanged.

September 16 development follow-up: [persistent roof and wall undo](deploy/digitalocean/development-persistent-undo-20260916.md)
records `13a21682c9ae26a53a7e0f4569a28230ffd5c31a` on all three development roles.
Undo count limits are removed and project saves retain both undo and redo.
Read the record for the rejected initial candidate, immutable snapshot repair,
and live save/refresh checks. The experimental allowlist and production are unchanged.

September 16 development follow-up: [wall-mode entry and persistence repair](deploy/digitalocean/development-wall-entry-20260916.md)
records `0ea9e7a9cd6d034120e53b8fbe8aaf7ead210031` on all three development roles.
It fixes the first-entry render crash and persists roof/wall mode independently
of generated walls. The experimental allowlist and production release are unchanged.

September 16 development only: [exterior editor update](deploy/digitalocean/development-exterior-editor-20260916.md)
records `24cdfbafda2e7b9f0433ed4964476d36625136ec` on the three development roles.
The experimental editor remains restricted to `jack@1m8.ai`. Production remains
on its existing release; this development rollout did not activate production.

September 15 UTC latest: [exteriors integration and export 188 promotion](deploy/digitalocean/production-exteriors-20260915.md)
records `6eed8c8a0b0f2d02673176a0dda205d2bfc6a685` on all eight production roles
and the signed replacement channel. Exteriors are disabled, the allowlist is
empty, and normal roofing loads no wall/exterior modules or Resources tab.
Only the shared view swap/resize controls are added to roofing. The same tested
release includes export fix 188. Source is on `codex/internal-exteriors`; preserve
this baseline in subsequent work. Production configuration and data are unchanged.

September 15 UTC latest: [177/187 QA feedback and PHP memory release](deploy/digitalocean/production-qa177-php187-20260915.md)
records `42ab264b13fcc953bed4688bf112b12adbcb781d` on all eight production roles
and the signed replacement channel. The original oversized project now displays
both QA notes in the live editor; streaming verified under a 32 MiB PHP limit.
No migration/configuration/image/capacity change. See the linked development
record for save/reload, large-payload and blind-review test evidence.

September 15 UTC (September 14 local) latest: [people-first Tracking release](deploy/digitalocean/production-people184-20260915.md)
records `dcb8064af9f521d408974aa328da36d3393d533c` on all eight roles and
the signed replacement channel. Live Admin directory, search and per-user
networks/activity verified. Collection/viewing permissions are unchanged; no
migration, configuration, image or capacity change. 177/187 follow-up fixes are
not included in this release.

September 14 earlier: [API coverage rejection release](deploy/digitalocean/production-coverage-185-20260914.md)
records release `8a5e84f9348e3f8a4f44eda5b40076acd252cc83` on all eight roles
and the signed replacement channel. Confirmed missing height maps on API orders
now use the shared rejection/refund workflow after expanded-coverage fallback.
The two existing blocked orders were left unchanged for a separate decision.
The people-first Tracking redesign is excluded; existing Tracking/configuration,
image and autoscale capacity are unchanged. No database migration was required.

September 14 earlier: [staff Tracking production record](deploy/digitalocean/production-tracking-20260914.md)
records release `b976d07a3830c26e3e4fe7e7f75057c9f14f1ad3` on all eight
roles and the signed replacement channel. Tracking is enabled for all active
authenticated staff; viewing is restricted to internal Admins and explicit grants.
The replacement overlay includes its non-secret configuration. Live Admin UI,
collection and runtime checks passed. Existing PHP memory failures are tracked
separately in 1M8-187, not fixed by this release. Image/capacity remain unchanged.

September 14 earlier: [production promotion record](deploy/digitalocean/production-promotion-20260914.md)
records release `678cc85b8f13325e0b0142c9b7f65b646881c1ee` across all eight
roles and the signed replacement channel. Image 244899309 and autoscale 6–7
are unchanged. This release includes 176/177/178/182/183/185/186. Read the
expanded pricing-configuration rollback constraint before reverting code.

September 10: [production promotion record](deploy/digitalocean/production-promotion-20260910.md)
records production release `e35b8847eb42d390ba01d734f4b32bb5abe5611c`, signed
replacement image `244899309`, new web inventory, reboot/signature rehearsal and
runtime verification. The old six web hosts have been replaced. Current autoscale
range is 6–7 while retaining ten database connections of planning headroom;
the earlier 6–8 limit and launch IPs below are historical. Consult the promotion
record before changing capacity or rolling back.

September 9 live-incident follow-up: [503 and staff-page recovery](deploy/digitalocean/incident-20260909-503.md)
records the editor session-lock repair, PHP capacity adjustment, and production
readiness environment-file override. Preserve these during subsequent releases.

September 9 follow-up: see [bug-fix releases and verification](deploy/digitalocean/releases-20260909.md), including the unresolved autoscale replacement-code risk. The launch release below is historical, not the current active code.

September 9 capacity/release follow-up: [replacement release delivery](deploy/digitalocean/REPLACEMENT_RELEASES.md)
records the live database audit and the prepared signed private release channel.
The new production web activation guard requires the published channel to match
the staged artifact. This is prepared code, not an activated bootstrap: do not
declare 1M8-173 resolved or use old activation-script copies to bypass the guard.
One-time signing-key/image provisioning and real new-node rehearsal were
completed in the September 10 promotion record.

## Start here

- Before any production release from canonical after `aff309c4`, read the config library gate at the top of this file.
- Develop locally, test in isolated development, then promote the exact tested release to production when authorized.
- Routine releases change code. They do not repeat the customer-data migration, archive integrity scan, or DNS cutover.
- Production is **https://app.1m8.ai**: `/portal/` for customers and `/measure/internal/` for technicians.
- The former `prerelease.1m8.ai` candidate became production. It is **not a sandbox**; its data is now live production data. Its former HTTPS certificate was replaced on port 443 by the app certificate. Use the production hostname.
- `dev.1m8.ai` is the separate development environment. Verify its current inventory, data isolation, and outbound restrictions before testing.
- The SSH alias `dev-sync-droplet` is a separate development/jump host, not the production cluster or the entire development environment.
- Migration is complete: all 11 frozen SQLite databases passed full integrity checks with zero errors. Production has new writes. Never rerun imports or reconcile live records against frozen source counts during a code deployment.

## Canonical source and release baseline

CI, release installation, activation, and verification scripts exist. A fully verified single-command fleet deployment pipeline does **not** yet exist.

The active combined source is `C:/Users/jackh/Code/2026/FirstMate Platform` on
`codex/consolidated-firstmeasure-20260923`. See [the consolidation record](docs/canonical-checkout.md)
for lineage, dirty-work recovery and verification. Original worktrees are retained
as recovery references. Always recheck live source before a release; immutable
release identity and content verification take precedence over historical notes.

## The workflow

1. **Inspect and branch.** Read applicable instructions, inspect Git status, preserve unrelated changes, and identify the affected roles. Use a `codex/` branch unless the user specifies otherwise.
2. **Develop locally.** Use `./start-local.ps1` and `./stop-local.ps1`. Default web address: `http://127.0.0.1:8021`; API: `http://127.0.0.1:3111/v1`. Machine-specific paths are in ignored `local-stack.config.json`. See [README.md](README.md) and `deploy/local-cluster/compose.yml`.
3. **Test the change.** Run appropriate tests and exercise the affected workflow. `.github/workflows/ci.yml` runs smoke and PostgreSQL integration suites. Read current `public/v1/package.json` for commands. A health endpoint does not prove checkout, email, or PDF correctness.
4. **Test in development.** Submit the exact version to the dev push router (`node tools/dev-push/submit.mjs --wait`); it runs on isolated development with development data and provider settings. Keep its databases, storage, credentials, and sessions separate from production. Do not use the former prerelease environment as development.
5. **Prepare the release.** Record commit/release ID, changed roles, dependencies, database/configuration changes, validation, and rollback steps. Confirm the bundle includes PHP/editor assets as well as Node code. Keep secrets and runtime data out of source bundles.
6. **Activate within the user's authorization.** If production deployment is not authorized, finish preparation and present the concrete tested release first. Do not ask again when the session already authorizes it. Coordinate roles, database compatibility, and the autoscale template. A release that changes nothing Node runs or reads (most editor, portal PHP and record-only releases) takes the [fast path](#production-run-fast-path-no-node-change): no Node restart and no compatibility gate.
7. **Verify and record.** Verify release identity, actual process configuration, affected workflows, errors, and jobs. Record the outcome and limitations. Do not send test messages or create charges without authorization.

Typical instruction: “Fix this locally and deploy to development for testing; hold production.” After testing: “Deploy that tested release to production and verify it.” Codex handles the individual hosts.

## Architecture and inventory

Historical inventory below must be reverified. Web IPs change when the pool replaces nodes.

| Component | Launch baseline | Responsibility |
| --- | --- | --- |
| Web pool | Six 8-vCPU / 16-GB nodes; minimum 6, maximum 8 | Customer web/API traffic; 8 Node HTTP workers per node |
| Background worker | `146.190.169.59`, 16 vCPU / 32 GB | 8 job slots; PDFs, delivery, background jobs |
| Compatibility | `144.126.222.110`, private `10.124.0.9` | Internal/PHP editor, remaining stateful legacy services, sole platform heartbeat owner |
| Managed PostgreSQL | Database `firstmeasure`, production environment | Shared application data, queues and leases |
| Spaces | Production bucket/prefix from runtime configuration | Shared project artifacts |
| Load balancer | `24.144.68.104`, IPv6 `2604:a880:4:1d0:0:3:62d7:1000` | Public HTTPS and ready-node routing |
| Old frozen source | `64.23.235.5` | Preserved migration source, not active production |

Pool ID: `e1445028-df68-42ed-af43-6c24b16cddf0`.
Load balancer ID: `bb1ffcae-8b3d-448e-b5c0-e98e6b1da41b`.
Image at cutover: `244502867`, plus production bootstrap and browser/code repairs. The image alone is not the complete final configuration.

| Web droplet ID | Public IPv4 at cutover |
| --- | --- |
| 598678504 | 159.223.207.210 |
| 598678505 | 147.182.196.155 |
| 598678506 | 209.38.141.35 |
| 598678507 | 165.232.144.109 |
| 598678508 | 24.199.113.228 |
| 598678509 | 134.199.216.71 |

Services are `firstmeasure-web`, `firstmeasure-worker`, and `firstmeasure-legacy`. Compatibility is not named `firstmeasure-legacy-node`.

Web autoscaling does not increase worker, database, or compatibility capacity. PostgreSQL's launch connection limit was 100, with a planned usable budget of 87. Web pools were capped at 1 connection per Node process; worker/compatibility pools at 4. Recalculate demand before adding processes or overlapping fleets. The successful 6-to-8-to-6 scaling test covered synthetic read/PDF traffic, not every concurrent editing/ordering scenario.

## Access and configuration

Use the existing local SSH configuration. Never print, copy, upload, or transmit private SSH keys.

```powershell
ssh -n -T -J dev-sync-droplet -o BatchMode=yes -o UpdateHostKeys=no -o ConnectTimeout=15 -i C:/Users/jackh/.ssh/id_ed25519_firstmeasure_cluster_v2 root@144.126.222.110 'systemctl is-active firstmeasure-legacy'
```

Omit `-n` when piping a script to stdin. Use literal PowerShell here-strings or properly quoted scripts; never interpolate secrets into command text. The jump host normally uses account `dev` and project directory `/home/dev/code`. A request to sync files does not imply deletion or mirroring.

Verify new web IPs against DigitalOcean inventory before accepting new host keys. Do not disable host-key verification. The old source was administered through DigitalOcean's root browser console; do not assume cluster SSH access to it.

Runtime files live under `/etc/firstmeasure`. Inspect `systemctl show SERVICE -p EnvironmentFiles -p DropInPaths` for precedence, then verify the actual process. Do not dump full environments, provider JSON, credential-bearing NGINX configurations, or customer sessions.

- Shared overlay: `/etc/firstmeasure/production-cutover.env`.
- Provider file: `/etc/firstmeasure/provider-keys.json`; verify effective `PROVIDER_KEYS_PATH` and service-user permissions.
- Historical filenames `preproduction-runtime.env`, `preproduction-worker.env`, and `preproduction-compatibility.env` now configure production roles. Their names do not establish environment safety.
- Web bootstrap fetches the shared overlay privately from `http://10.124.0.9/__firstmeasure_bootstrap_20260908/production.env`, using Host `firstmeasure-production-bootstrap.internal`, VPC restrictions, and existing `x-firstmeasure-legacy-proxy` authentication. Never expose this endpoint publicly or print its response. Worker HTTP access was blocked; do not widen access merely to copy configuration.
- Keep credential locations and validation outcomes in documentation, never values.

## Release installation and rollout

Read [deploy/digitalocean/README.md](deploy/digitalocean/README.md) and the actual scripts. The following are building blocks, not a complete fleet deployment:

```bash
sudo bash deploy/digitalocean/install-release.sh COMMIT_SHA /path/to/release-source
sudo bash /opt/firstmeasure/releases/COMMIT_SHA/deploy/digitalocean/activate-release.sh COMMIT_SHA firstmeasure-web.service
```

These arguments are placeholders. Installation refuses a dirty Git checkout and requires its HEAD to match the release ID. Non-Git source bundles exclude credentials, dependencies, builds, and runtime storage. Installation runs dependency installation, type checking, build, and dependency pruning into a new directory without activation.

Activation switches `current`, restarts the selected service, and checks readiness. Compatibility (`firstmeasure-legacy`) is not restarted when its running cluster primary can [replace its workers one at a time](#compatibility-rolling-replace-instead-of-a-restart). Failure triggers an attempt to restore the previous symlink and restart it. Verify recovery actually succeeds: this is not a database or fleet-wide transaction. Worker readiness uses its ready log message. Web/compatibility verification must use the actual listener; the default loopback port 3101 check may not suit every compatibility configuration.

Stage web releases first. Drain/withdraw one node, activate it, verify readiness and application behavior, confirm load-balancer reentry, then continue. Keep sufficient healthy capacity. Do not restart all six together. Worker changes must allow jobs to finish or safely relinquish leases. Compatibility changes can briefly interrupt internal/PHP features while web nodes remain available.

**Update the autoscale image/template/bootstrap to the intended release as well.** Otherwise new nodes can reintroduce old code. Pool configuration changes can replace the fleet and overlap old/new nodes; inspect the behavior and connection budget first. When changing template/image behavior, verify a newly provisioned node, not only a patched existing host.

Run database migrations once through a controlled process. Use additive/backward-compatible changes while old/new code coexist. Normal `POSTGRES_AUTO_MIGRATE` should remain false; web images must not contain database administrator credentials. Destructive schema changes need a separate data recovery plan.

## Production run fast path (no Node change)

Since FM-388 (2026-11-11). Every full production run restarts Node on compatibility, the worker and the six
web nodes, and waits at the compatibility gate (legacy-action under about 420 a minute and load under 10) because
restarting both compatibility Node workers at once is what overloads it (FM-335). A release whose Node side is
byte-identical to what Node is running does not need any of that: activate it by switching `current` and
reloading PHP-FPM. NGINX and PHP read through `current` on every request; Node keeps running the code it would
restart into.

**What counts as Node's side.** Node resolves its release directory once, at start (systemd's
`WorkingDirectory` and module paths are real paths), and keeps reading files from there: not only
`public/v1/dist` and its dependencies, but the PDF runtime's editor scripts (`pdf.js`, `pdf_standalone.js`,
`exterior_*.js`, `editor_scripts/vendor/`), libraries, fonts, portal landing pages and the solar key in
`editor.php`. So `deploy/digitalocean/release-node-fingerprint.py` treats every file of a release as Node's
except what only NGINX and PHP-FPM serve (`public/measure/internal/`, `public/portal/`, `deploy/`), minus the
files Node reads there; an unknown file always means the full procedure. It also refuses when the release's
own `public/v1` sources read another file under those folders. Comparing only `dist` is not enough: the
FM-378/379/380 batch had an identical server and changed `pdf.js`, which the worker's PDF renders load
through Node. A release that needs an environment, `/etc`, NGINX, database or provider change is never
fast path, whatever the fingerprint says.

**Decide** before the compatibility gate, from the archives:
`python3 deploy/digitalocean/release-node-fingerprint.py compare <rollback target archive> <new archive>`.
Exit 0 is the fast path; exit 3 is the full procedure and lists the Node files that changed. Record the
output (server, dependencies, configuration, changed files) in the plan and the release record.

**Run** (driver: `deploy/digitalocean/release-tooling-20261029/fastpath/fastpath.sh` on branch
`codex/prod-release-tooling-20261029`, from the run's folder):

1. Build, fetch, install on compatibility and the worker, publish the signed web channel and install on the
   web nodes exactly as for a full release. Nothing is activated yet; new pool nodes boot the new archive,
   whose Node side is the same.
2. Copy `release-node-fingerprint.py` and `switch-release-files.py` to `/root/fm-fastpath/` on all eight hosts
   and run `switch-release-files.py --check NEW OLD` on each. It compares the new release with the directory
   each running Node service actually started in (`/proc/<pid>/cwd`, which can be older than `current` after
   an earlier fast path; for a cluster, its workers', which a rolling replace starts in a newer release than
   the primary's). Any refusal: full procedure for the whole release, nothing switched.
3. Switch with `switch-release-files.py NEW OLD`: compatibility first (it serves `/measure/internal/` to every
   web node), then the web nodes one at a time, then the worker. No load balancer withdrawal, no job wait,
   no gate. Each host switches `current`, reloads PHP-FPM, then checks that no Node service restarted, that
   Node is ready on 3101, that NGINX serves every changed static file with the new bytes and that a PHP page
   answers; on any failure it switches itself back and reloads again.
4. Verify: `current` on all eight hosts; readiness 10/10 (it keeps reporting the release Node started in,
   because Node did not restart; a pool node that boots later reports the new one); sha256 over HTTPS of every
   changed static file from `https://app.1m8.ai`, 12 requests each so the load balancer spreads them over the
   web nodes; then the plan's own checks.
5. Watch 5xx for at least 10 minutes: every host's NGINX against the 30 minutes before (`rates.py`), and
   compatibility's Node 500s, watchdog kills and pool timeouts (Node did not restart, so they should stay at
   baseline).
6. Rollback is the same switch back (`switch-release-files.py OLD NEW` in the same order) and republishing
   the channel with the rollback target's archive. Nothing restarts.

PHP-FPM reload: production keeps PHP-FPM's default `process_control_timeout = 0`, so a reload, like the
restart `activate-release.sh` does, can end PHP requests in flight at that moment. Never delete the release
directory a running Node started in (`readlink /proc/<MainPID>/cwd`), and treat a fast-path host's next Node
restart (the next full release, a reboot) as starting `current`. Tests: `tests/release-fast-path.test.mjs`,
`tests/release-node-readers.test.mjs` (the second fails on canonical when server code starts reading another
file under those folders).

## Compatibility: rolling replace instead of a restart

Since FM-389 (2026-11-11). Compatibility is one 2 vCPU host whose `firstmeasure-legacy` runs a cluster primary
and two HTTP workers, and serves every `/v1/internal/legacy-action` the web nodes forward. Restarting it stops
both workers at once; requests pile up, the new workers start cold into the backlog, exhaust the database pool
and stall past the cluster watchdog, which SIGKILLs them (FM-335's first run rolled back; FM-380 had 203 500s
and 3 kills). That is why full runs wait at the compatibility gate.

**How it works.** SIGHUP to the primary (`systemctl kill --kill-whom=main --signal=SIGHUP firstmeasure-legacy`;
`systemctl reload` once the host's unit has the repository's `ExecReload`) replaces the workers one at a time from the
release `current` points at now: the primary forks a worker from that directory (real path, with its
`release.env`), which opens its database connections and runs readiness once before it listens; when it is
ready the primary retires an old worker (it stops getting new connections, answers what is still on its
kept-alive connections with `Connection: close`, then exits) and waits for it to exit before the next. If a new
worker fails to start, the replace stops, the remaining workers keep the release they run and the slot is
refilled from it. The primary itself keeps running the code it started with, and the systemd main PID does
not change. Logs: `v1 HTTP cluster rolling replace started|complete|failed`, `v1 HTTP worker slot N replaced`.

**When activation uses it.** `activate-release.sh <id> firstmeasure-legacy.service` sends the SIGHUP, waits for
`rolling replace complete: release=<id>`, checks readiness answers with the new `release_id`, then reloads
PHP-FPM; it prints `(rolling replace)`. It restarts instead, as before, printing `(restart)`, when the running
primary's `dist/src/server.js` (`/proc/<MainPID>/cwd`) lacks rolling replace (the first release with FM-389)
or differs from the new release's (a change to the primary), when the service is not a running cluster, or
with `FIRSTMEASURE_LEGACY_ACTIVATION=restart`. A failed replace switches `current` back and replaces the
workers back the same way; a restart is the last resort. The release a primary started in must stay installed
(`readlink /proc/<MainPID>/cwd`), like any directory a running Node started in.

**The gate stays for now.** Lower or remove the compatibility gate only after a production release
activated with `(rolling replace)` shows no watchdog kills and no 500 burst (`release.sh`'s 20 s check, the
journal's `HTTP worker .* exited|missed`, `rates.py`), and record that here. Tests:
`public/v1/tests/server-rolling-replace.test.mjs`, `public/v1/tests/server-cluster-drain.test.mjs`,
`tests/release-legacy-rolling-activation.test.mjs`.

## Production fixes future releases must preserve

### Browser and PDF runtime

Chromium is needed on web, worker, and compatibility hosts: instant PDFs can render inline on web nodes. Use `deploy/digitalocean/install-pdf-browser.sh` with the deployed Playwright dependency's browser revision, OS dependencies, and fonts. Verify under the real service account, supplementary groups, and service restrictions.

At launch, the browser was `chromium_headless_shell-1217` under `/opt/firstmeasure/browsers`, with `/usr/bin/chromium` pointing at its executable. Derive future revisions from the dependency lock rather than hardcoding this forever.

Preserve the `instant_pdf.ts` browser-context fix: the logo calculation inside `page.evaluate` uses `payload.layout.logoHeight`, not Node-only `REPORT_LOGO_HEIGHT_PX`. Preserve the deployed job lease/renewal/completion logic when reconciling source; older worktrees had older interfaces.

Worker `FIRSTMEASURE_PDF_RUNTIME_BASE_URL` is `https://app.1m8.ai/v1/firstmeasure/pdf-runtime`. This is an asset base, not an index/health endpoint. Validate it through native main/summary rendering.

### Worker and scheduled processing

Production worker: `FIRSTMEASURE_JOB_WORKERS=8`, empty `FIRSTMEASURE_JOB_TYPES` (all registered types), `EMAIL_OUTBOUND_DISABLED=0`, `PLATFORM_HEARTBEAT_DISABLED=1`.

Historical `zz-pdf-preview.conf` still loads `/etc/firstmeasure/pdf-preview.env` LAST. It now contains those production values and the app PDF URL. Preserve or deliberately consolidate it. Editing an earlier file alone may not affect the running setting. Do not restore the old PDF-only one-slot hold.

Exactly one heartbeat owner: compatibility `firstmeasure-legacy`. Its `zz-production-heartbeat.conf` loads `/etc/firstmeasure/production-heartbeat.env` with disabled flag `0`. Shared web bootstrap retains disabled flag `1` so scheduled work does not multiply with web nodes.

### Postmark credential and delivery status

The copied credential initially existed only in migration data, not the runtime lookup path. This caused a real failed send despite the migration email hold being removed.

Production now has `POSTMARK_SERVER_TOKEN` in the shared overlay and a fallback file at `/opt/firstmeasure/current/public/v1/storage/secrets/pm_server_token.txt`, readable by the service account. When changing `current`, preserve effective credential access through the external environment or securely provision the fallback. Never rely on a file that exists only inside the old release, or include secrets in source/public artifacts.

Live Postmark authentication and a real requested resend succeeded. Normal business release windows still apply. A completed `report.delivery` job may mean it scheduled a held report, not that it sent an email. Inspect `delivery.email_state.report_email.sent_ok`, provider result/message ID, and `report_sent_at`. Do not retry an accepted send without authorization.

### Stripe and PHP HTTPS forwarding

All eight production roles were verified with live mode and credentials matching the frozen source. Stripe read-only authentication and both configured prices returned live/active results. No real payment was created during this audit.

The live webhook includes `https://app.1m8.ai/measure/internal/server.php`, forwarding to Node's `/v1/platform/stripe-webhook-proxy`.

Compatibility NGINX must preserve HTTPS for PHP behind the load balancer. The deployed fix maps `$http_x_forwarded_proto` to `$fm_forwarded_https` (`https` to `on`, default `$https`) and sets `fastcgi_param HTTPS $fm_forwarded_https` after the FastCGI parameters include. Without it, the bridge called HTTP, received a redirect, and failed. The public negative-signature probe now returns HTTP 400 `Invalid signature`, proving routing/signature rejection, not a full payment test.

Preserve the compatibility PHP app API map: `$fm_preview_php_platform_base` maps `app.1m8.ai` to `https://app.1m8.ai/v1/platform`. Web proxies preserve original `X-Forwarded-Proto`. Do not replace deployed configuration with old loopback-only templates.

### Other provider/configuration checks

Google/Gemini and internal API keys resolved under the actual service user on all eight hosts; Telnyx, Meta, and Statsig credential variables were present. Presence does not prove every external operation works. Test the provider affected by a change using an appropriate non-destructive check.

TikTok Events API (FM-351, `public/v1/platform/tiktok-events.ts`): `TIKTOK_EVENTS_ACCESS_TOKEN` belongs in the shared overlay `/etc/firstmeasure/production-cutover.env` on compatibility (which is also what new web nodes fetch at boot) and on every current web node. The worker needs none: it neither fulfils Stripe checkouts nor drains the TikTok outbox. Without the token a paid checkout records `tiktok_events: skipped / missing_access_token` and is never sent later. **Never** set `TIKTOK_EVENTS_TEST_EVENT_CODE` on production: it turns live purchases into Test Events. The token must be one plain `KEY=value` line with no spaces, or web bootstrap refuses the whole overlay and new nodes fail to start. Verify in the process environment, then in `tiktok_events_log` (`status: delivered`, TikTok `code: 0`) after the next real paid checkout.

Resources "Save Frame" decodes video frames on the PHP hosts with ffmpeg (`public/measure/internal/_resource_frames.php`). The development web, pool and compatibility hosts have the distribution `ffmpeg` package (installed 2026-10-19); production PHP hosts need it before this feature ships there. Without it a frame save fails with a clear message.

Repository NGINX/systemd examples may predate these repairs. Reconcile hostname maps, TLS forwarding, secret permissions, browser provisioning, private routing, and configuration precedence before replacing live configuration.

## Verification, rollback, and DNS

Verify the intended release, process configuration, ready-node count, and affected workflow. For broad releases include authenticated customer/staff access, authorized representative save/submit behavior, native PDFs, queues, providers, and public Stripe routing. A login page returning 200 does not prove authenticated login; credential presence does not prove a transaction.

Keep the previous code release. Code rollback requires database compatibility and does not reverse migrations, email, charges, or edits. The frozen old server is not a lossless rollback target after new production writes. Preserve/reconcile those writes before any return to it; never automatically restart its writers or rerun imports.

Routine code releases leave DNS alone. The app subdomain is delegated to DigitalOcean; the parent `1m8.ai` is now a DigitalOcean zone too (nameservers `ns1-3.digitalocean.com`, checked 2026-10-27; it was at GoDaddy). App A/AAAA point to the load balancer, TTL 600. Managed certificate `app-1m8-ai-production-20260908` serves HTTPS443. An app certificate also remained on staging port 444; that is not the normal user endpoint.

## Recovery and evidence

Private chronological handoff: `C:\Users\jackh\.codex\recovery\firstmeasure-20260907\CURRENT-STATE.md`. Read newest entries first. Older migration documents contain superseded candidate/hold/pending-scan states. The recovery directory includes bootstrap and targeted repair/audit scripts; review before running, because some are one-time mutations.

Compatibility evidence under `/var/lib/firstmeasure-migration/final-20260908/`:

- `validation-readiness-current.json`: completed cutover and validation.
- `sqlite-validation-status`: `SQLITE_VALIDATED`; `sqlite-validation-private.json`: all 11 passed. Avoid printing private paths/customer records.
- `post-cutover-provider-audit.json`: live provider audit, also on other hosts.
- `lawndale-email-repair-validation.json`: accepted requested resend; do not replay.
- Private configuration archives and before-change backups: inspect selectively, never dump.

Worker `/var/cache/firstmeasure/production-pdf-runtime-validation.json` records native main/summary rendering through the production domain without application writes.

The `watch-firstmeasure-pre-sync` automation was paused after scan success. That completed watcher is not an ongoing production incident monitor. If monitoring is requested, define its checks, schedule, and notifications explicitly.

For subsequent deployments, update this guide or a linked release record with release/template IDs, configuration changes, verification, and outstanding work. Do not record secrets or customer data.

October 6 assistant widgets: [Widget-owned cards and floating close controls](deploy/digitalocean/development-assistant-widget-chrome-20261006.md) records the shared presentation change and browser/development verification.

October 6 widget refresh: [Visible instances, custom refresh and reload fallback](deploy/digitalocean/development-widget-refresh-20261006.md) records agent refresh tools, duplicate prevention, animated widgets and development validation.

October 7 organization structure: [Departments and division-scoped access](deploy/digitalocean/development-departments-20261007.md) records release `57ab1bb4`, the cross-app permission and filtering integrations, isolated-source validation, and the four-role development rollout.

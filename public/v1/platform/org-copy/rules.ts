/**
 * Clone rules: what copying an organization does with every store (docs/architecture/signup-journey.md, "Copying an
 * organization"). Data, read by `copy.ts` and checked by `tests/org-copy-rules.test.ts`: every table the code creates and
 * every document collection has exactly one rule, and a copy refuses to run while the database holds a table or the
 * source holds a collection with none, so a new store is never missed in silence.
 *
 * - `copy`: the organization's rows are copied exactly. The copy finds the organization column itself
 *   (organization_id, org_id, owner_org_id) or uses `where` (`:org` is the source organization). Every id in a column
 *   that is a key of the whole table (not of one organization) gets a fresh value, and every reference to it anywhere in
 *   the copy is rewritten with the same mapping, as is the organization id; `fresh` names more columns to treat so (a
 *   column of a key that spans several columns). `then` names a step for rows that hold more
 *   than plain data (revision chains, signing ledger, stored objects).
 *   `settle` is for a table that is both history and a queue: a row still waiting to run or send in the source (its
 *   `column` holds one of `open`) arrives in the copy finished (`to`), with the `set` columns written (`:source` is
 *   the source organization's id), so the copy shows what its source had and runs or sends none of it again.
 * - `skip`: not copied, with the reason: credentials, sessions, tokens, provider and processor state, live state,
 *   pending deliveries, usage and billing, recordings of people. Rows with an organization column are still removed
 *   when a copy is deleted.
 * - `unsupported`: the copy stops if the source has rows here (with the reason); nothing a demo company has.
 * - `global`: platform-wide; it holds no organization's rows.
 */

export type Settle = { column: string; open: string[]; to: string; set?: Record<string, string | null> };

export type TableRule =
  | { copy: "copy"; where?: string; then?: "document_revisions" | "document_revision_heads" | "signing_ledger"; fresh?: string[]; settle?: Settle; note?: string }
  | { copy: "skip"; why: string }
  | { copy: "unsupported"; why: string; where?: string }
  | { copy: "global"; why: string };

export type CollectionRule =
  | { copy: "copy"; fresh?: string[]; only?: string; note?: string }
  | { copy: "skip"; why: string };

const copy = (note?: string): TableRule => ({ copy: "copy", ...(note ? { note } : {}) });
const group = <R>(rule: R, names: string[]) => Object.fromEntries(names.map((name) => [name, rule]));

const WHY = {
  credentials: "Credentials and keys are never copied; the copy has its own logins.",
  sessions: "Sessions, presence and live connections belong to the people using the source.",
  tokens: "Links and tokens given to outside people open the source; the copy makes its own when it shares something.",
  provider: "Provider and processor state (phone numbers, messaging registration, email tenants, voice resources, connected accounts) belongs to the source's real accounts.",
  pending: "Work queued to run or deliver (outboxes, jobs, wakeups, schedules) would run again from the copy.",
  usage: "Usage, billing and AI cost records are the source's own accounting.",
  replay: "Session recordings are of people using the source.",
  live: "Live calls, huddles and their signalling exist only while they run.",
  cache: "A cache or derived index; the copy builds its own.",
  audit: "An audit of what happened to the source stays with the source."
};

export const TABLE_RULES: Record<string, TableRule> = {
  // The platform's own records. platform_documents goes collection by collection (COLLECTION_RULES).
  platform_organizations: { copy: "copy", where: "id = :org", note: "The organization record, with the new id; the launch then names it." },
  platform_documents: copy("Collection by collection, by COLLECTION_RULES."),
  platform_branch_modules: copy(),
  platform_media: copy("Each item's stored files are copied with it (media objects)."),
  platform_media_markup: copy(),
  platform_media_embeddings: copy(),
  platform_identities: { copy: "copy", where: "document->'memberships' @> jsonb_build_array(jsonb_build_object('organization_id', :org::text))", note: "Every person gets a new login: a new id and email, no password anyone knows (the owner's is the launch's), no phone, and only this organization's membership." },
  api_access_connections: { copy: "skip", why: "API connections are a person's keys (docs/architecture/api-access.md); a copy starts with none." },
  ...group({ copy: "skip", why: "OAuth clients, pending authorizations, codes and tokens are how outside apps reach the source's API connections (api-access/oauth.ts); a copy starts with none." } as TableRule, ["api_oauth_clients", "api_oauth_requests", "api_oauth_codes", "api_oauth_tokens"]),
  api_access_org_policy: { copy: "skip", why: "Restricted operations FirstMate staff opened for this organization; a copy starts with the default policy." },
  platform_lookups: { copy: "skip", why: "An index of the organization's own records (links, processor accounts, lead addresses); the copy's is built from its records once they are written." },
  platform_schedule_events: { copy: "skip", why: "An index of the events in the organization's projects and calendar; the copy's is built from its records once they are written." },
  platform_schedule_event_resources: { copy: "skip", why: "Part of the schedule event index; built with it." },
  platform_list_state: { copy: "skip", why: "Says an organization's list keys are written; the copy's first list read writes its own." },
  platform_list_stale: { copy: "skip", why: "Documents whose list keys wait to be rewritten in the source; the copy writes its own." },
  document_signing_leases: { copy: "skip", why: "Who is working on a document right now in the source; nothing is in progress in a copy." },
  platform_sessions: { copy: "skip", why: WHY.sessions },
  platform_control_documents: { copy: "copy", where: "namespace = 'configuration' AND id = :rollout", note: "Only the organization's own rollout audience (platform_rollout_<hash of org>)." },
  platform_registration_locks: { copy: "global", why: "Short locks while an email registers." },
  platform_sql_schemas: { copy: "global", why: "Which store schemas are installed." },
  weather_days: { copy: "global", why: "Public weather data, the same for every company (docs/architecture/weather.md)." },
  weather_hail_tiles: { copy: "global", why: "Public weather data, the same for every company (docs/architecture/weather.md)." },
  weather_storm_reports: { copy: "global", why: "Public weather data, the same for every company (docs/architecture/weather.md)." },
  weather_warnings: { copy: "global", why: "Public weather data, the same for every company (docs/architecture/weather.md)." },
  weather_forecasts: { copy: "global", why: "Public weather data, the same for every company (docs/architecture/weather.md)." },
  weather_storm_alerts: { copy: "skip", why: "Which storms the source was told about (weather/alerts.ts); a copy is told about the next one." },
  schedule_change_sets: { copy: "skip", why: "Plans the assistant is waiting on a yes for, and the undo of saved schedule changes (scheduling/changes.ts): both name one person's conversation in the original organization." },
  platform_cache_versions: { copy: "global", why: "The company cache's version counter per organization (platform/company-cache.ts): triggers on the cached tables make the copy's own row as it writes." },
  org_copy_jobs: { copy: "global", why: "The copier's own plan and status for each copy being made (removed with the copy)." },
  org_copy_done: { copy: "global", why: "The copier's checkpoints: which chunks of a copy are written (removed with the copy)." },
  firstmeasure_claim_rate_limits: { copy: "global", why: "Claim attempts per login identity; no organization's rows." },
  // Tables left in development databases by retired code: nothing creates or reads them now.
  guided_copy: { copy: "global", why: "Retired development table: guided copy moved into the config library (guided-experiences/dev.ts)." },
  guided_copy_history: { copy: "global", why: "Retired development table: guided copy history moved into the config library." },
  compensation_profiles: { copy: "skip", why: "Retired table no current code creates or reads; pay is pay rules and pay sheets now." },
  platform_worker_tasks: { copy: "global", why: "The worker's task schedule." },
  platform_realtime_events: { copy: "skip", why: "The source's live event stream; the copy starts its own." },
  platform_realtime_heads: { copy: "skip", why: "The source's live event stream; the copy starts its own." },
  platform_view_presence: { copy: "skip", why: WHY.sessions },
  platform_presence_activity: { copy: "skip", why: WHY.sessions },
  ...group(copy("How presentations were shown and what came of it (docs/architecture/presentation-visuals.md)."), ["presentation_activity_sittings", "presentation_activity_customers", "presentation_activity_totals"]),
  ...group({ copy: "skip", why: "What pages sent about a presentation, event by event, kept for a limited time; the copy has the sittings and totals made from it." }, ["presentation_activity_batches", "presentation_activity_dirty"]),
  product_requests: { copy: "skip", why: "What the source asked FirstMate for (docs/architecture/product-requests.md); a copy asked for nothing, and copying would count the same request as another company's." },
  ...group({ copy: "skip", why: "How FirstMate staff sort requests across every organization, and their access keys; no organization's data." }, ["product_request_topics", "product_request_events", "product_request_keys"]),
  platform_ai_usage_events: { copy: "skip", why: WHY.usage },
  platform_media_index_state: { copy: "global", why: "Where the photo search indexer is up to, for every organization." },
  platform_slot_overlays: copy(),
  platform_slot_overlay_revisions: copy(),
  app_shared_documents: { copy: "copy", where: "namespace NOT IN ('gmail', 'canvassing') AND (scope = :org OR scope LIKE :org || ':%' OR id LIKE '%' || :org || '%')", note: "Shared app documents scoped to the organization (CRM, its price book). Gmail mailboxes are the people's own; the old canvassing pins are not copied (GP-640: a copy starts canvassing empty)." },

  // Document history and signing.
  document_revisions: { copy: "copy", then: "document_revisions", note: "Each payload is rewritten with the copy's ids and every checksum recomputed over the rebuilt state, so the chain verifies." },
  document_revision_heads: { copy: "copy", then: "document_revision_heads" },
  document_collab_log: copy(),
  document_collab_presence: { copy: "skip", why: WHY.sessions },
  document_signing_packages: copy("The sealed PDFs are media and are copied byte for byte, so their seals still verify."),
  document_signing_receipts: { copy: "copy", where: "package_id IN (SELECT id FROM document_signing_packages WHERE organization_id = :org)" },
  document_signing_ledger: { copy: "copy", then: "signing_ledger", note: "One hash chain across every organization: the copy's entries are appended to its head, under the ledger's lock, not copied in place." },
  document_signing_invitations: { copy: "skip", why: WHY.tokens },
  document_signing_outbox: { copy: "skip", why: WHY.pending },
  document_signing_settings: { copy: "global", why: "The development seal authority." },

  // Work, scopes, automations, history.
  ...group(copy(), ["work_plans", "work_nodes", "work_events", "work_automation_executions", "scope_templates", "scope_template_versions", "config_versions", "organization_scope_settings", "automation_cron_state", "scope_agent_threads", "scope_agent_messages", "project_changes", "generation_runs", "flow_versions", "flow_heads", "flow_runs", "flow_run_events", "publication_action_receipts", "publication_binding_captures", "lead_deliveries", "guided_progress", "guided_events", "signup_journeys", "signup_journey_events", "edit_mode_changesets", "edit_mode_changeset_targets", "edit_mode_drafts", "ui_overlays", "config_library_initial_states"]),
  // The event history is also the automation queue: an event the source had not run yet would run in every copy.
  work_events: { copy: "copy", settle: { column: "status", open: ["pending", "processing"], to: "skipped", set: { error: "Copied from :source: not run in the copy.", lease_owner: null, lease_until: null } },
    note: "Events waiting or being processed in the source arrive skipped, so the copy's worker replays nothing; finished, skipped and failed events are copied as they are." },
  work_dependencies: { copy: "copy", where: "node_id IN (SELECT id FROM work_nodes WHERE organization_id = :org)" },

  // People, assignees, workforce, payroll, equipment, training.
  ...group(copy(), ["assignee_base", "assignee_availability", "assignee_type_history", "workforce_configuration", "workforce_access_roles", "workforce_persona_templates", "resource_groups", "resource_group_memberships", "resource_group_membership_history", "resource_group_capabilities", "organization_connections", "organization_connection_branches", "organization_connection_capabilities", "crew_time_shifts", "crew_time_events", "assignee_location_points", "assignee_tracking_status", "assignee_tracking_settings", "crew_checklists", "crew_checklist_items", "pay_definitions", "pay_rule_units", "pay_rule_evidence", "pay_layer_spans", "payroll_settings", "payroll_schedules", "payroll_export_templates", "payroll_ledger_entries", "payroll_batches", "payroll_batch_items", "payroll_allocations", "payroll_artifacts", "equipment_settings", "equipment_categories", "equipment_types", "equipment_yards", "equipment_units", "equipment_meter_entries", "equipment_service_programs", "equipment_work_orders", "training_courses", "training_decks", "training_quizzes", "training_assignments", "training_attempts", "training_progress", "training_unlocks"]),
  payroll_work_outbox: { copy: "skip", why: WHY.pending },
  assignee_time_off: { copy: "skip", why: "Created only so the store's version 4 upgrade can move old time off into assignee_availability; the upgrade drops it in the same step, so it never holds rows." },
  assignee_availability_migrations: { copy: "skip", why: "Which organizations have had their old availability settings moved in; a copy checks its own copied settings again, which finds nothing left to move." },

  // Contacts, CRM, stats.
  ...group(copy(), ["contacts", "contact_points", "contact_branches", "contact_links", "contact_merges", "contact_duplicates", "crm_views", "crm_view_prefs", "crm_source_spend", "crm_results", "crm_call_lists", "crm_call_list_entries", "crm_call_entry_sources", "stats_projects", "stats_sync_state", "stats_views", "stats_events", "stats_agent_threads", "stats_agent_messages"]),
  crm_scheduled_actions: { copy: "skip", why: "Texts, emails and to-dos the source scheduled for its own views; a copy schedules its own, so nothing the source planned is sent from a copy." },
  schedule_actions: { copy: "skip", why: "What the source's scheduled action events run, as the person who planned them; a copy plans its own, so nothing the source planned is sent from a copy." },
  schedule_action_runs: { copy: "skip", why: "Which of the source's action events already ran; a record of sends, not configuration." },
  social_post_drafts: { copy: "skip", why: "A person's private social post draft, naming the source's own social accounts; a copy starts with none." },
  schedule_layer_settings: { copy: "skip", why: "Department limits on schedule layers name the source's own departments; a copy starts with every layer open to its schedule." },
  commerce_property_countries: { copy: "global", why: "A platform-wide cache of property countries keyed by address; it holds no organization's rows." },
  stats_query_cache: { copy: "skip", why: WHY.cache },
  stats_records: { copy: "skip", why: WHY.cache },
  stats_record_state: { copy: "skip", why: WHY.cache },

  // Channels and messages.
  ...group(copy(), ["channels", "channel_members", "messages", "message_revisions", "message_reactions", "message_attachments", "message_translations", "message_mentions", "messages_fts", "saved_items", "channel_read_state", "channel_read_operations", "channel_thread_subscriptions", "channel_attention_items", "channel_scheduled_messages", "channel_message_reminders", "channel_tabs", "channel_resource_folders", "channel_resource_refs", "channel_sidebar_sections", "channel_sidebar_items", "channel_user_preferences", "channel_drafts"]),
  channel_delivery_outbox: { copy: "skip", why: WHY.pending },
  ...group({ copy: "skip", why: WHY.live } as TableRule, ["channel_huddles", "channel_huddle_participants", "channel_huddle_signals", "call_rooms", "call_participants", "call_signals", "call_events", "call_artifacts"]),
  channels_meta: { copy: "global", why: "The store's own settings." },

  // Communications: conversations and calls are copied; the provider accounts behind them are not.
  ...group(copy(), ["communication_conversations", "communication_messages", "communication_events", "communication_sms_consents", "communication_sms_first_notices", "communication_sms_consent_events", "communication_sender_identities", "customer_calls", "customer_call_legs", "customer_call_events", "customer_call_departments", "customer_call_claims", "customer_call_artifacts", "customer_communication_workflow", "customer_communication_read_markers", "comms_agent_threads", "comms_agent_messages", "comms_auto_replies", "comms_templates", "chat_visitors", "chat_conversation_state", "chat_read_state"]),
  // A delivery is found by the provider's message id across every organization (a unique index on provider and that
  // id, on databases that still hold the older index), so the copy's deliveries get new ones.
  communication_deliveries: { copy: "copy", fresh: ["provider_message_id"],
    settle: { column: "status", open: ["queued", "scheduled", "retry_pending", "group_pending", "cancel_pending", "submitting", "cancelling"], to: "failed",
      set: { error_json: '{"code":"copied_not_sent","message":"Copied from :source: not sent from the copy."}', lease_owner: "", lease_until: null, next_attempt_at: null } },
    note: "Provider message ids are unique across organizations. A text still waiting to be sent, scheduled or cancelled in the source arrives failed: the copy's delivery worker would otherwise send it to the customer again." },
  canvassing_doors: { copy: "skip", why: "Canvassing starts empty in a copy (GP-640): a demo company offers the app switched off with no doors in it." },
  canvassing_knocks: { copy: "skip", why: "Knocks belong to the doors, which a copy does not bring (GP-640)." },
  canvassing_territories: { copy: "skip", why: "Territories are drawn over the source's streets; a copy's canvassing starts empty (GP-640)." },
  canvassing_imports: { copy: "skip", why: "Says the source's old pins were read; the copy has none (its old pin documents are not copied)." },
  canvassing_lists: { copy: "skip", why: "Door-knocking lists are the source's leads and people; a copy's canvassing starts empty (GP-640)." },
  canvassing_list_entries: { copy: "skip", why: "The doors on the source's door-knocking lists, which a copy does not bring (GP-640)." },
  assignee_tracking_snaps: { copy: "skip", why: "Road-snapped paths of recorded journeys: a cache the copy fills again when a journey is viewed." },
  ...group({ copy: "skip", why: WHY.provider } as TableRule, ["messaging_organizations", "messaging_phone_number_ownership", "messaging_provider_operations", "sms_compliance_profiles", "email_tenants", "customer_voice_resources", "customer_call_operations", "phone_tracking_sessions", "phone_tracking_call_index", "phone_broadcast_recipients"]),
  ...group({ copy: "skip", why: WHY.usage } as TableRule, ["communication_usage_events", "communication_billing_commitments", "customer_voice_usage", "chat_ai_usage_events", "platform_billing_records", "platform_billing_usage", "platform_billing_sms_reservations"]),
  customer_call_jobs: { copy: "skip", why: WHY.pending },
  chat_widget_keys: { copy: "skip", why: WHY.credentials },
  chat_agent_presence: { copy: "skip", why: WHY.sessions },
  ...group({ copy: "global", why: "Provider webhooks and rate limits, for every organization." } as TableRule, ["communication_webhook_events", "customer_voice_webhooks", "messaging_storage_health", "phone_sms_throttle", "phone_tracking_rate", "phone_tracking_scan"]),
  comms_meta: { copy: "global", why: "The store's own settings." },
  comms_message_fts: { copy: "global", why: "A local (SQLite) search index; on PostgreSQL message search reads the messages." },

  // Assistants and agents: conversations and memories are copied; queued work is not.
  ...group(copy(), ["agent_threads", "agent_messages", "agent_runs", "assistant_memories", "assistant_profiles", "assistant_organization_instructions", "assistant_dashboard_items", "agent_source_analyses", "assistant_threads", "assistant_messages"]),
  ...group({ copy: "skip", why: WHY.pending } as TableRule, ["agent_background_tasks", "agent_wakeup_jobs", "agent_awaits", "agent_schedules"]),
  agent_meta: { copy: "global", why: "The store's own settings." },

  // App Studio: the organization's apps are copied; keys and previews are not.
  ...group(copy(), ["app_studio_apps", "app_studio_blobs", "app_studio_commits", "app_studio_builds", "app_studio_versions", "app_studio_grants", "app_studio_data", "app_studio_threads", "app_studio_turns", "app_studio_events", "app_studio_disclosures"]),
  app_studio_keys: { copy: "skip", why: WHY.credentials },
  app_studio_previews: { copy: "skip", why: "Short-lived previews of an app being written." },
  app_studio_usage: { copy: "skip", why: WHY.usage },

  // Notifications.
  ...group(copy(), ["notification_rules", "notification_rule_outputs", "notification_rule_tombstones", "notification_rule_history", "notification_rule_samples", "notification_personal_configurations", "notification_organization_defaults", "notification_organization_locks", "notification_configuration_history", "notification_occurrences", "notification_recipients"]),
  // A notification the source had not worked out yet would be worked out, and sent, for every copy's people.
  notification_occurrences: { copy: "copy", settle: { column: "state", open: ["pending"], to: "materialized" }, note: "An occurrence not yet turned into recipients in the source arrives as done." },
  notification_recipients: { copy: "copy", settle: { column: "state", open: ["pending", "evaluating"], to: "cancelled", set: { token: "", lease_until: "" } }, note: "A recipient not yet decided in the source arrives cancelled, so nothing is delivered from the copy." },
  ...group({ copy: "skip", why: "Delivered notifications and how they were grouped: what reached the source's people." } as TableRule, ["notification_deliveries", "notification_groups", "notification_group_members"]),

  // Appointments: customer-facing links and holds.
  ...group({ copy: "skip", why: WHY.tokens } as TableRule, ["appointment_confirmations", "appointment_reminders", "appointment_reschedule_sessions", "appointment_slot_holds"]),

  // Integrations, collaboration, offline, setup tests.
  ...group({ copy: "skip", why: "Connections to outside accounts: the copy would sync the source's accounts, and their secrets are never copied." } as TableRule, ["integration_objects", "integration_rows", "integration_runs", "integration_changes", "integration_secrets"]),
  ...group({ copy: "skip", why: "Records shared with another organization, and their tokens: the copy would share the source's work." } as TableRule, ["collaboration_records", "collaboration_audit", "collaboration_outbox", "collaboration_tokens"]),
  offline_idempotency: { copy: "skip", why: "Replay keys of the source's devices." },
  development_setup_tests: { copy: "skip", why: "Development test runs of the source." },

  // Session replay.
  ...group({ copy: "skip", why: WHY.replay } as TableRule, ["session_replay_sessions", "session_replay_pages", "session_replay_chunks", "session_replay_archives", "session_replay_page_paths", "session_replay_blobs", "session_replay_string_counts", "session_replay_org_settings", "replay_ix_sessions", "replay_ix_steps", "replay_ix_screens", "replay_ix_targets", "replay_ix_screen_stats", "replay_ix_target_stats", "replay_ix_transitions"]),
  ...group({ copy: "global", why: "Session replay's platform settings, rules, vocabulary and archiving." } as TableRule, ["session_replay_config", "session_replay_rules", "session_replay_rule_log", "session_replay_vocab_versions", "session_replay_archive_runs", "session_replay_archive_lock", "replay_ix_access_keys"]),

  // Feature flags and the config library.
  feature_flag_audit_orgs: { copy: "skip", why: WHY.audit },
  ...group({ copy: "global", why: "Platform-wide flag console audit and keys." } as TableRule, ["feature_flag_audit", "feature_flag_keys"]),
  ...group({ copy: "global", why: "The platform config library." } as TableRule, ["config_library_heads", "config_library_revisions", "config_library_meta", "config_library_assets", "config_library_keys"]),

  // FirstMeasure orders (measurement reports): keyed by order id across every organization, so the copy's orders get
  // new ids through the one mapping (project links, datasets, report URLs and the manifests all follow), and their
  // files under `projects/<order id>/` are copied to the new ids (ORDER_OBJECTS).
  projects: { copy: "copy", note: "The organization's FirstMeasure orders, with new order ids." },
  project_queue_events: { copy: "copy", where: "project_id IN (SELECT id FROM projects WHERE organization_id = :org)", note: "Each order's queue history." },
  firstmeasure_artifact_catalog: { copy: "copy", where: "project_id IN (SELECT id FROM projects WHERE organization_id = :org)", note: "What each order's file listing holds; the files are copied with it." },
  firstmeasure_import_projects: { copy: "skip", why: "Which orders a cluster import run brought in: bookkeeping of that run, not the organization's." },
  ...group({ copy: "global", why: "FirstMeasure's queue, locks, workers and migrations." } as TableRule, ["firstmeasure_jobs", "firstmeasure_locks", "firstmeasure_worker_heartbeats", "firstmeasure_migration_state", "firstmeasure_schema_migrations", "firstmeasure_clone_runs", "firstmeasure_data_environment", "project_queue_counters", "project_index_meta", "project_search", "artifact_sync_files", "artifact_sync_runs"]),

  // Staff (FirstMate's own) data.
  ...group({ copy: "global", why: "FirstMate staff data, not an organization's." } as TableRule, ["internal_documents", "internal_storage_migrations", "internal_users_index", "users_index", "user_index_meta", "staff_tracking_audit", "staff_tracking_events", "staff_tracking_grants", "staff_tracking_reviews", "referral_attributions", "referral_codes", "referral_events", "referral_partners", "referral_reward_ledger"])
};

export const COLLECTION_RULES: Record<string, CollectionRule> = {
  document_theme_thumbnails: { copy: "skip", why: "Retired: theme pictures moved to document_thumbnails (documents/thumbnails.ts), which draws them again." },
  global: { copy: "copy", note: "Settings, flags, branding; the launch then puts its own logo and colors on." } as CollectionRule,
  ...group({ copy: "copy" } as CollectionRule, ["visual_library", "forms", "form_submissions", "form_activity", "organization_feed_settings", "organization_departments", "materials_calculus_ledgers", "document_tags", "resource_custom_fields", "organization_custom_fields", "publication_executions", "project_datasets", "project_dataset_revisions", "document_modules", "document_module_versions", "document_module_instances", "document_module_executions", "presentation_activity_settings", "publication_bindings", "publication_snapshots", "users", "projects", "customers", "branch", "notifications", "attention_banners", "action_items", "activity", "calendar_events", "onboarding_events", "proposals", "proposal_snapshots", "proposal_events", "material_resource_types", "material_suppliers", "labor_pay_sheets", "labor_commitments", "labor_completions", "project_closeouts", "labor_delivery_settings", "assignee_units", "assignee_scheduling_settings", "assignee_capabilities", "material_supplier_locations", "material_lists", "material_list_versions", "material_orders", "material_deliveries", "material_events", "material_purchase_order_sequences", "appointment_bookings", "recurrence_series", "recurrence_occurrences", "payment_schedules", "payment_obligations", "payment_transactions", "payment_allocations", "payment_intents", "payment_payables", "payment_disbursements", "payment_ledger_events", "payment_events", "payment_expense_items", "payment_expense_overrides", "payment_receipts", "payment_invoices", "payment_credits", "payment_provider_events", "payment_provider_mock", "payment_payouts", "payment_disputes", "financing_applications", "feedback_requests", "document_templates", "document_template_versions", "documents", "document_snapshots", "document_events", "document_themes", "document_theme_versions","document_widgets","document_widget_versions", "document_branding_versions","document_thumbnails", "document_workflows", "document_workflow_versions", "document_folders", "document_folder_items", "document_folder_item_versions", "contact_imports", "websites", "website_pages", "website_page_versions", "website_events", "project_document_markup", "project_document_folders", "invoice_flow_drafts"]),
  // The link a customer opens a document by is looked up across every organization: kept, the copy's customers would open,
  // sign and pay the source's documents.
  ...group({ copy: "copy", fresh: ["public_token", "delivery.public_token"], note: "The copy's documents get their own links." } as CollectionRule, ["documents", "document_snapshots", "proposals", "proposal_snapshots"]),
  customer_portals: { copy: "copy", fresh: ["public_uuid", "preview_uuid"], note: "A portal is found by its public id across every organization, so the copy's portals get new ones." },
  payment_merchant_config: { copy: "copy", only: "document->'data'->>'provider' = 'mock' OR document->'data'->'forward'->>'shared_account' = 'true'", note: "Only the payment simulator or a shared (sandbox) account that several organizations use by design; an organization's own processor account is never copied." },
  assistant_editor_undo: { copy: "skip", why: "What the assistant's last change to each record can be undone to; the copy starts without one." },
  notification_devices: { copy: "skip", why: "Push subscriptions of the source's devices." },
  public_links: { copy: "skip", why: WHY.tokens },
  payment_provider_sync: { copy: "skip", why: "When the merchant account was last compared with the processor; the copy starts its own." },
  ...group({ copy: "skip", why: "Card and bank tokens at the processor, and what charges them." } as CollectionRule, ["payment_saved_methods", "payment_autopay", "payment_checkouts"]),
  ...group({ copy: "skip", why: "Domains bought at the registrar belong to the source." } as CollectionRule, ["domain_quotes", "domain_registrations", "domain_events", "domain_checkouts"]),
  communication_payloads: { copy: "copy", note: "Only in file storage." } as CollectionRule
};

/** Where an organization's stored files live in object storage (or under the storage roots), by organization. */
export const OBJECT_PREFIXES = [
  { key: "platform/organizations/:org/media/", local: "platform:organizations/:org/media", why: "Photos, logos, documents and sealed PDFs." },
  { key: "communications/call-recordings/:org/", local: "messaging:call-recordings/:org", why: "Call recordings." }
];

/**
 * Each FirstMeasure order's files (report PDFs, the drawn model, saved editor state, aerial images, the manifest
 * mirror), by order id: copied to the copy's new order id, with the ids inside its JSON and XML rewritten. `projects`
 * rows of the organization name the orders.
 */
export const ORDER_OBJECTS = { key: "projects/:id/", local: "firstmeasure:projects/:id", rewrite: /\.(json|xml)$/i, why: "Measurement report files." };

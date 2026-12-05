/* public/libraries/apps/projects/viewer.js
 * Changes vs last:
 * - Sidebar logout: ultra low-profile, no border, sits at bottom of left column ABOVE the signed-in info (uses same vibe as left menu links)
 * - Status model: ONLY rejected / ready / processing (no "finalizing")
 * - Default to Stages; keep the selected view in the URL
 * - Do NOT persist status/sort; ALSO: list-sort only affects list, tile-sort only affects tiles
 * - "Tip: In List view..." only shows when list view is active
 * - Modal: multiple downloads (Report.pdf, Summary.pdf, model_data.xml) w/ buttons when available
 *   - Uses FirstMeasure artifact routes only
 * - Tech notes display in modal sidebar
 * - Thumbnail loading shimmer + retry when image not yet generated
 * - MOBILE RESPONSIVE: full redesign for screens <= 820px without affecting desktop
 * - FIX: Modal close X is now a direct child of .v-modal (not .v-m-frame) so it
 *   remains visible when resizing from desktop to mobile without a page reload
 */
(function(){
  if (!window.Portal) return;

  const { $, escapeHtml, injectCSS, formatDate, postAction, enableSafeBackdropClose, fmJson, fmPost, fmUrl, googleMapsApiKey, currentActor } = window.Portal.util;

  const VIEW_MODES = new Set(['tiles', 'list', 'stages', 'map']);
  const PROJECT_VIEW_QUERY_KEY = 'projectView';
  const PROJECT_BOARD_QUERY_KEY = 'projectBoard';
  // v1 also saved the automatic default (often the alphabetically first board of a new, empty organization) as if
  // it had been chosen; v2 holds only boards someone picked.
  const PROJECT_BOARD_STORAGE_PREFIX = 'fm_projects_board_v2';
  // The view a person last picked (Stages, List, Tiles, Map), per organization and person. Until they pick one the
  // view follows the default, which the map_first app option makes the Map.
  const PROJECT_VIEW_STORAGE_PREFIX = 'fm_projects_view_v1';
  const INSTANT_PITCH_UI_ENABLED = false;
  const INSTANT_WALL_SLOPE_DEGREES_THRESHOLD = 80;
  const INSTANT_WALL_MIN_HEIGHT_METERS = 0.6;
  const INSTANT_WALL_MASK_EXPANSION_RADIUS = 1;
  const INSTANT_WALL_SOFT_GRAY = { r: 102, g: 106, b: 112, a: 255 };
  const PDF_PREVIEW_QUERY_FLAGS = ['disablePdfPreview', 'mobileDebug', 'noPdfPreview'];

  function queryFlagEnabled(names){
    try {
      const params = new URLSearchParams(window.location.search || '');
      return names.some((name) => {
        if (!params.has(name)) return false;
        const value = String(params.get(name) || '').trim().toLowerCase();
        return !['0', 'false', 'off', 'no'].includes(value);
      });
    } catch (error) {
      return false;
    }
  }

  const pdfPreviewDisabled = queryFlagEnabled(PDF_PREVIEW_QUERY_FLAGS);

  function projectBoardsEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    return flags?.value?.('platform', 'project_boards', false) === true;
  }

  function stagesViewEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    return projectBoardsEnabled() && flags?.value?.('platform', 'project_stages_view', false) === true;
  }

  // The map view is the Project Map feature (apps.project_map) of My Projects.
  function mapViewEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    return flags?.value?.('apps', 'project_map', false) === true && !!window.FirstMateProjectsMap;
  }

  function manualStageMovementEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    return projectBoardsEnabled() && flags?.value?.('platform', 'manual_project_stage_movement', false) === true;
  }

  function canManageProjectStages(){
    const permissions = window.Portal?.currentUser?.permissions || {};
    return permissions['*'] === true || permissions.manage_projects === true;
  }

  function normalizeViewMode(mode){
    const alone = standaloneViewMode();
    const out = pinnedOutViewModes();
    const clean = alone || (VIEW_MODES.has(mode) && !out.has(mode) ? mode : defaultViewMode());
    if (viewAvailable(clean)) return clean;
    return VIEW_FALLBACK_ORDER.find((candidate) => viewAvailable(candidate) && !out.has(candidate)) || 'tiles';
  }

  // GP-474: a view pinned to the left column on its own is its own app (left-column-pins.js). Opened from its pin, My
  // Projects shows that view alone, titled with its name and without the view switch; otherwise My Projects never
  // lists, opens on or remembers it, until it is unpinned.
  const VIEWER_APP_ID = 'portal.viewer';
  const VIEW_FALLBACK_ORDER = ['stages', 'tiles', 'list', 'map'];
  function viewAvailable(mode){
    return mode === 'map' ? mapViewEnabled() : mode === 'stages' ? stagesViewEnabled() : VIEW_MODES.has(mode);
  }
  function standaloneViewMode(route){
    const mode = window.FirstMateLeftColumnPins?.standalone?.(VIEWER_APP_ID, route);
    return VIEW_MODES.has(mode) ? mode : '';
  }
  // Never every view: with all of them pinned out, My Projects keeps them all.
  function pinnedOutViewModes(){
    const pins = window.FirstMateLeftColumnPins;
    if (!pins?.pinnedOut || standaloneViewMode()) return new Set();
    const out = new Set([...pins.pinnedOut(VIEWER_APP_ID)].filter((mode) => VIEW_MODES.has(mode)));
    return VIEW_FALLBACK_ORDER.some((mode) => viewAvailable(mode) && !out.has(mode)) ? out : new Set();
  }

  function fmtMoney(value){
    if (window.Portal?.pricing?.formatMoney) return window.Portal.pricing.formatMoney(value);
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    const amount = Math.round(n * 100) / 100;
    return amount % 1 === 0 ? String(amount.toFixed(0)) : amount.toFixed(2);
  }

  function buildCoverageRejectionDisclaimer(p) {
    const instantMiss = String(p?.instant_rejection_reason || '').trim().toLowerCase() === 'no_structure_at_pin';
    const noCoverageHtml =
      (globalThis.PlatformLanguage?.text('projects','m_9cf11b8ab925ce',"We do not currently have coverage for this address. ") ?? "We do not currently have coverage for this address. ") +
      (globalThis.PlatformLanguage?.text('projects','m_ea8d59f20b2ea6',"We've logged your interest in structures like this and will prioritize being able to cover these in the near future. ") ?? "We've logged your interest in structures like this and will prioritize being able to cover these in the near future. ") +
      `We apologize for any inconvenience this may have caused.<br><br>` +
      `<strong>${(globalThis.PlatformLanguage?.htmlText("projects","m_f6128467e18fe0","Note:") ?? "Note:")}</strong> Our coverage is based on individual structure, not area - so we may have coverage for other properties in this same neighborhood.`;
    const projectTypeLabel = (() => {
      const type = String(p?.project_type || 'residential').trim().toLowerCase().replace(/_/g, '-');
      if (type === 'multi-family' || type === 'multifamily') return 'multi-family';
      if (type === 'commercial') return 'commercial';
      return 'residential';
    })();
    const reorder = (p?.rejection_reorder && typeof p.rejection_reorder === 'object') ? p.rejection_reorder : {};
    const correctProjectTypeLabel = (() => {
      const type = String(p?.correct_project_type || p?.rejection_correct_project_type || reorder.project_type || '').trim().toLowerCase().replace(/_/g, '-');
      if (type === 'multi-family' || type === 'multifamily') return 'multi-family';
      if (type === 'commercial') return 'commercial';
      return '';
    })();
    const rejectionReason = String(p?.rejection_reason || '').trim().toLowerCase();
    let html = String(p?.customer_rejection_message || '')
      .replace(/,\s*and the reorder link opens the same order with [^.]+ selected\./gi, '.')
      .replace(/\s+and the reorder link opens the same order with [^.]+ selected\./gi, '.')
      .replace(/\s+/g, ' ')
      .trim();
    if (html) {
      html = escapeHtml(html);
    } else {
      html = instantMiss
      ? (
          (globalThis.PlatformLanguage?.text('projects','m_c5942837107a76',"We could not generate a FirstMeasure Instant for this pin because the selected point did not land on a structure with accurate instant data. ") ?? "We could not generate a FirstMeasure Instant for this pin because the selected point did not land on a structure with accurate instant data. ") +
          `We currently have about 90% coverage across the US for instant reports, but there are still some places where we do not have accurate enough data for this product.<br><br>` +
          `<strong>${(globalThis.PlatformLanguage?.htmlText("projects","m_f6128467e18fe0","Note:") ?? "Note:")}</strong> This only affects the instant report for this pinned structure. You can still order a standard full report for this property below.`
        )
      : noCoverageHtml;
    }

    if (!instantMiss && !p?.customer_rejection_message) {
      if (rejectionReason === 'obscured_visibility') {
        html =
          (globalThis.PlatformLanguage?.text('projects','m_214f9a56d321e4',"We were not able to complete this report because the structure is too obscured in the available imagery. ") ?? "We were not able to complete this report because the structure is too obscured in the available imagery. ") +
          (globalThis.PlatformLanguage?.text('projects','m_9ac5bbd5a7f1d1',"This can happen when trees, shadows, image quality, or other visual obstructions prevent us from confidently identifying and measuring the roof. ") ?? "This can happen when trees, shadows, image quality, or other visual obstructions prevent us from confidently identifying and measuring the roof. ") +
          (globalThis.PlatformLanguage?.text('projects','m_d51846aa8dda09',"We apologize for any inconvenience this may have caused.") ?? "We apologize for any inconvenience this may have caused.");
      } else if (rejectionReason === 'invalid_pin_placement') {
        html =
          (globalThis.PlatformLanguage?.text('projects','m_4edb03027fd308',"We were not able to complete this report because the selected pin does not appear to be placed on a structure we can measure. ") ?? "We were not able to complete this report because the selected pin does not appear to be placed on a structure we can measure. ") +
          (globalThis.PlatformLanguage?.text('projects','m_17b153d5aa2b45',"This can happen if the pin is on a yard, driveway, nearby object, or a structure that does not have enough usable imagery for accurate measurement. ") ?? "This can happen if the pin is on a yard, driveway, nearby object, or a structure that does not have enough usable imagery for accurate measurement. ") +
          (globalThis.PlatformLanguage?.text('projects','m_d51846aa8dda09',"We apologize for any inconvenience this may have caused.") ?? "We apologize for any inconvenience this may have caused.");
      } else if (rejectionReason === 'incorrect_structure_type') {
        html =
          (globalThis.PlatformLanguage?.text('projects','m_5978e46f6f29cd',"We were not able to complete this report because the selected structure does not match the project type that was ordered. ") ?? "We were not able to complete this report because the selected structure does not match the project type that was ordered. ") +
          `This order was submitted as a ${escapeHtml(projectTypeLabel)} project, but it appears to require a ${escapeHtml(correctProjectTypeLabel || 'different')} report. ` +
          (globalThis.PlatformLanguage?.text('projects','m_4b5bf19bcf1325',"We have reimbursed the original report.") ?? "We have reimbursed the original report.");
      }
    }

    if (p && p.refund_issued && p.refund_amount && parseInt(p.refund_amount, 10) > 0) {
      const amt = parseInt(p.refund_amount, 10);
      html += `<div style="margin:12px 0 0; padding:10px 14px; background:#fce8e6; border:1px solid #f4b4ae; border-radius:8px; color:#7a1b18; font-weight:600;">` +
        `A credit of $${amt} has been refunded to your account for this order.` +
        `</div>`;
    } else if (p && p.refund_pending) {
      html += `<div style="margin:12px 0 0; padding:10px 14px; background:#fff8e1; border:1px solid #f4d58d; border-radius:8px; color:#7a5b00; font-weight:600;">` +
        (globalThis.PlatformLanguage?.text('projects','m_0b9e2c765e77b1',"We are returning a credit for this instant order.") ?? "We are returning a credit for this instant order.") +
        `</div>`;
    }

    return html;
  }

  function rejectedReorderButtonHtml(p){
    // No Full Exterior is offered for a commercial or multi-family building: one rejected as that type isn't
    // reordered as it (FM-532).
    if (p?.measurement_scope === 'full_house' || /^exteriors_[a-f0-9]{32}$/.test(String(p?.id || p?.folder || p?.project_id || ''))) return '';
    const reorder = (p?.rejection_reorder && typeof p.rejection_reorder === 'object') ? p.rejection_reorder : {};
    const type = String(p?.correct_project_type || p?.rejection_correct_project_type || reorder.project_type || '').trim().toLowerCase().replace(/_/g, '-');
    const normalized = type === 'multi-family' ? 'multifamily' : type;
    if (!['commercial', 'multifamily'].includes(normalized)) return '';
    const label = normalized === 'multifamily' ? (globalThis.PlatformLanguage?.text('projects','m_8d52a67caa71a2',"Multi-family") ?? "Multi-family") : (globalThis.PlatformLanguage?.text('projects','m_84e41491611ca9',"Commercial") ?? "Commercial");
    return `<div style="margin-top:14px;"><button type="button" id="vmRejectedReorder" class="v-dlbtn"><i class="fas fa-cart-plus"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("projects","m_6ba65308b090c7",` Reorder as ${v0}`,{v0}) ?? ` Reorder as ${v0}`)(escapeHtml(label))}</button></div>`;
  }

  function openRejectedReorder(p){
    const reorder = (p?.rejection_reorder && typeof p.rejection_reorder === 'object') ? p.rejection_reorder : {};
    const sourceProjectId = String(reorder.source_project_id || p?.folder || p?.project_id || p?.measurement_project?.id || p?.measurement?.id || '').trim();
    const type = String(p?.correct_project_type || p?.rejection_correct_project_type || reorder.project_type || '').trim().toLowerCase().replace(/_/g, '-');
    const normalized = type === 'multi-family' ? 'multifamily' : type;
    if (!sourceProjectId || !['commercial', 'multifamily'].includes(normalized)) return;
    const platformProject = (p?.platform_project && typeof p.platform_project === 'object') ? p.platform_project : {};
    const baseProject = normalizeProjectRecord({
      ...p,
      ...platformProject,
      address: platformProject.address || p.address || p.project_address || '',
      lat: platformProject.lat ?? p.lat ?? p.latitude ?? null,
      lng: platformProject.lng ?? p.lng ?? p.longitude ?? null,
      pins: Array.isArray(platformProject.pins) && platformProject.pins.length
        ? platformProject.pins
        : (Array.isArray(p.pins) ? p.pins : []),
      cc_emails: Array.isArray(platformProject.cc_emails) ? platformProject.cc_emails : (Array.isArray(p.cc_emails) ? p.cc_emails : []),
      tech_notes: platformProject.tech_notes ?? p.tech_notes ?? '',
      measurement: {
        ...(platformProject.measurement || {}),
        ...(p.measurement || {})
      },
      measurement_project: {
        ...(platformProject.measurement_project || {}),
        ...(p.measurement_project || {})
      }
    });
    if (window.Portal?.modules?.request?.openProject) {
      window.Portal.modules.request.openProject({
        ...baseProject,
        project_type: normalized,
        reorder_source_project_id: sourceProjectId,
        correct_project_type: normalized,
        measurement: {
          ...(baseProject.measurement || p.measurement || {}),
          id: sourceProjectId,
          folder: sourceProjectId,
          status: 'rejected_no_coverage',
          correct_project_type: normalized
        },
        measurement_project: {
          ...(baseProject.measurement_project || p.measurement_project || {}),
          id: sourceProjectId,
          folder: sourceProjectId,
          status: 'rejected_no_coverage',
          correct_project_type: normalized
        }
      }, { fromReorder: true });
      return;
    }
    const url = String(p?.reorder_url || reorder.url || '').trim();
    if (url) window.location.href = url;
  }

  async function ensureInstantRejectionRefund(project){
    if (!project || !project.refund_pending || project.refund_issued) return false;
    try {
      await postAction('refund_instant_rejection', {
        project_id: String(project.id || ''),
        project_type: String(project.project_type || 'residential'),
        address: String(project.address || ''),
        charge_token: String(project.charge_token || project.billing?.charge_token || ''),
        refund_amount: Number(project.refund_amount ?? project.amount_charged ?? 0),
        report_mode: String(project.report_mode || (project.instant_only ? 'instant' : (project.instant_enabled ? 'both' : 'full')) || 'instant'),
        refund_reason: String(project.refund_reason || 'instant_no_coverage')
      });
      project.refund_pending = false;
      project.refund_issued = true;
      project.refund_amount = Number(project.refund_amount ?? project.amount_charged ?? 0);
      try { await window.Portal?.credits?.refreshCredits?.(); } catch(e){}
      return true;
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  function cancellationRefundAmount(p){
    if (!p || typeof p !== 'object') return 0;
    const cancellation = (p.cancellation && typeof p.cancellation === 'object') ? p.cancellation : {};
    const decision = String(p.cancellation_refund_decision || cancellation.refund_decision || '').trim().toLowerCase();
    const refunded = decision === 'refunded' || !!p.cancellation_refunded;
    const amountRaw = p.cancellation_refund_amount ?? cancellation.refund_amount ?? p.refund_amount ?? null;
    const amount = parseInt(amountRaw, 10);
    if (!refunded || !Number.isFinite(amount) || amount <= 0) return 0;
    return amount;
  }

  function buildCancellationDisclaimer(p){
    const refundedAmount = cancellationRefundAmount(p);
    let html =
      (globalThis.PlatformLanguage?.text('projects','m_6d351fa63793b6',"This project has been cancelled. No further work will be completed for this request.") ?? "This project has been cancelled. No further work will be completed for this request.");

    if (refundedAmount > 0) {
      html += `<div style="margin:12px 0 0; padding:10px 14px; background:#e6f4ea; border:1px solid #c8e6c9; border-radius:8px; color:#137333; font-weight:600;">` +
        `A credit of $${refundedAmount} has been refunded to your account for this cancelled order.` +
        `</div>`;
    }

    return html;
  }

  function normalizeCustomerReworkType(value){
    const key = String(value || '').trim().toLowerCase();
    if (key === 'additional_structure') return 'additional_structure';
    if (key === 'change_correction' || key === 'correction' || key === 'change') return 'change_correction';
    if (key === 'report_issue' || key === 'issue') return 'report_issue';
    return key;
  }

  function customerReworkTypeLabel(value){
    const key = normalizeCustomerReworkType(value);
    if (key === 'additional_structure') return (globalThis.PlatformLanguage?.text("projects","audit_aed8034faba435","additional structure request") ?? "additional structure request");
    if (key === 'change_correction') return (globalThis.PlatformLanguage?.text("projects","audit_a65c9f1d26dec1","change/correction request") ?? "change/correction request");
    return (globalThis.PlatformLanguage?.text("projects","audit_ee9da4f4e90be4","rework request") ?? "rework request");
  }

  function latestReportChangeRequest(p){
    if (p?.latest_report_change_request && typeof p.latest_report_change_request === 'object') return p.latest_report_change_request;
    const requests = Array.isArray(p?.report_change_requests) ? p.report_change_requests : [];
    return requests.length ? requests[requests.length - 1] : null;
  }

  function completedCustomerReworkMeta(p){
    if (!p || typeof p !== 'object') return { completed: false, label: '', completedAt: '' };
    const latest = latestReportChangeRequest(p);
    const latestStatus = String(latest?.status || '').trim().toLowerCase();
    const hasCompletedMarker = !!p.customer_rework_completed_at
      || !!p.customer_rework_completed_request_id
      || (latestStatus === 'completed' && normalizeCustomerReworkType(latest?.type || latest?.request_type) !== 'report_issue');
    if (!hasCompletedMarker) return { completed: false, label: '', completedAt: '' };
    const type = normalizeCustomerReworkType(
      p.customer_rework_completed_type
      || latest?.type
      || latest?.request_type
      || p.customer_rework_request_type
    );
    return {
      completed: true,
      label: p.customer_rework_completed_label || latest?.label || customerReworkTypeLabel(type),
      completedAt: p.customer_rework_completed_at || latest?.completed_at || ''
    };
  }

  function activeCustomerReworkMeta(p){
    if (!p || typeof p !== 'object') return { active: false, label: '', requestedAt: '', type: '' };
    const latest = latestReportChangeRequest(p);
    const type = normalizeCustomerReworkType(
      latest?.type
      || latest?.request_type
      || p.customer_rework_request_type
      || p.rework_request_type
    );
    if (!type || type === 'report_issue') return { active: false, label: '', requestedAt: '', type: '' };
    const status = String(latest?.status || p.status || '').trim().toLowerCase();
    const activeStatuses = new Set([
      'pending_review',
      'rework_requested',
      'customer_rework_requested',
      'reworking',
      'submitted_to_qa',
      'awaiting_review',
      'awaiting_manager_review'
    ]);
    const inactiveStatuses = new Set(['completed', 'finalized', 'rejected', 'cancelled', 'canceled', 'sent_to_support']);
    const active = !inactiveStatuses.has(status) && (
      activeStatuses.has(status)
      || !!p.rework_requested_at
      || !!p.customer_rework_in_qa
    );
    if (!active) return { active: false, label: '', requestedAt: '', type: '' };
    return {
      active: true,
      label: latest?.label || customerReworkTypeLabel(type),
      requestedAt: latest?.created_at || latest?.requested_at || p.rework_requested_at || '',
      type
    };
  }

  function pendingCustomerReworkNoticeHtml(p){
    const meta = activeCustomerReworkMeta(p);
    if (!meta.active) return '';
    const dateText = meta.requestedAt ? ` Requested ${formatDate(meta.requestedAt)}.` : '';
    return `<div class="v-side-chip change-pending"><i class="fas fa-clock-rotate-left"></i><span>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("projects","m_3e1451fceaaf24",`Changes pending: ${v0}.${v1} Your current PDFs remain available until the updated report is ready.`,{v0,v1}) ?? `Changes pending: ${v0}.${v1} Your current PDFs remain available until the updated report is ready.`)(escapeHtml(meta.label),dateText)}</span></div>`;
  }

  function pendingCustomerReworkPanelHtml(p){
    const meta = activeCustomerReworkMeta(p);
    if (!meta.active) return '';
    return `
      <h4 style="margin:14px 0 10px; display:flex; align-items:center; gap:10px; padding-right:30px;"><i class="fas fa-clock-rotate-left" style="color:#7a4b00;"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_94450c26696df2"," Changes Pending") ?? " Changes Pending")}</h4>
      <div style="font-size:12px; color:#5f4520; line-height:1.4; padding:10px 12px; border:1px solid #f4d58d; background:#fff8e1; border-radius:12px;">
        <strong>${String(escapeHtml(meta.label))}</strong>${String(meta.requestedAt ? ` was requested ${escapeHtml(formatDate(meta.requestedAt))}.` : ' is being reviewed.')}
        <br><br>${(globalThis.PlatformLanguage?.htmlText("projects","m_0c4fdb2a1614b3","Your existing report PDFs are still available in the report tabs. Updated PDFs will replace them after the rework is finalized.\n      ") ?? "Your existing report PDFs are still available in the report tabs. Updated PDFs will replace them after the rework is finalized.\n      ")}</div>
    `;
  }

  function correctedReportNoticeHtml(p){
    const meta = completedCustomerReworkMeta(p);
    if (!meta.completed) return '';
    const dateText = meta.completedAt ? ` Finalized ${formatDate(meta.completedAt)}.` : '';
    return `<div class="v-side-chip corrected"><i class="fas fa-screwdriver-wrench"></i><span>${((v0) => globalThis.PlatformLanguage?.htmlText("projects","m_8edcc78437502b",`Corrected report PDFs are ready.${v0}`,{v0}) ?? `Corrected report PDFs are ready.${v0}`)(dateText)}</span></div>`;
  }

  const ViewerCSS = `
    /* The app's own width chooses its layout (container v-app), not the viewport: a docked window beside it
       narrows the page as much as a phone does (GP-239). isPhoneLayout() reads the same width. */
    .v-app{container:v-app / inline-size;height:100%;min-height:0}
    .v-wrap{container-type:inline-size;box-sizing:border-box;min-width:0;width:100%; max-width:1500px; margin:0 auto; height:100%; min-height:0; display:flex; flex-direction:column; overflow:hidden;color:#101828}
    .v-report-search{box-sizing:border-box;width:100%;min-width:0;flex-shrink:0;border:1px solid #dadce0;border-radius:12px;padding:10px 12px;font:inherit;font-size:16px;background:#fff;color:#202124}
    .v-search{position:relative;flex-shrink:0;min-width:0;z-index:6}
    .v-search-create{position:absolute;left:0;right:0;top:calc(100% + 6px);display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;min-width:0;padding:11px 14px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;color:#101828;font:inherit;font-size:14px;font-weight:900;text-align:left;cursor:pointer;box-shadow:0 14px 34px rgba(15,23,42,.16)}
    .v-search-create[hidden]{display:none}
    .v-search-create:hover,.v-search-create:focus-visible{background:#f8fafc;outline:none}
    .v-search-create i{flex:0 0 auto;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:12px}
    .v-search-create span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .v-head{display:flex; align-items:center; justify-content:space-between; gap:14px; padding-bottom:14px; flex:0 0 auto}
    .v-chrome{display:contents}
    .v-camera{display:none}
    .v-title{display:flex;align-items:center;gap:11px;min-width:0}
    .v-title>i{width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:#fff;display:flex;align-items:center;justify-content:center;flex:0 0 auto}
    .v-title h1{margin:0;font-size:26px;line-height:36px;font-weight:1000;letter-spacing:-.3px}
    .v-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:flex-end;margin-left:auto}
    .v-view-switch{flex-shrink:0;display:flex;border:1px solid #d0d5dd;border-radius:10px;overflow:hidden;background:#fff}
    .v-actions .v-btn{box-sizing:border-box;height:38px;padding:0 12px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:900;white-space:nowrap}
    .v-actions .v-btn:hover{background:#f8fafc;transform:none}
    .v-actions .v-btn.active,.v-actions .v-btn[aria-expanded="true"]{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));box-shadow:none}
    .v-view-switch .v-btn{height:36px;border:0;border-radius:0;color:#667085}
    .v-view-switch .v-btn+.v-btn{border-left:1px solid #eaecf0}
    .v-btn{background:#fff; border:1px solid rgba(0,0,0,0.10); padding:10px 12px; border-radius:14px; cursor:pointer; font-weight:950; color:#333; display:inline-flex; align-items:center; gap:8px; transition:.16s ease; user-select:none}
    .v-btn[hidden],.v-manage-wrap[hidden]{display:none!important}
    .v-btn:hover{border-color:rgba(var(--primary-rgb,217,48,37),0.45); color:var(--primary-readable, var(--primary,#d93025)); transform:translateY(-1px)}
    .v-btn.active{border-color:rgba(var(--primary-rgb,217,48,37),0.55); box-shadow:0 10px 22px rgba(var(--primary-rgb,217,48,37),0.16)}
    .v-pill{border-radius:999px; padding:10px 14px}
    .v-bar{display:flex; align-items:center; justify-content:space-between; gap:12px; margin:0 0 14px; flex:0 0 auto}
    .v-leftbar{display:flex; align-items:center; gap:10px; flex-wrap:wrap; min-width:0}
    .v-chip{display:inline-flex; align-items:center; gap:8px; background:#fff; border:1px solid rgba(0,0,0,0.10); border-radius:14px; padding:9px 10px; font-weight:950; color:#333}
    .v-chip select{border:none; outline:none; font-weight:950; background:transparent; color:#333; padding:2px 2px}
    .v-manage-wrap{position:relative}
    .v-manage-panel{position:absolute;right:0;top:46px;z-index:30;width:min(390px,calc(100vw - 32px));max-height:min(720px,calc(100vh - 130px));overflow-y:auto;box-sizing:border-box;padding:18px;border:1px solid #e4e7ec;border-radius:16px;background:#fff;box-shadow:0 24px 70px rgba(15,23,42,.22);display:grid;gap:13px}
    .v-manage-panel[hidden]{display:none}
    .v-manage-title{font-size:15px;font-weight:1000;color:#101828}
    .v-manage-close{display:none}
    .v-manage-info{margin-left:8px;color:#98a2b3;font-size:13px;cursor:help;outline:none}
    .v-manage-info:hover,.v-manage-info:focus-visible{color:var(--primary-readable,var(--primary,#d93025))}
    .v-manage-field{display:grid;gap:6px;font-size:12px;font-weight:900;color:#344054}
    .v-manage-field select{width:100%;min-height:38px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:7px 10px;font:inherit;color:#17212b}
    .v-manage-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
    .v-manage-columns label{display:flex;align-items:center;gap:7px;min-height:38px;box-sizing:border-box;padding:7px 9px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;font-size:11px;font-weight:900;color:#475467;cursor:pointer}
    .v-manage-columns label:hover{background:#f8fafc}
    .v-manage-columns label:has(>input:checked){border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.06);color:#101828}
    .v-manage-columns input{width:16px;height:16px;margin:0;flex:0 0 auto;accent-color:var(--primary,#d93025)}
    .v-manage-panel .v-btn{height:38px;padding:0 12px;border:1px solid #d0d5dd;border-radius:10px;font-size:12px;box-shadow:none}
    .v-manage-note{font-size:11px;color:#667085;line-height:1.35}
    .v-toggle-chip{cursor:pointer; user-select:none; font-size:12px; line-height:1}
    .v-toggle-chip input{position:absolute; opacity:0; pointer-events:none}
    .v-toggle-track{width:34px; height:20px; border-radius:999px; background:#d0d5dd; position:relative; flex-shrink:0; transition:.16s ease}
    .v-toggle-track::after{content:''; position:absolute; top:3px; left:3px; width:14px; height:14px; border-radius:999px; background:#fff; box-shadow:0 2px 6px rgba(15,23,42,.18); transition:.16s ease}
    .v-toggle-chip input:checked + .v-toggle-track{background:var(--primary,#d93025)}
    .v-toggle-chip input:checked + .v-toggle-track::after{transform:translateX(14px)}
    .v-toggle-chip span:last-child{font-size:12px; font-weight:950; color:#333}
    #vResults{flex:1 1 auto; min-height:0; overflow:hidden}
    .v-grid{box-sizing:border-box;min-width:0;height:100%; min-height:0; overflow:auto; -webkit-overflow-scrolling:touch; display:grid; align-content:start; grid-auto-rows:max-content; grid-template-columns:repeat(auto-fill, minmax(min(290px,100%), 1fr)); gap:16px; padding:2px 2px 16px}
    .v-tile{min-width:0;background:#fff; border:1px solid #eaecf0; border-radius:13px; overflow:hidden; box-shadow:0 1px 2px rgba(16,24,40,.04); cursor:pointer; display:flex; flex-direction:column; transition:.20s ease; position:relative}
    .v-tile:hover{transform:translateY(-3px); box-shadow:0 20px 44px rgba(0,0,0,0.12)}
    .v-thumb{height:168px; background:#eef0f3; position:relative}
    .v-thumb img{width:100%; height:100%; object-fit:cover; display:block}
    .v-thumb.loading{display:flex; align-items:center; justify-content:center; background:linear-gradient(110deg,#e8eaed 30%,#f3f4f6 50%,#e8eaed 70%); background-size:200% 100%; animation:vShimmer 1.4s ease infinite}
    @keyframes vShimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
    .v-thumb.loading img{display:none}
    .v-thumb.loading::after{content:'\\f110'; font-family:'Font Awesome 6 Free'; font-weight:900; font-size:22px; color:rgba(0,0,0,0.22); animation:fa-spin 1s linear infinite}
    /* A tile with no picture shows a plain image icon, never a map provider's "no imagery" picture (FM-422). */
    .v-thumb.v-thumb-empty:not(.loading)::before{content:'\\f03e'; position:absolute; inset:0; display:flex; align-items:center; justify-content:center; font-family:'Font Awesome 6 Free'; font-weight:900; font-size:44px; color:#c3c8d0; pointer-events:none}
    .v-thumb.v-thumb-empty img{visibility:hidden}
    .v-badge{position:absolute; top:10px; right:10px; padding:6px 10px; border-radius:999px; font-size:11px; font-weight:1000; text-transform:uppercase; letter-spacing:.3px; box-shadow:0 6px 16px rgba(0,0,0,0.18)}
    .v-addon-badge{position:absolute; left:10px; bottom:10px; z-index:3; pointer-events:none; padding:6px 10px; border-radius:999px; font-size:10px; font-weight:1000; letter-spacing:.3px; text-transform:uppercase; color:#fff; background:rgba(26,115,232,0.96); border:1px solid rgba(17,86,173,0.32); box-shadow:0 6px 16px rgba(0,0,0,0.16); display:inline-flex; align-items:center; gap:6px}
    .b-ready{background:#34a853; color:#fff}
    .b-pending{background:#fbbc04; color:#222}
    .b-rej{background:#d93025; color:#fff}
    .b-cancel{background:#5f6368; color:#fff}
    .b-draft{background:#667085; color:#fff}
    .v-body{padding:14px 14px 12px; display:flex; flex-direction:column; gap:8px; flex:1}
    .v-addr{font-weight:1000; font-size:14px; line-height:1.25}
    .v-addr .l2{font-size:12px; color:#777; font-weight:850; margin-top:3px}
    .v-meta{font-size:12px; color:#666; font-weight:850; display:flex; align-items:center; gap:8px; flex-wrap:wrap}
    .v-foot{margin-top:auto; display:flex; justify-content:space-between; align-items:center; font-size:11px; color:#999; font-weight:850; padding-top:6px}
    .v-foot .cta{color:var(--primary-readable, var(--primary,#d93025)); font-weight:1000}
    .v-type-badge{position:absolute; top:44px; left:10px; padding:5px 9px; border-radius:999px; font-size:10px; font-weight:1000; letter-spacing:.3px; text-transform:uppercase; box-shadow:0 4px 12px rgba(0,0,0,0.18); color:#fff}
    .v-type-badge.no-delivery{top:10px}
    .v-type-res{background:rgba(0,0,0,0.50)}
    .v-type-com{background:rgba(0,0,0,0.50)}
    .v-type-mf{background:rgba(0,0,0,0.50)}
    .v-meta-tags{display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:2px}
    .v-meta-tag{font-size:10px; font-weight:1000; padding:3px 8px; border-radius:999px; border:1px solid rgba(0,0,0,0.08); color:#555; background:#f8f9fa; display:inline-flex; align-items:center; gap:5px}
    .v-meta-tag-addon{background:#fff4db; color:#8a5a00; border-color:rgba(171,123,0,0.18)}
    .v-meta-tag-stage{background:color-mix(in srgb,var(--stage-color,#667085) 10%,#fff); color:color-mix(in srgb,var(--stage-color,#667085) 78%,#17212b); border-color:color-mix(in srgb,var(--stage-color,#667085) 28%,#e3e7ec)}
    .v-meta-tag-stage-closed{background:#f1f3f4; color:#5f6368; border-color:rgba(0,0,0,0.10)}
    .v-meta-tag-expedite{background:#fff7d6; color:#7a5b00; border-color:rgba(251,188,4,0.38)}
    .v-m-details{margin-bottom:16px}
    .v-m-details .v-detail-row{display:flex; align-items:flex-start; gap:10px; margin-top:8px}
    .v-m-details .v-detail-label{font-size:10px; font-weight:1000; color:#777; letter-spacing:.4px; text-transform:uppercase; min-width:80px; padding-top:2px}
    .v-m-details .v-detail-val{font-size:13px; font-weight:850; color:#222; flex:1}
    .v-type-pill{display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; font-size:11px; font-weight:1000; color:#fff}
    .v-cc-chip{display:inline-block; padding:3px 8px; border-radius:6px; background:#f1f3f4; font-size:11px; font-weight:850; color:#333; margin:2px 4px 2px 0}
    .v-pin-chip{display:inline-block; padding:3px 8px; border-radius:6px; background:#e8f0fe; font-size:10px; font-weight:850; color:#1a73e8; margin:2px 4px 2px 0}
    .v-m-foot{display:flex; flex-direction:column; gap:12px}
    .v-m-foot .v-dlwrap{margin:0; gap:10px}
    .v-list{height:100%; min-height:0; background:#fff; border:1px solid #eaecf0; border-radius:13px; overflow:hidden; box-shadow:0 1px 2px rgba(16,24,40,.04); display:flex; flex-direction:column}
    .v-lhead,.v-lrow{display:grid;grid-template-columns:var(--v-list-columns,160px 1.7fr 1fr 190px);gap:0;align-items:center}
    .v-lhead{background:#f8f9fa;margin:8px 8px 0;border-radius:8px;flex-shrink:0}
    .v-lcell{padding:12px 14px; font-weight:950; font-size:12px; color:#444; user-select:none}
    .v-lcell.sortable{cursor:pointer}
    .v-lcell.sortable:hover{color:var(--primary-readable, var(--primary,#d93025))}
    .v-lcell .sicon{margin-left:8px; color:#999}
    .v-lscroll{flex:1 1 auto;min-height:0;padding:0 8px 8px;overflow:auto; -webkit-overflow-scrolling:touch}
    .v-lrow{border:0;border-radius:8px;background:#f8fafc;cursor:pointer}
    .v-lrow+.v-lrow{margin-top:4px}
    .v-lrow:hover{background:#eef2f6}
    .v-lrow .v-lcell{font-weight:900; color:#333; font-size:12px}
    .v-lscroll>:first-child{margin-top:8px}
    .v-list-group+.v-list-group{margin-top:8px}
    .v-list-group-rows{padding-top:4px}
    .v-list-group-header{position:sticky;top:8px;z-index:2;box-shadow:0 -8px 0 #fff;width:100%;display:flex;align-items:center;gap:10px;padding:12px 14px;border:0;border-left:5px solid var(--stage-color,#667085);border-radius:10px;background:color-mix(in srgb,var(--stage-color,#667085) 18%,#fff);color:#1d2939;text-align:left;font-family:inherit;font-size:14px;font-weight:1000;line-height:1.2;cursor:pointer;outline:2px solid transparent;outline-offset:-2px;transition:background-color .18s ease,outline-color .18s ease}
    .v-list-group-header>span:first-of-type{font-weight:1000;letter-spacing:-.1px}
    .v-list-group-header:hover,.v-list-group-header:focus-visible{background:color-mix(in srgb,var(--stage-color,#667085) 23%,#fff)}
    .v-list-group-header .v-list-group-count{margin-left:auto;padding:3px 8px;border-radius:999px;background:#fff;font-size:11px}
    .v-list-group-header i{font-size:11px;transition:transform .16s ease}
    .v-list-group-header[aria-expanded="false"] i{transform:rotate(-90deg)}
    .v-list-group-rows[hidden]{display:none}
    .v-list-group.is-drop-target>.v-list-group-header{background:color-mix(in srgb,var(--stage-color,#667085) 28%,#fff);outline:2px solid var(--stage-color,#667085);outline-offset:-2px}
    .v-lrow[draggable="true"]{cursor:grab;transition:opacity .16s ease}.v-lrow.is-dragging{opacity:.45}
    .v-laddr1{font-weight:1000; font-size:13px; line-height:1.2}
    .v-laddr2{font-weight:850; font-size:11px; color:#777; margin-top:3px}
    .v-statuspill{display:inline-flex; align-items:center; gap:8px; padding:7px 10px; border-radius:999px; font-weight:1000; font-size:11px; letter-spacing:.3px; text-transform:uppercase; width:fit-content}
    .v-statuspill i,.v-badge i{font-size:.95em}
    .v-stages-shell{height:100%; min-height:0; display:flex; flex-direction:column; gap:10px; padding-bottom:0}
    .v-mobile-stage-nav,.v-mobile-stage-switcher{display:none}
    .v-stages-summary{position:relative;display:none;align-items:center;min-width:190px;height:40px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;white-space:nowrap}
    .v-stages-summary.visible{display:inline-flex}.v-board-trigger{appearance:none;border:0;background:transparent;color:#344054;width:100%;height:100%;min-width:0;padding:0 7px 0 10px;border-radius:7px;display:flex;align-items:center;justify-content:space-between;gap:12px;font-family:inherit;font-size:14px;font-weight:1000;line-height:1;letter-spacing:0;cursor:pointer;outline:none}.v-board-trigger:hover{background:#f4f6f8}.v-board-trigger:focus-visible{box-shadow:0 0 0 3px rgba(102,112,133,.18)}select.v-board-trigger option{background:#fff;color:#344054}.v-board-trigger-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:1000}.v-board-trigger-icon{width:26px;height:26px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;background:#fff;border:1px solid #d4dae1;color:#667085;font-size:10px;box-shadow:0 1px 2px rgba(15,23,42,.05);transition:transform .16s ease;flex:0 0 auto}.v-board-trigger[aria-expanded="true"] .v-board-trigger-icon{transform:rotate(180deg)}
    .v-board-menu{position:absolute;top:calc(100% + 7px);left:-5px;z-index:80;min-width:max(220px,100%);max-height:min(70vh,520px);overflow-y:auto;padding:6px;border:1px solid rgba(15,23,42,.10);border-radius:12px;background:#fff;box-shadow:0 18px 44px rgba(15,23,42,.16);white-space:normal}.v-board-menu[hidden],.v-board-unused-list[hidden]{display:none}.v-board-option{appearance:none;width:100%;border:0;background:transparent;border-radius:8px;padding:9px 10px;display:grid;grid-template-columns:12px minmax(0,1fr) auto 16px;align-items:center;gap:9px;color:#263442;text-align:left;font:900 12px/1.25 inherit;cursor:pointer}.v-board-option:hover,.v-board-option:focus-visible{background:#f4f6f8;outline:none}.v-board-option.active{color:#17212b;background:#f4f6f8}.v-board-option-dot{width:10px;height:10px;border-radius:999px;background:var(--option-color,#4f7cac);box-shadow:0 0 0 3px color-mix(in srgb,var(--option-color,#4f7cac) 13%,transparent)}.v-board-option-count{min-width:24px;padding:3px 6px;border-radius:999px;background:#eef1f4;color:#667085;font-size:10px;font-weight:1000;text-align:center}.v-board-option.active .v-board-option-count{background:#e4e7ec;color:inherit}.v-board-option i{font-size:10px;color:#667085;text-align:center}.v-board-unused{margin-top:5px;padding-top:5px;border-top:1px solid #edf0f3}.v-board-unused-toggle{appearance:none;width:100%;border:0;background:transparent;border-radius:8px;padding:8px 10px;display:flex;align-items:center;gap:8px;color:#667085;text-align:left;font:900 11px/1.2 inherit;cursor:pointer}.v-board-unused-toggle:hover,.v-board-unused-toggle:focus-visible{background:#f4f6f8;outline:none}.v-board-unused-toggle .v-board-unused-total{margin-left:auto;min-width:24px;padding:3px 6px;border-radius:999px;background:#eef1f4;text-align:center;font-size:10px}.v-board-unused-toggle i{font-size:9px;transition:transform .16s ease}.v-board-unused-toggle[aria-expanded="true"] i{transform:rotate(180deg)}.v-board-unused-list{padding-top:3px}
    .v-wrap .v-stages-summary{height:38px;min-width:190px;border:1px solid #d0d5dd;border-radius:10px;background:#fff}
    .v-wrap .v-board-trigger{padding:0 12px;color:#344054;font-size:12px;font-weight:900;border-radius:9px}
    .v-wrap .v-board-trigger-icon{width:18px;height:18px;border:0;background:transparent;color:#667085;box-shadow:none}
    /* The department picker (GP-495): a native select drawn like the board button, as wide as the department it
       shows (field-sizing; elsewhere its longest name), shrinking with an ellipsis before anything overflows. */
    .v-dept-picker{appearance:none;-webkit-appearance:none;field-sizing:content;flex:0 1 auto;min-width:0;height:100%;box-sizing:border-box;margin:0;padding:0 28px 0 12px;border:0;border-radius:9px;background:transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23667085' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat right 11px center/10px 6px;color:#344054;font-family:inherit;max-width:240px;font-size:12px;font-weight:900;line-height:1;letter-spacing:0;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;cursor:pointer;outline:none}
    .v-dept-picker:hover{background-color:#f4f6f8}.v-dept-picker:focus-visible{box-shadow:0 0 0 3px rgba(102,112,133,.18)}.v-dept-picker option{background:#fff;color:#344054}
    .v-dept-picker:only-child{flex-grow:1}
    .v-dept-picker+.v-board-trigger{flex:1 1 auto;width:auto;border-left:1px solid #eaecf0;border-radius:0 9px 9px 0}.v-dept-picker:not(:only-child){border-radius:9px 0 0 9px}
    .v-dept-picker+.v-board-trigger .v-board-trigger-label{max-width:260px}
    .v-stages-board{flex:1 1 auto; min-height:0; display:grid; grid-auto-flow:column; grid-auto-columns:minmax(270px, 1fr); gap:12px; overflow-x:auto; overflow-y:hidden; padding:2px 2px 12px; scroll-snap-type:x proximity; scrollbar-width:thin}
    .v-stage-col{min-width:270px; min-height:0; border:1px solid color-mix(in srgb,var(--stage-color,#667085) 20%,#e3e7ec); border-top:4px solid var(--stage-color,#667085); border-radius:12px; background:linear-gradient(180deg, #fff 0%, #f8fafc 100%); box-shadow:0 10px 24px rgba(15,23,42,0.06); display:flex; flex-direction:column; scroll-snap-align:start; overflow:hidden; transition:border-color .18s ease, box-shadow .18s ease}
    .v-stage-head{flex:0 0 auto; z-index:1; background:rgba(255,255,255,0.92); backdrop-filter:blur(10px); padding:12px 12px 10px; border-bottom:1px solid rgba(15,23,42,0.07)}
    .v-stage-title-row{display:flex; align-items:center; justify-content:space-between; gap:10px}
    .v-stage-title{display:flex; align-items:center; gap:8px; min-width:0; font-size:12px; font-weight:1000; color:#1f2937; letter-spacing:0}
    .v-stage-title span{overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
    .v-stage-icon{width:26px; height:26px; border-radius:6px; display:inline-flex; align-items:center; justify-content:center; color:var(--stage-color,var(--primary-readable,var(--primary,#d93025))); background:color-mix(in srgb,var(--stage-color,#667085) 10%,#fff); border:1px solid color-mix(in srgb,var(--stage-color,#667085) 22%,#fff); flex-shrink:0}
    .v-stage-count{display:inline-flex; align-items:center; justify-content:center; min-width:26px; height:24px; border-radius:999px; padding:0 8px; background:#eef2f7; color:#536071; font-size:11px; font-weight:1000}
    .v-stage-progress{display:flex; gap:4px; margin-top:10px}
    .v-stage-tick{height:3px; border-radius:999px; flex:1; background:#e5e7eb}
    .v-stage-tick.done{background:rgba(52,168,83,0.82)}
    .v-stage-tick.current{background:#fbbc04}
    .v-stage-list{display:flex; flex-direction:column; gap:7px; padding:9px; min-height:0; flex:1 1 auto; overflow:auto; -webkit-overflow-scrolling:touch; transition:background-color .18s ease}
    .v-stage-load{flex:0 0 auto; border:1px dashed rgba(15,23,42,0.12); border-radius:10px; padding:8px 10px; background:#f8fafc; color:#667085; font-size:11px; font-weight:950; text-align:center}
    .v-stage-load.done{display:none}
    .v-stage-card{appearance:none; border:1px solid rgba(15,23,42,0.08); border-radius:10px; padding:8px 10px; background:#fff; box-shadow:0 6px 14px rgba(15,23,42,0.045); cursor:pointer; text-align:left; transition:.16s ease; display:flex; flex-direction:column; gap:4px}
    .v-stage-card[draggable="true"]{cursor:grab}.v-stage-card[draggable="true"]:active{cursor:grabbing}.v-stage-card.is-dragging{opacity:.42;transform:scale(.98)}
    .v-stage-card-top{display:flex;align-items:center;gap:8px}.v-stage-card-top .v-stage-name{flex:1}.v-stage-drag-handle{display:none;flex:0 0 auto;color:#98a2b3;font-size:11px}.v-stage-card[draggable="true"] .v-stage-drag-handle{display:inline-flex}.v-stage-card[draggable="true"]:hover .v-stage-drag-handle{color:#1769aa}
    .v-stage-manual-badge{display:inline-flex;align-items:center;gap:4px;color:#805ad5;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em}
    .v-stage-col.is-drop-target{border-color:var(--stage-color,#667085);box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 18%,transparent),0 16px 32px rgba(15,23,42,.10)}.v-stage-col.is-drop-target .v-stage-list{background:color-mix(in srgb,var(--stage-color,#667085) 7%,#fff)}
    /* GP-528: the drop hint eases in and out with the column's highlight instead of popping. */
    .v-stage-head::after{content:'Drop to move here';display:block;height:0;margin-top:0;overflow:hidden;opacity:0;visibility:hidden;transform:translateY(-3px);color:var(--stage-color,#667085);font-size:10px;font-weight:1000;line-height:12px;transition:height .18s ease,margin-top .18s ease,opacity .18s ease,transform .18s ease,visibility 0s linear .18s}
    .v-stage-col.is-drop-target .v-stage-head::after{height:12px;margin-top:8px;opacity:1;visibility:visible;transform:none;transition:height .18s ease,margin-top .18s ease,opacity .18s ease,transform .18s ease,visibility 0s}
    .v-stage-card:hover{transform:translateY(-2px); border-color:rgba(var(--primary-rgb,217,48,37),0.26); box-shadow:0 14px 28px rgba(15,23,42,0.10)}
    .v-stage-name{min-width:0; color:#18222d; font-size:13px; font-weight:1000; line-height:1.15; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
    .v-stage-addr{min-width:0; font-size:12px; font-weight:900; color:#425466; line-height:1.2}
    .v-stage-addr .l2{display:block; margin-top:1px; color:#768293; font-size:11px; font-weight:850}
    .v-stage-card-foot{display:flex; align-items:center; justify-content:space-between; gap:8px; padding-top:1px; color:#98a2b3; font-size:10px; font-weight:900}
    .v-stage-empty{margin:auto; padding:22px 10px; text-align:center; color:#98a2b3; font-size:12px; font-weight:900; line-height:1.35}
    .v-stage-empty i{display:block; margin-bottom:8px; color:#c7ced8}
    .sp-ready{background:rgba(52,168,83,0.12); color:#137333; border:1px solid rgba(52,168,83,0.24)}
    .sp-pending{background:rgba(251,188,4,0.15); color:#7a5b00; border:1px solid rgba(251,188,4,0.28)}
    .sp-rej{background:rgba(217,48,37,0.12); color:#a50e0e; border:1px solid rgba(217,48,37,0.22)}
    .sp-cancel{background:rgba(95,99,104,0.14); color:#3c4043; border:1px solid rgba(95,99,104,0.24)}
    .sp-draft{background:rgba(102,112,133,0.13); color:#344054; border:1px solid rgba(102,112,133,0.24)}
    .v-overlay{position:fixed; inset:0; background:rgba(0,0,0,0.60); backdrop-filter: blur(3px); display:none; align-items:center; justify-content:center; z-index:2147483100; opacity:0; transition:opacity .16s ease}
    .v-overlay.active{display:flex; opacity:1}
    .v-modal{width:min(1720px, 96vw); height:min(1180px, 92vh); background:#fff; border-radius:24px; overflow:hidden; box-shadow:0 30px 90px rgba(0,0,0,0.50); display:flex; position:relative; animation:vUp .18s ease-out}
    @keyframes vUp{from{transform:translateY(16px); opacity:0}to{transform:translateY(0); opacity:1}}
    .v-m-side{width:420px; max-width:42%; background:#fff; border-right:1px solid rgba(15,23,42,0.08); display:flex; flex-direction:column}
    .v-m-head{padding:24px 24px 14px; border-bottom:1px solid rgba(15,23,42,0.08)}
    .v-m-title{font-weight:1000; font-size:16px; margin:0 0 8px}
    .v-m-status{font-weight:1000; font-size:12px; letter-spacing:.4px}
    .v-m-body{padding:18px 24px; overflow:auto; flex:1}
    .v-k{font-size:11px; font-weight:1000; color:#777; letter-spacing:.4px; text-transform:uppercase}
    .v-v{font-size:13px; font-weight:850; color:#222; margin-top:6px}
    .v-item{margin-bottom:16px}
    .v-customerInput{width:100%; border:1px solid rgba(17,24,39,0.12); border-radius:12px; background:#fff; padding:10px 12px; font:inherit; font-size:13px; font-weight:850; color:#18222d; outline:none; transition:border-color .16s ease, box-shadow .16s ease}
    .v-customerInput:focus{border-color:rgba(var(--primary-rgb,217,48,37),0.48); box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),0.12)}
    .v-customerRow{margin-top:4px}
    .v-customerSave{appearance:none; border:none; border-radius:12px; width:100%; padding:10px 12px; background:var(--primary,#d93025); color:var(--on-primary,#fff); font-size:12px; font-weight:1000; cursor:pointer; transition:.16s ease}
    .v-customerSave:hover:not([disabled]){background:var(--primary-dark,#b0261e); transform:translateY(-1px)}
    .v-customerSave[disabled]{opacity:.6; cursor:not-allowed; transform:none}
    .v-dlwrap{display:flex; flex-direction:column; gap:10px; margin-top:14px}
    .v-dlbtn{background:var(--primary,#d93025); color:var(--on-primary, #fff); text-decoration:none; padding:12px 12px; border-radius:14px; font-size:12px; font-weight:1000; display:flex; align-items:center; justify-content:center; gap:8px; transition:.16s ease}
    button.v-dlbtn{appearance:none; border:none; cursor:pointer; width:100%}
    .v-dlbtn:hover{background:var(--primary-dark,#b0261e)}
    .v-dlbtn.secondary{background:#fff; color:#333; border:1px solid rgba(0,0,0,0.12)}
    .v-dlbtn.secondary:hover{border-color:rgba(var(--primary-rgb,217,48,37),0.45); color:var(--primary-readable, var(--primary,#d93025))}
    .v-dlbtn.disabled{opacity:.45; pointer-events:none}
    .v-m-foot{padding:18px 24px; border-top:1px solid rgba(15,23,42,0.08); display:flex; flex-direction:column; gap:10px}
    .v-side-actions{display:flex; flex-direction:column; gap:10px}
    .v-side-chip{display:flex; align-items:center; gap:8px; padding:12px 13px; border-radius:14px; background:#edf2f7; color:#1b2430; font-size:12px; font-weight:900; border:1px solid rgba(0,0,0,0.08)}
    .v-side-chip.pending i{animation:fa-spin 1.3s linear infinite}
    .v-side-chip.corrected{background:#f7edff; color:#5e1681; border-color:#d7b7ff; align-items:flex-start; line-height:1.35}
    .v-side-chip.corrected i{margin-top:1px}
    .v-side-chip.change-pending{background:#fff8e1; color:#7a4b00; border-color:#f4d58d; align-items:flex-start; line-height:1.35}
    .v-side-chip.change-pending i{margin-top:1px}
    .v-side-pop{display:none; flex-direction:column; gap:8px; padding:12px; border-radius:14px; background:#fff; border:1px solid rgba(0,0,0,0.10); box-shadow:0 16px 34px rgba(0,0,0,0.14)}
    .v-side-pop.active{display:flex}
    .v-closebtn{background:#fff; border:1px solid rgba(0,0,0,0.12); padding:12px 12px; border-radius:14px; cursor:pointer; font-weight:1000; color:#333}
    .v-upgrade-overlay{position:fixed; inset:0; display:none; align-items:center; justify-content:center; background:rgba(8,12,18,0.44); backdrop-filter:blur(4px); z-index:120}
    .v-upgrade-overlay.active{display:flex}
    .v-upgrade-dialog{width:min(720px, calc(100% - 40px)); max-height:min(760px, calc(100% - 40px)); overflow:auto; background:#fff; border-radius:24px; box-shadow:0 26px 80px rgba(0,0,0,0.30); padding:24px; color:#1b2430}
    .v-upgrade-head{display:flex; align-items:flex-start; justify-content:space-between; gap:18px; margin-bottom:18px}
    .v-upgrade-title{font-size:22px; font-weight:1000; letter-spacing:-.03em; color:#18222d; margin-bottom:4px}
    .v-upgrade-sub{margin-top:6px; font-size:13px; font-weight:800; line-height:1.5; color:#5f6b76}
    .v-upgrade-type{padding:7px 11px; border-radius:999px; background:#eef3f8; color:#405364; font-size:11px; font-weight:1000; text-transform:uppercase; letter-spacing:.05em; white-space:nowrap}
    .v-upgrade-form{display:flex; flex-direction:column; gap:12px}
    .v-upgrade-section{padding:0; border:none; background:transparent}
    .v-upgrade-sectionTitle{display:block; font-size:12px; font-weight:900; color:#314150; margin-bottom:12px}
    .v-upgrade-field{display:flex; flex-direction:column; gap:7px}
    .v-upgrade-field + .v-upgrade-field{margin-top:12px}
    .v-upgrade-field label{font-size:12px; font-weight:900; color:#314150}
    .v-upgrade-field input,.v-upgrade-field textarea{width:100%; border:1px solid rgba(17,24,39,0.12); border-radius:14px; background:#fff; padding:12px 14px; font:inherit; font-size:14px; color:#18222d; outline:none; transition:border-color .16s ease, box-shadow .16s ease}
    .v-upgrade-field textarea{min-height:112px; resize:vertical; line-height:1.45}
    .v-upgrade-field input:focus,.v-upgrade-field textarea:focus{border-color:rgba(var(--primary-rgb,217,48,37),0.5); box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),0.12)}
    .v-upgrade-hint{font-size:11px; font-weight:800; line-height:1.45; color:#6a7783}
    .v-upgrade-scopeGroup{display:flex; gap:8px; margin-bottom:2px}
    .v-upgrade-scopeBtn{flex:1; appearance:none; border:1px solid rgba(17,24,39,0.12); background:#fff; border-radius:14px; padding:12px 14px; display:flex; align-items:center; gap:10px; cursor:pointer; transition:.16s ease}
    .v-upgrade-scopeBtn:hover{border-color:rgba(0,0,0,0.22)}
    .v-upgrade-scopeBtn.active{border-color:rgba(var(--primary-rgb,217,48,37),0.42); background:rgba(var(--primary-rgb,217,48,37),0.05); box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),0.10)}
    .v-upgrade-scopePrice{font-size:15px; font-weight:1000; color:#18222d; line-height:1.2}
    .v-upgrade-scopePrice s{color:#7b8794; margin-right:4px; font-weight:900}
    .v-upgrade-scopeBody{display:flex; flex-direction:column; gap:2px}
    .v-upgrade-scopeTitle{font-size:12px; font-weight:950; color:#222}
    .v-upgrade-ccList{display:flex; flex-direction:column; gap:8px; margin-bottom:8px}
    .v-upgrade-ccRow{display:flex; align-items:center; gap:8px}
    .v-upgrade-ccInput{flex:1; border:1px solid rgba(17,24,39,0.12); border-radius:14px; background:#fff; padding:12px 14px; font:inherit; font-size:14px; color:#18222d; outline:none; transition:border-color .16s ease, box-shadow .16s ease}
    .v-upgrade-ccInput:focus{border-color:rgba(var(--primary-rgb,217,48,37),0.5); box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),0.12)}
    .v-upgrade-ccRemove{width:32px; height:32px; border-radius:10px; border:1px solid rgba(17,24,39,0.10); background:#fff; display:flex; align-items:center; justify-content:center; cursor:pointer; color:#94a3b8; font-size:13px; transition:.14s ease; flex-shrink:0}
    .v-upgrade-ccRemove:hover{background:rgba(var(--primary-rgb,217,48,37),0.04); color:var(--primary-readable, var(--primary,#d93025)); border-color:rgba(var(--primary-rgb,217,48,37),0.24)}
    .v-upgrade-addCc{display:inline-flex; align-items:center; gap:5px; padding:6px 12px; border-radius:10px; border:1px dashed rgba(17,24,39,0.18); background:transparent; font-size:12px; font-weight:900; color:#5f6b76; cursor:pointer; transition:.14s ease; align-self:flex-start}
    .v-upgrade-addCc:hover{border-color:rgba(var(--primary-rgb,217,48,37),0.35); color:var(--primary-readable, var(--primary,#d93025)); background:rgba(var(--primary-rgb,217,48,37),0.03)}
    .v-upgrade-actions{display:flex; align-items:center; justify-content:space-between; gap:14px; margin-top:8px}
    .v-upgrade-price{font-size:14px; font-weight:900; color:#1f2d3a}
    .v-upgrade-price strong{font-size:20px; color:#101a24; letter-spacing:-.03em}
    .v-upgrade-discount{font-size:12px; font-weight:900; color:#137333; margin-top:4px}
    .v-upgrade-discount s{color:#6f8b74; margin-right:4px}
    .v-upgrade-btns{display:flex; gap:10px}
    .v-upgrade-btn{appearance:none; border:none; border-radius:14px; padding:12px 16px; font-size:13px; font-weight:1000; cursor:pointer; transition:.16s ease}
    .v-upgrade-btn.secondary{background:#eef2f6; color:#334155}
    .v-upgrade-btn.secondary:hover{background:#e2e8f0}
    .v-upgrade-btn.primary{background:var(--primary,#d93025); color:var(--on-primary,#fff); box-shadow:0 16px 28px rgba(var(--primary-rgb,217,48,37),0.20)}
    .v-upgrade-btn.primary:hover{background:var(--primary-dark,#b0261e); transform:translateY(-1px)}
    .v-upgrade-btn[disabled]{opacity:.58; cursor:not-allowed; transform:none; box-shadow:none}
    .v-m-frame{flex:1; background:#525659; position:relative}
    .v-report-tabs{position:absolute; top:0; left:0; right:0; height:62px; padding:0 16px; display:flex; align-items:center; gap:8px; overflow-x:auto; scrollbar-width:none; background:linear-gradient(180deg, #eef2f6 0%, #e6ebf2 100%); border-bottom:1px solid rgba(15,23,42,0.08); z-index:20}
    .v-report-tabRow{display:flex; flex-direction:row; flex-wrap:nowrap; align-items:center; justify-content:flex-start; gap:8px; width:100%; overflow-x:auto; scrollbar-width:none}
    .v-report-tabRow::-webkit-scrollbar{display:none}
    .v-report-tab{appearance:none; border:1px solid rgba(15,23,42,0.10); display:inline-flex; align-items:center; gap:8px; padding:10px 14px; border-radius:14px; background:rgba(255,255,255,0.72); backdrop-filter:blur(10px); color:#344054; font-size:12px; font-weight:1000; letter-spacing:.02em; white-space:nowrap; cursor:pointer; transition:.18s ease}
    .v-report-tab:hover:not(:disabled):not(.active){transform:translateY(-1px); border-color:rgba(15,23,42,0.18); background:rgba(255,255,255,0.88); box-shadow:0 10px 22px rgba(15,23,42,0.08)}
    .v-report-tab.active{background:#fff; border-color:rgba(var(--primary-rgb,217,48,37),0.24); color:var(--primary-readable, var(--primary,#d93025)); box-shadow:0 14px 28px rgba(15,23,42,0.08)}
    .v-report-tab.pending{background:rgba(255,255,255,0.52); color:#667085; cursor:default}
    .v-report-tab.hidden{display:none}
    .v-report-tab.is-info-tab{display:none}
    .v-frame-stage{position:absolute; inset:62px 0 60px; overflow:hidden}
    .v-measure-tabs{position:absolute; top:0; left:0; right:0; height:46px; padding:8px 16px; display:none; align-items:center; gap:8px; overflow-x:auto; scrollbar-width:none; background:rgba(248,250,252,0.96); border-bottom:1px solid rgba(15,23,42,0.08); z-index:18}
    .v-measure-tabs.active{display:flex}
    .v-measure-tabs::-webkit-scrollbar{display:none}
    .v-measure-tab{appearance:none; border:1px solid transparent; display:inline-flex; align-items:center; gap:7px; padding:7px 11px; border-radius:999px; background:transparent; color:#526071; font-size:11px; font-weight:950; white-space:nowrap; cursor:pointer; transition:.18s ease}
    .v-measure-tab:hover:not(:disabled):not(.active){background:#fff; border-color:rgba(15,23,42,0.08); color:#344054}
    .v-measure-tab.active{background:#fff; border-color:rgba(15,23,42,0.10); color:#1f2937; box-shadow:0 8px 18px rgba(15,23,42,0.08)}
    .v-measure-tab.pending{color:#7b8794}
    .v-measure-tab:disabled{cursor:default}
    .v-frame-stage.has-measure-tabs #vmFrame,
    .v-frame-stage.has-measure-tabs #vmMapCanvas,
    .v-frame-stage.has-measure-tabs #vmInstantPane{
      top:46px;
      height:calc(100% - 46px);
    }
    #vmFrame{position:absolute; inset:0; width:100%; height:100%; border:none; display:none}
    #vmMapCanvas{position:absolute; inset:0; display:none}
    .modal-close-x{position:absolute; top:10px; right:10px; width:40px; height:40px; border-radius:2px; background:#fefefe; z-index:100; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:16px; color:#555; transition:.18s ease}
    .modal-close-x:hover{background:#f0f0f0; color:#333}
    .pending-overlay{position:absolute; top:10px; right:10px; background:#fefefe; padding:0px 20px 20px; border-radius:14px; border-top-right-radius:2px; box-shadow:0 10px 28px rgba(0,0,0,0.24); z-index:10; display:none; width:500px}
    .pending-overlay.pdf-preview-disabled{left:18px; right:18px; top:18px; bottom:18px; width:auto; padding:22px; border-radius:16px; border-top-right-radius:16px; display:flex; align-items:center; justify-content:center; box-sizing:border-box; overflow:auto}
    .v-frame-stage.has-measure-tabs .pending-overlay.pdf-preview-disabled{top:64px}
    .v-pdf-debug-card{width:min(420px,100%); text-align:center; display:grid; justify-items:center; gap:12px; color:#344054}
    .v-pdf-debug-card > i{font-size:30px; color:var(--primary-readable,var(--primary,#d93025))}
    .v-pdf-debug-card h4{margin:0; font-size:18px; color:#101828}
    .v-pdf-debug-card p{margin:0; font-size:12px; font-weight:800; line-height:1.5; color:#667085}
    .v-pdf-debug-card .v-dlbtn{width:auto; min-width:180px; justify-content:center}
    .pending-overlay.cancelled{border:1px solid rgba(95,99,104,0.18)}
    .v-instant-pane{position:absolute; inset:0; display:none; background:linear-gradient(180deg, #f8fafc 0%, #eef2f7 100%); color:#18222d}
    .v-instant-pane.active{display:flex}
    .v-instant-scene{position:relative; flex:1; min-width:0; overflow:hidden; background:radial-gradient(circle at top left, rgba(255,255,255,0.18), transparent 38%), linear-gradient(135deg, #152231 0%, #24384a 48%, #304d63 100%)}
    .v-instant-canvas{position:absolute; inset:0; width:100%; height:100%; touch-action:none; cursor:grab; display:block}
    .v-instant-canvas.is-dragging{cursor:grabbing}
    .v-instant-labels{position:absolute; inset:0; pointer-events:none; z-index:1; overflow:hidden}
    .v-instant-label{position:absolute; transform:translate(-50%,-50%); display:flex; flex-direction:column; align-items:center; gap:8px}
    .v-instant-labelLine{width:2px; height:18px; background:rgba(255,255,255,0.78); box-shadow:0 0 10px rgba(0,0,0,0.18)}
    .v-instant-labelBubble{min-width:40px; height:40px; padding:0 10px; border-radius:999px; background:rgba(10,18,28,0.88); border:1px solid rgba(255,255,255,0.18); color:#fff; font-size:12px; font-weight:1000; display:flex; align-items:center; justify-content:center; box-shadow:0 18px 40px rgba(0,0,0,0.24)}
    .v-instant-label.structure-label .v-instant-labelBubble{min-width:34px; height:34px; padding:0 12px; background:rgba(255,255,255,0.96); color:#142132; border-color:rgba(17,24,39,0.08); box-shadow:0 20px 44px rgba(0,0,0,0.28)}
    .v-instant-label.structure-label .v-instant-labelLine{background:rgba(255,255,255,0.92); height:22px}
    .v-instant-controls{position:absolute; top:14px; left:14px; z-index:2; display:flex; align-items:center; gap:8px; flex-wrap:wrap; pointer-events:auto}
    .v-instant-ctrl{appearance:none; border:none; border-radius:999px; padding:9px 12px; background:rgba(8,16,24,0.74); color:#fff; font-size:11px; font-weight:1000; letter-spacing:.02em; cursor:pointer; border:1px solid rgba(255,255,255,0.14); box-shadow:0 14px 34px rgba(0,0,0,0.22); backdrop-filter:blur(10px); transition:.16s ease}
    .v-instant-ctrl:hover{transform:translateY(-1px); border-color:rgba(255,255,255,0.3)}
    .v-instant-ctrl.active{background:rgba(255,255,255,0.16); border-color:rgba(255,255,255,0.36)}
    .v-instant-zoom{display:inline-flex; align-items:center; gap:8px; padding:8px 12px; border-radius:999px; background:rgba(8,16,24,0.74); border:1px solid rgba(255,255,255,0.14); box-shadow:0 14px 34px rgba(0,0,0,0.22); backdrop-filter:blur(10px); pointer-events:auto; position:relative; z-index:4}
    .v-instant-zoom input{width:120px; height:18px; accent-color:#fff; cursor:pointer; pointer-events:auto; appearance:auto; -webkit-appearance:auto; background:transparent; touch-action:pan-x; position:relative; z-index:5}
    .v-instant-loading{position:absolute; z-index:3; left:50%; top:50%; width:auto; transform:translate(-50%,-50%); padding:0; border-radius:0; background:transparent; border:none; backdrop-filter:none; color:#fff; font-weight:1000; font-size:18px; line-height:1.35; text-align:center; box-shadow:none; display:inline-flex; align-items:center; justify-content:center; gap:10px; white-space:nowrap; text-shadow:0 2px 10px rgba(0,0,0,0.42)}
    .v-instant-loadingIcon{width:auto; height:auto; margin:0; border-radius:0; display:flex; align-items:center; justify-content:center; background:transparent; color:#fff; font-size:18px}
    .v-instant-loadingTitle{font-size:18px; font-weight:1000; margin-bottom:0}
    .v-instant-loadingText{font-size:12px; font-weight:850; color:rgba(255,255,255,0.82)}
    .v-instant-loading.error{width:min(440px, calc(100% - 40px)); padding:22px 24px; border-radius:18px; background:rgba(91,27,27,0.82); border:1px solid rgba(255,170,170,0.2); backdrop-filter:blur(14px); box-shadow:0 24px 70px rgba(0,0,0,0.34); display:block; white-space:normal; text-shadow:none}
    .v-instant-loading.error .v-instant-loadingIcon{width:42px; height:42px; margin:0 auto 12px; border-radius:999px; background:rgba(255,255,255,0.12)}
    .v-instant-loading.error .v-instant-loadingTitle{font-size:15px; margin-bottom:5px}
    .v-instant-stats{width:280px; flex-shrink:0; min-height:0; overflow-x:hidden; overflow-y:auto; -webkit-overflow-scrolling:touch; background:linear-gradient(180deg, #ffffff 0%, #f8fafc 100%); border-left:1px solid rgba(15,23,42,0.08); padding:18px; display:flex; flex-direction:column; gap:12px}
    .v-instant-tabs{display:flex; align-items:flex-end; gap:4px; padding:0 4px; border-bottom:1px solid rgba(15,23,42,0.10)}
    .v-instant-tab{appearance:none; margin:0; min-height:40px; border:1px solid rgba(15,23,42,0.10); border-bottom:none; border-radius:12px 12px 0 0; padding:10px 14px 9px; background:rgba(226,232,240,0.55); color:#526071; font-size:11px; font-weight:1000; letter-spacing:.02em; cursor:pointer; transition:.16s ease; position:relative; top:1px; display:inline-flex; align-items:center; justify-content:center}
    .v-instant-tab:hover{background:#edf2f7; color:#1f2937}
    .v-instant-tab.active{background:#fff; color:#132030; border-color:rgba(15,23,42,0.14); box-shadow:0 10px 24px rgba(15,23,42,0.08)}
    .v-instant-tab.muted{color:#94a3b8}
    .v-instant-tab.active.muted{color:#132030}
    .v-instant-head{padding:14px 16px; border-radius:16px; background:#fff; border:1px solid rgba(15,23,42,0.08); box-shadow:0 8px 24px rgba(15,23,42,0.04)}
    .v-instant-headTitle{font-size:13px; font-weight:1000; text-transform:uppercase; letter-spacing:.5px}
    .v-instant-headMeta{margin-top:6px; font-size:12px; font-weight:800; color:#667085; line-height:1.45}
    .v-instant-metric{padding:14px 16px; border-radius:16px; background:#fff; border:1px solid rgba(15,23,42,0.08); box-shadow:0 8px 24px rgba(15,23,42,0.04)}
    .v-instant-k{font-size:10px; font-weight:1000; letter-spacing:.45px; text-transform:uppercase; color:#667085}
    .v-instant-v{margin-top:6px; font-size:20px; font-weight:1000; letter-spacing:-.02em}
    .v-instant-actionWrap{margin-top:auto}
    .v-instant-action{appearance:none; width:100%; border:1px solid rgba(15,23,42,0.10); border-radius:14px; padding:12px 14px; background:#fff; color:#18222d; font-size:12px; font-weight:1000; display:flex; align-items:center; justify-content:center; gap:8px; cursor:pointer; transition:transform .16s ease, border-color .16s ease, background .16s ease, box-shadow .16s ease; box-shadow:0 10px 24px rgba(15,23,42,0.08)}
    .v-instant-action:hover:not([disabled]){border-color:rgba(var(--primary-rgb,217,48,37),0.28); box-shadow:0 14px 28px rgba(15,23,42,0.12); transform:translateY(-1px)}
    .v-instant-action:active:not([disabled]){transform:translateY(0); box-shadow:0 8px 18px rgba(15,23,42,0.1)}
    .v-instant-action:focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),0.35); outline-offset:2px}
    .v-instant-action[disabled]{opacity:.48; cursor:not-allowed; box-shadow:none}
    .v-instant-action.secondary{background:#f8fafc; border-color:rgba(15,23,42,0.10)}
    .v-instant-actionStack{margin-top:auto; display:flex; flex-direction:column; gap:10px}
    .v-instant-actionMobileLabel{display:none}
    .v-instant-coverageNote{padding:12px 14px; border-radius:14px; background:#f8fafc; border:1px solid rgba(15,23,42,0.08); color:#526071; font-size:11px; font-weight:850; line-height:1.45}
    .v-instant-emptyState{padding:16px; border-radius:16px; background:linear-gradient(180deg, rgba(126,32,32,0.28), rgba(58,14,14,0.34)); border:1px solid rgba(255,196,196,0.22); box-shadow:0 14px 32px rgba(0,0,0,0.16)}
    .v-instant-emptyTitle{display:flex; align-items:center; gap:10px; font-size:13px; font-weight:1000; letter-spacing:.02em; color:#fff}
    .v-instant-emptyTitle i{color:#ffc7c7}
    .v-instant-emptyText{margin-top:10px; font-size:12px; font-weight:850; line-height:1.55; color:rgba(255,255,255,0.88)}
    .v-instant-emptyRefund{margin-top:12px; padding-top:12px; border-top:1px solid rgba(255,255,255,0.14); font-size:13px; font-weight:1000; line-height:1.55; color:#fff}
    .v-frame-footer{position:absolute; left:0; right:0; bottom:0; height:60px; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 16px; background:linear-gradient(180deg, rgba(11,17,24,0.86), rgba(11,17,24,0.94)); z-index:20}
    .v-frame-footerLeft,.v-frame-footerRight{display:flex; align-items:center; gap:10px}
    .v-footer-chip{display:inline-flex; align-items:center; gap:8px; padding:9px 12px; border-radius:999px; background:rgba(255,255,255,0.12); color:#fff; font-size:12px; font-weight:900}
    .v-footer-chip.pending i{animation:fa-spin 1.3s linear infinite}
    .v-footer-btn{appearance:none; border:none; display:inline-flex; align-items:center; gap:8px; padding:10px 13px; border-radius:999px; background:#fff; color:#1b2430; font-size:12px; font-weight:1000; cursor:pointer; transition:.16s ease}
    .v-footer-btn:hover{transform:translateY(-1px)}
    .v-footer-btn.primary{background:var(--primary,#d93025); color:#fff}
    .v-footer-btn.secondary{background:rgba(255,255,255,0.14); color:#fff; border:1px solid rgba(255,255,255,0.14)}
    .v-footer-btn.secondary[disabled]{opacity:.6; cursor:default}
    .v-footer-pop{position:absolute; left:16px; bottom:70px; display:none; flex-direction:column; gap:8px; padding:12px; border-radius:16px; background:#fff; box-shadow:0 18px 42px rgba(0,0,0,0.26); width:280px; z-index:24}
    .v-footer-pop.active{display:flex}
    .v-footer-popTitle{font-size:12px; font-weight:1000; color:#1b2430}
    .v-footer-popText{font-size:11px; font-weight:800; color:#666; line-height:1.4}
    .v-footer-popActions{display:flex; flex-direction:column; gap:8px}
    .v-footer-option{appearance:none; border:1px solid rgba(0,0,0,0.10); background:#fff; color:#1b2430; padding:11px 12px; border-radius:12px; display:flex; align-items:center; justify-content:space-between; gap:10px; font-size:12px; font-weight:1000; cursor:pointer}
    .v-footer-option:hover{border-color:rgba(0,0,0,0.22)}
    .v-delivery-badge{position:absolute; right:10px; bottom:10px; z-index:3; display:inline-flex; align-items:center; gap:6px; padding:5px 9px; border-radius:999px; font-size:10px; font-weight:1000; letter-spacing:.3px; text-transform:uppercase; box-shadow:0 4px 12px rgba(0,0,0,0.18); color:#fff; background:rgba(16,27,38,0.66)}
    .v-delivery-badge.instant-only{background:rgba(26,115,232,0.94)}
    .v-delivery-badge.instant-both{background:rgba(13,115,119,0.94)}
    .v-meta-tag-instant{background:#e8f0fe; color:#174ea6; border-color:rgba(23,78,166,0.16)}
    .v-i-tip{display:inline-flex; align-items:center; justify-content:center; width:14px; height:14px; margin-left:4px; border-radius:50%; background:rgba(255,255,255,0.14); color:#fff; font-size:9px; font-weight:1000; position:relative; cursor:help}
    .v-i-tip .v-i-bubble{display:none; position:absolute; right:0; bottom:calc(100% + 8px); width:180px; padding:10px 12px; border-radius:12px; background:#08111a; border:1px solid rgba(255,255,255,0.10); color:#fff; font-size:11px; font-weight:800; line-height:1.45; box-shadow:0 16px 40px rgba(0,0,0,0.30)}
    .v-i-tip:hover .v-i-bubble{display:block}
    .sb-logout-low{display:flex; align-items:center; justify-content:center; gap:8px; font-weight:900; font-size:12px; color:#777; text-decoration:none; padding:10px 0 2px; margin-top:auto; cursor:pointer; user-select:none}
    .sb-logout-low:hover{color:var(--primary-readable, var(--primary,#d93025))}
    .sb-logout-slot{margin-top:auto}
    .v-pagination{display:flex; align-items:center; justify-content:center; gap:8px; padding:12px 0 2px; flex-wrap:wrap; flex:0 0 auto; min-height:0}
    .v-pgbtn{background:#fff; border:1px solid rgba(0,0,0,0.10); border-radius:10px; padding:8px 14px; font-weight:950; font-size:12px; color:#333; cursor:pointer; transition:.16s ease; user-select:none}
    .v-pgbtn:hover:not(.disabled):not(.active){border-color:rgba(var(--primary-rgb,217,48,37),0.45); color:var(--primary-readable, var(--primary,#d93025))}
    .v-pgbtn.active{border-color:rgba(var(--primary-rgb,217,48,37),0.55); background:var(--primary,#d93025); color:var(--on-primary, #fff)}
    .v-pgbtn.disabled{opacity:.35; cursor:default; pointer-events:none}

    /* ==========================================================
       MOBILE RESPONSIVE: the app is at most 820px wide (a phone, or a
       desktop page narrowed by a docked window, GP-239). Layout follows the
       app's own width (container v-app); the report modal follows the viewport.
       ========================================================== */
    @container v-app (max-width: 820px){

      /* --- Mobile control strip --- */
      .v-wrap{
        display:grid;
        grid-template-columns:minmax(0,1fr) auto;
        grid-template-rows:auto auto auto auto minmax(0,1fr) auto;
      }
      .v-search{grid-column:1 / -1;grid-row:4;margin-top:8px}
      .v-bar{display:contents}
      .v-head{display:flex;grid-column:1 / -1;grid-row:1;gap:8px;padding-bottom:0;flex-wrap:wrap}
      .v-title{display:flex;gap:8px;margin-bottom:0;flex:1 1 auto}
      .v-title>i{width:28px;height:28px;font-size:15px;border-radius:8px}
      .v-title h1{font-size:clamp(18px,4.5vw,24px);line-height:36px;white-space:nowrap}
      .v-actions{
        width:auto;
        flex:0 0 auto;
        justify-content:flex-end;
        gap:8px;
      }

      /* --- View toggle buttons: compact --- */
      .v-btn{
        padding:9px 10px;
        font-size:12px;
        border-radius:12px;
      }
      .v-pill{
        padding:9px 12px;
      }
      .v-actions .v-btn{padding:0 10px;gap:6px}
      .v-actions .v-manage-wrap .v-btn{padding:0 8px;font-size:11px}

      .v-leftbar{
        display:contents;
      }
      .v-stages-summary{grid-column:1 / -1;grid-row:3;margin-top:10px}
      .v-count{
        display:none;
      }
      #vResults{grid-column:1 / -1;grid-row:5;min-height:0}
      #vResults:has(>.v-grid),
      #vResults:has(>.v-list){padding-top:8px;box-sizing:border-box}
      .v-pagination{grid-column:1 / -1;grid-row:6}

      /* --- Tile grid: single column on small phones, 2 col on wider --- */
      .v-grid{
        grid-template-columns:1fr;
        gap:12px;
        padding-bottom:12px;
      }
      @container v-app (min-width: 480px){
        .v-grid{
          grid-template-columns:repeat(2, 1fr);
        }
      }

      /* --- Tiles: compact --- */
      .v-tile{
        border-radius:14px;
        box-shadow:0 6px 18px rgba(0,0,0,0.07);
      }
      .v-tile:hover{
        transform:none;
        box-shadow:0 6px 18px rgba(0,0,0,0.07);
      }
      .v-tile:active{
        transform:scale(0.985);
      }
      .v-thumb{height:140px}
      .v-body{padding:10px 12px 10px; gap:6px}
      .v-addr{font-size:13px}
      .v-addr .l2{font-size:11px}
      .v-meta{font-size:11px}
      .v-foot{font-size:10px}

      /* --- List view: convert to card layout (table doesn't fit) --- */
      .v-list{
        border-radius:14px;
        box-shadow:0 6px 18px rgba(0,0,0,0.07);
      }
      .v-lhead{
        display:none !important;
      }
      .v-lscroll{
        max-height:none;
        overflow:auto;
      }
      .v-lrow{
        display:flex !important;
        flex-direction:column;
        gap:6px;
        padding:12px 14px;
        border:0;
      }
      .v-lrow .v-lcell{
        padding:0;
      }
      /* Re-order list row cells for card layout */
      .v-lrow .v-lcell[data-col="address"]{order:1}
      .v-lrow .v-lcell[data-col="status"]{order:2}
      .v-lrow .v-lcell[data-col="resident"]{order:3}
      .v-lrow .v-lcell[data-col="created_at"]{order:4;color:#999!important;font-size:11px!important}
      .v-lrow .v-statuspill{
        font-size:10px;
        padding:5px 8px;
      }
      .v-stages-summary{min-width:170px;height:36px;flex-shrink:0}.v-board-trigger{font-size:12px;padding-left:8px;gap:8px}.v-board-trigger-icon{width:24px;height:24px}.v-board-menu{min-width:210px}
      .v-stages-summary.visible{
        grid-column:1 / -1;
        grid-row:2;
        width:100%;
        min-width:0;
        margin:8px 0;
      }
      /* --- Stages: a focused, touch-friendly single-stage feed --- */
      .v-mobile-stage-nav{position:relative;display:flex;order:2;flex:0 0 auto;min-width:0}
      .v-mobile-stage-arrow{position:absolute;top:50%;transform:translateY(-50%);z-index:2;display:grid;place-items:center;width:40px;height:44px;padding:0;border:0;border-radius:10px;background:#fff;color:var(--primary-readable,var(--primary,#d93025));font-size:16px;cursor:pointer}
      .v-mobile-stage-arrow[data-stage-step="-1"]{left:0}
      .v-mobile-stage-arrow[data-stage-step="1"]{right:0}
      .v-mobile-stage-arrow:disabled{color:#c5cad1;cursor:default}
      .v-mobile-stage-arrow:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      .v-mobile-stage-switcher{
        display:flex;
        order:2;
        flex:1 1 auto;
        min-width:0;
        gap:8px;
        overflow-x:auto;
        padding:4px 15% 8px;
        margin:0 -2px;
        scroll-snap-type:x mandatory;
        overscroll-behavior-x:contain;
        -webkit-mask-image:linear-gradient(to right,transparent,black 18%,black 82%,transparent);
        mask-image:linear-gradient(to right,transparent,black 18%,black 82%,transparent);
        scrollbar-width:none;
        -webkit-overflow-scrolling:touch;
      }
      .v-mobile-stage-switcher::-webkit-scrollbar{display:none}
      .v-mobile-stage-option{
        appearance:none;
        flex:0 0 100%;
        min-width:0;
        justify-content:center;
        scroll-snap-align:center;
        display:inline-flex;
        align-items:center;
        gap:7px;
        min-height:38px;
        padding:8px 11px;
        border:1px solid color-mix(in srgb,var(--stage-color,#667085) 22%,#dce2e8);
        border-radius:11px;
        background:#fff;
        color:#425466;
        font:950 12px/1 inherit;
        white-space:nowrap;
        cursor:pointer;
      }
      .v-mobile-stage-option > span:first-child{overflow:hidden;text-overflow:ellipsis}
      .v-mobile-stage-option[aria-selected="true"]{
        color:color-mix(in srgb,var(--stage-color,#667085) 80%,#17212b);
        border-color:color-mix(in srgb,var(--stage-color,#667085) 48%,#dce2e8);
        background:color-mix(in srgb,var(--stage-color,#667085) 11%,#fff);
        box-shadow:0 3px 10px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent);
      }
      .v-mobile-stage-option:focus-visible{outline:3px solid color-mix(in srgb,var(--stage-color,#667085) 28%,transparent); outline-offset:2px}
      .v-mobile-stage-count{display:inline-flex; align-items:center; justify-content:center; min-width:19px; height:19px; padding:0 5px; border-radius:999px; background:rgba(15,23,42,.08); color:inherit; font-size:10px}
      .v-stages-board{
        order:1;
        position:relative;
        display:block;
        flex:1 1 0;
        height:0;
        min-height:0;
        overflow:hidden;
        padding:2px 2px 10px;
        touch-action:pan-y;
      }
      .v-stage-col{
        position:absolute;
        inset:2px 2px 10px;
        display:flex;
        width:auto;
        transform:translateX(calc(var(--stage-offset, 0) * 100% + var(--stage-offset, 0) * 14px));
        transition:none;
        min-width:0;
        min-height:0;
        height:auto;
        max-height:none;
        border-radius:14px;
        box-shadow:0 6px 18px rgba(0,0,0,0.07);
      }
      .v-stages-board.is-dragging .v-stage-col{transition:none}
      .v-stage-head{padding:12px 13px 10px}
      .v-stage-list{min-height:0;padding:10px;gap:8px;overflow-y:auto;overscroll-behavior:contain}
      .v-stage-card{padding:12px; gap:5px; border-radius:11px}
      .v-stage-name{font-size:14px}
      .v-stage-addr{font-size:12px}
      .v-stage-card-foot{padding-top:3px; font-size:11px}
      .v-stage-card:hover{
        transform:none;
        box-shadow:0 8px 18px rgba(15,23,42,0.06);
      }
      .v-stage-card:active{transform:scale(0.985)}

    }
    @media (max-width: 820px){
      /* --- Modal: full screen, stacked --- */
      .v-overlay{
        align-items:flex-end;
        justify-content:center;
      }
      .v-modal{
        width:100vw !important;
        height:100vh !important;
        max-width:100vw !important;
        max-height:100vh !important;
        border-radius:0;
        flex-direction:column;
        animation:vSlideUp .22s ease-out;
      }
      @keyframes vSlideUp{
        from{transform:translateY(100%); opacity:0.7}
        to{transform:translateY(0); opacity:1}
      }

      .v-m-side{display:contents}
      .v-m-head{
        padding:14px 16px 10px;
        position:relative;
        order:1;
        background:#f8f9fa;
        z-index:3;
        border-bottom:1px solid rgba(0,0,0,0.08);
        flex-shrink:0;
      }
      .v-m-title{font-size:14px; margin:0 0 6px; padding-right:54px}
      .v-m-body{order:3; padding:12px 16px; overflow:auto; -webkit-overflow-scrolling:touch}
      .v-m-body .v-item{margin-bottom:10px}
      .v-m-body .v-k{font-size:10px}
      .v-m-body .v-v{font-size:12px; margin-top:4px}
      .v-m-foot{order:4; padding:10px 16px; flex-shrink:0}
      .v-modal:not(.mobile-tab-info) .v-m-body,
      .v-modal:not(.mobile-tab-info) .v-m-foot{display:none !important}
      .v-modal.mobile-tab-info .v-m-body{display:block; flex:1 1 auto; min-height:0}
      .v-modal.mobile-tab-info .v-m-foot{display:block}
      .v-dlbtn{padding:10px 12px; font-size:13px; border-radius:12px}

      .v-m-frame{
        order:2;
        flex:1;
        min-height:0;
        width:100%;
      }
      .v-modal.mobile-tab-info .v-m-frame{
        flex:0 0 62px;
        min-height:62px;
        background:#e6ebf2;
      }
      .v-modal.mobile-tab-info .v-frame-stage,
      .v-modal.mobile-tab-info .v-frame-footer{display:none !important}
      .v-report-tab.is-info-tab{display:inline-flex}

      /* Close X repositioned for mobile — fixed so always visible */
      .modal-close-x{
        position:fixed;
        top:10px; right:10px;
        width:40px; height:40px;
        border-radius:12px;
        background:rgba(255,255,255,0.95);
        box-shadow:0 2px 12px rgba(0,0,0,0.25);
        z-index:6100;
        font-size:18px;
      }

      /* Pending overlay: full width on mobile */
      .pending-overlay{
        width:auto !important;
        left:8px !important;
        right:8px !important;
        top:8px !important;
        border-radius:12px !important;
        border-top-right-radius:12px !important;
        padding:0 14px 14px !important;
        max-height:calc(100% - 16px);
        overflow:auto;
        -webkit-overflow-scrolling:touch;
      }
      .pending-overlay.pdf-preview-disabled{
        bottom:8px !important;
        padding:18px !important;
        display:flex !important;
        align-items:center;
        justify-content:center;
      }
      .v-frame-stage.has-measure-tabs .pending-overlay.pdf-preview-disabled{top:54px !important}
      .v-upgrade-dialog{
        width:min(100%, calc(100% - 20px));
        max-height:min(100%, calc(100% - 20px));
        padding:18px;
        border-radius:20px;
      }
      .v-upgrade-head{
        flex-direction:column;
        gap:10px;
      }
      .v-upgrade-actions{
        flex-direction:column;
        align-items:stretch;
      }
      .v-upgrade-btns{
        width:100%;
      }
      .v-upgrade-btn{
        flex:1;
      }
      .v-instant-pane{flex-direction:column; min-height:0}
      .v-instant-scene{flex:1 1 52%; min-height:0}
      .v-instant-tabs{width:100%; flex:0 0 100%}
      .v-instant-stats{
        width:auto;
        flex:1 1 48%;
        min-height:0;
        overflow:auto;
        -webkit-overflow-scrolling:touch;
        border-left:none;
        border-top:1px solid rgba(15,23,42,0.08);
        flex-direction:row;
        flex-wrap:wrap;
        align-content:flex-start;
      }
      .v-instant-head, .v-instant-metric{width:calc(50% - 6px)}
      .v-instant-actionStack{
        width:calc(50% - 6px);
        margin-top:0;
        gap:7px;
        align-self:stretch;
        justify-content:center;
        order:10;
      }
      .v-instant-action{
        min-height:0;
        padding:9px 8px;
        border-radius:12px;
        font-size:11px;
        line-height:1.15;
        box-shadow:0 6px 14px rgba(15,23,42,0.06);
      }
      .v-instant-actionFullLabel{display:none}
      .v-instant-actionMobileLabel{display:inline}
      .v-instant-emptyState{
        width:100%;
        flex:0 0 100%;
        order:1;
      }
      .v-instant-actionStack.is-missing{
        width:100%;
        flex:0 0 100%;
        flex-direction:row;
        order:2;
      }
      .v-instant-actionStack.is-missing .v-instant-action{
        flex:1 1 0;
      }
      .v-instant-coverageNote{
        width:100%;
        flex:0 0 100%;
        order:11;
      }
      .v-instant-controls{top:12px; left:12px; right:12px}
      .v-instant-loading{left:50%; right:auto; top:50%; bottom:auto; width:auto; transform:translate(-50%,-50%); padding:0}
      .v-instant-loading.error{width:calc(100% - 24px); padding:18px 16px}

    }
    @container v-app (max-width: 820px){
      /* --- Pagination: compact --- */
      .v-pagination{
        padding:12px 0 6px;
        gap:4px;
      }
      .v-pgbtn{
        padding:8px 10px;
        font-size:11px;
        border-radius:8px;
        min-width:34px;
        text-align:center;
        justify-content:center;
      }
      .v-pginfo{
        font-size:11px;
        padding:0 2px;
      }
    }

    @container (max-width:480px){
      .v-head{gap:6px;flex-wrap:wrap}
      .v-title{gap:6px;flex:1 1 auto;min-width:0}
      .v-title>i{width:clamp(22px,7cqi,28px);height:clamp(22px,7cqi,28px);font-size:14px;border-radius:8px}
      .v-title h1{font-size:clamp(14px,5cqi,22px);line-height:32px;white-space:nowrap}
      .v-actions{flex:0 0 auto;gap:6px}
      .v-actions .v-btn{font-size:clamp(10px,3cqi,12px);padding:0 clamp(5px,2cqi,9px);height:32px;gap:4px}
      .v-grid{grid-template-columns:minmax(0,1fr);gap:12px}
      .v-body{min-width:0;padding:12px}
      .v-addr{overflow-wrap:anywhere}
      .v-foot{gap:6px;flex-wrap:wrap}
      .v-foot .cta{flex:0 0 auto}
    }

    .v-list-firstmeasure [data-col="status"]{min-width:0}
    .v-list-firstmeasure .v-statuspill{box-sizing:border-box;max-width:100%;white-space:normal;overflow-wrap:anywhere}
    @container (max-width:480px){
      .v-list-firstmeasure .v-lhead,.v-list-firstmeasure .v-lrow{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,.8fr);gap:8px}
      .v-list-firstmeasure .v-lhead{margin:8px 8px 0}
      .v-list-firstmeasure .v-lcell{min-width:0;padding:8px}
      .v-list-firstmeasure .v-lrow{padding:8px;align-items:center}
      .v-list-firstmeasure .v-lhead [data-k]:not([data-k="address"]):not([data-k="status"]){display:none}
      .v-list-firstmeasure .v-lrow [data-col="address"]{grid-column:1;grid-row:1}
      .v-list-firstmeasure .v-lrow [data-col="status"]{grid-column:2;grid-row:1}
      .v-list-firstmeasure .v-lrow [data-col]:not([data-col="address"]):not([data-col="status"]){grid-column:1 / -1}
      .v-list-firstmeasure .v-statuspill{font-size:10px;padding:5px 8px;letter-spacing:0}
      .v-list-firstmeasure .v-laddr{overflow-wrap:anywhere}
    }

    /* Extra-small phones */
    @container v-app (max-width: 380px){
      .v-grid{
        grid-template-columns:1fr !important;
      }
      .v-thumb{height:120px}
    }

    /* ==========================================================
       PHONE CONTROL ROW. The portal's mobile top bar carries the app's title
       and icon, so the content starts with one compact row: the board picker
       (when there is one), the view switcher as icons and Manage view.
       ========================================================== */
    @container v-app (max-width: 820px){
      .v-wrap{column-gap:8px}
      .v-title{display:none}
      .v-head{grid-column:1 / -1;grid-row:1;justify-content:flex-end;padding:0;min-width:0}
      .v-chrome:has(>:where(.v-bar)>:where(.v-leftbar)>.v-stages-summary.visible)>.v-head{grid-column:2}
      .v-wrap .v-stages-summary.visible{grid-column:1;grid-row:1;width:auto;min-width:0;height:38px;margin:0}
      .v-actions{gap:6px;flex-wrap:nowrap;margin-left:auto}
      .v-actions .v-btn{height:38px;font-size:12px}
      .v-view-switch{border-radius:11px}
      .v-view-switch .v-btn{width:40px;height:36px;padding:0;justify-content:center;font-size:14px;transition:background .18s ease,color .18s ease}
      .v-view-switch .v-btn .btn-label,#vManageView .btn-label{display:none}
      .v-actions #vManageView{width:38px;padding:0;justify-content:center;font-size:14px;border-radius:11px}
      .v-manage-panel{top:44px;width:min(390px,calc(100cqw - 8px))}
      #vResults:has(>.v-stages-shell){padding-top:10px;box-sizing:border-box}
      .v-mobile-stage-option{min-height:34px;padding:6px 10px;border-radius:10px}
      .v-stages-shell{gap:8px}
      /* List: dense rows that read top to bottom; empty cells say nothing. */
      .v-list-group-header{padding:10px 12px;font-size:13px;border-left-width:4px}
      .v-lrow{position:relative;align-items:stretch;text-align:left;gap:4px!important;padding:10px 12px!important}
      .v-lrow .v-lcell[data-empty]{display:none}
      .v-lrow .v-laddr1{font-size:13px}
      /* List: stages with no projects fold into one line after the ones that have some. */
      .v-list-empty-groups{margin-top:8px}
      .v-list-empty-toggle{width:100%;display:flex;align-items:center;gap:10px;min-height:44px;box-sizing:border-box;padding:8px 12px;border:1px dashed #d0d5dd;border-radius:10px;background:#f8fafc;color:#475467;font-family:inherit;font-size:13px;font-weight:1000;line-height:1.2;text-align:left;cursor:pointer}
      .v-list-empty-toggle i{flex:0 0 auto;font-size:11px;transition:transform .16s ease}
      .v-list-empty-toggle[aria-expanded="false"] i{transform:rotate(-90deg)}
      .v-list-empty-label{flex:0 0 auto}
      .v-list-empty-names{flex:1 1 auto;min-width:0;color:#98a2b3;font-size:11px;font-weight:850;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .v-list-empty-toggle .v-list-group-count{flex:0 0 auto;margin-left:auto;padding:3px 8px;border-radius:999px;background:#fff;color:#475467;font-size:11px}
      .v-list-empty-body{padding-top:8px}
      .v-list-empty-body[hidden]{display:none}
      /* Tiles: a project with no picture is a compact card, its badges in a row above the name. */
      .v-tile-compact .v-thumb{height:auto;min-height:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:6px;padding:12px 12px 0;background:none;animation:none}
      .v-tile-compact .v-thumb::after,.v-tile-compact .v-thumb.v-thumb-empty:not(.loading)::before{content:none}
      .v-tile-compact .v-thumb:not(:has(>:not(img))){padding:0}
      .v-tile-compact .v-thumb>*{position:static;box-shadow:none}
      /* The picture keeps loading out of sight (a lazy image must stay rendered); a loaded one opens the card. */
      .v-tile-compact .v-thumb img{display:block;position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none}
      .v-tile-compact .v-badge{padding:4px 9px;font-size:10px}
      .v-tile-compact .v-body{padding-top:10px}
    }
    /* A phone itself (the viewport): touch-only drag handles go, every card offers the camera
       and Manage view is a bottom sheet. A narrow desktop app keeps the dropdown panel. */
    @media (max-width: 820px){
      .v-stage-card[draggable="true"] .v-stage-drag-handle{display:none}
      .v-lrow:has(>.v-camera){padding-right:54px!important}
      .v-lrow>.v-camera{position:absolute;right:10px;top:50%;margin-top:-17px}
      /* Take photos: on a phone every card offers the camera for its project. */
      .v-camera{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;flex:0 0 auto;box-sizing:border-box;border:1px solid #e4e7ec;border-radius:10px;background:#fff;color:#475467;font-size:14px;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .14s ease,background .14s ease,color .14s ease}
      .v-camera:hover,.v-camera:focus-visible{color:var(--primary-readable,var(--primary,#d93025));outline:none;border-color:rgba(var(--primary-rgb,217,48,37),.35)}
      .v-camera:active{transform:scale(.9);background:#f2f4f7}
      .v-card-end{display:inline-flex;align-items:center;gap:10px}
      .v-stage-card-foot{align-items:center}
      .v-foot{align-items:center}
      /* Manage view: a bottom sheet (a popover in the top layer) with our own dropdowns. */
      .v-manage-panel:popover-open{position:fixed;inset:auto 0 0 0;margin:0;width:auto;max-width:none;max-height:min(82vh,680px);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;padding:8px 18px calc(20px + env(safe-area-inset-bottom,0px));border:0;border-radius:20px 20px 0 0;background:#fff;color:#101828;box-shadow:0 -14px 40px rgba(16,24,40,.22);gap:14px;animation:vManageSheetUp .26s cubic-bezier(.2,.8,.2,1)}
      .v-manage-panel:popover-open::backdrop{background:rgba(15,23,42,.34)}
      .v-manage-panel:popover-open::before{content:'';justify-self:center;width:38px;height:4px;margin-top:2px;border-radius:2px;background:#d0d5dd}
      @keyframes vManageSheetUp{from{transform:translateY(100%)}to{transform:none}}
      .v-manage-panel:popover-open .v-manage-title{display:flex;align-items:center;min-height:40px;font-size:17px}
      .v-manage-close{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:40px;height:40px;margin-left:auto;border:0;border-radius:12px;background:#f2f4f7;color:#475467;font-size:16px;cursor:pointer}
      .v-manage-panel:popover-open .v-manage-field{gap:8px;font-size:13px}
      .v-manage-panel:popover-open .v-btn{height:48px;justify-content:center;border-radius:12px;font-size:15px}
      .v-manage-panel:popover-open .v-manage-columns label{min-height:48px;font-size:13px}
      .v-manage-panel:popover-open .v-manage-note{font-size:12px}
      .v-dd-native{display:none!important}
      .v-dd{display:grid;gap:6px;min-width:0}
      .v-dd-trigger{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:48px;box-sizing:border-box;padding:0 14px;border:1px solid #d0d5dd;border-radius:12px;background:#fff;color:#101828;font-family:inherit;font-size:16px;font-weight:800;text-align:left;cursor:pointer}
      .v-dd-trigger i{flex:0 0 auto;color:#667085;font-size:13px;transition:transform .16s ease}
      .v-dd-trigger[aria-expanded="true"]{border-color:rgba(var(--primary-rgb,217,48,37),.45);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
      .v-dd-trigger[aria-expanded="true"] i{transform:rotate(180deg)}
      .v-dd-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .v-dd-list{display:grid;gap:2px;padding:6px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 10px 24px rgba(15,23,42,.10);max-height:min(46vh,320px);overflow-y:auto}
      .v-dd-list[hidden]{display:none}
      .v-dd-option{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px;padding:0 12px;border:0;border-radius:9px;background:transparent;color:#263442;font-family:inherit;font-size:15px;font-weight:800;text-align:left;cursor:pointer}
      .v-dd-option i{visibility:hidden;flex:0 0 auto;color:var(--primary-readable,var(--primary,#d93025));font-size:13px}
      .v-dd-option[aria-selected="true"]{background:rgba(var(--primary-rgb,217,48,37),.08);color:#101828}
      .v-dd-option[aria-selected="true"] i{visibility:visible}
      .v-dd-option:focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),.45);outline-offset:-2px}
    }

    /* ==========================================================
       MAP, FULL-BLEED. The map is the background of the whole content
       area; the header floats over it in a rounded glass panel, and the
       map's tray and controls float below it (map-view.js reads --pm-top).
       ========================================================== */
    .main-panels:has(>.fm-tabpanel.active.v-map-bleed){padding:0!important;overflow:hidden!important}
    .fm-tabpanel.v-map-bleed{height:100%;min-height:0;overflow:hidden}
    .v-wrap.is-map{position:relative;max-width:none;--v-glass:rgba(242,244,247,.86)}
    .v-wrap.is-map #vResults{position:absolute;inset:0;z-index:0;padding:0}
    .v-wrap.is-map .pm-root{border:0;border-radius:0;box-shadow:none;min-height:0}
    .v-wrap.is-map .v-pagination{display:none}
    .v-wrap.is-map .v-chrome{position:absolute;left:12px;right:12px;top:12px;z-index:6;display:grid;grid-template-columns:auto auto minmax(0,1fr) auto;align-items:center;gap:12px;padding:9px 10px 9px 12px;border-radius:16px;background:var(--v-glass);-webkit-backdrop-filter:blur(14px) saturate(1.3);backdrop-filter:blur(14px) saturate(1.3);box-shadow:0 14px 36px rgba(15,23,42,.16),0 0 0 1px rgba(15,23,42,.07);animation:v-chrome-in .34s cubic-bezier(.2,.8,.2,1) both}
    .v-wrap.is-map .v-head,.v-wrap.is-map .v-bar,.v-wrap.is-map .v-leftbar{display:contents}
    .v-wrap.is-map .v-title{grid-column:1;grid-row:1}
    .v-wrap.is-map .v-title h1{font-size:22px;line-height:34px}
    .v-wrap.is-map .v-title>i{width:34px;height:34px}
    .v-wrap.is-map .v-stages-summary{grid-column:2;grid-row:1}
    .v-wrap.is-map .v-search{grid-column:3;grid-row:1;width:100%;max-width:440px}
    .v-wrap.is-map .v-report-search{padding:8px 12px;font-size:14px;border-radius:10px}
    .v-wrap.is-map .v-actions{grid-column:4;grid-row:1;flex-wrap:nowrap}
    @keyframes v-chrome-in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
    @container v-app (max-width: 820px){
      .v-wrap.is-map{display:block;--v-glass:rgba(242,244,247,.92)}
      .v-wrap.is-map .v-chrome{left:10px;right:10px;top:10px;grid-template-columns:minmax(0,1fr) auto;gap:8px;padding:0;border-radius:0;background:none;-webkit-backdrop-filter:none;backdrop-filter:none;box-shadow:none;pointer-events:none}
      .v-wrap.is-map .v-title{display:none}
      .v-wrap.is-map .v-actions,.v-wrap.is-map .v-stages-summary,.v-wrap.is-map .v-search{pointer-events:auto}
      .v-wrap.is-map .v-stages-summary.visible{grid-column:1;grid-row:1}
      .v-wrap.is-map .v-actions{grid-column:2;grid-row:1}
      .v-wrap.is-map .v-search{grid-column:1 / -1;grid-row:2;margin:0;max-width:none}
      .v-wrap.is-map .v-view-switch,.v-wrap.is-map #vManageView,.v-wrap.is-map .v-stages-summary,.v-wrap.is-map .v-report-search{border-color:rgba(15,23,42,.08);background:var(--v-glass);-webkit-backdrop-filter:blur(14px) saturate(1.3);backdrop-filter:blur(14px) saturate(1.3);box-shadow:0 8px 22px rgba(15,23,42,.16)}
      .v-wrap.is-map .v-view-switch .v-btn{background:transparent}
      .v-wrap.is-map .v-view-switch .v-btn+.v-btn{border-left-color:rgba(15,23,42,.07)}
      .v-wrap.is-map .v-view-switch .v-btn.active{background:rgba(var(--primary-rgb,217,48,37),.12)}
    }
    /* A desktop Map with less room (a docked window beside it, GP-239): the floating header drops
       its title (the sidebar names the app) and the board picker narrows, then the view buttons
       and Manage view become icons, their names tooltips. Never one control over another. */
    @container v-app (min-width: 821px) and (max-width: 1120px){
      .v-wrap.is-map .v-chrome{grid-template-columns:auto minmax(0,1fr) auto}
      .v-wrap.is-map .v-title{display:none}
      .v-wrap.is-map .v-stages-summary{grid-column:1;min-width:0}
      .v-wrap.is-map .v-search{grid-column:2}
      .v-wrap.is-map .v-actions{grid-column:3}
    }
    @container v-app (min-width: 821px) and (max-width: 980px){
      .v-wrap.is-map .v-view-switch .v-btn{width:40px;padding:0;justify-content:center;font-size:14px}
      .v-wrap.is-map .v-view-switch .v-btn .btn-label,.v-wrap.is-map #vManageView .btn-label{display:none}
      .v-wrap.is-map .v-actions #vManageView{width:38px;padding:0;justify-content:center;font-size:14px}
    }
    /* GP-495: whatever the width, a desktop Map header whose controls do not fit (long board and department names)
       gets the same icons (syncHeaderFit sets v-chrome-tight); the title and pickers keep their names on one line
       until then, and Manage view never runs off the header's edge. */
    @container v-app (min-width: 821px){
      .v-wrap.is-map .v-title{min-width:max-content}.v-wrap.is-map .v-title h1{white-space:nowrap}
      .v-wrap.is-map:not(.v-chrome-tight) .v-stages-summary.visible{min-width:max-content}
      .v-wrap.is-map.v-chrome-tight .v-view-switch .v-btn{width:40px;padding:0;justify-content:center;font-size:14px}
      .v-wrap.is-map.v-chrome-tight .v-view-switch .v-btn .btn-label,.v-wrap.is-map.v-chrome-tight #vManageView .btn-label{display:none}
      .v-wrap.is-map.v-chrome-tight .v-actions #vManageView{width:38px;padding:0;justify-content:center;font-size:14px}
    }
    @media (prefers-reduced-motion: reduce){
      .v-wrap.is-map .v-chrome{animation:none}
    }
  `;

  const __fileExistsCache = new Map();
  let __modalNonce = 0;
  let currentModalId = null;
  let currentModalGroup = null;
  let currentModalProject = null;
  let currentModalCustomerSave = null;
  let panelEl = null;
  let pollTimer = null;
  let modalOpen = false;
  let allProjects = [];
  let filteredProjects = [];
  let lastProjectsById = new Map();
  let viewMode = 'stages';
  // False until the route or the person picks a view; until then the view follows
  // the default as the organization's features load.
  let viewModeChosen = false;
  // The view as chosen, before it is checked against the organization's features: a chosen Map stays chosen while the
  // features that allow it are still loading.
  let chosenViewMode = '';
  let workBoards = [];
  let workDepartmentContext = {};
  let workDepartmentId = "";
  let activeWorkBoardId = '';
  let activeMobileStageId = '';
  // On a phone Stages opens on the first stage that has projects until the person picks one.
  let mobileStageChosen = false;
  // On a phone the List folds stages (or boards) with no projects into one line; this is whether it is open.
  let listEmptyGroupsOpen = false;
  // The phone's Manage view sheet (see mount): whether it is open, and closing it.
  let manageSheet = null;
  let manageSheetDismissBound = false;
  // My Projects' header buttons are the slot projects.header.end (docs/architecture/slots.md) when AppSlots is on the page.
  let headerSlot = null;
  // Checked projects (Tiles, List) and each stage's action button: libraries/apps/projects/selection.js.
  let projectSelection = null;
  let manageToggle = null;
  let workBoardsLoaded = false;
  let workBoardsPromise = null;
  // GP-403: the boards read last applied, so a poll that finds the same boards draws nothing.
  let workBoardsSignature = '';
  // GP-403: set while a poll, burst or fm:* event redraws: the list and tiles are reconciled in place, not rebuilt.
  let backgroundRender = false;
  let manualStageDragPayload = null;
  const collapsedListStages = new Set();
  const collapsedListBoards = new Set();
  let listGrouping = 'stage';
  let manualStageMoveInFlight = false;
  let reportSearchQuery = '';
  let reportSearchTimer = null;
  let hideDrafts = true;
  let tileSortKey = 'created_at';
  let tileSortDir = 'desc';
  let listSortKey = 'address';
  let listSortDir = 'asc';
  let stageSortKey = 'address';
  let stageSortDir = 'asc';
  let tileStageFilter = 'all';
  const LIST_COLUMNS = [
    { key:'address', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_53d803cdbe9ab1","Address") ?? "Address"); }, width:'minmax(0,1.7fr)' },
    { key:'resident', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_b9bbb4f486250d","Primary contact") ?? "Primary contact"); }, width:'minmax(0,1fr)' },
    { key:'primary_contact_phone', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_71b71bf03872e8","Primary contact phone") ?? "Primary contact phone"); }, width:'minmax(0,1fr)' },
    { key:'primary_contact_email', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_6bc4d56ee2a851","Primary contact email") ?? "Primary contact email"); }, width:'minmax(0,1fr)' }
  ];
  const listVisibleColumns = new Set(['address', 'resident']);
  let listColumnsBoardKey = '';
  const listColumnPreferences = new Map();
  function firstMeasureList(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    return flags?.has?.('apps', 'firstmeasure') === true && flags?.value?.('platform', 'expanded_access', false) !== true;
  }
  function availableProjectColumns(){
    const boards = activeWorkBoardId === 'all' ? workBoards : workBoards.filter(board => String(board.id) === activeWorkBoardId);
    const baseColumns = firstMeasureList() ? [LIST_COLUMNS[0], {key:'status', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_ca4bcb012af794","Report status") ?? "Report status"); }, width:'minmax(0,.8fr)'}, ...LIST_COLUMNS.slice(1)] : LIST_COLUMNS;
    const columns = new Map(baseColumns.map(column => [column.key, column]));
    for (const board of boards) for (const field of board.fields || []) {
      if (field?.key && !columns.has(field.key)) columns.set(field.key, field);
    }
    return [...columns.values()];
  }
  function listColumnsStorageKey(){ return `fm-project-board-columns:${window.__APP?.userOrgId || 'default'}:${activeWorkBoardId || 'unassigned'}`; }
  function syncProjectColumnChoices(){
    const storageKey = listColumnsStorageKey();
    const available = new Set(availableProjectColumns().map(column => column.key));
    if (listColumnsBoardKey !== storageKey) {
      listColumnsBoardKey = storageKey;
      listVisibleColumns.clear();
      let saved = listColumnPreferences.get(storageKey);
      if (!saved) try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch(error) {}
      for (const key of Array.isArray(saved) ? saved : ['address','resident']) if (available.has(key)) listVisibleColumns.add(key);
    }
    if (firstMeasureList()) { listVisibleColumns.add('address'); listVisibleColumns.add('status'); }
    if (![...listVisibleColumns].some(key => available.has(key))) listVisibleColumns.add('address');
    if (!available.has(listSortKey)) { listSortKey = 'address'; listSortDir = 'asc'; }
    if (!available.has(stageSortKey)) { stageSortKey = 'address'; stageSortDir = 'asc'; }
  }
  function projectColumnValue(project, key){
    if (Object.prototype.hasOwnProperty.call(project.board_field_values || {}, key)) return project.board_field_values[key];
    const card = workBoards.filter(board => activeWorkBoardId === 'all' || String(board.id) === activeWorkBoardId).flatMap(board => board.cards || (board.columns || []).flatMap(column => column.cards || []))
      .find(card => String(card.project_id) === String(project.id) && Object.prototype.hasOwnProperty.call(card.board_field_values || {}, key));
    if (card) return card.board_field_values[key];
    const contact = resolveResidentFields(project);
    if (key === 'primary_contact_phone') return contact.phone || '';
    if (key === 'primary_contact_email') return contact.email || '';
    const measurement = project.measurement_project || project.measurement;
    if (key === 'measurement_status') return measurement?.status || '';
    if (key === 'measurement_submitted_at') return measurement?.submitted_at || '';
    return null;
  }
  function columnValueText(value){
    if (value == null || value === '') return '\u2014';
    if (Array.isArray(value)) return value.map(columnValueText).join(', ');
    if (typeof value === 'object') return String(value.display_name || value.displayName || value.name || value.label || JSON.stringify(value));
    if (typeof value === 'boolean') return value ? (globalThis.PlatformLanguage?.text('projects','m_549ccd0e27a3d4',"Yes") ?? "Yes") : (globalThis.PlatformLanguage?.text('projects','m_2f0222913078f4',"No") ?? "No");
    return String(value);
  }
  let fetchProjectsSeq = 0;
  // Paged project list (docs/architecture/paged-lists.md). A view that shows every project reads the first page,
  // draws it and reads the rest behind it; a list longer than that page is kept current from the server's
  // "projects.changed" events (the changed projects are read again, nothing else) instead of being read whole
  // every two minutes.
  const PROJECT_LIST_FIRST_PAGE = 200;
  let projectListIsLarge = false;
  let projectChangesStop = null;
  let changedProjectIds = new Set();
  let changedProjectsAll = false;
  let changedProjectsTimer = null;
  let hydrateRefreshTimer = null;
  const PAGE_SIZE = 25;
  const STAGE_COLUMN_PAGE_SIZE = 15;
  const STAGE_COLUMN_PREFETCH_PX = 140;
  // Phone stages swipe (FM-540), tuned like the calendar's swipe: a flick at
  // least this fast (board px/ms) over this many px turns to the next stage in
  // its direction; a slow release turns once the stage moved this share.
  const STAGE_SWIPE_SAMPLE_MS = 100;
  const STAGE_SWIPE_FLICK_VELOCITY = 0.25;
  const STAGE_SWIPE_FLICK_MIN_PX = 16;
  const STAGE_SWIPE_COMMIT_SHARE = 0.3;
  let currentPage = 1;
  let totalPages = 1;
  let totalCount = 0;
  let totalUnfilteredCount = 0;
  let viewMap = null;
  let viewMarker = null;
  let viewExtraMarkers = [];
  let instantRetryTimer = null;
  let instantSceneState = null;
  let instantStatsScope = 'total';
  const instantPayloadCache = new Map();
  const instantRepairInFlight = new Map();
  let instantDomScope = null;
  let instantStandaloneOpen = false;
  let instantStandaloneNonce = 0;
  let instantStandaloneCustomerSave = null;
  let _optimisticProjects = []; /* synthetic stubs injected on submit, before server knows */
  const _optimisticProjectUpdates = new Map();
  const OPTIMISTIC_PROJECT_UPDATE_TTL_MS = 45000;
  const detailHydrationInFlight = new Set();

  function ensureViewMap(){
    if (viewMap) return true;
    if (!window.google || !google.maps) return false;
    const el = document.getElementById('vmMapCanvas');
    if (!el) return false;
    viewMap = new google.maps.Map(el, { zoom: 19, mapTypeId: 'satellite', disableDefaultUI: false });
    viewMarker = new google.maps.Marker({ map: viewMap });
    return true;
  }

  function clearExtraMarkers(){
    for (const m of viewExtraMarkers){ try{ m.setMap(null); }catch(e){} }
    viewExtraMarkers = [];
  }

  function cancelInstantWork(){
    if (instantRetryTimer) {
      clearTimeout(instantRetryTimer);
      instantRetryTimer = null;
    }
    if (instantSceneState?.raf) {
      try{ cancelAnimationFrame(instantSceneState.raf); }catch(e){}
    }
    if (instantSceneState?.controls?.dispose) {
      try{ instantSceneState.controls.dispose(); }catch(e){}
    }
    if (instantSceneState?.renderer) {
      try{ instantSceneState.renderer.dispose(); }catch(e){}
    }
    if (Array.isArray(instantSceneState?.disposeList)) {
      instantSceneState.disposeList.forEach((entry) => {
        try{ entry?.dispose?.(); }catch(e){}
      });
    }
    if (instantSceneState?.detach) {
      try{ instantSceneState.detach(); }catch(e){}
    }
    const { labels } = instantEls();
    if (labels) labels.innerHTML = '';
    instantSceneState = null;
  }

  function clearInstantCanvasSurface(){
    const { canvas } = instantEls();
    if (!canvas) return;
    const width = Math.max(1, canvas.width || canvas.clientWidth || 1);
    const height = Math.max(1, canvas.height || canvas.clientHeight || 1);
    try {
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
        return;
      }
    } catch (e) {}
    try {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, width, height);
    } catch (e) {}
  }

  function resetInstantCanvasSurface(){
    const { canvas, labels, autoBtn, resetBtn, zoomSlider, pitchBtn } = instantEls();
    if (labels) labels.innerHTML = '';
    if (canvas) {
      try {
        const nextWidth = Math.max(1, canvas.clientWidth || canvas.width || 1);
        const nextHeight = Math.max(1, canvas.clientHeight || canvas.height || 1);
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      } catch (e) {}
    }
    clearInstantCanvasSurface();
    autoBtn?.classList.remove('active');
    resetBtn?.classList.remove('active');
    pitchBtn?.classList.remove('active');
    if (pitchBtn) pitchBtn.innerHTML = `<i class="fas fa-ruler-combined"></i> ${globalThis.PlatformLanguage?.htmlText('projects','pitches_on','Pitches On') ?? 'Pitches On'}`;
    if (pitchBtn) pitchBtn.style.display = INSTANT_PITCH_UI_ENABLED ? '' : 'none';
    if (zoomSlider) zoomSlider.value = '50';
  }

  function instantEls(){
    const byId = (id) => instantDomScope?.querySelector?.(`#${id}`) || document.getElementById(id);
    return {
      pane: byId('vmInstantPane'),
      canvas: byId('vmInstantCanvas'),
      labels: byId('vmInstantLabels'),
      loading: byId('vmInstantLoading'),
      stats: byId('vmInstantStats'),
      autoBtn: byId('vmInstantAuto'),
      resetBtn: byId('vmInstantReset'),
      zoomSlider: byId('vmInstantZoom'),
      pitchBtn: byId('vmInstantPitches')
    };
  }

  function instantRenderIsOpen(nonce){
    if (instantDomScope) {
      return !!instantStandaloneOpen && (!nonce || nonce === instantStandaloneNonce);
    }
    return !!modalOpen && (!nonce || nonce === __modalNonce);
  }

  function setInstantLoading(message, isError){
    const { loading } = instantEls();
    if (!loading) return;
    if (!isError) {
      loading.style.display = '';
      loading.classList.remove('error');
      loading.innerHTML = `
        <div class="v-instant-loadingIcon"><i class="fas fa-circle-notch fa-spin"></i></div>
        <div class="v-instant-loadingTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_0ca6847627b5d8","Instant Report Generating") ?? "Instant Report Generating")}</div>
      `;
      return;
    }
    const fallback = (globalThis.PlatformLanguage?.text('projects','m_0817ad39e6765a',"We could not load the FirstMeasure instant just yet.") ?? "We could not load the FirstMeasure instant just yet.");
    const text = message || fallback;
    loading.style.display = '';
    loading.classList.toggle('error', !!isError);
    loading.innerHTML = `
      <div class="v-instant-loadingIcon"><i class="fas ${String(isError ? 'fa-triangle-exclamation' : 'fa-circle-notch fa-spin')}"></i></div>
      <div class="v-instant-loadingTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_b4955d13eb2537","Instant Report Unavailable") ?? "Instant Report Unavailable")}</div>
      <div class="v-instant-loadingText">${String(escapeHtml(text))}</div>
    `;
  }

  const INSTANT_ROTATION_DEFAULT = -0.26;
  const INSTANT_ROTATION_MIN = -0.58;
  const INSTANT_ROTATION_MAX = 0.18;
  const INSTANT_ROTATION_STEP = 0.14;
  const INSTANT_AUTO_SPEED = 0.0022;
  const INSTANT_RETRY_DELAY_MS = 5000;
  const INSTANT_RETRY_LIMIT = Math.ceil((60 * 60 * 1000) / INSTANT_RETRY_DELAY_MS);

  function showInstantPane(project, message, isError){
    const { pane, loading, stats } = instantEls();
    if (!pane || !loading || !stats) return;
    resetInstantCanvasSurface();
    pane.classList.add('active');
    setInstantLoading(message, isError);
    instantStatsScope = 'total';
    renderInstantStatsPanel(null, project);
  }

  function hideInstantPane(){
    const { pane, loading, stats } = instantEls();
    if (pane) pane.classList.remove('active');
    if (loading) {
      loading.style.display = 'none';
      loading.textContent = '';
      loading.classList.remove('error');
    }
    if (stats) stats.innerHTML = '';
    instantStatsScope = 'total';
    resetInstantCanvasSurface();
  }

  function renderSidebarActions(config){
    const sideActions = document.getElementById('vmSideActions');
    const sidePop = document.getElementById('vmSidePop');
    if (!sideActions || !sidePop) return;
    sideActions.innerHTML = config?.actionsHtml || '';
    sidePop.classList.toggle('active', !!config?.popActive);
    sidePop.innerHTML = config?.popHtml || '';
  }

  function upgradeEls(){
    return {
      overlay: document.getElementById('vmUpgradeOverlay'),
      dialog: document.getElementById('vmUpgradeDialog'),
      form: document.getElementById('vmUpgradeForm'),
      ccList: document.getElementById('vmUpgradeCcList'),
      addCc: document.getElementById('vmUpgradeAddCc'),
      cancel: document.getElementById('vmUpgradeCancel'),
      submit: document.getElementById('vmUpgradeSubmit'),
      price: document.getElementById('vmUpgradePrice'),
      scopeGroup: document.getElementById('vmUpgradeScopeGroup'),
      residentName: document.getElementById('vmUpgradeResidentName'),
      residentEmail: document.getElementById('vmUpgradeResidentEmail'),
      residentPhone: document.getElementById('vmUpgradeResidentPhone'),
      techNotes: document.getElementById('vmUpgradeTechNotes')
    };
  }

  function getInstantPath(project){
    const id = encodeURIComponent(firstMeasureProjectId(project));
    if (!id) return null;
    return project?.instant_only ? `instants/${id}` : `projects/${id}/instant`;
  }

  function toFiniteNumber(value){
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }

  function meters2ToSqFt(value){
    const num = toFiniteNumber(value);
    return num == null ? null : num * 10.7639;
  }

  function meters2ToRoofingSquares(value){
    const sqFt = meters2ToSqFt(value);
    return sqFt == null ? null : Math.ceil(sqFt / 100);
  }

  function formatRoofingSquareCount(value){
    const squares = Number(value);
    if (!Number.isFinite(squares)) return '-';
    return `${Math.ceil(squares).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.())} ${Math.ceil(squares) === 1 ? 'square' : 'squares'}`;
  }

  function formatRoofingSquareRange(value, project){
    const squares = Number(value);
    if (!Number.isFinite(squares)) return '-';
    const center = Math.ceil(squares);
    const low = Math.max(1, center - 2);
    const high = center;
    const units = window.ReportUnits?.create(project || {});
    if (units?.metric) return `${units.number(low, "sq")} to ${units.quantity(high, "sq")}`;
    return `${low.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.())} to ${high.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.())} Squares`;
  }

  function pitchToRise12(degrees){
    const pitch = toFiniteNumber(degrees);
    if (pitch == null) return null;
    return Math.max(1, Math.round(Math.tan((pitch * Math.PI) / 180) * 12));
  }

  /* Roof pitch (1M8-255): rise over 12 (6/12), or degrees (26.6°) for projects that write pitch in degrees (metric
     projects without a setting do). Set from the project when the estimate renders; the 3D labels use it too. */
  let instantPitchNotation = 'rise_12';
  function instantPitchNotationFor(project){
    const value = project?.pitch_notation || project?.manifest?.pitch_notation;
    if (value === 'degrees' || value === 'rise_12') return value;
    return (project?.measurement_system || project?.manifest?.measurement_system) === 'metric' ? 'degrees' : 'rise_12';
  }
  function instantPitchText(rise, digits = 1){
    if (instantPitchNotation !== 'degrees') return `${rise}/12`;
    return `${(Math.atan(Math.abs(Number(rise)) / 12) * 180 / Math.PI).toFixed(digits)}°`;
  }
  function formatPitchRange(pitchRise){
    const rise = toFiniteNumber(pitchRise);
    if (rise == null) return '-';
    return instantPitchText(rise);
  }

  function predominantPitchDegrees(segments){
    if (!Array.isArray(segments) || !segments.length) return null;
    const best = segments
      .map((segment) => ({
        pitch: toFiniteNumber(segment?.pitch_degrees),
        area: toFiniteNumber(segment?.roof_area_meters2) || 0
      }))
      .filter((segment) => segment.pitch != null)
      .sort((a, b) => b.area - a.area)[0];
    return best?.pitch ?? null;
  }

  function instantStructureAreaForPitch(structure){
    return (
      toFiniteNumber(structure?.roof_area?.total_roof_area_meters2)
      ?? toFiniteNumber(structure?.mask_area?.roof_area_meters2)
      ?? sumFiniteNumbers(Array.isArray(structure?.roof_segments)
        ? structure.roof_segments.map((segment) => segment?.roof_area_meters2)
        : [])
      ?? toFiniteNumber(structure?.mask_area?.ground_area_meters2)
      ?? toFiniteNumber(structure?.roof_area?.building_ground_area_meters2)
      ?? 0
    );
  }

  function largestInstantStructureByArea(structures){
    if (!Array.isArray(structures) || !structures.length) return null;
    return structures.reduce((largest, structure) => (
      instantStructureAreaForPitch(structure) > instantStructureAreaForPitch(largest) ? structure : largest
    ), structures[0]);
  }

  function getInstantStructures(instant){
    return Array.isArray(instant?.structures) ? instant.structures.filter(Boolean) : [];
  }

  function getProjectPinCount(project){
    return Array.isArray(project?.pins)
      ? project.pins.filter((pin) => Number.isFinite(Number(pin?.lat)) && Number.isFinite(Number(pin?.lng))).length
      : 0;
  }

  function getProjectInstantTargetPins(project){
    const pins = Array.isArray(project?.pins)
      ? project.pins
          .map((pin) => ({
            latitude: toFiniteNumber(pin?.lat),
            longitude: toFiniteNumber(pin?.lng)
          }))
          .filter((pin) => pin.latitude != null && pin.longitude != null)
      : [];
    if (pins.length) return pins;
    const latitude = toFiniteNumber(project?.lat);
    const longitude = toFiniteNumber(project?.lng);
    return latitude != null && longitude != null ? [{ latitude, longitude }] : [];
  }

  function instantPointInsideBounds(point, bounds){
    const normalized = normalizeInstantBoxPoint(point, bounds);
    return !!normalized
      && normalized.x >= 0
      && normalized.x <= 1
      && normalized.y >= 0
      && normalized.y <= 1;
  }

  function instantNormalizedDistanceSquared(a, b, bounds){
    const pa = normalizeInstantBoxPoint(a, bounds);
    const pb = normalizeInstantBoxPoint(b, bounds);
    if (pa && pb) {
      return ((pa.x - pb.x) ** 2) + ((pa.y - pb.y) ** 2);
    }
    const aLat = toFiniteNumber(a?.latitude);
    const aLng = toFiniteNumber(a?.longitude);
    const bLat = toFiniteNumber(b?.latitude);
    const bLng = toFiniteNumber(b?.longitude);
    if ([aLat, aLng, bLat, bLng].some((value) => value == null)) return Number.POSITIVE_INFINITY;
    return ((aLat - bLat) ** 2) + ((aLng - bLng) ** 2);
  }

  function instantStructureContainsPoint(structure, point, fullBounds){
    const bounds = structure?.padded_bounding_box || structure?.bounding_box || null;
    if (bounds && instantPointInsideBounds(point, bounds)) return true;

    const normalizedPoint = normalizeInstantBoxPoint(point, fullBounds);
    if (!normalizedPoint) return false;

    const bboxPoints = Array.isArray(structure?.bounding_box_points) ? structure.bounding_box_points : [];
    const bboxPolygon = bboxPoints.map((p) => normalizeInstantBoxPoint(p, fullBounds)).filter(Boolean);
    if (bboxPolygon.length >= 3 && pointInPolygon(normalizedPoint, bboxPolygon)) return true;

    const segments = Array.isArray(structure?.roof_segments) ? structure.roof_segments : [];
    return segments.some((segment) => {
      const segmentPoints = normalizeSegmentPoints(segment, fullBounds);
      return Array.isArray(segmentPoints) && segmentPoints.length >= 3 && pointInPolygon(normalizedPoint, segmentPoints);
    });
  }

  function chooseInstantStructureForPin(structures, pin){
    if (!Array.isArray(structures) || !structures.length || !pin) return null;
    const sharedBounds = structures.find((structure) => structure?.project_extent_bounds)?.project_extent_bounds || null;
    const scored = structures.map((structure, index) => {
      const fullBounds = structure?.project_extent_bounds || sharedBounds || structure?.padded_bounding_box || structure?.bounding_box || null;
      const containsPin = fullBounds ? instantStructureContainsPoint(structure, pin, fullBounds) : false;
      const centerDistance = structure?.center
        ? instantNormalizedDistanceSquared(pin, structure.center, fullBounds)
        : Number.POSITIVE_INFINITY;
      const area = instantStructureAreaForPitch(structure);
      return {
        structure,
        score: (containsPin ? 0 : 1000) + (Number.isFinite(centerDistance) ? centerDistance : 100) + (Math.max(0, area) * 1e-9) + (index * 1e-12)
      };
    });
    scored.sort((a, b) => a.score - b.score);
    return scored[0]?.structure || null;
  }

  function cloneInstantForSingleStructure(instant, structure){
    if (!instant || !structure) return instant;
    const focusedRoofArea = { ...((structure?.roof_area && typeof structure.roof_area === 'object') ? structure.roof_area : {}) };
    const maskRoofArea = toFiniteNumber(structure?.mask_area?.roof_area_meters2);
    const maskGroundArea = toFiniteNumber(structure?.mask_area?.ground_area_meters2);
    if (focusedRoofArea.total_roof_area_meters2 == null && maskRoofArea != null) {
      focusedRoofArea.total_roof_area_meters2 = maskRoofArea;
    }
    if (focusedRoofArea.building_ground_area_meters2 == null && maskGroundArea != null) {
      focusedRoofArea.building_ground_area_meters2 = maskGroundArea;
    }
    const focusedBilling = (instant?.billing && typeof instant.billing === 'object')
      ? {
          ...instant.billing,
          missing_structure_count: 0,
          refundable_missing_amount: 0
        }
      : instant?.billing;
    return {
      ...instant,
      structures: [{ ...structure, label: structure?.label || 'A' }],
      roof_area: Object.keys(focusedRoofArea).length ? focusedRoofArea : null,
      billing: focusedBilling
    };
  }

  function focusSinglePinInstantPayload(project, instant){
    const targetPins = getProjectInstantTargetPins(project);
    if (targetPins.length !== 1) return instant;
    const structures = getInstantStructures(instant);
    if (structures.length <= 1) return instant;
    const renderableStructures = structures.filter(hasRenderableStructureCoverage);
    if (renderableStructures.length <= 1) return instant;
    const selected = chooseInstantStructureForPin(renderableStructures, targetPins[0]);
    return selected ? cloneInstantForSingleStructure(instant, selected) : instant;
  }

  function projectUsesPerStructureInstantPricing(project){
    const projectType = String(project?.project_type || '').trim().toLowerCase();
    const reportMode = String(project?.report_mode || (project?.instant_only ? 'instant' : '')).trim().toLowerCase();
    return (projectType === 'commercial' || projectType === 'multifamily') && reportMode === 'instant';
  }

  function instantNeedsMultiStructureRepair(project, instant){
    const pinCount = getProjectPinCount(project);
    if (pinCount <= 1) return false;
    const structures = getInstantStructures(instant);
    const structureInsightsUrl = String(instant?.assets?.structure_insights_url || '').trim();
    const coveredIds = structures
      .filter((structure) => hasRenderableStructureCoverage(structure))
      .map((structure) => String(structure?.structure_id || '').trim())
      .filter(Boolean);
    const duplicateIds = new Set();
    coveredIds.forEach((id) => {
      if (duplicateIds.has(id)) return;
      const count = coveredIds.filter((value) => value === id).length;
      if (count > 1) duplicateIds.add(id);
    });
    const missingRefundRefreshNeeded = projectUsesPerStructureInstantPricing(project)
      && structures.some((structure) => !hasRenderableStructureCoverage(structure))
      && !project?.refund_pending
      && !project?.refund_issued;
    const missingStructures = structures.length < pinCount;
    return missingStructures || structures.length <= 1 || !structureInsightsUrl || duplicateIds.size > 0 || missingRefundRefreshNeeded;
  }

  async function ensureMultiStructureInstant(project, instant){
    if (!instantNeedsMultiStructureRepair(project, instant) || !fmPost) {
      return instant;
    }

    const projectId = firstMeasureProjectId(project);
    if (!projectId) return instant;

    const existing = instantRepairInFlight.get(projectId);
    if (existing) {
      return await existing.catch(() => instant);
    }

    const key = String(googleMapsApiKey?.() || '').trim();
    if (!key) {
      return instant;
    }

    const repairPromise = (async () => {
      const response = await fmPost(`projects/${encodeURIComponent(projectId)}/instant/ensure`, {
        google_api_key: key,
        force: true
      });
      const nextInstant = response?.instant || instant;
      const cacheKey = `${project?.instant_only ? 'instant' : 'project'}:${projectId}`;
      instantPayloadCache.set(cacheKey, nextInstant);
      if (response?.repaired) {
        project.instant = nextInstant;
      }
      return nextInstant;
    })();

    instantRepairInFlight.set(projectId, repairPromise);
    try{
      return await repairPromise;
    }catch(error){
      console.warn('FirstMeasure instant repair failed', error);
      return instant;
    }finally{
      instantRepairInFlight.delete(projectId);
    }
  }

  function hasRenderableStructureCoverage(structure){
    if (!structure || structure?.has_coverage === false) return false;
    if (Array.isArray(structure?.roof_segments) && structure.roof_segments.length) return true;
    if (structure?.bounding_box || structure?.padded_bounding_box) return true;
    if (toFiniteNumber(structure?.mask_area?.roof_area_meters2) != null) return true;
    return false;
  }

  function getRenderableInstantStructures(instant){
    const structures = getInstantStructures(instant);
    const covered = structures.filter(hasRenderableStructureCoverage);
    return covered.length ? covered : structures;
  }

  function getInstantStructureTabList(instant){
    const structures = getInstantStructures(instant);
    if (structures.length <= 1) return [];
    return [
      { id: 'total', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_9403c7637d4905","Total") ?? "Total"); }, structure: null },
      ...structures.map((structure, index) => ({
        id: `structure:${index}`,
        label: String(structure?.label || String.fromCharCode(65 + index)),
        structure
      }))
    ];
  }

  function ensureInstantStatsScope(instant){
    const tabs = getInstantStructureTabList(instant);
    if (!tabs.length) {
      instantStatsScope = 'total';
      return 'total';
    }
    if (!tabs.some((tab) => tab.id === instantStatsScope)) {
      instantStatsScope = 'total';
    }
    return instantStatsScope;
  }

  function sumFiniteNumbers(values){
    const nums = values.map((value) => Number(value)).filter((value) => Number.isFinite(value));
    if (!nums.length) return null;
    return nums.reduce((sum, value) => sum + value, 0);
  }

  function getInstantScopeMetrics(instant, scopeId){
    const allStructures = getInstantStructures(instant);
    const renderableStructures = getRenderableInstantStructures(instant);
    const activeScope = scopeId || ensureInstantStatsScope(instant);
    const activeTab = getInstantStructureTabList(instant).find((tab) => tab.id === activeScope) || null;
    const activeStructure = activeTab?.structure || null;
    const structuresForMetrics = activeScope === 'total'
      ? renderableStructures
      : (activeStructure ? [activeStructure] : []);
    const structureForPitch = activeScope === 'total'
      ? largestInstantStructureByArea(structuresForMetrics)
      : activeStructure;
    const segments = structureForPitch && Array.isArray(structureForPitch?.roof_segments)
      ? structureForPitch.roof_segments
      : structuresForMetrics.flatMap((structure) => (
          Array.isArray(structure?.roof_segments) ? structure.roof_segments : []
        ));
    const predominantPitch = predominantPitchDegrees(segments);
    const surfaceArea = activeScope === 'total'
      ? (
          toFiniteNumber(instant?.roof_area?.total_roof_area_meters2)
          ?? sumFiniteNumbers(structuresForMetrics.map((structure) => (
            toFiniteNumber(structure?.roof_area?.total_roof_area_meters2)
              ?? toFiniteNumber(structure?.mask_area?.roof_area_meters2)
          )))
        )
      : (
          toFiniteNumber(activeStructure?.roof_area?.total_roof_area_meters2)
          ?? toFiniteNumber(activeStructure?.mask_area?.roof_area_meters2)
          ?? null
        );
    const roofSquares = meters2ToRoofingSquares(surfaceArea);
    const pitchRise = pitchToRise12(predominantPitch);
    const coverageStatus = String(activeStructure?.coverage_status || '').trim().toLowerCase();
    const totalRenderableCount = renderableStructures.length;
    return {
      activeScope,
      allStructures,
      renderableStructures,
      tabs: getInstantStructureTabList(instant),
      activeStructure,
      activeLabel: activeStructure?.label ? ((v0) => globalThis.PlatformLanguage?.text("projects","m_e2943d71f406cb",`Structure ${v0}`,{v0}) ?? `Structure ${v0}`)(activeStructure.label) : (globalThis.PlatformLanguage?.text('projects','m_9403c7637d4905',"Total") ?? "Total"),
      surfaceArea,
      roofSquares,
      pitchRise,
      predominantPitch,
      coverageStatus,
      coverageMissing: activeScope !== 'total' && !hasRenderableStructureCoverage(activeStructure),
      summaryText: activeScope === 'total'
        ? (
            allStructures.length > 1
              ? ((v0,v1) => globalThis.PlatformLanguage?.text("projects","m_3f9fd3f1b22545",`Included structures: ${v0} of ${v1} selected.`,{v0,v1}) ?? `Included structures: ${v0} of ${v1} selected.`)(totalRenderableCount,allStructures.length)
              : (globalThis.PlatformLanguage?.text('projects','m_e005bd4bc50817',"Combined measurements for the selected structure.") ?? "Combined measurements for the selected structure.")
          )
        : (
            activeStructure?.center ? ((v0) => globalThis.PlatformLanguage?.text("projects","m_32b5c10df84f32",`Measurements for Structure ${v0}.`,{v0}) ?? `Measurements for Structure ${v0}.`)(activeStructure.label || '') : (globalThis.PlatformLanguage?.text('projects','m_3e219b59d394f6',"Measurements for the selected structure.") ?? "Measurements for the selected structure.")
          )
    };
  }

  function buildInstantStatsMarkup(instant, project){
    instantPitchNotation = instantPitchNotationFor(project);
    const instantPdfUrl = String(instant?.assets?.instant_pdf_url || '').trim();
    const instantPdfStatus = String(instant?.instant_pdf?.status || '').trim().toLowerCase();
    const instantPdfReady = !!instantPdfUrl && instantPdfStatus !== 'failed';
    const instantPdfFailed = !instantPdfReady && instantPdfStatus === 'failed';
    const standardButtonLabel = instantPdfReady
      ? (globalThis.PlatformLanguage?.text('projects','m_ba6a658fdc23c0',"Download Standard Report") ?? "Download Standard Report")
      : (instantPdfFailed ? (globalThis.PlatformLanguage?.text('projects','m_f456048437e56e',"Retrying Standard Report") ?? "Retrying Standard Report") : (globalThis.PlatformLanguage?.text('projects','m_d73d69127069a4',"Generating Standard Report") ?? "Generating Standard Report"));
    const customerButtonLabel = instantPdfReady
      ? (globalThis.PlatformLanguage?.text('projects','m_a44e379d284797',"Download Customer Report") ?? "Download Customer Report")
      : (instantPdfFailed ? (globalThis.PlatformLanguage?.text('projects','m_a32ef8d751f045',"Retrying Customer Report") ?? "Retrying Customer Report") : (globalThis.PlatformLanguage?.text('projects','m_1198cef22af516',"Generating Customer Report") ?? "Generating Customer Report"));
    const standardButtonText = `<span class="v-instant-actionFullLabel">${String(standardButtonLabel)}</span><span class="v-instant-actionMobileLabel">${(globalThis.PlatformLanguage?.htmlText("projects","m_17d9acd28469f8","Standard Report") ?? "Standard Report")}</span>`;
    const customerButtonText = `<span class="v-instant-actionFullLabel">${String(customerButtonLabel)}</span><span class="v-instant-actionMobileLabel">${(globalThis.PlatformLanguage?.htmlText("projects","m_d7e9bec617183b","Customer Report") ?? "Customer Report")}</span>`;
    const instantPdfButtonIcon = instantPdfReady ? 'fa-file-arrow-down' : 'fa-circle-notch fa-spin';
    const instantPdfDisabled = instantPdfReady ? '' : ' disabled';
    if (!instant) {
      return `
        <div class="v-instant-metric"><div class="v-instant-k">${String(project?.measurement_system === "metric" ? (globalThis.PlatformLanguage?.htmlText('projects','m_06f3a13fba723d',"Area Range (m²)") ?? "Area Range (m²)") : (globalThis.PlatformLanguage?.htmlText('projects','m_f7d60690e4780f',"Square Range") ?? "Square Range"))}</div><div class="v-instant-v">-</div></div>
        <div class="v-instant-metric"><div class="v-instant-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_e6d66a2503e9d0","Pitch") ?? "Pitch")}</div><div class="v-instant-v">-</div></div>
        <div class="v-instant-actionStack">
          <button type="button" id="vmInstantStandardBtn" class="v-instant-action" disabled><i class="fas fa-circle-notch fa-spin"></i> <span class="v-instant-actionFullLabel">${(globalThis.PlatformLanguage?.htmlText("projects","m_d73d69127069a4","Generating Standard Report") ?? "Generating Standard Report")}</span><span class="v-instant-actionMobileLabel">${(globalThis.PlatformLanguage?.htmlText("projects","m_17d9acd28469f8","Standard Report") ?? "Standard Report")}</span></button>
          <button type="button" id="vmInstantCustomerBtn" class="v-instant-action secondary" disabled><i class="fas fa-circle-notch fa-spin"></i> <span class="v-instant-actionFullLabel">${(globalThis.PlatformLanguage?.htmlText("projects","m_1198cef22af516","Generating Customer Report") ?? "Generating Customer Report")}</span><span class="v-instant-actionMobileLabel">${(globalThis.PlatformLanguage?.htmlText("projects","m_d7e9bec617183b","Customer Report") ?? "Customer Report")}</span></button>
        </div>
      `;
    }

    const metrics = getInstantScopeMetrics(instant, ensureInstantStatsScope(instant));
    const billing = (instant && typeof instant.billing === 'object' && instant.billing) ? instant.billing : {};
    const missingStructureCount = Number(billing.missing_structure_count || 0);
    const missingRefundAmount = Number.isFinite(Number(billing.refundable_missing_amount)) ? Number(billing.refundable_missing_amount) : null;
    const tabsMarkup = metrics.tabs.length
      ? `
        <div class="v-instant-tabs">
          ${metrics.tabs.map((tab) => {
            const isActive = tab.id === metrics.activeScope;
            const muted = tab.structure && !hasRenderableStructureCoverage(tab.structure);
            return `
              <button
                type="button"
                class="v-instant-tab${isActive ? ' active' : ''}${muted ? ' muted' : ''}"
                data-instant-scope="${escapeHtml(tab.id)}"
              >${escapeHtml(tab.id === 'total' ? (globalThis.PlatformLanguage?.text('projects','m_9403c7637d4905',"Total") ?? "Total") : tab.label)}</button>
            `;
          }).join('')}
        </div>
      `
      : '';
    let coverageNote = '';
    let missingStructureMarkup = '';
    if (metrics.coverageMissing) {
      const structureName = metrics.activeStructure?.label ? ((v0) => globalThis.PlatformLanguage?.text("projects","m_e2943d71f406cb",`Structure ${v0}`,{v0}) ?? `Structure ${v0}`)(metrics.activeStructure.label) : (globalThis.PlatformLanguage?.text('projects','m_7456bdb3003d3a',"This structure") ?? "This structure");
      const structureRefundAmount = Number.isFinite(Number(metrics.activeStructure?.refund_amount))
        ? Number(metrics.activeStructure.refund_amount)
        : null;
      const refundState = String(metrics.activeStructure?.refund_state || '').trim().toLowerCase();
      const refundText = structureRefundAmount != null
        ? (
            refundState === 'issued'
              ? ((v0) => globalThis.PlatformLanguage?.text("projects","m_88b04dd67f223f",`The $${v0} cost for this structure has been refunded.`,{v0}) ?? `The $${v0} cost for this structure has been refunded.`)(structureRefundAmount)
            : refundState === 'pending'
                ? ((v0) => globalThis.PlatformLanguage?.text("projects","m_7467f0a0facd26",`The $${v0} cost for this structure is being refunded.`,{v0}) ?? `The $${v0} cost for this structure is being refunded.`)(structureRefundAmount)
                : metrics.activeStructure?.refund_eligible
                  ? ((v0) => globalThis.PlatformLanguage?.text("projects","m_65d5a4887d8b10",`The $${v0} cost for this structure has been removed from instant billing.`,{v0}) ?? `The $${v0} cost for this structure has been removed from instant billing.`)(structureRefundAmount)
                  : ''
          )
        : '';
      missingStructureMarkup = `
        <div class="v-instant-emptyState">
          <div class="v-instant-emptyTitle"><i class="fas fa-triangle-exclamation"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_2ad8e8d0b5129a"," No usable instant data found") ?? " No usable instant data found")}</div>
          <div class="v-instant-emptyText">${String(escapeHtml(`${structureName} could not be generated from the available instant coverage.`))}</div>
          ${String(refundText ? `<div class="v-instant-emptyRefund">${escapeHtml(refundText)}<br><br>${(globalThis.PlatformLanguage?.htmlText("projects","m_219853c2fec210","Try ordering a full report to get measurements for this structure.") ?? "Try ordering a full report to get measurements for this structure.")}</div>` : '')}
        </div>
      `;
    } else if (metrics.activeScope === 'total' && missingStructureCount > 0) {
      const refundState = project?.refund_issued ? 'issued' : (project?.refund_pending ? 'pending' : 'none');
      const refundText = missingRefundAmount != null
        ? (
            refundState === 'issued'
              ? (globalThis.PlatformLanguage?.text('projects','instant_refund_issued',' A {amount} credit has been refunded.',{amount:window.PlatformCommerce.credit(missingRefundAmount)}) ?? ` A ${missingRefundAmount} credit has been refunded.`)
              : refundState === 'pending'
                ? (globalThis.PlatformLanguage?.text('projects','instant_refund_pending',' A {amount} credit is being returned.',{amount:window.PlatformCommerce.credit(missingRefundAmount)}) ?? ` A ${missingRefundAmount} credit is being returned.`)
                : ''
          )
        : '';
      coverageNote = `<div class="v-instant-coverageNote">${globalThis.PlatformLanguage?.htmlText('projects','instant_coverage_excluded','{count, plural, one {# selected structure was excluded because no usable instant data was available.} other {# selected structures were excluded because no usable instant data was available.}}{refund}',{count:missingStructureCount,refund:refundText}) ?? escapeHtml(`${missingStructureCount} selected structures were excluded because no usable instant data was available.${refundText}`)}</div>`;
    }
    return `
      ${tabsMarkup}
      ${metrics.coverageMissing ? missingStructureMarkup : `
        <div class="v-instant-metric">
          <div class="v-instant-k">${String(project?.measurement_system === "metric" ? (globalThis.PlatformLanguage?.htmlText('projects','m_06f3a13fba723d',"Area Range (m²)") ?? "Area Range (m²)") : (globalThis.PlatformLanguage?.htmlText('projects','m_f7d60690e4780f',"Square Range") ?? "Square Range"))}</div>
          <div class="v-instant-v">${String(escapeHtml(formatRoofingSquareRange(metrics.roofSquares, project)))}</div>
        </div>
        <div class="v-instant-metric">
          <div class="v-instant-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_e6d66a2503e9d0","Pitch") ?? "Pitch")}</div>
          <div class="v-instant-v">${String(escapeHtml(formatPitchRange(metrics.pitchRise)))}</div>
        </div>
        ${String(coverageNote)}
      `}
      <div class="v-instant-actionStack${metrics.coverageMissing ? ' is-missing' : ''}">
        <button type="button" id="vmInstantStandardBtn" class="v-instant-action"${instantPdfDisabled}><i class="fas ${instantPdfButtonIcon}"></i> ${standardButtonText}</button>
        <button type="button" id="vmInstantCustomerBtn" class="v-instant-action secondary"${instantPdfDisabled}><i class="fas ${instantPdfButtonIcon}"></i> ${customerButtonText}</button>
      </div>
    `;
  }

  function bindInstantStatsUi(instant, project){
    const { stats } = instantEls();
    if (!stats) return;
    stats.querySelectorAll('[data-instant-scope]').forEach((button) => {
      button.addEventListener('click', () => {
        const nextScope = String(button.getAttribute('data-instant-scope') || 'total');
        if (!nextScope || nextScope === instantStatsScope) return;
        instantStatsScope = nextScope;
        renderInstantStatsPanel(instant, project);
      });
    });
    const instantStandardBtn = stats.querySelector('#vmInstantStandardBtn');
    const instantCustomerBtn = stats.querySelector('#vmInstantCustomerBtn');
    const instantPdfUrl = String(instant?.assets?.instant_pdf_url || '').trim();
    const instantPdfStatus = String(instant?.instant_pdf?.status || '').trim().toLowerCase();
    const instantPdfReady = !!instantPdfUrl && instantPdfStatus !== 'failed';
    const pdfRoutes = (() => {
      const projectId = encodeURIComponent(firstMeasureProjectId(project));
      if (!projectId) return [];
      return project?.instant_only
        ? [`instants/${projectId}/pdf`, `projects/${projectId}/instant/pdf`]
        : [`projects/${projectId}/instant/pdf`, `instants/${projectId}/pdf`];
    })();
    const runDownload = async (button, buildPayload, variant, loadingLabel, fallbackError) => {
      if (!button) return;
      button.disabled = !instantPdfReady;
      button.onclick = async (event) => {
        if (!instantPdfReady) return;
        event.preventDefault();
        event.stopPropagation();
        const originalHtml = button.innerHTML;
        try {
          button.disabled = true;
          button.innerHTML = `<i class="fas fa-circle-notch fa-spin"></i> ${loadingLabel}`;
          const payload = await buildPayload();
          await forceDownloadPostedFile(
            pdfRoutes,
            payload,
            buildInstantPdfFileName(project, variant)
          );
        } catch (error) {
          window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("projects","m_8dc4b791f1f2b7","PDF issue") ?? "PDF issue"), error?.message || fallbackError, false);
          console.error(error);
        } finally {
          button.disabled = !instantPdfReady;
          button.innerHTML = originalHtml;
        }
      };
    };
    runDownload(
      instantStandardBtn,
      async () => ({
        show_prepared_for: false,
        file_name: 'Instant Report - Standard.pdf'
      }),
      'standard',
      (globalThis.PlatformLanguage?.text('projects','m_dacaa66449659d',"Preparing Standard Report") ?? "Preparing Standard Report"),
      (globalThis.PlatformLanguage?.text('projects','m_f3cacef590576b',"Could not download the standard instant report.") ?? "Could not download the standard instant report.")
    );
    runDownload(
      instantCustomerBtn,
      async () => {
        const saveCustomer = typeof instantStandaloneCustomerSave === 'function'
          ? instantStandaloneCustomerSave
          : currentModalCustomerSave;
        if (typeof saveCustomer !== 'function') {
          throw new Error((globalThis.PlatformLanguage?.text('projects','m_6783ae5a616a3f',"Contact info is not available yet.") ?? "Contact info is not available yet."));
        }
        const saveResult = await saveCustomer({
          silentSuccess: true,
          buttonTone: 'download'
        });
        const branding = await getOrganizationBrandingSnapshot();
        const preparedFor = buildPreparedForPayload(saveResult?.draft || resolveResidentFields(project));
        return {
          show_prepared_for: true,
          ...(preparedFor ? { prepared_for: preparedFor } : {}),
          ...(branding && Object.keys(branding).length ? { branding } : {}),
          file_name: 'Instant Report - Customer.pdf'
        };
      },
      'customer',
      (globalThis.PlatformLanguage?.text('projects','m_6f94190df36af9',"Preparing Customer Report") ?? "Preparing Customer Report"),
      (globalThis.PlatformLanguage?.text('projects','m_2a9462b7fdff9d',"Could not download the customer instant report.") ?? "Could not download the customer instant report.")
    );
  }

  function renderInstantStatsPanel(instant, project){
    const { stats } = instantEls();
    if (!stats) return;
    stats.innerHTML = buildInstantStatsMarkup(instant, project);
    if (instant) bindInstantStatsUi(instant, project);
  }

  function normalizeInstantBoxPoint(point, bounds){
    if (!point || !bounds) return null;
    const lat = toFiniteNumber(point.latitude);
    const lng = toFiniteNumber(point.longitude);
    const swLat = toFiniteNumber(bounds.sw?.latitude);
    const swLng = toFiniteNumber(bounds.sw?.longitude);
    const neLat = toFiniteNumber(bounds.ne?.latitude);
    const neLng = toFiniteNumber(bounds.ne?.longitude);
    if ([lat, lng, swLat, swLng, neLat, neLng].some(v => v == null)) return null;
    const width = neLng - swLng;
    const height = neLat - swLat;
    if (width <= 0 || height <= 0) return null;
    return {
      x: (lng - swLng) / width,
      y: (neLat - lat) / height
    };
  }

  function normalizeSegmentPoints(segment, bounds){
    if (Array.isArray(segment?.points) && segment.points.length >= 4) {
      const points = segment.points.map((point) => normalizeInstantBoxPoint(point, bounds)).filter(Boolean);
      if (points.length >= 4) return points;
    }
    const box = segment?.bounding_box;
    if (!box) return null;
    const sw = box.sw || {};
    const ne = box.ne || {};
    return [
      normalizeInstantBoxPoint({ latitude: sw.latitude, longitude: sw.longitude }, bounds),
      normalizeInstantBoxPoint({ latitude: sw.latitude, longitude: ne.longitude }, bounds),
      normalizeInstantBoxPoint({ latitude: ne.latitude, longitude: ne.longitude }, bounds),
      normalizeInstantBoxPoint({ latitude: ne.latitude, longitude: sw.longitude }, bounds),
    ].filter(Boolean);
  }

  function loadInstantPreview(url){
    return new Promise((resolve) => {
      if (!url) { resolve(null); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function clampInstantRotation(value){
    return Math.max(INSTANT_ROTATION_MIN, Math.min(INSTANT_ROTATION_MAX, value));
  }

  function scheduleInstantRetry(project, nonce, attempt){
    if (instantRetryTimer) {
      clearTimeout(instantRetryTimer);
      instantRetryTimer = null;
    }
    if (!instantRenderIsOpen(nonce)) return false;
    if ((attempt || 0) >= INSTANT_RETRY_LIMIT) return false;
    instantRetryTimer = setTimeout(() => loadInstantForProject(project, nonce, (attempt || 0) + 1), INSTANT_RETRY_DELAY_MS);
    return true;
  }

  function setInstantCanvasDragging(isDragging){
    const { canvas } = instantEls();
    if (canvas) canvas.classList.toggle('is-dragging', !!isDragging);
  }

  function updateInstantControls(state){
    const { autoBtn, zoomSlider, pitchBtn } = instantEls();
    const isAuto = !!(state?.controls ? state.controls.autoRotate : state?.autoRotate);
    if (autoBtn) autoBtn.classList.toggle('active', isAuto);
    if (pitchBtn) {
      pitchBtn.style.display = INSTANT_PITCH_UI_ENABLED ? '' : 'none';
      const labelsVisible = INSTANT_PITCH_UI_ENABLED && state?.labelsVisible !== false;
      pitchBtn.classList.toggle('active', labelsVisible);
      pitchBtn.innerHTML = `<i class="fas fa-ruler-combined"></i> ${globalThis.PlatformLanguage?.htmlText('projects',labelsVisible ? 'pitches_on' : 'pitches_off',labelsVisible ? 'Pitches On' : 'Pitches Off') ?? (labelsVisible ? 'Pitches On' : 'Pitches Off')}`;
    }
    if (zoomSlider && state?.controls) {
      const minDistance = Number(state.controls.minDistance || 1);
      const maxDistance = Number(state.controls.maxDistance || (minDistance + 1));
      const currentDistance = Number(state.controls.getDistance?.() || state.camera?.position?.distanceTo?.(state.controls.target) || minDistance);
      const span = Math.max(1, maxDistance - minDistance);
      const normalized = (maxDistance - currentDistance) / span;
      zoomSlider.value = String(Math.max(0, Math.min(100, Math.round(normalized * 100))));
    }
  }

  function ensureInstant3DLibs(){
    return !!(window.THREE && window.GeoTIFF && window.THREE.OrbitControls);
  }

  async function fetchInstantArrayBuffer(url){
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(((v0) => globalThis.PlatformLanguage?.text("projects","m_a2eca9b5ebb5dc",`Instant asset failed to load (${v0}).`,{v0}) ?? `Instant asset failed to load (${v0}).`)(response.status));
    return response.arrayBuffer();
  }

  async function openInstantGeoTiff(url){
    if (!url || !window.GeoTIFF?.fromArrayBuffer) return null;
    const buffer = await fetchInstantArrayBuffer(url);
    const tiff = await window.GeoTIFF.fromArrayBuffer(buffer);
    return tiff.getImage();
  }

  function collectStructureGeometryPoints(structure, fullBounds){
    const points = [];
    const bboxPoints = Array.isArray(structure?.bounding_box_points) ? structure.bounding_box_points : [];
    bboxPoints.forEach((point) => {
      const normalized = normalizeInstantBoxPoint(point, fullBounds);
      if (normalized) points.push(normalized);
    });
    const segments = Array.isArray(structure?.roof_segments) ? structure.roof_segments : [];
    segments.forEach((segment) => {
      const segmentPoints = normalizeSegmentPoints(segment, fullBounds);
      if (Array.isArray(segmentPoints)) {
        segmentPoints.forEach((point) => { if (point) points.push(point); });
      }
      const center = normalizeInstantBoxPoint(segment?.center, fullBounds);
      if (center) points.push(center);
    });
    const structureCenter = normalizeInstantBoxPoint(structure?.center, fullBounds);
    if (structureCenter) points.push(structureCenter);
    return points;
  }

  function unionNormalizedBounds(boundsList){
    let left = 1;
    let top = 1;
    let right = 0;
    let bottom = 0;
    let found = false;
    boundsList.forEach((bounds) => {
      const nextLeft = clamp01(bounds?.left);
      const nextTop = clamp01(bounds?.top);
      const nextRight = clamp01(bounds?.right);
      const nextBottom = clamp01(bounds?.bottom);
      if (!(nextRight > nextLeft) || !(nextBottom > nextTop)) return;
      left = Math.min(left, nextLeft);
      top = Math.min(top, nextTop);
      right = Math.max(right, nextRight);
      bottom = Math.max(bottom, nextBottom);
      found = true;
    });
    return found ? { left, top, right, bottom } : null;
  }

  function getInstantCropBounds(instant){
    const structures = getRenderableInstantStructures(instant);
    const unionBounds = unionNormalizedBounds(
      structures.map((structure) => structure?.normalized_padded_bounds).filter(Boolean)
    );
    const fallback = {
      left: clamp01(unionBounds?.left ?? instant?.render_data?.mask_bounds?.left ?? 0),
      top: clamp01(unionBounds?.top ?? instant?.render_data?.mask_bounds?.top ?? 0),
      right: clamp01(unionBounds?.right ?? instant?.render_data?.mask_bounds?.right ?? 1),
      bottom: clamp01(unionBounds?.bottom ?? instant?.render_data?.mask_bounds?.bottom ?? 1)
    };
    return buildFocusedInstantCropBounds(instant, fallback);
  }

  function buildFocusedInstantCropBounds(instant, fallback){
    const structures = getRenderableInstantStructures(instant);
    const fullBounds = structures[0]?.project_extent_bounds || null;
    if (!structures.length || !fullBounds) {
      return fallback;
    }
    const points = [];
    structures.forEach((structure) => {
      collectStructureGeometryPoints(structure, fullBounds).forEach((point) => points.push(point));
    });
    if (!points.length) {
      return fallback;
    }
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    points.forEach((point) => {
      minX = Math.min(minX, clamp01(point.x));
      minY = Math.min(minY, clamp01(point.y));
      maxX = Math.max(maxX, clamp01(point.x));
      maxY = Math.max(maxY, clamp01(point.y));
    });
    if (!(maxX > minX) || !(maxY > minY)) {
      return fallback;
    }
    const padded = padNormalizedBounds({ left:minX, top:minY, right:maxX, bottom:maxY }, 0.22);
    const squared = squareNormalizedBounds(padded, 0.62);
    return {
      left: clamp01(squared.left),
      top: clamp01(squared.top),
      right: clamp01(squared.right),
      bottom: clamp01(squared.bottom)
    };
  }

  function padNormalizedBounds(bounds, paddingRatio){
    const width = Math.max(0.04, bounds.right - bounds.left);
    const height = Math.max(0.04, bounds.bottom - bounds.top);
    const padX = width * paddingRatio;
    const padY = height * paddingRatio;
    return {
      left: clamp01(bounds.left - padX),
      top: clamp01(bounds.top - padY),
      right: clamp01(bounds.right + padX),
      bottom: clamp01(bounds.bottom + padY)
    };
  }

  function squareNormalizedBounds(bounds, minFillRatio){
    const width = Math.max(0.04, bounds.right - bounds.left);
    const height = Math.max(0.04, bounds.bottom - bounds.top);
    const side = Math.max(width, height) / Math.max(0.01, Math.min(1, minFillRatio || 0.62));
    const safeSide = Math.max(0.08, Math.min(1, side));
    const centerX = (bounds.left + bounds.right) / 2;
    const centerY = (bounds.top + bounds.bottom) / 2;
    let left = centerX - (safeSide / 2);
    let top = centerY - (safeSide / 2);
    left = Math.max(0, Math.min(1 - safeSide, left));
    top = Math.max(0, Math.min(1 - safeSide, top));
    return {
      left,
      top,
      right: left + safeSide,
      bottom: top + safeSide
    };
  }

  function getInstantCropWindowPixels(bounds, width, height){
    const safeWidth = Math.max(1, Math.round(width || 0));
    const safeHeight = Math.max(1, Math.round(height || 0));
    const left = Math.max(0, Math.min(safeWidth - 1, Math.floor(bounds.left * safeWidth)));
    const top = Math.max(0, Math.min(safeHeight - 1, Math.floor(bounds.top * safeHeight)));
    const right = Math.max(left + 1, Math.min(safeWidth, Math.ceil(bounds.right * safeWidth)));
    const bottom = Math.max(top + 1, Math.min(safeHeight, Math.ceil(bounds.bottom * safeHeight)));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  function metersToLatitudeDistance(latDegrees){
    return Math.abs(Number(latDegrees) || 0) * 111320;
  }

  function metersToLongitudeDistance(lngDegrees, latitude){
    const cos = Math.cos(((Number(latitude) || 0) * Math.PI) / 180);
    const safeCos = Math.max(Math.abs(cos), 0.000001);
    return Math.abs(Number(lngDegrees) || 0) * 111320 * safeCos;
  }

  function resolveInstantCropPhysicalSize(instant, cropBounds, aspectFallback){
    const structure = getRenderableInstantStructures(instant)[0] || null;
    const extent = structure?.project_extent_bounds || null;
    const cropWidthRatio = Math.max(0.0001, Number(cropBounds?.right || 0) - Number(cropBounds?.left || 0));
    const cropHeightRatio = Math.max(0.0001, Number(cropBounds?.bottom || 0) - Number(cropBounds?.top || 0));
    if (extent?.sw && extent?.ne) {
      const swLat = toFiniteNumber(extent.sw.latitude);
      const neLat = toFiniteNumber(extent.ne.latitude);
      const swLng = toFiniteNumber(extent.sw.longitude);
      const neLng = toFiniteNumber(extent.ne.longitude);
      if (swLat != null && neLat != null && swLng != null && neLng != null) {
        const cropCenterLat = neLat - (((Number(cropBounds?.top || 0) + Number(cropBounds?.bottom || 0)) / 2) * (neLat - swLat));
        const heightMeters = metersToLatitudeDistance((neLat - swLat) * cropHeightRatio);
        const widthMeters = metersToLongitudeDistance((neLng - swLng) * cropWidthRatio, cropCenterLat);
        if (widthMeters > 0.1 && heightMeters > 0.1) {
          return { widthMeters, heightMeters };
        }
      }
    }

    const safeAspect = Math.max(0.25, Math.min(4, Number(aspectFallback) || 1));
    if (safeAspect >= 1) {
      return { widthMeters: 60 * safeAspect, heightMeters: 60 };
    }
    return { widthMeters: 60, heightMeters: 60 / safeAspect };
  }

  function getInstantSampleDimensions(pixelWindow){
    const maxSide = 160;
    const aspect = pixelWindow.width / Math.max(pixelWindow.height, 1);
    if (aspect >= 1) {
      return {
        width: Math.max(48, Math.min(maxSide, pixelWindow.width)),
        height: Math.max(48, Math.min(maxSide, Math.round(maxSide / Math.max(aspect, 1))))
      };
    }
    return {
      width: Math.max(48, Math.min(maxSide, Math.round(maxSide * aspect))),
      height: Math.max(48, Math.min(maxSide, pixelWindow.height))
    };
  }

  async function readInstantSingleBand(image, pixelWindow, sampleDims, resampleMethod, fillValue){
    if (!image) return null;
    const options = {
      window: [pixelWindow.left, pixelWindow.top, pixelWindow.right, pixelWindow.bottom],
      samples: [0],
      interleave: true,
      fillValue,
      resampleMethod: resampleMethod || 'bilinear'
    };
    if (sampleDims?.width && sampleDims?.height) {
      options.width = sampleDims.width;
      options.height = sampleDims.height;
    }
    const raster = await image.readRasters(options);
    return {
      width: sampleDims?.width || pixelWindow.width,
      height: sampleDims?.height || pixelWindow.height,
      data: raster,
      image
    };
  }

  async function readInstantRgbCanvas(image, pixelWindow, sampleDims){
    if (!image) return null;
    const sampleCount = Math.max(1, Math.min(3, Number(image.getSamplesPerPixel?.() || 3)));
    const samples = Array.from({ length: sampleCount }, (_, index) => index);
    const options = {
      window: [pixelWindow.left, pixelWindow.top, pixelWindow.right, pixelWindow.bottom],
      samples,
      interleave: false,
      fillValue: 0,
      resampleMethod: 'bilinear'
    };
    if (sampleDims?.width && sampleDims?.height) {
      options.width = sampleDims.width;
      options.height = sampleDims.height;
    }
    const targetWidth = sampleDims?.width || pixelWindow.width;
    const targetHeight = sampleDims?.height || pixelWindow.height;
    const rasters = await image.readRasters(options);
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const imageData = ctx.createImageData(targetWidth, targetHeight);
    for (let i = 0; i < targetWidth * targetHeight; i += 1) {
      const offset = i * 4;
      imageData.data[offset] = rasters[0]?.[i] ?? 0;
      imageData.data[offset + 1] = rasters[Math.min(1, rasters.length - 1)]?.[i] ?? imageData.data[offset];
      imageData.data[offset + 2] = rasters[Math.min(2, rasters.length - 1)]?.[i] ?? imageData.data[offset];
      imageData.data[offset + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
    return { canvas, width: targetWidth, height: targetHeight, image };
  }

  function downsampleInstantBand(data, sourceWidth, sourceHeight, sampleDims){
    const targetWidth = Math.max(1, Math.min(sourceWidth, sampleDims?.width || sourceWidth));
    const targetHeight = Math.max(1, Math.min(sourceHeight, sampleDims?.height || sourceHeight));
    if (targetWidth === sourceWidth && targetHeight === sourceHeight) {
      return {
        width: sourceWidth,
        height: sourceHeight,
        data: Array.from(data || [])
      };
    }
    const sampled = new Array(targetWidth * targetHeight);
    for (let row = 0; row < targetHeight; row += 1) {
      const sourceRow = targetHeight <= 1
        ? Math.floor(sourceHeight / 2)
        : Math.min(sourceHeight - 1, Math.round((row / (targetHeight - 1)) * (sourceHeight - 1)));
      for (let col = 0; col < targetWidth; col += 1) {
        const sourceCol = targetWidth <= 1
          ? Math.floor(sourceWidth / 2)
          : Math.min(sourceWidth - 1, Math.round((col / (targetWidth - 1)) * (sourceWidth - 1)));
        sampled[(row * targetWidth) + col] = Number(data[(sourceRow * sourceWidth) + sourceCol] || 0);
      }
    }
    return {
      width: targetWidth,
      height: targetHeight,
      data: sampled
    };
  }

  function percentile(values, ratio){
    const nums = values.map((value) => Number(value)).filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
    if (!nums.length) return null;
    const index = Math.max(0, Math.min(nums.length - 1, Math.round((nums.length - 1) * clamp01(ratio))));
    return nums[index];
  }

  function getInstantGroundReference(instant, heightValues, maskValues){
    const renderGround = toFiniteNumber(instant?.render_data?.ground_reference_meters);
    if (renderGround != null) return renderGround;
    const candidates = [];
    for (let i = 0; i < heightValues.length; i += 1) {
      const value = Number(heightValues[i]);
      const maskValue = Number(maskValues[i] || 0);
      if (!Number.isFinite(value) || value <= -9000) continue;
      if (maskValue < 0.1) candidates.push(value);
    }
    return percentile(candidates.length ? candidates : heightValues, 0.08) ?? 0;
  }

  function normalizePointToCrop(point, fullBounds, cropBounds){
    const normalized = normalizeInstantBoxPoint(point, fullBounds);
    if (!normalized) return null;
    const width = Math.max(0.0001, cropBounds.right - cropBounds.left);
    const height = Math.max(0.0001, cropBounds.bottom - cropBounds.top);
    return {
      x: (normalized.x - cropBounds.left) / width,
      y: (normalized.y - cropBounds.top) / height
    };
  }

  function remapNormalizedPointToCrop(point, cropBounds){
    if (!point) return null;
    const width = Math.max(0.0001, cropBounds.right - cropBounds.left);
    const height = Math.max(0.0001, cropBounds.bottom - cropBounds.top);
    return {
      x: (clamp01(point.x) - cropBounds.left) / width,
      y: (clamp01(point.y) - cropBounds.top) / height
    };
  }

  function pointInPolygon(point, polygon){
    if (!point || !Array.isArray(polygon) || polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = Number(polygon[i]?.x);
      const yi = Number(polygon[i]?.y);
      const xj = Number(polygon[j]?.x);
      const yj = Number(polygon[j]?.y);
      const intersects = ((yi > point.y) !== (yj > point.y))
        && (point.x < (((xj - xi) * (point.y - yi)) / Math.max((yj - yi), 1e-9)) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function buildInstantStructureMaskValues(instant, rawMaskValues, sampleDims, cropBounds){
    const structures = getRenderableInstantStructures(instant);
    const fullBounds = structures[0]?.project_extent_bounds || null;
    const polygons = [];
    if (fullBounds) {
      structures.forEach((structure) => {
        const segments = Array.isArray(structure?.roof_segments) ? structure.roof_segments : [];
        segments.forEach((segment) => {
          const segmentPoints = normalizeSegmentPoints(segment, fullBounds);
          if (!Array.isArray(segmentPoints) || segmentPoints.length < 3) return;
          const polygon = segmentPoints
            .map((point) => remapNormalizedPointToCrop(point, cropBounds))
            .filter(Boolean);
          if (polygon.length >= 3) polygons.push(polygon);
        });
        if (polygons.length) return;
        const bboxPoints = Array.isArray(structure?.bounding_box_points) ? structure.bounding_box_points : [];
        const bboxPolygon = bboxPoints
          .map((point) => normalizeInstantBoxPoint(point, fullBounds))
          .map((point) => remapNormalizedPointToCrop(point, cropBounds))
          .filter(Boolean);
        if (bboxPolygon.length >= 3) polygons.push(bboxPolygon);
      });
    }
    if (!polygons.length) {
      return Array.from(rawMaskValues || []);
    }

    const maskedValues = new Array(sampleDims.width * sampleDims.height).fill(0);
    for (let row = 0; row < sampleDims.height; row += 1) {
      for (let col = 0; col < sampleDims.width; col += 1) {
        const index = (row * sampleDims.width) + col;
        const rawMaskValue = Number(rawMaskValues[index] || 0);
        if (rawMaskValue < 0.1) continue;
        const point = {
          x: sampleDims.width <= 1 ? 0.5 : (col / (sampleDims.width - 1)),
          y: sampleDims.height <= 1 ? 0.5 : (row / (sampleDims.height - 1))
        };
        if (polygons.some((polygon) => pointInPolygon(point, polygon))) {
          maskedValues[index] = rawMaskValue;
        }
      }
    }
    return maskedValues;
  }

  function buildInstantSurfaceHeightValues(heightValues, maskValues, groundReference){
    return Array.from(heightValues || [], (value, index) => {
      const heightValue = Number(value);
      const maskValue = Number(maskValues?.[index] || 0);
      if (!Number.isFinite(heightValue) || heightValue <= -9000 || maskValue < 0.1) return 0;
      return Math.max(0, heightValue - groundReference);
    });
  }

  function sampleInstantSurfaceHeight(surfaceHeights, sampleWidth, sampleHeight, col, row){
    const safeCol = Math.max(0, Math.min(sampleWidth - 1, col));
    const safeRow = Math.max(0, Math.min(sampleHeight - 1, row));
    return Number(surfaceHeights[(safeRow * sampleWidth) + safeCol] || 0);
  }

  function measureInstantSlope(surfaceHeights, sampleWidth, sampleHeight, stepX, stepY, col, row){
    const centerHeight = sampleInstantSurfaceHeight(surfaceHeights, sampleWidth, sampleHeight, col, row);
    if (centerHeight < INSTANT_WALL_MIN_HEIGHT_METERS) {
      return { slopeDegrees: 0, downhillX: 0, downhillY: 0 };
    }
    const leftHeight = sampleInstantSurfaceHeight(surfaceHeights, sampleWidth, sampleHeight, col - 1, row);
    const rightHeight = sampleInstantSurfaceHeight(surfaceHeights, sampleWidth, sampleHeight, col + 1, row);
    const northHeight = sampleInstantSurfaceHeight(surfaceHeights, sampleWidth, sampleHeight, col, row - 1);
    const southHeight = sampleInstantSurfaceHeight(surfaceHeights, sampleWidth, sampleHeight, col, row + 1);
    const slopeX = Math.max(
      Math.abs(centerHeight - leftHeight),
      Math.abs(rightHeight - centerHeight)
    ) / Math.max(stepX, 0.0001);
    const slopeY = Math.max(
      Math.abs(centerHeight - northHeight),
      Math.abs(southHeight - centerHeight)
    ) / Math.max(stepY, 0.0001);
    const gradientX = (rightHeight - leftHeight) / Math.max(stepX * 2, 0.0001);
    const gradientY = (southHeight - northHeight) / Math.max(stepY * 2, 0.0001);
    const downhillX = -gradientX;
    const downhillY = -gradientY;
    const downhillMagnitude = Math.hypot(downhillX, downhillY);
    return {
      slopeDegrees: Math.atan(Math.hypot(slopeX, slopeY)) * (180 / Math.PI),
      downhillX: downhillMagnitude > 0.0001 ? (downhillX / downhillMagnitude) : 0,
      downhillY: downhillMagnitude > 0.0001 ? (downhillY / downhillMagnitude) : 0
    };
  }

  function buildInstantWallMask(surfaceHeights, sampleWidth, sampleHeight, physicalSize){
    if (!Array.isArray(surfaceHeights) || !surfaceHeights.length || !physicalSize) return null;
    const stepX = Math.max((Number(physicalSize.widthMeters) || 0) / Math.max(sampleWidth - 1, 1), 0.25);
    const stepY = Math.max((Number(physicalSize.heightMeters) || 0) / Math.max(sampleHeight - 1, 1), 0.25);
    const values = new Array(sampleWidth * sampleHeight).fill(0);
    const downhillVectors = new Array(sampleWidth * sampleHeight).fill(null);
    for (let row = 0; row < sampleHeight; row += 1) {
      for (let col = 0; col < sampleWidth; col += 1) {
        const index = (row * sampleWidth) + col;
        const slope = measureInstantSlope(surfaceHeights, sampleWidth, sampleHeight, stepX, stepY, col, row);
        if (slope.slopeDegrees < INSTANT_WALL_SLOPE_DEGREES_THRESHOLD) continue;
        values[index] = 1;
        downhillVectors[index] = slope;
      }
    }
    const expandedValues = new Array(values.length).fill(0);
    let count = 0;
    for (let row = 0; row < sampleHeight; row += 1) {
      for (let col = 0; col < sampleWidth; col += 1) {
        const index = (row * sampleWidth) + col;
        if (!values[index]) continue;
        const slope = downhillVectors[index];
        for (let rowOffset = -INSTANT_WALL_MASK_EXPANSION_RADIUS; rowOffset <= INSTANT_WALL_MASK_EXPANSION_RADIUS; rowOffset += 1) {
          for (let colOffset = -INSTANT_WALL_MASK_EXPANSION_RADIUS; colOffset <= INSTANT_WALL_MASK_EXPANSION_RADIUS; colOffset += 1) {
            const nextRow = row + rowOffset;
            const nextCol = col + colOffset;
            if (nextRow < 0 || nextRow >= sampleHeight || nextCol < 0 || nextCol >= sampleWidth) continue;
            const nextIndex = (nextRow * sampleWidth) + nextCol;
            if (rowOffset !== 0 || colOffset !== 0) {
              const downhillBias = ((colOffset * (slope?.downhillX || 0)) + (rowOffset * (slope?.downhillY || 0)));
              const isUphillSide = downhillBias < -0.15;
              if (isUphillSide && !values[nextIndex]) continue;
            }
            if (expandedValues[nextIndex]) continue;
            expandedValues[nextIndex] = 1;
            count += 1;
          }
        }
      }
    }
    return count ? { width: sampleWidth, height: sampleHeight, values: expandedValues, count } : null;
  }

  function buildInstantWallOverrideTextureCanvas(textureCanvas, wallMask){
    if (!textureCanvas || !wallMask?.count) return textureCanvas;
    const output = document.createElement('canvas');
    output.width = textureCanvas.width;
    output.height = textureCanvas.height;
    const ctx = output.getContext('2d');
    if (!ctx) return textureCanvas;
    ctx.drawImage(textureCanvas, 0, 0);

    const overlay = document.createElement('canvas');
    overlay.width = wallMask.width;
    overlay.height = wallMask.height;
    const overlayCtx = overlay.getContext('2d');
    if (!overlayCtx) return output;
    const imageData = overlayCtx.createImageData(wallMask.width, wallMask.height);
    for (let i = 0; i < wallMask.values.length; i += 1) {
      if (!wallMask.values[i]) continue;
      const offset = i * 4;
      imageData.data[offset] = INSTANT_WALL_SOFT_GRAY.r;
      imageData.data[offset + 1] = INSTANT_WALL_SOFT_GRAY.g;
      imageData.data[offset + 2] = INSTANT_WALL_SOFT_GRAY.b;
      imageData.data[offset + 3] = INSTANT_WALL_SOFT_GRAY.a;
    }
    overlayCtx.putImageData(imageData, 0, 0);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(overlay, 0, 0, output.width, output.height);
    ctx.restore();
    return output;
  }

  function updateInstantLabelPositions(state){
    const { labels } = instantEls();
    if (!labels || !state?.camera || !state?.labelEntries?.length) return;
    const pitchLabelsVisible = state.labelsVisible !== false;
    const rect = labels.getBoundingClientRect();
    const visibleEntries = [];
    state.labelEntries.forEach((entry) => {
      const shouldShowEntry = pitchLabelsVisible || entry.type === 'structure';
      if (!shouldShowEntry) {
        entry.el.style.display = 'none';
        entry.el.style.zIndex = '0';
        return;
      }
      const anchorProjected = entry.anchorWorld.clone().project(state.camera);
      const bubbleProjected = entry.world.clone().project(state.camera);
      const visible = (
        anchorProjected.z > -1 && anchorProjected.z < 1
        && bubbleProjected.z > -1 && bubbleProjected.z < 1
      );
      if (!visible) {
        entry.el.style.display = 'none';
        entry.el.style.zIndex = '0';
        return;
      }
      const anchorX = ((anchorProjected.x + 1) / 2) * rect.width;
      const anchorY = ((1 - anchorProjected.y) / 2) * rect.height;
      const bubbleX = ((bubbleProjected.x + 1) / 2) * rect.width;
      const bubbleY = ((1 - bubbleProjected.y) / 2) * rect.height;
      if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY) || !Number.isFinite(bubbleX) || !Number.isFinite(bubbleY)) {
        entry.el.style.display = 'none';
        entry.el.style.zIndex = '0';
        return;
      }
      if (anchorX < 10 || anchorY < 10 || anchorX > rect.width - 10 || anchorY > rect.height - 10) {
        entry.el.style.display = 'none';
        entry.el.style.zIndex = '0';
        return;
      }
      const lineHeight = Math.max(0, anchorY - bubbleY - 18);
      entry.el.style.display = 'flex';
      entry.el.style.left = `${bubbleX}px`;
      entry.el.style.top = `${bubbleY}px`;
      const line = entry.el.querySelector('.v-instant-labelLine');
      if (line) {
        line.style.height = `${lineHeight}px`;
        line.style.opacity = lineHeight > 1 ? '1' : '0';
      }
      visibleEntries.push({
        entry,
        distanceToCamera: state.camera.position.distanceTo(entry.world)
      });
    });
    visibleEntries
      .sort((a, b) => b.distanceToCamera - a.distanceToCamera)
      .forEach((item, index) => {
        item.entry.el.style.zIndex = String(index + 1);
      });
  }

  function setInstantSceneDragging(isDragging){
    const { canvas } = instantEls();
    if (canvas) canvas.classList.toggle('is-dragging', !!isDragging);
  }

  function buildInstantSceneSignature(instant){
    const structures = getRenderableInstantStructures(instant);
    return JSON.stringify({
      rgb: instant?.assets?.solar_rgb_url || '',
      dsm: instant?.assets?.height_map_url || '',
      mask: instant?.assets?.mask_url || '',
      crop: getInstantCropBounds(instant),
      structures: structures.map((structure) => ({
        label: structure?.label || '',
        bbox: structure?.bounding_box_points || structure?.bounding_box || null,
        segments: (Array.isArray(structure?.roof_segments) ? structure.roof_segments : []).map((segment) => ({
          pitch: segment?.pitch_degrees ?? null,
          center: segment?.center || null,
          box: segment?.bounding_box || null
        }))
      })),
      render: instant?.render_data?.sample_source || null,
      status: instant?.status || ''
    });
  }

  async function buildInstantSceneAssets(instant){
    const assets = instant?.assets || {};
    const rgbUrl = String(assets.solar_rgb_url || '').trim();
    const heightUrl = String(assets.height_map_url || '').trim();
    const maskUrl = String(assets.mask_url || '').trim();
    if (!rgbUrl || !heightUrl || !maskUrl) {
      throw new Error((globalThis.PlatformLanguage?.text('projects','m_5a0f6b2de100f2',"Instant image assets are not ready yet.") ?? "Instant image assets are not ready yet."));
    }

    const heightImage = await openInstantGeoTiff(heightUrl);
    const maskImage = await openInstantGeoTiff(maskUrl);
    if (!heightImage || !maskImage) {
      throw new Error((globalThis.PlatformLanguage?.text('projects','m_a2decb63023f36',"Instant model files are not ready yet.") ?? "Instant model files are not ready yet."));
    }

    const cropBounds = getInstantCropBounds(instant);
    const pixelWindow = getInstantCropWindowPixels(cropBounds, heightImage.getWidth(), heightImage.getHeight());
    const sampleDims = getInstantSampleDimensions(pixelWindow);
    const [heightRasterFull, maskRasterFull, rgbCanvasData] = await Promise.all([
      readInstantSingleBand(heightImage, pixelWindow, null, 'nearest', -9999),
      readInstantSingleBand(maskImage, pixelWindow, null, 'nearest', 0),
      readInstantRgbCanvas(await openInstantGeoTiff(rgbUrl), pixelWindow, null)
    ]);
    if (!heightRasterFull || !maskRasterFull || !rgbCanvasData?.canvas) {
      throw new Error((globalThis.PlatformLanguage?.text('projects','m_a2decb63023f36',"Instant model files are not ready yet.") ?? "Instant model files are not ready yet."));
    }

    const heightRaster = downsampleInstantBand(heightRasterFull.data, heightRasterFull.width, heightRasterFull.height, sampleDims);
    const maskRaster = downsampleInstantBand(maskRasterFull.data, maskRasterFull.width, maskRasterFull.height, sampleDims);
    const heightValues = Array.from(heightRaster.data || []);
    const rawMaskValues = Array.from(maskRaster.data || []);
    const maskValues = buildInstantStructureMaskValues(instant, rawMaskValues, { width: heightRaster.width, height: heightRaster.height }, cropBounds);
    const groundReference = getInstantGroundReference(instant, Array.from(heightRasterFull.data || []), Array.from(maskRasterFull.data || []));
    const surfaceHeights = buildInstantSurfaceHeightValues(heightValues, maskValues, groundReference);
    const validMaskedHeights = [];
    for (let i = 0; i < surfaceHeights.length; i += 1) {
      const value = Number(surfaceHeights[i]);
      if (value <= 0) continue;
      validMaskedHeights.push(value);
    }
    const maxHeightMeters = Math.max(0.5, percentile(validMaskedHeights, 0.98) ?? toFiniteNumber(instant?.render_data?.max_height_meters) ?? 0.5);
    return {
      cropBounds,
      pixelWindow,
      sampleWidth: heightRaster.width,
      sampleHeight: heightRaster.height,
      heightValues,
      maskValues,
      surfaceHeights,
      textureCanvas: rgbCanvasData.canvas,
      groundReference,
      maxHeightMeters
    };
  }

  function bindInstantInteraction(state){
    const { canvas, autoBtn, leftBtn, rightBtn, resetBtn } = instantEls();
    if (!canvas) return;

    const stopAutoRotate = () => {
      if (!state) return;
      state.autoRotate = false;
      updateInstantControls(state);
    };

    const nudgeRotation = (delta) => {
      if (!state) return;
      stopAutoRotate();
      state.rotation = clampInstantRotation(state.rotation + delta);
      drawInstantScene(state);
    };

    const onPointerDown = (event) => {
      if (event.button != null && event.button !== 0) return;
      state.dragging = true;
      state.pointerId = event.pointerId ?? null;
      state.lastPointerX = event.clientX ?? 0;
      stopAutoRotate();
      setInstantCanvasDragging(true);
      try{ canvas.setPointerCapture?.(event.pointerId); }catch(e){}
      event.preventDefault();
    };

    const onPointerMove = (event) => {
      if (!state.dragging) return;
      if (state.pointerId != null && event.pointerId != null && state.pointerId !== event.pointerId) return;
      const currentX = event.clientX ?? state.lastPointerX ?? 0;
      const deltaX = currentX - (state.lastPointerX ?? currentX);
      state.lastPointerX = currentX;
      state.rotation = clampInstantRotation(state.rotation + (deltaX * 0.0065));
      drawInstantScene(state);
      event.preventDefault();
    };

    const finishPointer = (event) => {
      if (!state.dragging) return;
      if (state.pointerId != null && event?.pointerId != null && state.pointerId !== event.pointerId) return;
      state.dragging = false;
      state.pointerId = null;
      setInstantCanvasDragging(false);
      try{ canvas.releasePointerCapture?.(event?.pointerId); }catch(e){}
    };

    const onAutoClick = () => {
      if (!state) return;
      state.autoRotate = !state.autoRotate;
      updateInstantControls(state);
      if (!state.autoRotate) {
        drawInstantScene(state);
      }
    };
    const onLeftClick = () => nudgeRotation(-INSTANT_ROTATION_STEP);
    const onRightClick = () => nudgeRotation(INSTANT_ROTATION_STEP);
    const onResetClick = () => {
      if (!state) return;
      stopAutoRotate();
      state.rotation = INSTANT_ROTATION_DEFAULT;
      drawInstantScene(state);
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', finishPointer);
    canvas.addEventListener('pointercancel', finishPointer);
    canvas.addEventListener('pointerleave', finishPointer);
    autoBtn?.addEventListener('click', onAutoClick);
    leftBtn?.addEventListener('click', onLeftClick);
    rightBtn?.addEventListener('click', onRightClick);
    resetBtn?.addEventListener('click', onResetClick);

    state.detach = () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', finishPointer);
      canvas.removeEventListener('pointercancel', finishPointer);
      canvas.removeEventListener('pointerleave', finishPointer);
      autoBtn?.removeEventListener('click', onAutoClick);
      leftBtn?.removeEventListener('click', onLeftClick);
      rightBtn?.removeEventListener('click', onRightClick);
      resetBtn?.removeEventListener('click', onResetClick);
      setInstantCanvasDragging(false);
    };
  }

  function buildTextureSampler(image){
    if (!image) return null;
    const maxDim = 720;
    const scale = Math.min(1, maxDim / Math.max(image.naturalWidth || image.width || 1, image.naturalHeight || image.height || 1));
    const width = Math.max(1, Math.round((image.naturalWidth || image.width || 1) * scale));
    const height = Math.max(1, Math.round((image.naturalHeight || image.height || 1) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    return { width, height, data };
  }

  function sampleTextureColor(sampler, u, v){
    if (!sampler) return { r: 120, g: 148, b: 166, a: 255 };
    const x = Math.max(0, Math.min(sampler.width - 1, Math.round(clamp01(u) * (sampler.width - 1))));
    const y = Math.max(0, Math.min(sampler.height - 1, Math.round(clamp01(v) * (sampler.height - 1))));
    const index = ((y * sampler.width) + x) * 4;
    return {
      r: sampler.data[index] ?? 120,
      g: sampler.data[index + 1] ?? 148,
      b: sampler.data[index + 2] ?? 166,
      a: sampler.data[index + 3] ?? 255
    };
  }

  function shadeColor(color, factor){
    return {
      r: Math.max(0, Math.min(255, Math.round(color.r * factor))),
      g: Math.max(0, Math.min(255, Math.round(color.g * factor))),
      b: Math.max(0, Math.min(255, Math.round(color.b * factor))),
      a: color.a ?? 255
    };
  }

  function rgbaColor(color, alpha){
    const a = alpha == null ? ((color.a ?? 255) / 255) : alpha;
    return `rgba(${color.r}, ${color.g}, ${color.b}, ${Math.max(0, Math.min(1, a))})`;
  }

  function averageNumbers(values){
    const nums = values.map((value) => Number(value)).filter((value) => Number.isFinite(value));
    if (!nums.length) return 0;
    return nums.reduce((sum, value) => sum + value, 0) / nums.length;
  }

  function clamp01(value){
    return Math.max(0, Math.min(1, Number(value) || 0));
  }

  function renderGridValue(render, arrayName, col, row){
    const cols = Math.max(2, Number(render?.cols) || 0);
    const rows = Math.max(2, Number(render?.rows) || 0);
    const c = Math.max(0, Math.min(cols - 1, col));
    const r = Math.max(0, Math.min(rows - 1, row));
    const source = Array.isArray(render?.[arrayName]) ? render[arrayName] : [];
    return Number(source[(r * cols) + c]) || 0;
  }

  function sampleRenderDataAt(render, u, v){
    const cols = Math.max(2, Number(render?.cols) || 0);
    const rows = Math.max(2, Number(render?.rows) || 0);
    const col = Math.max(0, Math.min(cols - 1, Math.round(clamp01(u) * (cols - 1))));
    const row = Math.max(0, Math.min(rows - 1, Math.round(clamp01(v) * (rows - 1))));
    return {
      height: renderGridValue(render, 'heights_meters', col, row),
      mask: renderGridValue(render, 'mask', col, row)
    };
  }

  function averageCellMask(render, col, row){
    return averageNumbers([
      renderGridValue(render, 'mask', col, row),
      renderGridValue(render, 'mask', col + 1, row),
      renderGridValue(render, 'mask', col + 1, row + 1),
      renderGridValue(render, 'mask', col, row + 1)
    ]);
  }

  function averageCellHeight(render, col, row){
    return averageNumbers([
      renderGridValue(render, 'heights_meters', col, row),
      renderGridValue(render, 'heights_meters', col + 1, row),
      renderGridValue(render, 'heights_meters', col + 1, row + 1),
      renderGridValue(render, 'heights_meters', col, row + 1)
    ]);
  }

  function normalizedPointWithinBox(point, box){
    const normalized = normalizeInstantBoxPoint(point, box);
    return normalized ? { x: normalized.x, y: normalized.y } : null;
  }

  function projectInstantPoint(point, center, dims, rotation, z){
    const dx = point.x - 0.5;
    const dy = point.y - 0.5;
    const rx = (dx * Math.cos(rotation)) - (dy * Math.sin(rotation));
    const ry = (dx * Math.sin(rotation)) + (dy * Math.cos(rotation));
    return {
      x: center.x + (rx * dims.width) + (ry * dims.width * 0.28),
      y: center.y + (ry * dims.height * 0.58) - (z * dims.height)
    };
  }

  function tracePolygon(ctx, points){
    points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
  }

  function drawQuad(ctx, points, fillStyle, strokeStyle){
    if (!points || points.length < 4) return;
    ctx.beginPath();
    tracePolygon(ctx, points);
    ctx.fillStyle = fillStyle;
    ctx.fill();
    if (strokeStyle) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 0.45;
      ctx.stroke();
    }
  }

  function buildInstantSceneModel(instant, textureSampler){
    const structure = instant?.structures?.[0] || null;
    const render = instant?.render_data || null;
    if (!structure || !render) return null;
    const cols = Math.max(2, Math.round(toFiniteNumber(render.cols) || 0));
    const rows = Math.max(2, Math.round(toFiniteNumber(render.rows) || 0));
    if (!cols || !rows) return null;

    const focus = structure.normalized_padded_bounds || render.mask_bounds || { left: 0.22, right: 0.78, top: 0.18, bottom: 0.82 };
    const focusWidth = Math.max(0.08, (focus.right || 0.78) - (focus.left || 0.22));
    const focusHeight = Math.max(0.08, (focus.bottom || 0.82) - (focus.top || 0.18));
    const maxHeightMeters = Math.max(0.5, toFiniteNumber(render.max_height_meters) || 0.5);
    const extentBounds = structure.project_extent_bounds || structure.padded_bounding_box || structure.bounding_box || null;
    const cells = [];

    for (let row = 0; row < rows - 1; row += 1) {
      for (let col = 0; col < cols - 1; col += 1) {
        const corners = [
          { u: col / (cols - 1), v: row / (rows - 1), height: renderGridValue(render, 'heights_meters', col, row), mask: renderGridValue(render, 'mask', col, row) },
          { u: (col + 1) / (cols - 1), v: row / (rows - 1), height: renderGridValue(render, 'heights_meters', col + 1, row), mask: renderGridValue(render, 'mask', col + 1, row) },
          { u: (col + 1) / (cols - 1), v: (row + 1) / (rows - 1), height: renderGridValue(render, 'heights_meters', col + 1, row + 1), mask: renderGridValue(render, 'mask', col + 1, row + 1) },
          { u: col / (cols - 1), v: (row + 1) / (rows - 1), height: renderGridValue(render, 'heights_meters', col, row + 1), mask: renderGridValue(render, 'mask', col, row + 1) }
        ];
        const centerU = averageNumbers(corners.map((corner) => corner.u));
        const centerV = averageNumbers(corners.map((corner) => corner.v));
        const centerInsideFocus = (
          centerU >= ((focus.left || 0) - (1 / cols))
          && centerU <= ((focus.right || 1) + (1 / cols))
          && centerV >= ((focus.top || 0) - (1 / rows))
          && centerV <= ((focus.bottom || 1) + (1 / rows))
        );
        if (!centerInsideFocus) continue;
        const cellMask = averageNumbers(corners.map((corner) => corner.mask));
        if (cellMask < 0.08) continue;

        const localCorners = corners.map((corner) => ({
          x: (corner.u - (focus.left || 0)) / focusWidth,
          y: (corner.v - (focus.top || 0)) / focusHeight,
          heightNorm: clamp01(corner.height / maxHeightMeters)
        }));
        const avgHeightNorm = averageNumbers(localCorners.map((corner) => corner.heightNorm));
        const baseColor = sampleTextureColor(textureSampler, centerU, centerV);
        const northMask = averageCellMask(render, col, row - 1);
        const southMask = averageCellMask(render, col, row + 1);
        const westMask = averageCellMask(render, col - 1, row);
        const eastMask = averageCellMask(render, col + 1, row);
        const northHeight = averageCellHeight(render, col, row - 1);
        const southHeight = averageCellHeight(render, col, row + 1);
        const westHeight = averageCellHeight(render, col - 1, row);
        const eastHeight = averageCellHeight(render, col + 1, row);

        cells.push({
          points: localCorners,
          color: baseColor,
          avgHeightNorm,
          mask: cellMask,
          boundaries: {
            north: northMask < 0.05 || northHeight < averageCellHeight(render, col, row),
            south: southMask < 0.05 || southHeight < averageCellHeight(render, col, row),
            west: westMask < 0.05 || westHeight < averageCellHeight(render, col, row),
            east: eastMask < 0.05 || eastHeight < averageCellHeight(render, col, row)
          }
        });
      }
    }

    const roofSegments = Array.isArray(structure.roof_segments) ? structure.roof_segments : [];
    const labels = !INSTANT_PITCH_UI_ENABLED ? [] : roofSegments.map((segment) => {
      const scenePoint = extentBounds ? normalizedPointWithinBox(segment.center, extentBounds) : null;
      if (!scenePoint) return null;
      const local = {
        x: (scenePoint.x - (focus.left || 0)) / focusWidth,
        y: (scenePoint.y - (focus.top || 0)) / focusHeight
      };
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return null;
      const sampled = sampleRenderDataAt(render, scenePoint.x, scenePoint.y);
      return {
        pitch: toFiniteNumber(segment.pitch_degrees) || 0,
        center: local,
        heightNorm: clamp01((sampled.height || toFiniteNumber(segment.plane_height_at_center_meters) || 0) / maxHeightMeters)
      };
    }).filter(Boolean);

    if (!cells.length) return null;
    return { focus, cells, labels, maxHeightMeters };
  }

  function drawInstantScene(state){
    const { pane, canvas } = instantEls();
    if (!pane || !canvas || !state?.model) return;
    const width = Math.max(1, pane.querySelector('.v-instant-scene')?.clientWidth || canvas.clientWidth || 1);
    const height = Math.max(1, pane.querySelector('.v-instant-scene')?.clientHeight || canvas.clientHeight || 1);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);
    if (state.image) {
      ctx.drawImage(state.image, 0, 0, width, height);
      ctx.fillStyle = 'rgba(7, 15, 26, 0.16)';
      ctx.fillRect(0, 0, width, height);
    } else {
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, '#3d5c73');
      gradient.addColorStop(1, '#203242');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    }

    const focus = state.model.focus;
    const focusRect = {
      left: width * focus.left,
      top: height * focus.top,
      width: width * Math.max(0.18, focus.right - focus.left),
      height: height * Math.max(0.18, focus.bottom - focus.top)
    };
    const center = {
      x: focusRect.left + (focusRect.width / 2),
      y: focusRect.top + (focusRect.height * 0.66)
    };
    const dims = {
      width: focusRect.width * 0.82,
      height: focusRect.height * 0.82
    };

    const rotation = state.rotation;
    const heightScale = 0.34;
    const cells = state.model.cells
      .map((cell) => {
        const top = cell.points.map((point) => projectInstantPoint(point, center, dims, rotation, point.heightNorm * heightScale));
        const base = cell.points.map((point) => projectInstantPoint(point, center, dims, rotation, 0));
        return {
          ...cell,
          top,
          base,
          sortY: averageNumbers(top.map((point) => point.y))
        };
      })
      .sort((a, b) => a.sortY - b.sortY);

    for (const cell of cells) {
      const topColor = shadeColor(cell.color, 0.92 + (cell.avgHeightNorm * 0.16));
      const westColor = shadeColor(cell.color, 0.54);
      const eastColor = shadeColor(cell.color, 0.6);
      const southColor = shadeColor(cell.color, 0.47);
      const northColor = shadeColor(cell.color, 0.66);
      if (cell.boundaries.west) drawQuad(ctx, [cell.base[3], cell.top[3], cell.top[0], cell.base[0]], rgbaColor(westColor, 0.9));
      if (cell.boundaries.north) drawQuad(ctx, [cell.base[0], cell.top[0], cell.top[1], cell.base[1]], rgbaColor(northColor, 0.86));
      if (cell.boundaries.east) drawQuad(ctx, [cell.base[1], cell.top[1], cell.top[2], cell.base[2]], rgbaColor(eastColor, 0.88));
      if (cell.boundaries.south) drawQuad(ctx, [cell.base[2], cell.top[2], cell.top[3], cell.base[3]], rgbaColor(southColor, 0.92));
      drawQuad(ctx, cell.top, rgbaColor(topColor, 0.96), 'rgba(255,255,255,0.05)');
    }

    if (INSTANT_PITCH_UI_ENABLED) {
      for (const label of state.model.labels) {
        const pitchRise = pitchToRise12(label.pitch);
        const labelPoint = projectInstantPoint(label.center, center, dims, rotation, (label.heightNorm * heightScale) + 0.04);
        if (labelPoint.x < 0 || labelPoint.x > width || labelPoint.y < 0 || labelPoint.y > height) continue;
        const labelY = labelPoint.y - 22;
        ctx.beginPath();
        ctx.moveTo(labelPoint.x, labelPoint.y - 4);
        ctx.lineTo(labelPoint.x, labelY + 10);
        ctx.strokeStyle = 'rgba(255,255,255,0.78)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(labelPoint.x, labelY, 18, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(10, 18, 28, 0.86)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = '900 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pitchRise == null ? '?' : instantPitchText(pitchRise, 0), labelPoint.x, labelY);
      }
    }
  }

  async function startInstantScene(instant, projectKey, sceneSignature){
    cancelInstantWork();
    if (!ensureInstant3DLibs()) {
      throw new Error((globalThis.PlatformLanguage?.text("projects","audit_1c376a7fd9b2d3","3D model dependencies are unavailable.") ?? "3D model dependencies are unavailable."));
    }

    const { canvas, labels, autoBtn, resetBtn, zoomSlider, pitchBtn, pane } = instantEls();
    const sceneHost = pane?.querySelector('.v-instant-scene');
    if (!canvas || !sceneHost || !labels) return false;

    const assets = await buildInstantSceneAssets(instant);
    if (!instantRenderIsOpen()) return false;

    const THREE_NS = window.THREE;
    const aspect = assets.sampleWidth / Math.max(assets.sampleHeight, 1);
    const physicalSize = resolveInstantCropPhysicalSize(instant, assets.cropBounds, aspect);
    const horizontalMaxMeters = Math.max(physicalSize.widthMeters, physicalSize.heightMeters, 1);
    const sceneMetersScale = 96 / horizontalMaxMeters;
    const planeWidth = physicalSize.widthMeters * sceneMetersScale;
    const planeHeight = physicalSize.heightMeters * sceneMetersScale;
    const verticalScale = sceneMetersScale;
    const maxHeightScene = Math.max(assets.maxHeightMeters * verticalScale, 0.5);
    const wallMask = buildInstantWallMask(assets.surfaceHeights, assets.sampleWidth, assets.sampleHeight, physicalSize);
    const textureCanvas = buildInstantWallOverrideTextureCanvas(assets.textureCanvas, wallMask);

    const renderer = new THREE_NS.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    if ('outputEncoding' in renderer && typeof THREE_NS.sRGBEncoding !== 'undefined') {
      renderer.outputEncoding = THREE_NS.sRGBEncoding;
    }

    const scene = new THREE_NS.Scene();
    scene.background = new THREE_NS.Color(0x101a24);

    const camera = new THREE_NS.PerspectiveCamera(42, 1, 0.1, 1000);

    const controls = new THREE_NS.OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.95;
    controls.minDistance = Math.max(44, Math.min(planeWidth, planeHeight) * 0.6);
    controls.maxDistance = Math.max(120, Math.max(planeWidth, planeHeight) * 2.5);
    controls.minPolarAngle = 0.02;
    controls.maxPolarAngle = Math.PI / 2.08;
    scene.add(new THREE_NS.HemisphereLight(0xffffff, 0x304050, 1.45));
    const keyLight = new THREE_NS.DirectionalLight(0xffffff, 1.05);
    keyLight.position.set(-planeWidth * 0.5, maxHeightScene * 2.8, planeHeight * 0.9);
    scene.add(keyLight);
    scene.add(new THREE_NS.AmbientLight(0xffffff, 0.28));

    const geometry = new THREE_NS.PlaneGeometry(planeWidth, planeHeight, assets.sampleWidth - 1, assets.sampleHeight - 1);
    const positions = geometry.attributes.position.array;
    const labelEntries = [];
    let highestVertex = 0;

    for (let row = 0; row < assets.sampleHeight; row += 1) {
      for (let col = 0; col < assets.sampleWidth; col += 1) {
        const index = (row * assets.sampleWidth) + col;
        const sceneHeight = Number(assets.surfaceHeights[index] || 0) * verticalScale;
        positions[(index * 3) + 2] = sceneHeight;
        if (sceneHeight > highestVertex) highestVertex = sceneHeight;
      }
    }

    geometry.attributes.position.needsUpdate = true;
    geometry.computeVertexNormals();

    const texture = new THREE_NS.CanvasTexture(textureCanvas);
    if ('encoding' in texture && typeof THREE_NS.sRGBEncoding !== 'undefined') {
      texture.encoding = THREE_NS.sRGBEncoding;
    }
    texture.needsUpdate = true;

    const material = new THREE_NS.MeshStandardMaterial({
      map: texture,
      side: THREE_NS.DoubleSide,
      roughness: 0.9,
      metalness: 0.04
    });

    const mesh = new THREE_NS.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);

    const structures = getRenderableInstantStructures(instant);
    const extentBounds = structures[0]?.project_extent_bounds || structures[0]?.padded_bounding_box || structures[0]?.bounding_box || null;
    const segments = structures.flatMap((structure) => (
      Array.isArray(structure?.roof_segments) ? structure.roof_segments : []
    ));
    labels.innerHTML = '';
    if (INSTANT_PITCH_UI_ENABLED) {
      segments.forEach((segment) => {
        if (!extentBounds) return;
        const normalized = normalizePointToCrop(segment?.center, extentBounds, assets.cropBounds);
        if (!normalized) return;
        if (normalized.x < -0.05 || normalized.x > 1.05 || normalized.y < -0.05 || normalized.y > 1.05) return;
        const sampleCol = Math.max(0, Math.min(assets.sampleWidth - 1, Math.round(clamp01(normalized.x) * (assets.sampleWidth - 1))));
        const sampleRow = Math.max(0, Math.min(assets.sampleHeight - 1, Math.round(clamp01(normalized.y) * (assets.sampleHeight - 1))));
        const sampleIndex = (sampleRow * assets.sampleWidth) + sampleCol;
        const segmentHeight = Math.max(0, Number(assets.surfaceHeights[sampleIndex] || 0) * verticalScale);
        const anchorWorld = new THREE_NS.Vector3(
          (normalized.x - 0.5) * planeWidth,
          segmentHeight + 0.4,
          (normalized.y - 0.5) * planeHeight
        );
        const world = new THREE_NS.Vector3(
          (normalized.x - 0.5) * planeWidth,
          segmentHeight + 8.8,
          (normalized.y - 0.5) * planeHeight
        );
        const el = document.createElement('div');
        el.className = 'v-instant-label';
        const rise = pitchToRise12(segment?.pitch_degrees);
        el.innerHTML = `<div class="v-instant-labelBubble">${rise == null ? '?' : instantPitchText(rise, 0)}</div><div class="v-instant-labelLine"></div>`;
        labels.appendChild(el);
        labelEntries.push({ el, world, anchorWorld, type: 'pitch' });
      });
    }

    if (structures.length > 1) {
      structures.forEach((structure) => {
        if (!extentBounds || !hasRenderableStructureCoverage(structure)) return;
        const normalized = normalizePointToCrop(structure?.center, extentBounds, assets.cropBounds);
        if (!normalized) return;
        if (normalized.x < -0.05 || normalized.x > 1.05 || normalized.y < -0.05 || normalized.y > 1.05) return;
        const sampleCol = Math.max(0, Math.min(assets.sampleWidth - 1, Math.round(clamp01(normalized.x) * (assets.sampleWidth - 1))));
        const sampleRow = Math.max(0, Math.min(assets.sampleHeight - 1, Math.round(clamp01(normalized.y) * (assets.sampleHeight - 1))));
        const sampleIndex = (sampleRow * assets.sampleWidth) + sampleCol;
        const structureHeight = Math.max(0, Number(assets.surfaceHeights[sampleIndex] || 0) * verticalScale);
        const anchorWorld = new THREE_NS.Vector3(
          (normalized.x - 0.5) * planeWidth,
          structureHeight + 0.6,
          (normalized.y - 0.5) * planeHeight
        );
        const world = new THREE_NS.Vector3(
          (normalized.x - 0.5) * planeWidth,
          structureHeight + 12,
          (normalized.y - 0.5) * planeHeight
        );
        const el = document.createElement('div');
        el.className = 'v-instant-label structure-label';
        el.innerHTML = `<div class="v-instant-labelBubble">${escapeHtml(String(structure?.label || '?'))}</div><div class="v-instant-labelLine"></div>`;
        labels.appendChild(el);
        labelEntries.push({ el, world, anchorWorld, type: 'structure' });
      });
    }

    const bounds = new THREE_NS.Box3().setFromObject(mesh);
    const size = bounds.getSize(new THREE_NS.Vector3());
    const center = bounds.getCenter(new THREE_NS.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const fitDistance = (maxDim / (2 * Math.tan((camera.fov * Math.PI) / 360))) * 1.48;
    const resetCameraPose = () => {
      camera.position.copy(center.clone().add(new THREE_NS.Vector3(-fitDistance * 0.74, fitDistance * 0.92, fitDistance * 0.96)));
      controls.target.copy(center.clone().add(new THREE_NS.Vector3(0, Math.max(1.2, size.y * 0.08), 0)));
      controls.update();
    };
    controls.minDistance = Math.max(44, fitDistance * 0.56);
    controls.maxDistance = Math.max(140, fitDistance * 2.4);
    resetCameraPose();

    const rendererSize = { width: 0, height: 0 };
    const resizeScene = () => {
      const rect = sceneHost.getBoundingClientRect?.() || {};
      const width = Math.max(1, Math.round(rect.width || sceneHost.clientWidth || canvas.clientWidth || 1));
      const height = Math.max(1, Math.round(rect.height || sceneHost.clientHeight || canvas.clientHeight || 1));
      if (rendererSize.width !== width || rendererSize.height !== height) {
        renderer.setSize(width, height, false);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        camera.aspect = width / Math.max(height, 1);
        camera.updateProjectionMatrix();
        rendererSize.width = width;
        rendererSize.height = height;
      }
    };

    const disableAutoRotate = () => {
      controls.autoRotate = false;
      updateInstantControls(instantSceneState);
    };

    const onControlStart = () => {
      disableAutoRotate();
      setInstantSceneDragging(true);
    };
    const onControlEnd = () => {
      setInstantSceneDragging(false);
    };
    const onAutoClick = () => {
      controls.autoRotate = !controls.autoRotate;
      updateInstantControls(instantSceneState);
    };
    const onResetClick = () => {
      disableAutoRotate();
      resetCameraPose();
    };
    const onPitchToggle = () => {
      if (!instantSceneState) return;
      instantSceneState.labelsVisible = instantSceneState.labelsVisible === false;
      updateInstantControls(instantSceneState);
      updateInstantLabelPositions(instantSceneState);
    };
    const onZoomStart = () => {
      controls.enabled = false;
      disableAutoRotate();
    };
    const onZoomEnd = () => {
      controls.enabled = true;
      updateInstantControls(instantSceneState);
    };
    const onZoomInput = () => {
      if (!zoomSlider) return;
      const minDistance = Number(controls.minDistance || 1);
      const maxDistance = Number(controls.maxDistance || (minDistance + 1));
      const sliderValue = Math.max(0, Math.min(100, Number(zoomSlider.value || 0)));
      const nextDistance = maxDistance - ((sliderValue / 100) * (maxDistance - minDistance));
      const direction = camera.position.clone().sub(controls.target).normalize();
      camera.position.copy(controls.target.clone().add(direction.multiplyScalar(nextDistance)));
      controls.update();
      updateInstantControls(instantSceneState);
    };
    const onZoomChange = () => {
      onZoomInput();
      onZoomEnd();
    };

    controls.addEventListener('start', onControlStart);
    controls.addEventListener('end', onControlEnd);
    controls.addEventListener('change', () => updateInstantControls(instantSceneState));
    autoBtn?.addEventListener('click', onAutoClick);
    resetBtn?.addEventListener('click', onResetClick);
    pitchBtn?.addEventListener('click', onPitchToggle);
    zoomSlider?.addEventListener('pointerdown', onZoomStart);
    zoomSlider?.addEventListener('mousedown', onZoomStart);
    zoomSlider?.addEventListener('touchstart', onZoomStart);
    zoomSlider?.addEventListener('pointerup', onZoomEnd);
    zoomSlider?.addEventListener('mouseup', onZoomEnd);
    zoomSlider?.addEventListener('touchend', onZoomEnd);
    zoomSlider?.addEventListener('blur', onZoomEnd);
    zoomSlider?.addEventListener('input', onZoomInput);
    zoomSlider?.addEventListener('change', onZoomChange);
    window.addEventListener('pointerup', onZoomEnd);
    window.addEventListener('mouseup', onZoomEnd);
    window.addEventListener('touchend', onZoomEnd);

    instantSceneState = {
      projectKey: projectKey || null,
      sceneSignature: String(sceneSignature || buildInstantSceneSignature(instant) || ''),
      renderer,
      scene,
      camera,
      controls,
      mesh,
      labelEntries,
      labelsVisible: INSTANT_PITCH_UI_ENABLED,
      disposeList: [geometry, material, texture],
      raf: 0,
      detach: () => {
        controls.removeEventListener('start', onControlStart);
        controls.removeEventListener('end', onControlEnd);
        autoBtn?.removeEventListener('click', onAutoClick);
        resetBtn?.removeEventListener('click', onResetClick);
        pitchBtn?.removeEventListener('click', onPitchToggle);
        zoomSlider?.removeEventListener('pointerdown', onZoomStart);
        zoomSlider?.removeEventListener('mousedown', onZoomStart);
        zoomSlider?.removeEventListener('touchstart', onZoomStart);
        zoomSlider?.removeEventListener('pointerup', onZoomEnd);
        zoomSlider?.removeEventListener('mouseup', onZoomEnd);
        zoomSlider?.removeEventListener('touchend', onZoomEnd);
        zoomSlider?.removeEventListener('blur', onZoomEnd);
        zoomSlider?.removeEventListener('input', onZoomInput);
        zoomSlider?.removeEventListener('change', onZoomChange);
        window.removeEventListener('pointerup', onZoomEnd);
        window.removeEventListener('mouseup', onZoomEnd);
        window.removeEventListener('touchend', onZoomEnd);
        setInstantSceneDragging(false);
      }
    };
    updateInstantControls(instantSceneState);

    const renderLoop = () => {
      if (!instantSceneState) return;
      resizeScene();
      controls.update();
      renderer.render(scene, camera);
      updateInstantLabelPositions(instantSceneState);
      instantSceneState.raf = requestAnimationFrame(renderLoop);
    };
    renderLoop();
    return true;
  }

  async function renderInstantPayload(project, instant){
    instant = focusSinglePinInstantPayload(project, instant);
    const { loading, stats } = instantEls();
    const statusEl = instantDomScope ? null : $('#vmStatus', panelEl);
    const projectId = firstMeasureProjectId(project);
    const cacheKey = `${project?.instant_only ? 'instant' : 'project'}:${projectId}`;
    const sceneSignature = buildInstantSceneSignature(instant);
    instantPayloadCache.set(cacheKey, instant);
    ensureInstantStatsScope(instant);
    renderInstantStatsPanel(instant, project);
    if (!instantRenderIsOpen()) return;
    if (
      instantSceneState?.projectKey === cacheKey
      && instantSceneState?.renderer
      && instantSceneState?.sceneSignature === sceneSignature
    ) {
      if (statusEl) {
        statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_4cf34416fa788d","INSTANT READY") ?? "INSTANT READY");
        statusEl.style.color = '#8ab4f8';
      }
      if (loading) {
        loading.style.display = 'none';
        loading.classList.remove('error');
      }
      return true;
    }
    resetInstantCanvasSurface();
    if (loading) {
      setInstantLoading();
    }
    const didStartScene = await startInstantScene(instant, cacheKey, sceneSignature);
    if (didStartScene) {
      if (statusEl) {
        statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_4cf34416fa788d","INSTANT READY") ?? "INSTANT READY");
        statusEl.style.color = '#8ab4f8';
      }
      if (loading) {
        loading.style.display = 'none';
        loading.classList.remove('error');
      }
    } else {
      if (statusEl) {
        statusEl.textContent = projectReportMode(project) === 'both' ? (globalThis.PlatformLanguage?.text("projects","audit_325cb33dd4a5d6","FULL REPORT PROCESSING") ?? "FULL REPORT PROCESSING") : (globalThis.PlatformLanguage?.text("projects","audit_e0507c184559a7","INSTANT REPORT") ?? "INSTANT REPORT");
        statusEl.style.color = '#8ab4f8';
      }
      if (loading) {
        setInstantLoading();
      }
    }
    const instantPdfUrl = String(instant?.assets?.instant_pdf_url || '').trim();
    const instantPdfStatus = String(instant?.instant_pdf?.status || '').trim().toLowerCase();
    const instantPdfReady = !!instantPdfUrl && instantPdfStatus !== 'failed';
    if (!instantPdfReady) {
      scheduleInstantRetry(project, instantDomScope ? instantStandaloneNonce : __modalNonce, 0);
    }
    return !!didStartScene;
  }

  async function loadInstantForProject(project, nonce, attempt){
    const id = firstMeasureProjectId(project);
    const path = getInstantPath(project);
    if (!id || !path || !fmJson) {
      showInstantPane(project, (globalThis.PlatformLanguage?.text('projects','m_46f6cf08f0ef61',"Instant preview is unavailable for this project.") ?? "Instant preview is unavailable for this project."), true);
      return;
    }
    const cacheKey = `${project?.instant_only ? 'instant' : 'project'}:${id}`;
    const cachedInstant = instantPayloadCache.get(cacheKey);
    const sceneAlreadyActive = !!(
      instantSceneState?.projectKey === cacheKey
      && instantSceneState?.renderer
      && instantSceneState?.sceneSignature
      && cachedInstant
      && instantSceneState.sceneSignature === buildInstantSceneSignature(cachedInstant)
    );
    let renderedCached = false;
    const cachedNeedsRepair = instantNeedsMultiStructureRepair(project, cachedInstant);
    if (cachedInstant?.render_data && !cachedNeedsRepair) {
      renderedCached = await renderInstantPayload(project, cachedInstant);
      const cachedPdfReady = !!String(cachedInstant?.assets?.instant_pdf_url || '').trim() && String(cachedInstant?.instant_pdf?.status || '').trim().toLowerCase() !== 'failed';
      if (renderedCached && cachedPdfReady) return;
    }

    if (!renderedCached && !sceneAlreadyActive) {
      showInstantPane(project);
    }
    try{
      const data = await fmJson(path);
      if (!instantRenderIsOpen(nonce)) return;
      const instant = await ensureMultiStructureInstant(project, data?.instant || null);
      if (!instantRenderIsOpen(nonce)) return;
      const rendered = await renderInstantPayload(project, instant);
      if (!rendered) {
        scheduleInstantRetry(project, nonce, attempt);
      }
    }catch(err){
      if (!instantRenderIsOpen(nonce)) return;
      const message = String(err?.message || '').toLowerCase();
      const shouldRetry = (
        (attempt || 0) < INSTANT_RETRY_LIMIT
        && (
          message.includes('instant')
          || message.includes('model')
          || message.includes('insights')
          || message.includes('not have')
          || message.includes('request failed (400)')
          || message.includes('invalid json (400)')
        )
      );
      if (!renderedCached) {
        showInstantPane(project, shouldRetry ? null : (globalThis.PlatformLanguage?.text('projects','m_0817ad39e6765a',"We could not load the FirstMeasure instant just yet.") ?? "We could not load the FirstMeasure instant just yet."), !shouldRetry);
      }
      if (shouldRetry) {
        scheduleInstantRetry(project, nonce, attempt);
      }
    }
  }

  function modalEls(){
    return {
      tabs: document.getElementById('vmTabs'),
      stage: document.getElementById('vmFrameStage'),
      footer: document.getElementById('vmFrameFooter'),
      footerLeft: document.getElementById('vmFooterLeft'),
      footerRight: document.getElementById('vmFooterRight'),
      footerPop: document.getElementById('vmFooterPop')
    };
  }
  function setModalTabState(activeTab){
    const modal = panelEl?.querySelector?.('.v-modal');
    if (!modal) return;
    modal.classList.remove('mobile-tab-info', 'mobile-tab-map', 'mobile-tab-measurements');
    if (activeTab) modal.classList.add(`mobile-tab-${activeTab}`);
  }
  function renderProjectMap(project){
    const mapEl = document.getElementById('vmMapCanvas');
    if (!mapEl) return;
    const lat = parseFloat(project?.lat);
    const lng = parseFloat(project?.lng);
    const ensure = ensureViewMap();
    clearExtraMarkers();
    const allPins = [];
    const pinsData = Array.isArray(project?.pins) ? project.pins : [];
    if (pinsData.length > 0){
      for (const pin of pinsData){
        const pLat = parseFloat(pin.lat);
        const pLng = parseFloat(pin.lng);
        if (!isNaN(pLat) && !isNaN(pLng)) allPins.push({ lat: pLat, lng: pLng });
      }
    }
    if (allPins.length === 0 && !isNaN(lat) && !isNaN(lng)) allPins.push({ lat, lng });
    if (!ensure || !allPins.length) return;
    viewMarker.setPosition(allPins[0]);
    for (let i = 1; i < allPins.length; i += 1){
      const marker = new google.maps.Marker({ map: viewMap, position: allPins[i], label: { text: String(i + 1), color:'#fff', fontWeight:'bold', fontSize:'11px' } });
      viewExtraMarkers.push(marker);
    }
    if (allPins.length > 1){ viewMarker.setLabel({ text: '1', color:'#fff', fontWeight:'bold', fontSize:'11px' }); } else { viewMarker.setLabel(null); }
    if (allPins.length > 1){
      const bounds = new google.maps.LatLngBounds();
      for (const pin of allPins) bounds.extend(pin);
      viewMap.fitBounds(bounds, 60);
    } else {
      viewMap.setCenter(allPins[0]);
      viewMap.setZoom(19);
    }
    setTimeout(() => {
      try{
        google.maps.event.trigger(viewMap, 'resize');
        if (allPins.length > 1){
          const bounds = new google.maps.LatLngBounds();
          for (const pin of allPins) bounds.extend(pin);
          viewMap.fitBounds(bounds, 60);
        } else {
          viewMap.setCenter(allPins[0]);
        }
      }catch(e){}
    }, 250);
  }

  function buildQueuePayloadFromProject(project, options){
    const includeGutters = options?.includeGutters === true;
    const pins = Array.isArray(project?.pins) && project.pins.length
      ? project.pins.map((pin) => ({
          lat: Number(pin?.lat ?? pin?.latitude ?? project?.lat ?? 0),
          lng: Number(pin?.lng ?? pin?.longitude ?? project?.lng ?? 0)
        })).filter((pin) => Number.isFinite(pin.lat) && Number.isFinite(pin.lng))
      : [];
    const resident = {
      ...resolveResidentFields(project),
      ...(options?.resident || {})
    };
    const ccEmails = Array.isArray(options?.ccEmails)
      ? options.ccEmails
      : (Array.isArray(project?.cc_emails) ? project.cc_emails : []);
    const techNotes = options?.techNotes != null ? String(options.techNotes) : String(project?.tech_notes || '');
    return {
      issuerName: String(window.Portal?.cfg?.userName || '').trim(),
      issuerEmail: String(window.Portal?.cfg?.userEmail || '').trim(),
      address: String(project?.address || displayAddressPlain(project) || '').trim(),
      lat: String(project?.lat ?? pins[0]?.lat ?? ''),
      lng: String(project?.lng ?? pins[0]?.lng ?? ''),
      resident_name: resident.name || '',
      resident_email: resident.email || '',
      resident_phone: resident.phone || '',
      project_type: String(project?.project_type || 'residential'),
      report_mode: 'full',
      include_gutter_measurements: includeGutters ? '1' : '0',
      pins: JSON.stringify(pins),
      cc_emails: JSON.stringify(ccEmails),
      tech_notes: techNotes
    };
  }

  async function submitFullReportUpgrade(project, options){
    const payload = buildQueuePayloadFromProject(project, options);
    const result = await postAction('queue', payload);
    const data = result?.data || null;
    if (!result?.res?.ok || !data?.success) {
      throw new Error(String(data?.error || (globalThis.PlatformLanguage?.text('projects','m_edb27a9262e77e',"Unable to order the standard report.") ?? "Unable to order the standard report.")));
    }
    const linkedFullProject = normalizeProjectRecord(data?.project || data?.manifest || {});
    const submittedResident = {
      name: payload.resident_name || '',
      email: payload.resident_email || '',
      phone: payload.resident_phone || ''
    };
    project.resident = submittedResident.name;
    project.resident_email = submittedResident.email;
    project.resident_phone = submittedResident.phone;
    project.cc_emails = (() => { try { return JSON.parse(payload.cc_emails || '[]'); } catch (e) { return []; } })();
    project.tech_notes = payload.tech_notes || '';
    project.include_gutter_measurements = payload.include_gutter_measurements;
    project._linkedFullProject = linkedFullProject;
    project.instant_only = false;
    project.instant_enabled = true;
    if (linkedFullProject && typeof linkedFullProject === 'object') {
      linkedFullProject.resident = submittedResident.name;
      linkedFullProject.resident_email = submittedResident.email;
      linkedFullProject.resident_phone = submittedResident.phone;
      linkedFullProject.cc_emails = project.cc_emails;
      linkedFullProject.tech_notes = project.tech_notes;
      linkedFullProject.include_gutter_measurements = payload.include_gutter_measurements;
    }
    lastProjectsById.set(String(project.id), normalizeProjectRecord(project));
    if (linkedFullProject?.id) lastProjectsById.set(String(linkedFullProject.id), linkedFullProject);
    try { window.Portal?.credits?.refreshCredits?.(); } catch (e) {}
    window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail:{ redraw:true } }));
    return linkedFullProject;
  }

  function renderModalTabs(config){
    const { tabs, stage } = modalEls();
    if (!tabs) return;
    const tabItems = [];
    if (config.showInfo) {
      tabItems.push({
        id: 'info',
        get label(){ return (globalThis.PlatformLanguage?.text("projects","m_e3530bc541f8e4","Info") ?? "Info"); },
        icon: 'fa-circle-info',
        buttonId: 'vmTabInfo',
        className: 'is-info-tab',
        active: config.activeMainTab === 'info'
      });
    }
    if (config.showMap) {
      tabItems.push({
        id: 'map',
        get label(){ return (globalThis.PlatformLanguage?.text("projects","m_9afd0eccc8e530","Map") ?? "Map"); },
        icon: 'fa-map-location-dot',
        buttonId: 'vmTabMap',
        active: config.activeMainTab === 'map'
      });
    }
    if (config.showMeasurements) {
      tabItems.push({
        id: 'measurements',
        get label(){ return (globalThis.PlatformLanguage?.text("projects","m_ae873abaa56707","Measurements") ?? "Measurements"); },
        icon: 'fa-ruler-combined',
        buttonId: 'vmTabMeasurements',
        active: config.activeMainTab === 'measurements'
      });
    }
    window.Portal.ProjectViewer.renderTabs(tabs, tabItems, { tabClass: 'v-report-tab' });
    tabs.style.display = tabItems.length ? 'flex' : 'none';
    if (stage) stage.style.top = tabItems.length ? '62px' : '0';
  }

  function renderMeasurementTabs(config){
    const bar = document.getElementById('vmMeasureTabs');
    const stage = document.getElementById('vmFrameStage');
    if (!bar || !stage) return;
    const tabs = Array.isArray(config?.tabs) ? config.tabs : [];
    if (!config?.show || !tabs.length) {
      bar.classList.remove('active');
      bar.innerHTML = '';
      stage.classList.remove('has-measure-tabs');
      return;
    }
    window.Portal.ProjectViewer.renderTabs(bar, tabs.map((tab) => ({
      ...tab,
      buttonId: tab.id === 'instant'
        ? 'vmSubTabInstant'
        : (tab.id === 'standard'
          ? 'vmSubTabStandard'
          : (tab.id === 'changes'
            ? 'vmSubTabChanges'
            : (tab.id === 'xml' ? 'vmSubTabXml' : 'vmSubTabCustomer')))
    })), { tabClass: 'v-measure-tab' });
    bar.classList.add('active');
    stage.classList.add('has-measure-tabs');
  }

  function renderModalFooter(config){
    const { footer, footerLeft, footerRight, footerPop, stage } = modalEls();
    if (!footer || !footerLeft || !footerRight || !footerPop) return;
    footer.style.display = config.show ? '' : 'none';
    if (stage) stage.style.bottom = config.show ? '60px' : '0';
    if (!config.show) {
      footerLeft.innerHTML = '';
      footerRight.innerHTML = '';
      footerPop.classList.remove('active');
      footerPop.innerHTML = '';
      return;
    }
    footerLeft.innerHTML = config.leftHtml || '';
    footerRight.innerHTML = config.rightHtml || '';
    footerPop.classList.toggle('active', !!config.popActive);
    footerPop.innerHTML = config.popHtml || '';
  }

  function normalizeStr(s){ return String(s||'').trim().toLowerCase(); }

  const PROJECT_TYPE_META = {
    residential:  { get label(){ return (globalThis.PlatformLanguage?.text("projects","m_aaf397f737f7b1","Residential") ?? "Residential"); }, short:'RES',  icon:'fa-house',     color:'#666', cls:'v-type-res' },
    commercial:   { get label(){ return (globalThis.PlatformLanguage?.text("projects","m_84e41491611ca9","Commercial") ?? "Commercial"); },  short:'COM',  icon:'fa-building',  color:'#666', cls:'v-type-com' },
    multifamily:  { get label(){ return (globalThis.PlatformLanguage?.text("projects","m_fcd3013fb39a97","Multifamily") ?? "Multifamily"); }, short:'MF',   icon:'fa-buildings', color:'#666', cls:'v-type-mf' },
  };
  /* Work projection helpers — project stage/lifecycle now come from the denormalized
     `work_projection` the backend writes on every project document. */
  function projectWorkProjection(p){
    return (p?.work_projection && typeof p.work_projection === 'object' && !Array.isArray(p.work_projection)) ? p.work_projection : {};
  }
  function projectActiveInstances(p){
    const wp = projectWorkProjection(p);
    if (Array.isArray(wp.active_instances)) return wp.active_instances.filter((instance) => instance && typeof instance === 'object');
    const instances = Array.isArray(wp.instances) ? wp.instances : [];
    return instances.filter((instance) => instance && typeof instance === 'object' && (instance.status === 'active' || instance.status === 'pending'));
  }
  function projectLifecycle(p){
    const wp = projectWorkProjection(p);
    if (wp.lifecycle && typeof wp.lifecycle === 'object') return wp.lifecycle;
    return (p?.lifecycle && typeof p.lifecycle === 'object') ? p.lifecycle : {};
  }
  function projectLifecycleLabel(p){
    const status = String(projectLifecycle(p).status || '').trim().toLowerCase();
    if (status === 'lost') return (globalThis.PlatformLanguage?.text('projects','m_235d86f4916a45',"Lost") ?? "Lost");
    if (status === 'completed') return (globalThis.PlatformLanguage?.text('projects','m_3c4d2141b2fa1c',"Completed") ?? "Completed");
    if (status === 'canceled' || status === 'cancelled') return (globalThis.PlatformLanguage?.text('projects','m_9863f11d60b2fa',"Cancelled") ?? "Cancelled");
    return (globalThis.PlatformLanguage?.text('projects','m_8a993ed9b573b4',"Unassigned") ?? "Unassigned");
  }
  function primaryProjectInstance(p){
    const instances = projectActiveInstances(p);
    return instances.find((instance) => instance.sales === true) || instances[0] || null;
  }
  function instanceStageLabel(instance){
    return firstNonEmptyString(instance?.stage_title, instance?.title) || (globalThis.PlatformLanguage?.text('projects','m_1b6ec15cbd198b',"In Progress") ?? "In Progress");
  }
  function instanceStageColor(instance){
    return firstNonEmptyString(instance?.stage_color, instance?.color) || '#667085';
  }
  function stageChipsHtml(p){
    if (!projectBoardsEnabled()) return '';
    const instances = projectActiveInstances(p);
    if (instances.length){
      return instances.map((instance) => `<span class="v-meta-tag v-meta-tag-stage" style="--stage-color:${escapeHtml(instanceStageColor(instance))}">${escapeHtml(instanceStageLabel(instance))}</span>`).join('');
    }
    const status = String(projectLifecycle(p).status || '').trim().toLowerCase();
    if (['lost', 'completed', 'canceled', 'cancelled'].includes(status)){
      return `<span class="v-meta-tag v-meta-tag-stage v-meta-tag-stage-closed">${escapeHtml(projectLifecycleLabel(p))}</span>`;
    }
    return '';
  }
  function projectIncludesGutters(p){
    if (String(p?.project_type || 'residential').trim().toLowerCase() !== 'residential') return false;
    const value = p?.include_gutter_measurements;
    return value === true || value === 1 || value === '1' || String(value || '').trim().toLowerCase() === 'true';
  }
  function firstNonEmptyString(...values){
    for (const value of values){
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (!trimmed) continue;
      const lowered = trimmed.toLowerCase();
      if (lowered === 'n/a' || lowered === 'na' || lowered === 'none' || lowered === 'null' || lowered === 'undefined' || trimmed === '-' || trimmed === '\u2014') continue;
      return trimmed;
    }
    return '';
  }
  function resolveResidentFields(p){
    const residentObj = (p?.resident && typeof p.resident === 'object' && !Array.isArray(p.resident))
      ? p.resident
      : ((p?.manifest?.resident && typeof p.manifest.resident === 'object' && !Array.isArray(p.manifest.resident)) ? p.manifest.resident : null);
    const contactCandidates = projectContactCandidates(p);
    const primaryContact = contactCandidates[0] || {};
    const contactNames = uniqueContactValues(contactCandidates.map((contact) => contact.name));
    const contactDetails = uniqueContactValues(contactCandidates.flatMap((contact) => [contact.email, contact.phone]));
    const fallbackName = firstNonEmptyString(
      typeof p?.resident === 'string' ? p.resident : '',
      p?.resident_name,
      p?.residentName,
      residentObj?.name
    );
    const fallbackEmail = firstNonEmptyString(
      p?.resident_email,
      p?.residentEmail,
      residentObj?.email
    );
    const fallbackPhone = firstNonEmptyString(
      p?.resident_phone,
      p?.residentPhone,
      residentObj?.phone
    );
    const name = firstNonEmptyString(primaryContact.name, fallbackName);
    const email = firstNonEmptyString(primaryContact.email, fallbackEmail);
    const phone = firstNonEmptyString(primaryContact.phone, fallbackPhone);
    const displayName = contactNames.length ? contactNames.join(', ') : name;
    const displayDetail = contactDetails.length ? contactDetails.join(' | ') : firstNonEmptyString(email, phone);
    return {
      name,
      email,
      phone,
      contacts: contactCandidates,
      displayName,
      displayDetail,
      sortValue: contactNames.length ? contactNames.join(' ') : displayName,
      searchText: uniqueContactValues(contactCandidates.flatMap((contact) => [contact.name, contact.email, contact.phone])).join(' ')
    };
  }
  function contactField(source, ...keys){
    if (!source || typeof source !== 'object') return '';
    for (const key of keys){
      const value = firstNonEmptyString(source[key]);
      if (value) return value;
    }
    return '';
  }
  function normalizeProjectContact(source = {}){
    return {
      id: contactField(source, 'id', 'contact_id', 'primary_contact_id'),
      contact_id: contactField(source, 'contact_id', 'id', 'primary_contact_id'),
      name: contactField(source, 'name', 'full_name', 'display_name'),
      email: contactField(source, 'email', 'email_address'),
      phone: contactField(source, 'phone', 'phone_number', 'mobile')
    };
  }
  function contactIdentity(contact = {}){
    const email = String(contact.email || '').trim().toLowerCase();
    if (email) return `email:${email}`;
    const phone = String(contact.phone || '').replace(/[^\d]/g, '');
    if (phone.length >= 7) return `phone:${phone}`;
    const id = String(contact.id || contact.contact_id || '').trim();
    if (id) return `id:${id}`;
    const name = String(contact.name || '').trim().toLowerCase();
    return name ? `name:${name}` : '';
  }
  function uniqueContactValues(values = []){
    const seen = new Set();
    const out = [];
    values.forEach((value) => {
      const text = firstNonEmptyString(value);
      const key = text.toLowerCase();
      if (!text || seen.has(key)) return;
      seen.add(key);
      out.push(text);
    });
    return out;
  }
  function projectContactCandidates(p = {}){
    const manifest = (p?.manifest && typeof p.manifest === 'object' && !Array.isArray(p.manifest)) ? p.manifest : {};
    const residentObj = (p?.resident && typeof p.resident === 'object' && !Array.isArray(p.resident))
      ? p.resident
      : ((manifest.resident && typeof manifest.resident === 'object' && !Array.isArray(manifest.resident)) ? manifest.resident : {});
    const customerObj = (p?.customer && typeof p.customer === 'object' && !Array.isArray(p.customer))
      ? p.customer
      : ((manifest.customer && typeof manifest.customer === 'object' && !Array.isArray(manifest.customer)) ? manifest.customer : {});
    const rawContacts = [
      ...(Array.isArray(p?.contacts) ? p.contacts : []),
      ...(Array.isArray(manifest.contacts) ? manifest.contacts : []),
      p?.contact,
      manifest.contact,
      customerObj,
      residentObj,
      {
        id: firstNonEmptyString(p?.contact_id, p?.primary_contact_id, manifest.contact_id, manifest.primary_contact_id),
        name: firstNonEmptyString(p?.customer_name, p?.customerName, p?.primary_contact_name, p?.resident_name, p?.residentName, typeof p?.resident === 'string' ? p.resident : '', manifest.customer_name, manifest.primary_contact_name, manifest.resident_name),
        email: firstNonEmptyString(p?.customer_email, p?.customerEmail, p?.primary_contact_email, p?.resident_email, p?.residentEmail, manifest.customer_email, manifest.primary_contact_email, manifest.resident_email),
        phone: firstNonEmptyString(p?.customer_phone, p?.customerPhone, p?.primary_contact_phone, p?.resident_phone, p?.residentPhone, manifest.customer_phone, manifest.primary_contact_phone, manifest.resident_phone)
      }
    ];
    const seen = new Set();
    const contacts = [];
    rawContacts.forEach((source) => {
      if (!source || typeof source !== 'object' || Array.isArray(source)) return;
      const contact = normalizeProjectContact(source);
      if (!contact.name && !contact.email && !contact.phone) return;
      const key = contactIdentity(contact);
      if (!key || seen.has(key)) return;
      seen.add(key);
      contacts.push(contact);
    });
    return contacts;
  }
  function identityText(value){
    if (value && typeof value === 'object') return '';
    const text = String(value ?? '').trim();
    if (!text) return '';
    const lowered = text.toLowerCase();
    if (lowered === 'n/a' || lowered === 'na' || lowered === 'none' || lowered === 'null' || lowered === 'undefined' || text === '-' || text === '\u2014') return '';
    return text;
  }
  function isFirstMeasureCompleteStatus(...values){
    return values
      .map((value) => identityText(value).toLowerCase())
      .some((status) => status === 'completed' || status === 'complete');
  }
  function isCustomerReworkStatus(status, inQa){
    return !!inQa || ['rework_requested', 'reworking', 'customer_rework_requested'].includes(identityText(status).toLowerCase());
  }
  function parseReleaseHoldDate(value){
    const text = identityText(value);
    if (!text) return null;
    const hasExplicitZone = /[zZ]|[+-]\d\d:?\d\d$/.test(text);
    const isoish = text.includes('T') ? text : text.replace(' ', 'T');
    const parsed = Date.parse(hasExplicitZone ? isoish : `${isoish}Z`);
    return Number.isFinite(parsed) ? new Date(parsed) : null;
  }
  function projectReleaseHoldIsActive(...sources){
    return sources.some((source) => {
      if (!source || typeof source !== 'object') return false;
      const raw = (source.raw && typeof source.raw === 'object') ? source.raw : {};
      const manifest = (source.manifest && typeof source.manifest === 'object')
        ? source.manifest
        : ((raw.manifest && typeof raw.manifest === 'object') ? raw.manifest : source);
      const delivery = (manifest.delivery && typeof manifest.delivery === 'object') ? manifest.delivery : {};
      const hold = (manifest.delivery_release_hold && typeof manifest.delivery_release_hold === 'object')
        ? manifest.delivery_release_hold
        : ((delivery.release_hold && typeof delivery.release_hold === 'object') ? delivery.release_hold : {});
      const status = String(manifest.delivery_hold_status || hold.status || '').trim().toLowerCase();
      if (status !== 'holding') return false;
      const scheduled = parseReleaseHoldDate(manifest.delivery_hold_scheduled_release_at || hold.scheduled_release_at || '');
      return !!scheduled && scheduled.getTime() > Date.now();
    });
  }
  function isPlatformProjectId(value){
    return /^(project|base|__optimistic)_/i.test(String(value || '').trim());
  }
  function firstMeasurementId(...values){
    for (const value of values){
      const text = identityText(value);
      if (text && !isPlatformProjectId(text)) return text;
    }
    return '';
  }
  function measurementIdFromAssetUrl(...values){
    for (const value of values){
      const text = identityText(value);
      if (!text) continue;
      const match = text.match(/\/projects\/([^/?#]+)/i);
      const id = match ? firstMeasurementId(decodeURIComponent(match[1] || '')) : '';
      if (id) return id;
    }
    return '';
  }
  function firstMeasureProjectId(project){
    const p = project || {};
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    return firstMeasurementId(
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      raw.id,
      raw.project_id,
      raw.folder,
      p.measurement_project_id,
      p.project_id,
      p.folder,
      p.id,
      measurementIdFromAssetUrl(
        p.report_url,
        p.pdf_url,
        p.summary_url,
        p.xml_url,
        measurement.report_url,
        measurement.pdf_url,
        measurement.summary_url,
        measurement.xml_url,
        raw.report_url,
        raw.pdf_url,
        raw.summary_url,
        raw.xml_url
      )
    );
  }
  function addIdentityKey(keys, namespace, value){
    const text = identityText(value);
    if (!text || (namespace === 'measurement' && isPlatformProjectId(text))) return;
    const key = `${namespace}:${text}`;
    if (!keys.includes(key)) keys.push(key);
  }
  function projectIdentityKeys(project){
    const p = project || {};
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const keys = [];
    addIdentityKey(keys, 'measurement', measurement.id);
    addIdentityKey(keys, 'measurement', measurement.project_id);
    addIdentityKey(keys, 'measurement', measurement.folder);
    addIdentityKey(keys, 'measurement', measurement.measurement_project_id);
    addIdentityKey(keys, 'measurement', raw.id);
    addIdentityKey(keys, 'measurement', raw.project_id);
    addIdentityKey(keys, 'measurement', raw.folder);
    addIdentityKey(keys, 'measurement', p.measurement_project_id);
    addIdentityKey(keys, 'measurement', p.project_id);
    addIdentityKey(keys, 'measurement', p.folder);
    addIdentityKey(keys, 'measurement', measurementIdFromAssetUrl(
      p.report_url,
      p.pdf_url,
      p.summary_url,
      p.xml_url,
      measurement.report_url,
      measurement.pdf_url,
      measurement.summary_url,
      measurement.xml_url,
      raw.report_url,
      raw.pdf_url,
      raw.summary_url,
      raw.xml_url
    ));
    addIdentityKey(keys, 'platform', p.platform_project_id);
    addIdentityKey(keys, 'platform', p.base_project_id);
    if (identityText(p.id) && !String(p.id).startsWith('__optimistic_')) {
      addIdentityKey(keys, String(p.id).startsWith('project_') || String(p.id).startsWith('base_') ? 'platform' : 'measurement', p.id);
    }
    const address = normalizeStr(p.address || displayAddressPlain(p));
    const date = identityText(p.created_at || p.queued_at || p.updated_at || measurement.submitted_at);
    if (address) addIdentityKey(keys, 'address', `${address}|${date}`);
    return keys;
  }
  function projectStableKey(project){
    return projectIdentityKeys(project)[0] || `runtime:${identityText(project?.id) || normalizeStr(project?.address || displayAddressPlain(project))}`;
  }
  function projectLookupKeys(project){
    const p = project || {};
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    return [
      isPlatformProjectId(p.id) ? '' : p.id,
      p.platform_project_id,
      p.base_project_id,
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      p.measurement_project_id,
      p.project_id,
      p.folder,
    ].map(identityText).filter(Boolean);
  }
  function indexProjectLookups(projects){
    const map = new Map();
    (Array.isArray(projects) ? projects : []).forEach((project) => {
      projectLookupKeys(project).forEach((key) => map.set(String(key), project));
    });
    return map;
  }
  function dedupeProjects(projects){
    const byKey = new Map();
    const order = [];
    (Array.isArray(projects) ? projects : []).forEach((project) => {
      const key = projectStableKey(project);
      if (!byKey.has(key)) {
        byKey.set(key, project);
        order.push(key);
        return;
      }
      const existing = byKey.get(key);
      if (existing?._optimistic && !project?._optimistic) {
        byKey.set(key, project);
        return;
      }
      if (!existing?._optimistic && project?._optimistic) return;
      byKey.set(key, mergeProjectForRefresh(existing, project));
    });
    return order.map((key) => byKey.get(key)).filter(Boolean);
  }
  function normalizeCcEmails(values){
    const out = [];
    const seen = new Set();
    const list = Array.isArray(values) ? values : [];
    for (const raw of list) {
      const email = String(raw || '').trim();
      if (!email) continue;
      const lowered = email.toLowerCase();
      if (seen.has(lowered)) continue;
      seen.add(lowered);
      out.push(email);
    }
    return out;
  }
  function fullReportUpgradePrefill(project){
    const resident = resolveResidentFields(project);
    return {
      residentName: resident.name || '',
      residentEmail: resident.email || '',
      residentPhone: resident.phone || '',
      ccEmails: normalizeCcEmails(Array.isArray(project?.cc_emails) ? project.cc_emails : []),
      techNotes: String(project?.tech_notes || ''),
      includeGutters: canOfferGutterUpgrade(project) ? projectIncludesGutters(project) : false
    };
  }
  function buildUpgradeCcRow(value){
    return `
      <div class="v-upgrade-ccRow">
        <input type="email" class="v-upgrade-ccInput" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_0864076e5066f2","name@example.com") ?? "name@example.com")}" value="${String(escapeHtml(String(value || '')))}">
        <button type="button" class="v-upgrade-ccRemove" data-fm-tooltip="Remove CC"><i class="fas fa-times"></i></button>
      </div>
    `;
  }
  function renderUpgradeCcRows(values){
    const { ccList } = upgradeEls();
    if (!ccList) return;
    const emails = normalizeCcEmails(Array.isArray(values) ? values : []);
    ccList.innerHTML = emails.map((email) => buildUpgradeCcRow(email)).join('');
    ccList.querySelectorAll('.v-upgrade-ccRemove').forEach((button) => {
      button.addEventListener('click', () => {
        const row = button.closest('.v-upgrade-ccRow');
        if (!row || !ccList.contains(row)) return;
        row.remove();
      });
    });
  }
  function collectUpgradeCcEmails(){
    const { ccList } = upgradeEls();
    if (!ccList) return [];
    return normalizeCcEmails(
      Array.from(ccList.querySelectorAll('.v-upgrade-ccInput')).map((input) => input.value)
    );
  }
  function updateUpgradePrice(project){
    const { price, submit } = upgradeEls();
    const quote = fullReportQuoteWithGutters(project, upgradeDialogIncludesGutters());
    const total = fmtMoney(quote.final_amount);
    if (price) {
      price.innerHTML = quote.active
        ? `Total <strong>$${String(total)}</strong><div class="v-upgrade-discount"><s>$${String(fmtMoney(quote.original_amount))}</s>${((v2) => globalThis.PlatformLanguage?.htmlText("projects","m_c43c813f3a0345",`${v2}% referral discount`,{v2}) ?? `${v2}% referral discount`)(quote.discount_percent)}</div>`
        : `Total <strong>$${total}</strong>`;
    }
    if (submit && !submit.disabled) {
      submit.innerHTML = `<i class="fas fa-file-lines"></i> Submit Order · $${total}`;
    }
  }
  function setUpgradeSubmitState(isSubmitting, project){
    const { submit, cancel } = upgradeEls();
    if (submit) {
      submit.disabled = !!isSubmitting;
      submit.innerHTML = isSubmitting
        ? '<i class="fas fa-circle-notch fa-spin"></i> Submitting Order'
        : `<i class="fas fa-file-lines"></i> Submit Order · $${fmtMoney(fullReportPriceWithGutters(project, !!upgradeEls().gutters?.checked))}`;
    }
    if (cancel) cancel.disabled = !!isSubmitting;
  }
  function hideFullReportUpgradeDialog(){
    const { overlay, dialog } = upgradeEls();
    if (overlay) overlay.classList.remove('active');
    if (dialog) dialog.innerHTML = '';
  }
  function showFullReportUpgradeDialog(project){
    const { overlay, dialog } = upgradeEls();
    if (!overlay || !dialog) return;
    const prefill = fullReportUpgradePrefill(project);
    const gutterEligible = canOfferGutterUpgrade(project);
    dialog.innerHTML = `
      <form id="vmUpgradeForm" class="v-upgrade-form">
        <div class="v-upgrade-title">${(globalThis.PlatformLanguage?.htmlText("projects","m_a5a27536009ca9","Order Standard Report") ?? "Order Standard Report")}</div>
        ${String(gutterEligible ? `
          <div class="v-upgrade-section">
            <label class="v-upgrade-sectionTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_b16c8007140424","Report Scope") ?? "Report Scope")}</label>
            <div class="v-upgrade-scopeGroup" id="vmUpgradeScopeGroup">
              <button type="button" class="v-upgrade-scopeBtn${prefill.includeGutters ? '' : ' active'}" data-scope="roof_only">
                <span class="v-upgrade-scopePrice">${fullReportPriceHtml(project, false)}</span>
                <span class="v-upgrade-scopeBody">
                  <span class="v-upgrade-scopeTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_d2a894582092f8","Roof Only") ?? "Roof Only")}</span>
                </span>
              </button>
              <button type="button" class="v-upgrade-scopeBtn${prefill.includeGutters ? ' active' : ''}" data-scope="roof_and_gutters">
                <span class="v-upgrade-scopePrice">${fullReportPriceHtml(project, true)}</span>
                <span class="v-upgrade-scopeBody">
                  <span class="v-upgrade-scopeTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_16e6b2fac22e7e","Roof &amp; Gutters") ?? "Roof &amp; Gutters")}</span>
                </span>
              </button>
            </div>
          </div>
        ` : '')}
        <div class="v-upgrade-section">
          <label class="v-upgrade-sectionTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_f3772e419cc613","CC Email Addresses") ?? "CC Email Addresses")}</label>
          <div id="vmUpgradeCcList" class="v-upgrade-ccList"></div>
          <button type="button" id="vmUpgradeAddCc" class="v-upgrade-addCc"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_9adb5b7e4e80ed"," Add CC") ?? " Add CC")}</button>
        </div>
        <div class="v-upgrade-section">
          <div class="v-upgrade-field">
            <label for="vmUpgradeTechNotes">${(globalThis.PlatformLanguage?.htmlText("projects","m_0f0032d7c26618","Notes for Technician") ?? "Notes for Technician")}</label>
            <textarea id="vmUpgradeTechNotes" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_1ac4cec881f322","Anything the technician should know about this property...") ?? "Anything the technician should know about this property...")}">${String(escapeHtml(prefill.techNotes))}</textarea>
          </div>
        </div>
        <div class="v-upgrade-section">
          <label class="v-upgrade-sectionTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_e00f36e03123f1","Contact Information ") ?? "Contact Information ")}<span style="font-weight:700; color:#9aa4af; letter-spacing:0; text-transform:none; font-size:10px; margin-left:2px">${(globalThis.PlatformLanguage?.htmlText("projects","m_c79f78a53be623","- optional") ?? "- optional")}</span></label>
          <div class="v-upgrade-field">
            <label for="vmUpgradeResidentName">${(globalThis.PlatformLanguage?.htmlText("projects","m_8cf345002184e5","Name") ?? "Name")}</label>
            <input id="vmUpgradeResidentName" type="text" value="${String(escapeHtml(prefill.residentName))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_fd30fab0713a9b","Contact name") ?? "Contact name")}">
          </div>
          <div class="v-upgrade-field">
            <label for="vmUpgradeResidentEmail">${(globalThis.PlatformLanguage?.htmlText("projects","m_5d2b9327181e33","Email") ?? "Email")}</label>
            <input id="vmUpgradeResidentEmail" type="email" value="${String(escapeHtml(prefill.residentEmail))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_e91e3cd877a6d7","email@example.com") ?? "email@example.com")}">
          </div>
          <div class="v-upgrade-field">
            <label for="vmUpgradeResidentPhone">${(globalThis.PlatformLanguage?.htmlText("projects","m_ed04c65845180f","Phone") ?? "Phone")}</label>
            <input id="vmUpgradeResidentPhone" type="tel" value="${String(escapeHtml(prefill.residentPhone))}" placeholder="(555) 123-4567">
          </div>
        </div>
        <div class="v-upgrade-actions">
          <div id="vmUpgradePrice" class="v-upgrade-price"></div>
          <div class="v-upgrade-btns">
            <button type="button" id="vmUpgradeCancel" class="v-upgrade-btn secondary">${(globalThis.PlatformLanguage?.htmlText("projects","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
            <button type="submit" id="vmUpgradeSubmit" class="v-upgrade-btn primary"></button>
          </div>
        </div>
      </form>
    `;
    overlay.classList.add('active');
    renderUpgradeCcRows(prefill.ccEmails);
    updateUpgradePrice(project);
    const { scopeGroup, addCc, cancel, form, residentName } = upgradeEls();
    scopeGroup?.addEventListener('click', (event) => {
      const btn = event.target.closest('.v-upgrade-scopeBtn');
      if (!btn || !scopeGroup.contains(btn)) return;
      scopeGroup.querySelectorAll('.v-upgrade-scopeBtn').forEach((item) => item.classList.toggle('active', item === btn));
      updateUpgradePrice(project);
    });
    addCc?.addEventListener('click', () => {
      const { ccList } = upgradeEls();
      if (!ccList) return;
      ccList.insertAdjacentHTML('beforeend', buildUpgradeCcRow(''));
      const newRow = ccList.lastElementChild;
      newRow?.querySelector('.v-upgrade-ccRemove')?.addEventListener('click', () => {
        if (!newRow || !ccList.contains(newRow)) return;
        newRow.remove();
      });
      newRow?.querySelector('.v-upgrade-ccInput')?.focus();
    });
    cancel?.addEventListener('click', () => hideFullReportUpgradeDialog());
    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const options = {
        includeGutters: upgradeDialogIncludesGutters(),
        resident: {
          name: String(upgradeEls().residentName?.value || '').trim(),
          email: String(upgradeEls().residentEmail?.value || '').trim(),
          phone: String(upgradeEls().residentPhone?.value || '').trim()
        },
        ccEmails: collectUpgradeCcEmails(),
        techNotes: String(upgradeEls().techNotes?.value || '').trim()
      };
      setUpgradeSubmitState(true, project);
      try {
        await submitFullReportUpgrade(project, options);
        hideFullReportUpgradeDialog();
        openModal(project);
      } catch (error) {
        setUpgradeSubmitState(false, project);
        window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("projects","m_be1a6bd83137b5","Order issue") ?? "Order issue"), error?.message || (globalThis.PlatformLanguage?.text('projects','m_edb27a9262e77e',"Unable to order the standard report.") ?? "Unable to order the standard report."), false);
      }
    });
    residentName?.focus();
    residentName?.select?.();
  }
  function upgradeDialogIncludesGutters(){
    const activeScope = upgradeEls().scopeGroup?.querySelector('.v-upgrade-scopeBtn.active');
    return activeScope?.dataset.scope === 'roof_and_gutters';
  }
  function updateUpgradePrice(project){
    const { price, submit } = upgradeEls();
    const quote = fullReportQuoteWithGutters(project, upgradeDialogIncludesGutters());
    const total = fmtMoney(quote.final_amount);
    if (price) {
      price.innerHTML = quote.active
        ? `Total <strong>$${String(total)}</strong><div class="v-upgrade-discount"><s>$${String(fmtMoney(quote.original_amount))}</s>${((v2) => globalThis.PlatformLanguage?.htmlText("projects","m_c43c813f3a0345",`${v2}% referral discount`,{v2}) ?? `${v2}% referral discount`)(quote.discount_percent)}</div>`
        : `Total <strong>$${total}</strong>`;
    }
    if (submit && !submit.disabled) {
      submit.innerHTML = `<i class="fas fa-file-lines"></i> Submit Order - $${total}`;
    }
  }
  function setUpgradeSubmitState(isSubmitting, project){
    const { submit, cancel } = upgradeEls();
    if (submit) {
      submit.disabled = !!isSubmitting;
      submit.innerHTML = isSubmitting
        ? '<i class="fas fa-circle-notch fa-spin"></i> Submitting Order'
        : `<i class="fas fa-file-lines"></i> Submit Order - $${fmtMoney(fullReportPriceWithGutters(project, upgradeDialogIncludesGutters()))}`;
    }
    if (cancel) cancel.disabled = !!isSubmitting;
  }
  function buildArtifactUrl(projectId, fileName){
    if (!projectId || !fileName || !fmUrl) return '';
    return fmUrl(`projects/${encodeURIComponent(String(projectId))}/artifacts/${fileName}`);
  }
  function buildThumbnailUrl(projectId, fileName, width = 320){
    if (!projectId || !fileName || !fmUrl) return '';
    const w = Math.max(80, Math.min(960, parseInt(width, 10) || 320));
    return fmUrl(`projects/${encodeURIComponent(String(projectId))}/thumbnail?w=${w}&source=${encodeURIComponent(String(fileName))}`);
  }
  function isQuadThumbnailUrl(url){
    return /(?:^|\/)quad(?:_crop)?(?:\.[a-z0-9]+)?(?:$|\?)/i.test(String(url || ''));
  }
  // The cover a person chose (custom field cover_photo), as a thumbnail URL; '' when there is none.
  // The satellite photo the server sets as the cover until someone picks one (satellite_media.auto_cover_media_id)
  // is not a chosen cover, and a cover in the trash or a video gives way, as in primaryPhoto.
  function chosenCoverUrl(p){
    const coverId = String((p?.custom_field_values || p?.custom_fields || {}).cover_photo?.media_id || '').trim();
    if (!coverId || coverId === String(p?.satellite_media?.auto_cover_media_id || '').trim()) return '';
    const photo = window.PlatformAPI?.projectMedia?.primaryPhoto?.(p, {orgId:window.__APP?.userOrgId || window.Portal?.cfg?.orgId}) || {};
    if (String(photo.media_id || '').trim() !== coverId) return '';
    return [photo.thumb, photo.thumbnail, photo.src, photo.url].find((url) => url && !isQuadThumbnailUrl(url)) || '';
  }
  function dedupeUrls(urls){
    const out = [];
    const seen = new Set();
    for (const raw of urls){
      const value = String(raw || '').trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
    return out;
  }
  // A blank coordinate is none: Number('') is 0, and a map of 0,0 is open sea ("Sorry, we have no imagery here", FM-422).
  function finiteCoord(value, limit = 180){
    if (value == null || String(value).trim() === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
  }
  function usablePoint(lat, lng){
    return lat != null && lng != null && !(lat === 0 && lng === 0) ? { lat, lng } : null;
  }
  function projectThumbnailPoint(p = {}){
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    for (const candidate of [p, raw, measurement]){
      const point = usablePoint(finiteCoord(candidate?.lat ?? candidate?.latitude, 90), finiteCoord(candidate?.lng ?? candidate?.longitude));
      if (point) return point;
    }
    for (const pins of [p.pins, raw.pins, measurement.pins]){
      if (!Array.isArray(pins)) continue;
      for (const pin of pins){
        const point = usablePoint(finiteCoord(pin?.lat ?? pin?.latitude, 90), finiteCoord(pin?.lng ?? pin?.longitude));
        if (point) return point;
      }
    }
    return null;
  }
  function googleStaticMapThumbnailUrl(p = {}){
    const key = String(googleMapsApiKey?.() || '').trim();
    if (!key) return '';
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const point = projectThumbnailPoint(p);
    const address = firstNonEmptyString(p.address, p.project_address, raw.address, raw.project_address, measurement.address);
    if (!point && !address) return '';
    const center = point ? `${point.lat},${point.lng}` : address;
    const params = new URLSearchParams({
      center,
      zoom: '20',
      size: '640x400',
      scale: '2',
      maptype: 'satellite',
      key
    });
    params.append('style', 'feature:all|element:labels|visibility:off');
    params.append('style', 'feature:poi|visibility:off');
    params.append('style', 'feature:transit|visibility:off');
    return `https://maps.googleapis.com/maps/api/staticmap?${params.toString()}`;
  }
  const STATIC_MAP_URL = /^https:\/\/maps\.googleapis\.com\/maps\/api\/staticmap\?/i;
  // A static map is loaded so its pixels can be read (Google allows it): its "no imagery" answer is an ordinary 200 picture.
  function setThumbImageSrc(img, url){
    if (STATIC_MAP_URL.test(url)) img.crossOrigin = 'anonymous';
    else img.removeAttribute('crossorigin');
    img.src = url;
  }
  // Google's "Sorry, we have no imagery here" is one flat rgb(228,226,222) with a line of small text.
  function staticMapHasNoImagery(img){
    if (!STATIC_MAP_URL.test(img?.currentSrc || img?.src || '') || !img.naturalWidth) return false;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 32; canvas.height = 20;
      const ctx = canvas.getContext('2d', { willReadFrequently:true });
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let flat = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 228) <= 8 && Math.abs(data[i + 1] - 226) <= 8 && Math.abs(data[i + 2] - 222) <= 8) flat += 1;
      }
      return flat / (data.length / 4) >= 0.85;
    } catch (error) { return false; }
  }
  function preferredThumbnailUrls(p, fileNames){
    const fileSet = fileNames instanceof Set ? fileNames : null;
    const projectId = firstMeasureProjectId(p);
    const urls = [];
    const artifacts = (p?.artifacts && typeof p.artifacts === 'object') ? p.artifacts : {};
    const assets = (p?.assets && typeof p.assets === 'object') ? p.assets : {};
    const addThumbnail = (fileName) => {
      if (!fileName) return;
      if (/^https?:\/\//i.test(String(fileName))) return;
      if (fileSet && !fileSet.has(fileName)) return;
      const url = buildThumbnailUrl(projectId, fileName, 320);
      if (url) urls.push(url);
    };
    const addArtifact = (fileName) => {
      if (fileSet && !fileSet.has(fileName)) return;
      const url = buildArtifactUrl(projectId, fileName);
      if (url) urls.push(url);
    };
    const thumbnailSource = String(p?.thumbnail_source || p?.thumbnail_artifact_name || '').trim();
    const coverId = (p?.custom_field_values || p?.custom_fields || {}).cover_photo?.media_id;
    const thumbnailPhoto = coverId ? window.PlatformAPI?.projectMedia?.primaryPhoto?.(p, {orgId:window.__APP?.userOrgId || window.Portal?.cfg?.orgId}) || {} : {};
    [thumbnailPhoto.thumb, thumbnailPhoto.thumbnail, thumbnailPhoto.src, thumbnailPhoto.url].forEach((url) => {
      if (url && !isQuadThumbnailUrl(url)) urls.push(url);
    });
    const incomingThumb = /\/thumbnail(?:\?|$)/i.test(String(p?.thumbnail || '')) ? String(p.thumbnail).trim() : '';
    const incomingIsApiThumbnail = /\/thumbnail(?:\?|$)/i.test(incomingThumb);
    if (incomingThumb && incomingIsApiThumbnail && !isQuadThumbnailUrl(incomingThumb)) urls.push(incomingThumb);
    const firstMeasureSources = [
      'solar.png',
      'solar.jpg',
      'solar.jpeg',
      'rgb.png',
      'rgb.jpg',
      'rgb.jpeg',
      'topdown.png',
      'topdown.jpg',
      'topdown.jpeg',
      'top_down.png',
      'top-down.png',
      'overview.png',
      'azure.png',
      'apple.png'
    ];
    const googleSources = [
      'google.png',
      'google.jpg',
      'google.jpeg'
    ];
    const preferredSources = firstMeasureSources.concat(googleSources);
    const specificSources = [];
    const addSource = (fileName) => {
      const value = String(fileName || '').trim();
      if (!value || isQuadThumbnailUrl(value) || /^https?:\/\//i.test(value) || specificSources.includes(value)) return;
      specificSources.push(value);
    };
    addSource(thumbnailSource);
    if (artifacts.has_azure_image || assets.azure) addSource('azure.png');
    if (artifacts.has_apple_image || assets.apple) addSource('apple.png');
    if (fileSet) {
      preferredSources.forEach(addSource);
    } else if (projectId) {
      firstMeasureSources.forEach(addSource);
    }
    if (artifacts.has_google_image || assets.google) addSource('google.png');
    if (!specificSources.length) addSource('google.png');

    specificSources.forEach(addThumbnail);
    if (incomingThumb && !incomingIsApiThumbnail && !isQuadThumbnailUrl(incomingThumb)) urls.push(incomingThumb);
    (fileSet ? preferredSources : specificSources).forEach(addArtifact);
    const googleFallback = googleStaticMapThumbnailUrl(p);
    if (googleFallback) urls.push(googleFallback);
    return dedupeUrls(urls);
  }
  function normalizeProjectRecord(p){
    if (!p || typeof p !== 'object') return p;
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const manifest = (p.manifest && typeof p.manifest === 'object' && !Array.isArray(p.manifest))
      ? p.manifest
      : ((raw.manifest && typeof raw.manifest === 'object' && !Array.isArray(raw.manifest)) ? raw.manifest : {});
    const resident = resolveResidentFields(p);
    const thumbnailCandidates = preferredThumbnailUrls(p);
    const releaseHeld = projectReleaseHoldIsActive(p, manifest, measurement, raw);
    const reportComplete = !releaseHeld && isFirstMeasureCompleteStatus(p.status, manifest.status, measurement.status, raw.status);
    const reportUrl = releaseHeld ? '' : (p.report_url || p.pdf_url || manifest.report_url || manifest.pdf_url || measurement.report_url || measurement.pdf_url || raw.report_url || raw.pdf_url || '');
    const summaryUrl = p.summary_url || manifest.summary_url || measurement.summary_url || raw.summary_url || '';
    const hasReport = !releaseHeld && !!(p.has_report || manifest.has_report || measurement.has_report || raw.has_report || reportUrl || reportComplete);
    const projectTitle = firstNonEmptyString(
      p.title,
      p.project_title,
      p.project_name,
      p.projectName,
      p.name,
      manifest.title,
      manifest.project_title,
      manifest.project_name,
      manifest.name
    );
    return {
      ...manifest,
      ...p,
      id: p.id || manifest.id || null,
      title: projectTitle || p.title || manifest.title || '',
      project_title: firstNonEmptyString(p.project_title, manifest.project_title, projectTitle),
      address: p.address || manifest.address || '',
      status: p.status || manifest.status || '',
      project_type: p.project_type || manifest.project_type || 'residential',
      lat: p.lat ?? manifest.lat ?? null,
      lng: p.lng ?? manifest.lng ?? null,
      instant_enabled: p.instant_enabled ?? manifest.instant_enabled ?? false,
      instant_only: p.instant_only ?? manifest.instant_only ?? false,
      pins: Array.isArray(p.pins) ? p.pins : (Array.isArray(manifest.pins) ? manifest.pins : []),
      cc_emails: Array.isArray(p.cc_emails) ? p.cc_emails : (Array.isArray(manifest.cc_emails) ? manifest.cc_emails : []),
      tech_notes: p.tech_notes ?? manifest.tech_notes ?? '',
      artifacts: (p.artifacts && typeof p.artifacts === 'object') ? p.artifacts : ((manifest.artifacts && typeof manifest.artifacts === 'object') ? manifest.artifacts : {}),
      resident: resident.name,
      resident_email: resident.email,
      resident_phone: resident.phone,
      has_report: !!hasReport,
      report_url: reportUrl || null,
      pdf_url: reportUrl || null,
      summary_url: summaryUrl || null,
      thumbnail_candidates: thumbnailCandidates,
      thumbnail: thumbnailCandidates[0] || null,
      include_gutter_measurements: projectIncludesGutters(p) || projectIncludesGutters(manifest)
    };
  }
  function needsDisplayHydration(p){
    if (!p || p._summaryHydrated || p._detailHydrated || !p.id) return false;
    const resident = resolveResidentFields(p);
    return !resident.name;
  }
  function scheduleHydratedDisplayRefresh(){
    if (hydrateRefreshTimer) return;
    hydrateRefreshTimer = setTimeout(() => {
      hydrateRefreshTimer = null;
      applyQueryFilterSort();
      renderPagination();
    }, 80);
  }
  // What was ordered, as one tag on every report: Full Exterior, Roof & Gutters or Roof.
  function reportKindMeta(p){
    if (projectStatusGroup(p) === 'project') return null;
    if (p?.measurement_scope === 'full_house' || String(p?.id || '').startsWith('exteriors_')) return {icon:'fa-house', label:(globalThis.PlatformLanguage?.text("projects","report_kind_full_exterior","Full Exterior") ?? "Full Exterior")};
    if (projectIncludesGutters(p)) return {icon:'fa-water', label:(globalThis.PlatformLanguage?.text("projects","report_kind_roof_and_gutters","Roof & Gutters") ?? "Roof & Gutters")};
    return {icon:'fa-house-chimney', label:(globalThis.PlatformLanguage?.text("projects","report_kind_roof","Roof") ?? "Roof")};
  }
  function reportKindThumbBadgeHtml(p){
    const kind = reportKindMeta(p);
    return kind ? `<div class="v-addon-badge" data-role="kind-badge"><i class="fas ${kind.icon}"></i> ${escapeHtml(kind.label)}</div>` : '';
  }
  function reportKindRowTagHtml(p){
    const kind = reportKindMeta(p);
    return kind ? `<span class="v-meta-tag v-meta-tag-addon" data-role="kind-meta-row"><i class="fas ${kind.icon}"></i> ${escapeHtml(kind.label)}</span>` : '';
  }
  function projectReportMode(p){
    const explicitMode = String(p?.report_mode || '').trim().toLowerCase();
    if (explicitMode === 'instant' || explicitMode === 'both' || explicitMode === 'full') return explicitMode;
    if (p?.instant_only) return 'instant';
    if (p?.instant_enabled) return 'both';
    if (hasInstantProjectMarker(p)) return 'instant';
    return 'full';
  }
  function hasInstantProjectMarker(p){
    return !!(
      p?.instant_status
      || p?.instant_url
      || p?.instant_pdf_url
      || p?.instant_pdf
      || p?.instant?.status
      || p?.instant?.assets?.instant_pdf_url
      || p?.assets?.instant_pdf_url
    );
  }
  function instantDeliveryBadgeHtml(p){
    const mode = projectReportMode(p);
    if (mode === 'instant') return `<div class="v-delivery-badge instant-only" data-role="delivery-badge"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_c41fa7b045ba9f"," Instant") ?? " Instant")}</div>`;
    if (mode === 'both') return `<div class="v-delivery-badge instant-both" data-role="delivery-badge"><i class="fas fa-layer-group"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_0f4b6909892fa5"," Instant + Full") ?? " Instant + Full")}</div>`;
    return '';
  }
  function instantMetaTagHtml(p){
    const mode = projectReportMode(p);
    if (mode === 'instant') return `<span class="v-meta-tag v-meta-tag-instant" data-role="instant-meta"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_c41fa7b045ba9f"," Instant") ?? " Instant")}</span>`;
    if (mode === 'both') return `<span class="v-meta-tag v-meta-tag-instant" data-role="instant-meta"><i class="fas fa-layer-group"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_0f4b6909892fa5"," Instant + Full") ?? " Instant + Full")}</span>`;
    return '';
  }
  function fullReportOriginalBasePrice(p){
    const type = String(p?.project_type || 'residential').trim().toLowerCase();
    const pinCount = Math.max(1, Array.isArray(p?.pins) && p.pins.length ? p.pins.length : 1);
    if (type === 'commercial' || type === 'multifamily') return 12 * pinCount;
    return 7;
  }
  function fullReportQuoteWithGutters(p, includeGutters){
    const originalBase = fullReportOriginalBasePrice(p);
    const originalTotal = originalBase + (includeGutters && canOfferGutterUpgrade(p) ? 3 : 0);
    return window.Portal?.pricing?.referralDiscountPreview?.(originalTotal, originalBase) || {
      active: false,
      original_amount: originalTotal,
      final_amount: originalTotal,
      discount_amount: 0,
      discountable_amount: originalBase,
      discount_percent: 0,
    };
  }
  function fullReportPriceHtml(p, includeGutters){
    const quote = fullReportQuoteWithGutters(p, includeGutters);
    if (!quote.active) return ((v0) => globalThis.PlatformLanguage?.text("projects","m_dd20c3cdc226b7",`$${v0}`,{v0}) ?? `$${v0}`)(fmtMoney(quote.final_amount));
    return `<s>$${fmtMoney(quote.original_amount)}</s>$${fmtMoney(quote.final_amount)}`;
  }
  function fullReportBasePrice(p){
    return fullReportQuoteWithGutters(p, false).final_amount;
  }
  function fullReportPriceWithGutters(p, includeGutters){
    return fullReportQuoteWithGutters(p, includeGutters).final_amount;
  }
  function firstMeasureFlagEnabled(flag, fallback = false){
    const appFlags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (appFlags?.current?.()) {
      if (appFlags.has?.('firstmeasure', flag)) return true;
      const value = appFlags.value?.('firstmeasure', flag, undefined);
      return value === undefined ? fallback : value !== false;
    }
    return fallback;
  }
  function canOfferGutterUpgrade(p){
    return firstMeasureFlagEnabled('gutter_reports', false)
      && String(p?.project_type || 'residential').trim().toLowerCase() === 'residential';
  }
  function projectScopeLabel(p){
    const delivery = projectReportMode(p);
    const scope = projectIncludesGutters(p) ? (globalThis.PlatformLanguage?.text('projects','report_kind_roof_and_gutters',"Roof & Gutters") ?? "Roof & Gutters") : (globalThis.PlatformLanguage?.text('projects','report_kind_roof',"Roof") ?? "Roof");
    if (delivery === 'instant') return (globalThis.PlatformLanguage?.text('projects','m_b347d50e8516d3',"Instant") ?? "Instant");
    if (delivery === 'both') return ((v0) => globalThis.PlatformLanguage?.text("projects","m_3f723bd3e62c0a",`Both - ${v0}`,{v0}) ?? `Both - ${v0}`)(scope);
    return ((v0) => globalThis.PlatformLanguage?.text("projects","m_5620f285aec9d3",`Standard - ${v0}`,{v0}) ?? `Standard - ${v0}`)(scope);
  }
  function projectSupportsInstant(p){
    const mode = projectReportMode(p);
    const instantStatus = String(p?.instant_status || '').trim().toLowerCase();
    if (instantStatus === 'rejected' || instantStatus === 'rejected_no_coverage') return false;
    return mode === 'instant' || mode === 'both';
  }
  function getTypeMeta(p){
    const t = String(p.project_type || 'residential').toLowerCase();
    return PROJECT_TYPE_META[t] || PROJECT_TYPE_META.residential;
  }

  function hasCustomerVisibleReport(p){
    if (projectReleaseHoldIsActive(p, p?.manifest, p?.measurement_project, p?.measurement)) return false;
    return !!(
      p?.has_report
      || p?.report_url
      || p?.pdf_url
      || p?.manifest?.has_report
      || p?.manifest?.report_url
      || p?.manifest?.pdf_url
      || isFirstMeasureCompleteStatus(p?.status, p?.manifest?.status, p?.measurement_project?.status, p?.measurement?.status)
    );
  }

  function hasCompletedInstantReport(p){
    if (!projectSupportsInstant(p)) return false;
    const st = String(p?.status || '').trim().toLowerCase();
    const mode = projectReportMode(p);
    const instantStatus = String(p?.instant_status || p?.instant?.status || '').trim().toLowerCase();
    const instantPdfStatus = String(p?.instant_pdf?.status || p?.instant_pdf_status || '').trim().toLowerCase();
    const hasInstantPdf = !!(
      p?.instant_url
      || p?.instant_pdf_url
      || p?.assets?.instant_pdf_url
      || p?.instant?.assets?.instant_pdf_url
    );
    return (
      st === 'completed'
      || instantStatus === 'completed'
      || instantStatus === 'ready'
      || mode === 'instant'
      || (hasInstantPdf && instantPdfStatus !== 'failed')
    );
  }

  function hasMeasurementOrder(p){
    if (p?._optimistic && ['queued', 'submitted', 'processing', 'in_progress'].includes(String(p.status || '').trim().toLowerCase())) return true;
    return !!(
      firstMeasureProjectId(p)
      || p?.has_report
      || p?.report_url
      || p?.pdf_url
      || p?.instant_url
      || p?.instant_pdf_url
      || p?.assets?.instant_pdf_url
      || p?.instant?.assets?.instant_pdf_url
    );
  }
  function hasProjectProposals(p){
    if (Array.isArray(p?.proposals) && p.proposals.length) return true;
    if (Array.isArray(p?.proposal_ids) && p.proposal_ids.length) return true;
    if (String(p?.proposal_id || p?.active_proposal_id || '').trim()) return true;
    return String(p?.workflow_state || '').trim().toLowerCase() === 'proposal_only';
  }
  function isSalesAppointmentEvent(event){
    if (!event || typeof event !== 'object') return false;
    return [
      event.event_type_default_id,
      event.event_type_id,
      event.eventTypeId,
      event.type,
      event.kind,
      event.id
    ].some((value) => {
      const text = String(value || '').trim().toLowerCase();
      return text === 'sales_appointment' || text.includes('sales_appointment');
    });
  }
  function hasScheduledAppointment(p){
    const events = Array.isArray(p?.events) ? p.events : [];
    return events.some((event) => {
      if (!isSalesAppointmentEvent(event)) return false;
      const status = String(event.status || event.state || '').trim().toLowerCase();
      return status !== 'cancelled' && status !== 'canceled' && status !== 'deleted';
    });
  }
  // A project is left out of the lists only while nothing was ever written to it; any data makes it a real project.
  // The rule is PlatformAPI.projectContent (FM-374), shared with the portal's project list. A project with an order,
  // a proposal or an appointment is always shown.
  function isDraftProject(p){
    if (hasMeasurementOrder(p) || hasProjectProposals(p) || hasScheduledAppointment(p)) return false;
    const content = window.PlatformAPI?.projectContent;
    return !!content && content.isEmptyDraft(p);
  }

  function projectStatusGroup(p){
    const st = String(p.status || '').toLowerCase();
    if (st === 'rejected_no_coverage' || st === 'rejected') return 'rejected';
    if (st === 'cancelled') return 'cancelled';
    if (projectReleaseHoldIsActive(p, p?.manifest, p?.measurement_project, p?.measurement)) return 'processing';
    if (hasCompletedInstantReport(p)) return 'ready';
    if (hasCustomerVisibleReport(p)) return 'ready';
    if (isDraftProject(p)) return 'draft';
    if (!hasMeasurementOrder(p)) return 'project';
    const measurementStatus = String(p?.measurement_project?.status || p?.measurement?.status || st || '').trim().toLowerCase();
    if (['submitted', 'queued', 'ready', 'measurement_ordered'].includes(measurementStatus)) return 'processing';
    return 'processing';
  }
  function statusLabel(p){
    if (activeCustomerReworkMeta(p).active && hasCustomerVisibleReport(p)) return (globalThis.PlatformLanguage?.text("projects","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending");
    const g = projectStatusGroup(p);
    if (g === 'rejected') return (globalThis.PlatformLanguage?.text("projects","m_61023422d0cb5d","Rejected") ?? "Rejected");
    if (g === 'cancelled') return (globalThis.PlatformLanguage?.text("projects","m_9863f11d60b2fa","Cancelled") ?? "Cancelled");
    if (g === 'ready') return (globalThis.PlatformLanguage?.text("projects","m_d0dd61f9c0e1d2","Ready") ?? "Ready");
    if (g === 'queued') return (globalThis.PlatformLanguage?.text("projects","m_7244c568a68bff","Processing") ?? "Processing");
    if (g === 'draft') return (globalThis.PlatformLanguage?.text("projects","m_9ce407c87de615","Draft") ?? "Draft");
    if (g === 'project') return (globalThis.PlatformLanguage?.text("projects","m_aaebd7ccba0b30","Project") ?? "Project");
    return (globalThis.PlatformLanguage?.text("projects","m_7244c568a68bff","Processing") ?? "Processing");
  }
  function projectIsExpedited(p){
    const measurement = (p?.measurement_project && typeof p.measurement_project === 'object') ? p.measurement_project : ((p?.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const key = String(p?.report_expedite_option || measurement?.report_expedite_option || '').trim().toLowerCase();
    return !!(p?.is_expedited || measurement?.is_expedited || ['rush_1_3','rush_under_1','rush_2_3','rush_1_2','rush_1_1_5'].includes(key));
  }
  function statusBadgeClasses(p){
    if (activeCustomerReworkMeta(p).active && hasCustomerVisibleReport(p)) return { cls:'b-pending', txt:(globalThis.PlatformLanguage?.text("projects","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending"), pill:'sp-pending' };
    const g = projectStatusGroup(p);
    if (g === 'rejected') return { cls:'b-rej', txt:(globalThis.PlatformLanguage?.text("projects","m_61023422d0cb5d","Rejected") ?? "Rejected"), pill:'sp-rej' };
    if (g === 'cancelled') return { cls:'b-cancel', txt:(globalThis.PlatformLanguage?.text("projects","m_9863f11d60b2fa","Cancelled") ?? "Cancelled"), pill:'sp-cancel' };
    if (g === 'ready') return { cls:'b-ready', txt:(globalThis.PlatformLanguage?.text("projects","m_d0dd61f9c0e1d2","Ready") ?? "Ready"), pill:'sp-ready' };
    if (g === 'queued') return { cls:'b-pending', txt:(globalThis.PlatformLanguage?.text("projects","m_7244c568a68bff","Processing") ?? "Processing"), pill:'sp-pending' };
    if (g === 'draft') return { cls:'b-draft', txt:(globalThis.PlatformLanguage?.text("projects","m_9ce407c87de615","Draft") ?? "Draft"), pill:'sp-draft' };
    if (g === 'project') return null;
    return { cls:'b-pending', txt: (globalThis.PlatformLanguage?.text("projects","m_7244c568a68bff","Processing") ?? "Processing"), pill:'sp-pending', html: projectIsExpedited(p) };
  }
  function statusBadgeContent(s, upper = false){
    if (!s) return '';
    const text = upper ? String(s.txt || '').toUpperCase() : String(s.txt || '');
    return s.html ? `<i class="fas fa-bolt"></i> ${escapeHtml(text)}` : escapeHtml(text);
  }
  function stageColumnsForProjects(projects){
    /* Derive columns from work_projection: pipeline instance stages first, then
       production instance stages (in encounter order), then lifecycle buckets for
       projects with no active work instance. */
    const pipeline = new Map();
    const production = new Map();
    const lifecycle = new Map();
    for (const p of projects){
      const instance = primaryProjectInstance(p);
      if (instance){
        const bucketMap = instance.sales === true ? pipeline : production;
        const title = instanceStageLabel(instance);
        const key = `${instance.sales === true ? 'pipeline' : 'production'}:${firstNonEmptyString(instance.stage_id, title)}`;
        if (!bucketMap.has(key)) bucketMap.set(key, { id:key, title, color:instanceStageColor(instance), items:[] });
        bucketMap.get(key).items.push(p);
        continue;
      }
      const label = projectLifecycleLabel(p);
      const key = `lifecycle:${label.toLowerCase()}`;
      if (!lifecycle.has(key)) lifecycle.set(key, { id:key, title:label, color:'#667085', items:[] });
      lifecycle.get(key).items.push(p);
    }
    return [...pipeline.values(), ...production.values(), ...lifecycle.values()];
  }
  function formatStageDate(value){
    try {
      const text = String(value ?? '').trim();
      if (!text) return '';
      const isoish = text.includes('T') ? text : text.replace(' ', 'T');
      const withZone = (isoish.includes('Z') || /[+-]\d\d:?\d\d$/.test(isoish)) ? isoish : `${isoish}Z`;
      const date = new Date(withZone);
      if (Number.isNaN(date.getTime())) return text;
      return date.toLocaleDateString(globalThis.PlatformLanguage?.formatLocale?.());
    } catch(e) {
      return String(value ?? '');
    }
  }
  const NEW_LEADS_COLUMN_ID = '__new_leads';
  // A project still named by its address shows the address once (as the map does): line 1 as the name, line 2 beneath.
  function addressCompareText(value){ return String(value || '').toLowerCase().replace(/,?\s*(usa|united states)\s*$/, '').replace(/[^a-z0-9]/g, ''); }
  function nameIsAddress(name, line1, line2){
    const n = addressCompareText(name), l1 = addressCompareText(line1), full = addressCompareText([line1, line2].filter(Boolean).join(' '));
    return !!n && !!l1 && (n === l1 || n === full || full.startsWith(n));
  }
  // Take photos: on a phone every project card, list row and map preview offers the
  // shared camera (window.FirstMateCamera) for its project; on a desktop the CSS hides it.
  // The camera opens at once over the project's window, which opens on its Photos tab
  // and loads behind it (FM-559); the panel's capture listener stops the card's own open.
  function cameraAvailable(){ return typeof window.FirstMateCamera?.open === 'function'; }
  function cameraButtonHtml(id, { inButton = false } = {}){
    if (!cameraAvailable() || !id || String(id).startsWith('__optimistic_')) return '';
    const label = (globalThis.PlatformLanguage?.htmlText("projects","projects_camera_take_photos","Take photos") ?? "Take photos");
    // A stage card is itself a button, so its camera is a span with the button role.
    return inButton
      ? `<span class="v-camera" role="button" tabindex="0" data-v-camera="${escapeHtml(String(id))}" aria-label="${label}" data-fm-tooltip="${label}"><i class="fas fa-camera" aria-hidden="true"></i></span>`
      : `<button type="button" class="v-camera" data-v-camera="${escapeHtml(String(id))}" aria-label="${label}" data-fm-tooltip="${label}"><i class="fas fa-camera" aria-hidden="true"></i></button>`;
  }
  // The name a card shows: the contact, else the project title; a title that is the address shows its first line.
  function projectCameraTitle(p){
    const resident = resolveResidentFields(p);
    const line1 = displayAddressLine1(p) === '\u2014' ? '' : displayAddressLine1(p);
    const name = String(resident.name || p.customer_name || p.primary_contact_name || p.title || '');
    if (!name || nameIsAddress(name, line1, displayAddressLine2(p))) return line1 || name || String(p.address || '');
    return name;
  }
  // The phone layout (the same 820px breakpoint as the CSS, @container v-app): List and Tiles are
  // rendered for it. It follows the app's own width, so a desktop page narrowed by a docked window
  // takes it too (GP-239); before the app is laid out, the viewport decides.
  const PHONE_LAYOUT_MAX = 820;
  function appLayoutWidth(){
    const host = panelEl?.querySelector('.v-app');
    return host ? host.getBoundingClientRect().width : 0;
  }
  function isPhoneLayout(){
    const width = appLayoutWidth();
    return width > 0 ? width <= PHONE_LAYOUT_MAX : isPhoneViewport();
  }
  // A phone itself: Manage view opens as a bottom sheet only there.
  function isPhoneViewport(){
    try { return window.matchMedia(`(max-width: ${PHONE_LAYOUT_MAX}px)`).matches; } catch (error) { return false; }
  }
  // On a phone every view names a project the same way (as the map, its tray and the
  // Stages cards do): the project's name, then its address on the line beneath.
  function projectNameLines(p){
    const line1 = displayAddressLine1(p) === '—' ? '' : displayAddressLine1(p);
    const line2 = displayAddressLine2(p);
    const title = projectCameraTitle(p);
    const namedByAddress = !title || title === line1 || nameIsAddress(title, line1, line2);
    return { title:title || line1, address:namedByAddress ? line2 : [line1, line2].filter(Boolean).join(', '), namedByAddress };
  }
  function openProjectCamera(projectId){
    const id = String(projectId || '');
    const known = lastProjectsById.get(id) || allProjects.find((item) => String(item?.id || '') === id);
    if (!known || !cameraAvailable()) return null;
    const p = normalizeProjectRecord(known);
    const camera = { projectId:id, title:projectCameraTitle(p), onDone:(files) => projectPhotosAdded(id, files) };
    if (window.FirstMateProjectWindows?.open && window.Portal?.modules?.request?.openProject) {
      try {
        lastProjectsById.set(id, p);
        closeModal();
        const opened = window.FirstMateProjectWindows.open(p, { camera });
        if (opened) return opened;
      } catch (error) { console.warn('The project window could not be opened for the camera', error); }
    }
    try {
      return window.FirstMateCamera.open({
        orgId:String(window.__APP?.userOrgId || window.Portal?.cfg?.orgId || ''),
        projectId:id,
        projectTitle:projectCameraTitle(p),
        onDone:(files) => projectPhotosAdded(id, files)
      });
    } catch (error) { console.warn('The camera could not be opened', error); return null; }
  }
  // The views show no photo count; a tile that has no picture yet shows the first new photo.
  function projectPhotosAdded(projectId, files){
    const list = Array.isArray(files) ? files.filter(Boolean) : [];
    if (!list.length || !panelEl) return;
    const photo = list[0] || {};
    const url = [photo.thumb, photo.thumbnail, photo.thumb_url, photo.thumbnail_url, photo.url, photo.src].find((value) => typeof value === 'string' && /^(https?:|\/|blob:|data:image\/)/i.test(value));
    const tile = panelEl.querySelector(`.v-tile[data-id="${CSS.escape(String(projectId))}"]`);
    const img = tile?.querySelector('.v-thumb img');
    if (!img || !url) return;
    const current = img.getAttribute('src') || '';
    if (current && !current.startsWith('data:') && img.complete && img.naturalWidth > 0) return;
    img.src = url;
    img.style.display = '';
    tile.classList.remove('v-tile-compact');
    tile.querySelector('.v-thumb')?.classList.remove('loading');
  }
  function bindProjectCamera(panel){
    const pick = (event) => {
      const button = event.target?.closest?.('[data-v-camera]');
      if (!button || !panel.contains(button)) return null;
      event.preventDefault();
      event.stopPropagation();
      return button;
    };
    panel.addEventListener('click', (event) => { const button = pick(event); if (button) openProjectCamera(button.dataset.vCamera); }, true);
    panel.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const button = pick(event);
      if (button) openProjectCamera(button.dataset.vCamera);
    }, true);
    // A press on the camera must not start dragging its card.
    panel.addEventListener('dragstart', (event) => { if (event.target?.closest?.('[data-v-camera]')) event.preventDefault(); }, true);
  }
  function createStageCard(p){
    p = normalizeProjectRecord(p);
    const id = String(p.id);
    const resident = resolveResidentFields(p);
    const name = resident.name || p.customer_name || p.primary_contact_name || p.title || displayAddressLine1(p) || (globalThis.PlatformLanguage?.text("projects","m_aaebd7ccba0b30","Project") ?? "Project");
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'v-stage-card';
    card.dataset.id = id;
    card.dataset.planId = String(p.plan_id || '');
    card.dataset.stageId = String(p.stage_id || '');
    // A card in a sales board's New lead column is a project with no scope yet:
    // dropping it on a stage starts this board's scope on it.
    const newLead = card.dataset.stageId === NEW_LEADS_COLUMN_ID;
    const movable = canManageProjectStages() && (newLead || (manualStageMovementEnabled() && !!card.dataset.planId));
    card.draggable = movable;
    const addressLine1 = displayAddressLine1(p), addressLine2 = displayAddressLine2(p);
    const namedByAddress = nameIsAddress(name, addressLine1, addressLine2);
    const shownName = namedByAddress ? addressLine1 : name;
    card.innerHTML = `
      <div class="v-stage-card-top"><div class="v-stage-name">${String(escapeHtml(shownName))}</div><span class="v-stage-drag-handle" title="${(globalThis.PlatformLanguage?.htmlText("projects","m_6327be62073e85","Drag to another stage") ?? "Drag to another stage")}" aria-hidden="true"><i class="fas fa-grip-vertical"></i></span></div>
      <div class="v-stage-addr">
        ${namedByAddress ? '' : String(escapeHtml(addressLine1))}
        <span class="l2">${String(escapeHtml(addressLine2 || '\u00a0'))}</span>
      </div>
      <div class="v-stage-card-foot"><span>${String(p.manual_stage_override ? `<span class="v-stage-manual-badge"><i class="fas fa-hand"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_5ee37aecb582b4"," Manual") ?? " Manual")}</span>` : escapeHtml(formatStageDate(p.created_at)))}</span><span class="v-card-end">${cameraButtonHtml(id, { inButton:true })}<span>${(globalThis.PlatformLanguage?.htmlText("projects","m_4e1cba76df8f1d","Open ") ?? "Open ")}<i class="fas fa-chevron-right"></i></span></span></div>
    `;
    card.__stageSignature = card.innerHTML;
    card.__stageProject = p;
    card.addEventListener('click', () => {
      if (card.__suppressClick) { card.__suppressClick = false; return; }
      openModal(lastProjectsById.get(id) || card.__stageProject);
    });
    if (movable) {
      card.addEventListener('dragstart', (event) => {
        if (manualStageMoveInFlight) { event.preventDefault(); return; }
        manualStageDragPayload = { projectId:id, planId:card.dataset.planId, fromStageId:card.dataset.stageId, newLead };
        card.classList.add('is-dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', JSON.stringify(manualStageDragPayload));
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('is-dragging');
        card.__suppressClick = true;
        manualStageDragPayload = null;
        panelEl?.querySelectorAll('.is-drop-target').forEach((column) => column.classList.remove('is-drop-target'));
      });
    }
    return card;
  }
  function newestProjectFirst(a, b){
    const timestamp = (project) => {
      const value = project?.created_at || project?.submitted_at || project?.updated_at || '';
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? 0 : parsed;
    };
    return timestamp(b) - timestamp(a) || String(b?.id || '').localeCompare(String(a?.id || ''));
  }
  function renderStagesShell(){
    return `
      <div class="v-stages-shell">
        <div class="v-mobile-stage-nav">
          <button type="button" class="v-mobile-stage-arrow" data-stage-step="-1" aria-label="${globalThis.PlatformLanguage?.htmlText('projects','projects_previous_stage','Previous stage') ?? 'Previous stage'}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
        <div class="v-mobile-stage-switcher" id="vMobileStageSwitcher" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_46cdcd4517ac63","Project stages") ?? "Project stages")}"></div>
          <button type="button" class="v-mobile-stage-arrow" data-stage-step="1" aria-label="${globalThis.PlatformLanguage?.htmlText('projects','projects_next_stage','Next stage') ?? 'Next stage'}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
        </div>
        <div class="v-stages-board" id="vStagesBoard"></div>
      </div>
    `;
  }

  function workBoardProjectCount(board){
    const projectIds = new Set();
    (Array.isArray(board?.columns) ? board.columns : []).forEach((column) => {
      (Array.isArray(column?.cards) ? column.cards : []).forEach((card) => {
        const projectId = String(card?.project_id || card?.project?.id || '').trim();
        if (projectId) projectIds.add(projectId);
      });
    });
    return projectIds.size;
  }
  // Missing workflow data must never make an otherwise visible project disappear.
  function projectBoards(){
    const assigned = new Set();
    const boards = workBoards.map(board => {
      const columns = (board.columns || []).map(column => ({...column, cards:column.cards || []}));
      const inColumns = new Set(columns.flatMap(column => column.cards).map(card => String(card.project_id || '')));
      const loose = (board.cards || []).filter(card => !inColumns.has(String(card.project_id || '')));
      if (loose.length) columns.push({id:'__no_stage__',title:(globalThis.PlatformLanguage?.text("projects","m_b9e330a2a05e3a","No stage") ?? "No stage"),color:'#667085',cards:loose});
      for (const column of columns) for (const card of column.cards) assigned.add(String(card.project_id || ''));
      return {...board,columns};
    });
    const cards = allProjects.filter(project => !project._shared && !assigned.has(String(project.id)))
      .map(project => ({project_id:project.id,title:project.title,address:project.address}));
    const noBoardColumn = {id:'__no_board__',title:(globalThis.PlatformLanguage?.text("projects","m_0c8087b7a76bdd","No board") ?? "No board"),color:'#667085',cards};
    // With one board there is nothing to choose: its stages are the view, and a
    // project on no board stays visible as a last "No board" column beside them.
    if (boards.length === 1) {
      if (cards.length) boards[0] = {...boards[0], columns:[...boards[0].columns, noBoardColumn]};
      return boards;
    }
    boards.push({id:'__no_board__',title:noBoardColumn.title,color:'#667085',cards,columns:[noBoardColumn]});
    return boards;
  }
  // The board picker is offered only when the organization has more than one real
  // board; the "No board" catch-all and "All boards" are not boards to choose.
  function workBoardPickerOffered(){
    return workBoards.length > 1;
  }
  // The department picker is offered only when there is more than one department to choose.
  function workDepartmentPickerOffered(){
    return workDepartmentContext?.show_selector === true && (Array.isArray(workDepartmentContext.departments) ? workDepartmentContext.departments.length : 0) > 1;
  }
  function workBoardSummaryOffered(){
    return workBoardPickerOffered() || workDepartmentPickerOffered();
  }
  function orderedWorkBoards(){
    return projectBoards().sort((left, right) => (
      workBoardProjectCount(right) - workBoardProjectCount(left)
      // On a tie (an empty organization) a real board comes before the No board catch-all.
      || Number(left?.id === '__no_board__') - Number(right?.id === '__no_board__')
      || String(left?.title || left?.id || '').localeCompare(String(right?.title || right?.id || ''))
    ));
  }

  // GP-528: a drop moves the card at once and the server is told in the background. The card moves in the board
  // data itself (workBoards: projectBoards() hands out copies of the columns, so a card put into a copy vanished
  // until the boards were read again), flies from where it was dropped to its place in the new stage, and only a
  // refusal moves it back, with a toast. Success says nothing: it did what the person saw.
  const STAGE_MOVE_MS = 260;
  const STAGE_MOVE_EASING = 'cubic-bezier(.2,.8,.2,1)';
  function moveBoardCardLocally(projectId, planId, targetStageId, patch){
    const board = workBoards.find((item) => String(item?.id || '') === activeWorkBoardId);
    const target = board?.columns?.find((column) => String(column.id) === targetStageId);
    if (!board || !target) return null;
    const matches = (card) => String(card?.project_id || '') === projectId && (!planId || String(card?.plan_id || '') === planId);
    const from = [...(board.columns || []).map((column) => column.cards), board.cards].find((cards) => Array.isArray(cards) && cards.some(matches));
    if (!from || from === target.cards) return null;
    const index = from.findIndex(matches);
    const [card] = from.splice(index, 1);
    const moved = { ...card, ...patch, stage_id:targetStageId };
    if (!Array.isArray(target.cards)) target.cards = [];
    target.cards.push(moved);
    return {
      undo(){
        const at = target.cards.indexOf(moved);
        if (at >= 0) target.cards.splice(at, 1);
        from.splice(Math.min(index, from.length), 0, card);
      }
    };
  }
  // Draws a stage move (or its rollback) and animates it: the moved card's look flies from where it was to where it
  // lands while the real card waits hidden, and the cards around it slide to their new places (FLIP: layout is read
  // once before and once after, then only transform and opacity animate).
  function renderStageMove(projectId, change){
    const results = $('#vResults', panelEl);
    const animate = !!results && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const selector = '.v-stage-card[data-id], .v-lrow[data-id]';
    const before = new Map();
    let source = null;
    if (animate) {
      results.querySelectorAll(selector).forEach((node) => {
        const id = String(node.dataset.id || '');
        if (before.has(id) && !node.classList.contains('is-dragging')) return;
        before.set(id, node.getBoundingClientRect());
        if (id === projectId) source = node;
      });
    }
    withBackgroundRender(true, change);
    if (!animate || !before.size) return;
    const nodes = Array.from(results.querySelectorAll(selector));
    const landed = nodes.find((node) => String(node.dataset.id || '') === projectId) || null;
    let ghost = null;
    const host = landed?.closest('.v-list-group')?.parentElement || results;
    if (source) {
      ghost = source.cloneNode(true);
      ghost.classList.remove('is-dragging');
      ghost.classList.add('v-stage-ghost');
      ghost.removeAttribute('draggable');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
      const from = before.get(projectId);
      ghost.style.cssText = `position:fixed;left:0;top:0;margin:0;width:${from.width}px;height:${from.height}px;box-sizing:border-box;pointer-events:none;z-index:2147483000;transition:none`;
      host.appendChild(ghost);
    }
    // One read for everything after the change.
    const origin = ghost?.getBoundingClientRect();
    const after = nodes.map((node) => [node, node.getBoundingClientRect()]);
    for (const [node, rect] of after) {
      const id = String(node.dataset.id || '');
      if (id === projectId) continue;
      const old = before.get(id);
      if (!old) continue;
      const dx = old.left - rect.left, dy = old.top - rect.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      node.animate([{ transform:`translate(${dx}px,${dy}px)` }, { transform:'none' }], { duration:STAGE_MOVE_MS, easing:STAGE_MOVE_EASING });
    }
    if (!ghost) return;
    const from = before.get(projectId);
    const at = (rect) => `translate(${rect.left - origin.left}px,${rect.top - origin.top}px)`;
    const to = landed ? after.find(([node]) => node === landed)[1] : null;
    const flight = ghost.animate(to ? [
      { transform:`${at(from)} scale(.98)`, opacity:.85, boxShadow:'0 6px 14px rgba(15,23,42,.05)' },
      { transform:`${at({ left:(from.left + to.left) / 2, top:Math.min(from.top, to.top) - 10 })} scale(1.03)`, opacity:1, boxShadow:'0 18px 36px rgba(15,23,42,.18)', offset:.55 },
      { transform:`${at(to)} scale(1)`, opacity:1, boxShadow:'0 6px 14px rgba(15,23,42,.05)' }
    ] : [
      { transform:`${at(from)} scale(.98)`, opacity:.85 },
      { transform:`${at(from)} scale(.92)`, opacity:0 }
    ], { duration:STAGE_MOVE_MS, easing:STAGE_MOVE_EASING, fill:'forwards' });
    const hidden = landed?.animate([{ opacity:0 }, { opacity:0 }], { duration:STAGE_MOVE_MS, fill:'forwards' });
    const settle = () => {
      ghost.remove();
      hidden?.cancel();
      if (landed?.isConnected) landed.animate([
        { boxShadow:'0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 45%,transparent)' },
        { boxShadow:'0 0 0 0 transparent' }
      ], { duration:520, easing:'ease-out' });
    };
    flight.finished.then(settle, settle);
  }

  // Starts the active board's scope on a new lead dropped on one of its stages; a
  // stage after the first is then set by hand when manual stage movement is on.
  async function startNewLeadOnBoardStage(payload, targetStageId){
    const projectId = String(payload?.projectId || '').trim();
    const board = projectBoards().find((item) => String(item.id) === activeWorkBoardId);
    if (!projectId || !board || !targetStageId || targetStageId === NEW_LEADS_COLUMN_ID) return;
    const orgId = String(window.__APP?.userOrgId || '');
    const firstStageId = String((board.columns || []).find((column) => String(column.id) !== NEW_LEADS_COLUMN_ID)?.id || '');
    manualStageMoveInFlight = true;
    let move = null;
    renderStageMove(projectId, () => {
      move = moveBoardCardLocally(projectId, '', targetStageId, targetStageId !== firstStageId && manualStageMovementEnabled() ? { manual_stage_override:true } : {});
      if (move) renderResults();
    });
    try {
      const started = await window.PlatformAPI.scopes.startOnProject(orgId, projectId, String(board.id));
      const planId = String(started?.plan?.id || '');
      if (planId && targetStageId !== firstStageId && manualStageMovementEnabled()) await window.PlatformAPI.work.setManualStage(orgId, planId, targetStageId);
    } catch (error) {
      if (move) renderStageMove(projectId, () => { move.undo(); renderResults(); });
      window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("projects","new_lead_not_started","Scope not started") ?? "Scope not started"), error?.message || '', false);
    } finally {
      manualStageMoveInFlight = false;
    }
    // The started scope's plan id and stage come from the server; the boards are patched in place, never redrawn.
    await loadWorkBoards({ refresh:true });
  }

  async function moveProjectToBoardStage(payload, targetStageId){
    if (payload?.newLead) return startNewLeadOnBoardStage(payload, String(targetStageId || '').trim());
    if (String(targetStageId || '') === NEW_LEADS_COLUMN_ID) return;
    const planId = String(payload?.planId || '').trim();
    const projectId = String(payload?.projectId || '').trim();
    targetStageId = String(targetStageId || '').trim();
    if (!planId || !projectId || !targetStageId || targetStageId === String(payload?.fromStageId || '')) return;
    let move = null;
    renderStageMove(projectId, () => {
      move = moveBoardCardLocally(projectId, planId, targetStageId, { manual_stage_override:true });
      if (move) renderResults();
    });
    if (!move) return;
    manualStageMoveInFlight = true;
    try {
      const result = await window.PlatformAPI.work.setManualStage(String(window.__APP?.userOrgId || ''), planId, targetStageId);
      const current = lastProjectsById.get(projectId);
      if (current && result?.projection) {
        const next = { ...current, work_projection:result.projection };
        lastProjectsById.set(projectId, next);
        allProjects = allProjects.map((item) => String(item.id) === projectId ? next : item);
      }
    } catch (error) {
      renderStageMove(projectId, () => { move.undo(); renderResults(); });
      window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("projects","m_1bc89b9afda475","Stage not changed") ?? "Stage not changed"), error?.message || (globalThis.PlatformLanguage?.text('projects','m_de8450bc1dc243',"The project could not be moved.") ?? "The project could not be moved."), false);
    } finally {
      manualStageMoveInFlight = false;
    }
    // What the server now says (dates, fields) is patched into the cards in place; nothing is redrawn.
    await loadWorkBoards({ refresh:true });
  }

  function bindStageColumnDrop(column, stageId){
    if (!canManageProjectStages()) return;
    column.ondragover = (event) => {
      if (!manualStageDragPayload || String(manualStageDragPayload.fromStageId) === String(stageId)) return;
      // A new lead may land on any stage; other cards move only with manual stage movement, never into New lead.
      if (String(stageId) === NEW_LEADS_COLUMN_ID) return;
      if (!manualStageDragPayload.newLead && !manualStageMovementEnabled()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      column.classList.add('is-drop-target');
    };
    column.ondragleave = (event) => {
      if (!column.contains(event.relatedTarget)) column.classList.remove('is-drop-target');
    };
    column.ondrop = (event) => {
      event.preventDefault();
      column.classList.remove('is-drop-target');
      const payload = manualStageDragPayload;
      manualStageDragPayload = null;
      void moveProjectToBoardStage(payload, stageId);
    };
  }
  function workBoardOptionHtml(item, activeBoardId){
    const count = workBoardProjectCount(item);
    const active = String(item?.id || '') === String(activeBoardId || '');
    return `<button type="button" class="v-board-option${String(active ? ' active' : '')}" role="option" aria-selected="${String(active ? 'true' : 'false')}" data-board-id="${String(escapeHtml(item.id))}" style="--option-color:${String(escapeHtml(item.color || '#4f7cac'))}"><span class="v-board-option-dot" aria-hidden="true"></span><span>${String(escapeHtml(item.title || item.id))}</span><span class="v-board-option-count" aria-label="${((v5) => globalThis.PlatformLanguage?.htmlText("projects","m_611dbcbdcb7bf6",`${v5} projects`,{v5}) ?? `${v5} projects`)(count)}">${String(count)}</span>${String(active ? '<i class="fas fa-check" aria-hidden="true"></i>' : '<span></span>')}</button>`;
  }
  function workBoardMenuHtml(boards, activeBoardId){
    const used = boards.filter((item) => workBoardProjectCount(item) > 0);
    const unused = boards.filter((item) => workBoardProjectCount(item) === 0);
    const usedOptions = used.map((item) => workBoardOptionHtml(item, activeBoardId)).join('');
    const unusedSection = unused.length ? `<div class="v-board-unused"><button type="button" class="v-board-unused-toggle" id="vUnusedBoardsToggle" aria-expanded="false" aria-controls="vUnusedBoardsList"><span>${(globalThis.PlatformLanguage?.htmlText("projects","m_164adef2abc1b5","Unused") ?? "Unused")}</span><span class="v-board-unused-total" aria-label="${((v0) => globalThis.PlatformLanguage?.htmlText("projects","m_df6a6980467b68",`${v0} unused boards`,{v0}) ?? `${v0} unused boards`)(unused.length)}">${String(unused.length)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button><div class="v-board-unused-list" id="vUnusedBoardsList" role="listbox" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_a91ee30942f6fd","Unused work boards") ?? "Unused work boards")}" hidden>${String(unused.map((item) => workBoardOptionHtml(item, activeBoardId)).join(''))}</div></div>` : '';
    const allOption = (viewMode === 'list' || viewMode === 'map') ? `<button type="button" class="v-board-option${activeBoardId === 'all' ? ' active' : ''}" role="option" aria-selected="${activeBoardId === 'all'}" data-board-id="all" style="--option-color:#4f7cac"><span class="v-board-option-dot" aria-hidden="true"></span><span>${(globalThis.PlatformLanguage?.htmlText("projects","m_b66bef8d909043","All boards") ?? "All boards")}</span><span class="v-board-option-count">${boards.length}</span>${activeBoardId === 'all' ? '<i class="fas fa-check" aria-hidden="true"></i>' : '<span></span>'}</button>` : '';
    return ("<div class=\"v-board-used-list\" role=\"listbox\" aria-label=\"" + (globalThis.PlatformLanguage?.text("projects","m_f9cb3d542eb9c6","Work boards with projects") ?? "Work boards with projects") + "\">" + allOption + String(usedOptions) + "</div>" + String(unusedSection));
  }
  function workBoardStorageKey(){
    const orgId = String(window.__APP?.userOrgId || '').trim();
    return `${PROJECT_BOARD_STORAGE_PREFIX}:${orgId || 'default'}`;
  }
  function rememberedWorkBoardId(){
    try { return String(localStorage.getItem(workBoardStorageKey()) || '').trim(); }
    catch (error) { return ''; }
  }
  function rememberWorkBoardId(boardId){
    if (!projectBoardsEnabled()) return false;
    const value = String(boardId || '').trim();
    if (!value) return;
    try { localStorage.setItem(workBoardStorageKey(), value); }
    catch (error) {}
  }
  function requestedWorkBoardId(){
    try { return String(window.Portal?.navigation?.read?.()?.[PROJECT_BOARD_QUERY_KEY] || '').trim(); }
    catch (error) { return ''; }
  }
  function syncWorkBoardToUrl(history = 'replace'){
    if (!activeWorkBoardId || window.Portal?.navigation?.applying) return;
    const route = window.Portal?.navigation?.read?.() || {};
    if (route.tab && route.tab !== 'viewer') return;
    window.Portal?.navigation?.[history]?.({ [PROJECT_BOARD_QUERY_KEY]:activeWorkBoardId }, {
      source:'projects-board',
      ownedKeys:[PROJECT_BOARD_QUERY_KEY]
    });
  }
  function selectWorkBoard(boardId, options = {}){
    if (!projectBoardsEnabled()) return false;
    const value = String(boardId || '').trim();
    if (!(value === 'all' && workBoardPickerOffered() && (viewMode === 'list' || viewMode === 'map')) && !projectBoards().some((board) => String(board?.id || '') === value)) return false;
    if (activeWorkBoardId !== value) mobileStageChosen = false;
    activeWorkBoardId = value;
    listGrouping = value === 'all' ? 'board' : 'stage';
    syncProjectColumnChoices();
    rememberWorkBoardId(value);
    if (options.syncUrl !== false) syncWorkBoardToUrl(options.history || 'push');
    renderResults();
    renderManageViewPanel();
    updateCount();
    return true;
  }

  async function loadWorkBoards(options = {}){
    if (window.Portal.projectContentOnly) return;
    if (!projectBoardsEnabled()) { workBoards = []; workBoardsLoaded = false; return []; }
    const orgId = String(window.__APP?.userOrgId || '').trim();
    if (!orgId || !window.PlatformAPI?.work?.boards) return [];
    if (workBoardsLoaded && !options.refresh) return workBoards;
    if (workBoardsPromise && !options.refresh) return workBoardsPromise;
    // GP-528: while a dropped card is being committed, a poll or fm:* refresh would put it back where the server
    // still has it; the move reads the boards again itself once the server has answered.
    if (options.refresh && manualStageMoveInFlight) return workBoards;
    workBoardsPromise = window.PlatformAPI.work.boards(orgId, { includeCompleted:true, department_id:workDepartmentId }).then((result) => {
      if (options.refresh && manualStageMoveInFlight) return workBoards;
      if (!projectBoardsEnabled()) { workBoards = []; workBoardsLoaded = false; workBoardsSignature = ''; return []; }
      // GP-398 GP-403: the 120 s poll and the fm:* events re-read the boards; the same boards draw nothing.
      const signature = JSON.stringify([workDepartmentId, result?.department_context || {}, Array.isArray(result?.boards) ? result.boards : []]);
      if (options.refresh && workBoardsSignature === signature && workBoards.length) { workBoardsLoaded = true; return workBoards; }
      workBoardsSignature = signature;
      workDepartmentContext = result?.department_context || {};
      workBoards = Array.isArray(result?.boards) ? result.boards : [];
      listColumnsBoardKey = '';
      workBoardsLoaded = true;
      const routeBoardId = requestedWorkBoardId();
      const preferredBoardId = routeBoardId || activeWorkBoardId || rememberedWorkBoardId();
      const boardsByUsage = orderedWorkBoards();
      activeWorkBoardId = (preferredBoardId === 'all' && workBoardPickerOffered() && (viewMode === 'list' || viewMode === 'map')) || projectBoards().some((board) => String(board?.id || '') === preferredBoardId)
        ? preferredBoardId
        : String(boardsByUsage[0]?.id || '');
      // Only a board someone picks is remembered (selectWorkBoard); the default stays the board with the most projects.
      if (activeWorkBoardId && routeBoardId !== activeWorkBoardId) syncWorkBoardToUrl('replace');
      syncProjectColumnChoices();
      withBackgroundRender(!!options.refresh, () => {
        if (viewMode === 'tiles' && tileStageFilter !== 'all') applyQueryFilterSort();
        else if (viewMode === 'stages' || viewMode === 'list' || viewMode === 'map') renderResults();
      });
      renderManageViewPanel();
      updateCount();
      return workBoards;
    }).catch((error) => {
      console.warn('Work boards could not be loaded', error);
      workBoardsLoaded = true;
      workBoards = [];
      workBoardsSignature = '';
      return [];
    }).finally(() => { workBoardsPromise = null; });
    return workBoardsPromise;
  }
  function mountStageItems(list, items){
    if (!list) return;
    items = (Array.isArray(items) ? items : []).slice().sort((a,b) => compareProjects(a,b,stageSortKey,stageSortDir));
    if (!items.length){
      list.onscroll = null;
      list.innerHTML = `<div class="v-stage-empty"><i class="fas fa-layer-group"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_7eeed0d1bbc9e2","No projects here") ?? "No projects here")}</div>`;
      list.__stageMount = null;
      return;
    }
    const scrollAnchor = list.scrollTop > 0
      ? Array.from(list.querySelectorAll(':scope > .v-stage-card')).find((card) => card.offsetTop + card.offsetHeight > list.scrollTop)
      : null;
    const scrollAnchorOffset = scrollAnchor ? scrollAnchor.offsetTop - list.scrollTop : 0;
    const scrollAnchorId = String(scrollAnchor?.dataset.id || '');
    list.querySelector('.v-stage-empty')?.remove();
    let state = list.__stageMount;
    if (!state) {
      const more = document.createElement('div');
      more.className = 'v-stage-load';
      list.appendChild(more);
      state = { items:[], loaded:0, more };
      state.render = (loadAnotherPage = false) => {
        if (loadAnotherPage) state.loaded += STAGE_COLUMN_PAGE_SIZE;
        state.loaded = Math.min(Math.max(state.loaded, STAGE_COLUMN_PAGE_SIZE), state.items.length);
        const wanted = state.items.slice(0, state.loaded);
        const wantedIds = new Set(wanted.map((project) => String(project.id)));
        const existing = new Map(Array.from(list.querySelectorAll(':scope > .v-stage-card')).map((card) => [String(card.dataset.id || ''), card]));
        let cursor = list.firstElementChild;
        for (const project of wanted) {
          const id = String(project.id);
          const fresh = createStageCard(project);
          let card = existing.get(id);
          if (!card) card = fresh;
          else if (card.__stageSignature !== fresh.__stageSignature) {
            card.innerHTML = fresh.innerHTML;
            card.__stageSignature = fresh.__stageSignature;
          }
          card.__stageProject = project;
          if (card !== cursor) list.insertBefore(card, cursor || state.more);
          cursor = card.nextElementSibling;
        }
        for (const [id, card] of existing) if (!wantedIds.has(id)) card.remove();
        list.appendChild(state.more);
        if (state.loaded >= state.items.length) {
          state.more.classList.add('done');
          state.more.textContent = '';
        } else {
          state.more.classList.remove('done');
          state.more.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("projects","m_3d1029ead2296a",`${v0} of ${v1} loaded`,{v0,v1}) ?? `${v0} of ${v1} loaded`)(state.loaded,state.items.length);
        }
      };
      list.onscroll = () => {
        const remaining = list.scrollHeight - list.scrollTop - list.clientHeight;
        if (remaining <= STAGE_COLUMN_PREFETCH_PX && state.loaded < state.items.length) state.render(true);
      };
      list.__stageMount = state;
    }
    state.items = items;
    state.render(false);
    if (scrollAnchorId) {
      const currentAnchor = Array.from(list.querySelectorAll(':scope > .v-stage-card')).find((card) => String(card.dataset.id || '') === scrollAnchorId);
      if (currentAnchor) list.scrollTop = currentAnchor.offsetTop - scrollAnchorOffset;
    }
  }
  function reconcileMobileStageSwitcher(board, columns){
    const switcher = $('#vMobileStageSwitcher', panelEl);
    if (!switcher || !board) return;
    const available = columns.filter((column) => String(column?.id || ''));
    const current = available.find((column) => String(column.id) === activeMobileStageId);
    if (!current || (!mobileStageChosen && !current.items?.length)) {
      activeMobileStageId = String((available.find((column) => column.items?.length) || available[0])?.id || '');
    }
    const signature = JSON.stringify(available.map((column) => [String(column.id), column.title || '', column.color || '', column.items?.length || 0]));
    if (switcher.__stageSignature !== signature) {
      switcher.innerHTML = available.map((column) => {
        const id = String(column.id);
        const active = id === activeMobileStageId;
        return `<button type="button" class="v-mobile-stage-option" role="tab" aria-selected="${active}" tabindex="${active ? '0' : '-1'}" data-stage="${escapeHtml(id)}" style="--stage-color:${escapeHtml(column.color || '#667085')}"><span>${escapeHtml(column.title || (globalThis.PlatformLanguage?.text("projects","m_43f2c4d59757a1","Stage") ?? "Stage"))}</span><span class="v-mobile-stage-count">${Number(column.items?.length || 0)}</span></button>`;
      }).join('');
      switcher.__stageSignature = signature;
    }
    const options = () => Array.from(switcher.querySelectorAll('.v-mobile-stage-option'));
    const centers = () => {
      const left = switcher.getBoundingClientRect().left;
      return options().map((option) => switcher.scrollLeft + option.getBoundingClientRect().left - left + option.offsetWidth / 2 - switcher.clientWidth / 2);
    };
    const selectIndex = (index) => {
      const items = options();
      activeMobileStageId = String(items[index]?.dataset.stage || '');
      items.forEach((option, i) => {
        option.setAttribute('aria-selected', String(i === index));
        option.tabIndex = i === index ? 0 : -1;
      });
      switcher.parentElement.querySelectorAll('[data-stage-step]').forEach((button) => {
        button.disabled = Number(button.dataset.stageStep) < 0 ? index <= 0 : index >= items.length - 1;
      });
      board.querySelectorAll(':scope > .v-stage-col').forEach((column, i) => {
        column.classList.toggle('is-mobile-active', i === index);
        column.inert = isPhoneLayout() && i !== index;
      });
    };
    // The native label scroller is the sole position and animation clock for both tracks.
    const paint = () => {
      if (!switcher.clientWidth) {
        board.querySelectorAll(':scope > .v-stage-col').forEach(column => { column.inert = false; });
        return;
      }
      const stops = centers();
      let position = 0;
      for (let i = 0; i < stops.length - 1; i++) {
        if (switcher.scrollLeft >= stops[i]) position = i + Math.min(1, (switcher.scrollLeft - stops[i]) / Math.max(1, stops[i + 1] - stops[i]));
      }
      board.querySelectorAll(':scope > .v-stage-col').forEach((column, index) => {
        column.style.setProperty('--stage-offset', String(index - position));
      });
      selectIndex(Math.max(0, Math.min(stops.length - 1, Math.round(position))));
    };
    const goTo = (index, smooth = true) => {
      const stops = centers();
      if (stops[index] === undefined) return;
      switcher.__stopStageSettle?.();
      if (smooth) mobileStageChosen = true;
      switcher.scrollTo({ left:stops[index], behavior:smooth ? 'smooth' : 'instant' });
      if (!smooth) paint();
    };
    switcher.__carousel = { paint, goTo, centers };
    if (!switcher.__carouselBound) {
      switcher.__carouselBound = true;
      switcher.parentElement.querySelectorAll('[data-stage-step]').forEach((button) => {
        button.addEventListener('click', () => {
          const index = options().findIndex(option => option.dataset.stage === activeMobileStageId);
          switcher.__carousel.goTo(index + Number(button.dataset.stageStep));
        });
      });
      switcher.addEventListener('scroll', () => switcher.__carousel.paint(), { passive:true });
      switcher.addEventListener('touchstart', () => { mobileStageChosen = true; }, { passive:true });
      switcher.addEventListener('click', (event) => {
        const option = event.target.closest('.v-mobile-stage-option');
        if (option) switcher.__carousel.goTo(options().indexOf(option));
      });
      switcher.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const items = options();
        const index = items.indexOf(event.target.closest('.v-mobile-stage-option'));
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
        event.preventDefault();
        items[next]?.focus({ preventScroll:true });
        switcher.__carousel.goTo(next);
      });
      let start = null;
      let suppressClick = false;
      // After release the board eases from the finger's speed to its stage
      // (FM-540): a flick turns to the next stage in its direction however
      // short it was, a slow release turns once the stage moved far enough.
      let settle = null;
      const stopSettle = (keepSnapOff = false) => {
        if (!settle) return;
        cancelAnimationFrame(settle.frame);
        settle = null;
        if (!keepSnapOff) switcher.style.scrollSnapType = '';
      };
      switcher.__stopStageSettle = () => stopSettle();
      // One stage of board movement, in board px (the column plus its gap).
      const boardStep = () => Math.max(1, board.clientWidth - 4 + 14);
      // Times are the touch events' own, so a busy page handling them late
      // does not make a flick look like a finger that stopped.
      const eventTime = (event) => Number(event?.timeStamp) || performance.now();
      const fingerVelocity = (samples, now) => {
        const recent = samples.filter((sample) => now - sample.t <= STAGE_SWIPE_SAMPLE_MS);
        if (recent.length < 2) return 0;
        const first = recent[0];
        const last = recent[recent.length - 1];
        // The finger stopped before lifting: no flick.
        if (now - last.t > STAGE_SWIPE_SAMPLE_MS / 2) return 0;
        return (last.x - first.x) / Math.max(1, last.t - first.t);
      };
      const finish = (event) => {
        if (!start) return;
        const gesture = start;
        start = null;
        // A touch that caught a moving board and did not drag it still
        // brings it to rest on a stage.
        if (!gesture.horizontal && gesture.caught === null) return;
        const stops = switcher.__carousel.centers();
        const step = stops.length > 1 ? stops[1] - stops[0] : 0;
        if (!step) { switcher.style.scrollSnapType = ''; switcher.__carousel.goTo(0); return; }
        const from = switcher.scrollLeft;
        const position = (from - stops[0]) / step;
        const velocity = gesture.horizontal ? fingerVelocity(gesture.samples, eventTime(event)) : 0;
        const dx = gesture.samples[gesture.samples.length - 1].x - gesture.x;
        let target;
        if (!gesture.horizontal) target = gesture.caught;
        else if (Math.abs(velocity) >= STAGE_SWIPE_FLICK_VELOCITY && Math.abs(dx) >= STAGE_SWIPE_FLICK_MIN_PX) {
          // Finger moving left shows the next stage; a flick back toward
          // where it started lands back there.
          target = velocity < 0 ? Math.ceil(position - 0.02) : Math.floor(position + 0.02);
        } else {
          const moved = position - gesture.index;
          target = Math.abs(moved) >= 1 ? Math.round(position)
            : Math.abs(moved) >= STAGE_SWIPE_COMMIT_SHARE ? gesture.index + Math.sign(moved)
            : gesture.index;
        }
        target = Math.max(0, Math.min(stops.length - 1, target));
        mobileStageChosen = true;
        const to = stops[target];
        const distance = Math.abs(to - from) * boardStep() / step;
        if (distance < 1) {
          switcher.scrollLeft = to;
          switcher.style.scrollSnapType = '';
          switcher.__carousel.paint();
          return;
        }
        // A cubic ease-out starts at 3 * distance / duration: start at the
        // finger's speed, within limits that keep a slow release brisk.
        const duration = Math.max(160, Math.min(380, 3 * distance / Math.max(1.2, Math.abs(velocity))));
        const glide = { frame:0, startedAt:performance.now(), target };
        settle = glide;
        const frame = (now) => {
          if (settle !== glide) return;
          if (!switcher.isConnected) { settle = null; return; }
          const progress = Math.min(1, (now - glide.startedAt) / duration);
          switcher.scrollLeft = from + (to - from) * (1 - Math.pow(1 - progress, 3));
          switcher.__carousel.paint();
          if (progress < 1) glide.frame = requestAnimationFrame(frame);
          else stopSettle();
        };
        glide.frame = requestAnimationFrame(frame);
      };
      switcher.addEventListener('touchstart', () => stopSettle(), { passive:true });
      board.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1 || !isPhoneLayout()) return;
        // Stop an in-flight tap or release animation at its current, shared position.
        const caught = settle ? settle.target : null;
        stopSettle(true);
        switcher.scrollTo({ left:switcher.scrollLeft, behavior:'instant' });
        const stops = switcher.__carousel.centers();
        const step = stops.length > 1 ? stops[1] - stops[0] : 0;
        const index = step ? Math.max(0, Math.min(stops.length - 1, Math.round((switcher.scrollLeft - stops[0]) / step))) : 0;
        const x = event.touches[0].clientX;
        start = { x, y:event.touches[0].clientY, scroll:switcher.scrollLeft, index, caught, horizontal:false, samples:[{ t:eventTime(event), x }] };
        // Catching a moving board is not a tap on the card under the finger.
        suppressClick = caught !== null;
      }, { passive:true });
      board.addEventListener('touchmove', (event) => {
        if (!start || event.touches.length !== 1) return;
        const dx = event.touches[0].clientX - start.x;
        const dy = event.touches[0].clientY - start.y;
        if (!start.horizontal && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          if (start.caught !== null) finish(event);
          start = null;
          return;
        }
        if (!start.horizontal && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          start.horizontal = true;
          suppressClick = true;
          mobileStageChosen = true;
          switcher.style.scrollSnapType = 'none';
        }
        start.samples.push({ t:eventTime(event), x:event.touches[0].clientX });
        if (start.samples.length > 12) start.samples.shift();
        if (!start.horizontal) return;
        event.preventDefault();
        const stops = switcher.__carousel.centers();
        const step = stops.length > 1 ? stops[1] - stops[0] : 0;
        switcher.scrollLeft = start.scroll - dx * step / boardStep();
        switcher.__carousel.paint();
      }, { passive:false });
      board.addEventListener('touchend', finish, { passive:true });
      board.addEventListener('touchcancel', finish, { passive:true });
      board.addEventListener('click', (event) => {
        if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); suppressClick = false; }
      }, true);
      new ResizeObserver(() => {
        const index = options().findIndex(option => option.dataset.stage === activeMobileStageId);
        switcher.__carousel.goTo(Math.max(0, index), false);
      }).observe(switcher);
    }
    const initialIndex = available.findIndex(column => String(column.id) === activeMobileStageId);
    selectIndex(Math.max(0, initialIndex));
    if (switcher.clientWidth) {
      switcher.scrollTo({ left:centers()[Math.max(0, initialIndex)] || 0, behavior:'instant' });
      paint();
    }
  }
  function reconcileStageColumns(board, columns, workBoard = null){
    const wantedStages = new Set(columns.map((column) => String(column.id)));
    const existing = new Map(Array.from(board.querySelectorAll(':scope > .v-stage-col')).map((column) => [String(column.dataset.stage || ''), column]));
    let cursor = board.firstElementChild;
    for (const column of columns) {
      const stageId = String(column.id);
      let col = existing.get(stageId);
      if (!col) {
        col = document.createElement('section');
        col.className = 'v-stage-col';
        col.dataset.stage = stageId;
        col.innerHTML = `<div class="v-stage-head"><div class="v-stage-title-row"><div class="v-stage-title"><span class="v-stage-icon"><i class="fas fa-layer-group"></i></span><span data-stage-title></span></div><span class="v-stage-count"></span></div></div><div class="v-stage-list"></div>`;
      }
      col.style.setProperty('--stage-color', column.color || '#667085');
      if (!stageId.startsWith('__no_')) bindStageColumnDrop(col, stageId);
      const title = col.querySelector('[data-stage-title]');
      if (title && title.textContent !== column.title) title.textContent = column.title;
      const count = col.querySelector('.v-stage-count');
      if (count && count.textContent !== String(column.items.length)) count.textContent = String(column.items.length);
      mountStageItems(col.querySelector('.v-stage-list'), column.items);
      projectSelectionController()?.stageButton(col, stageActionInfo(column, workBoard));
      if (col !== cursor) board.insertBefore(col, cursor || null);
      cursor = col.nextElementSibling;
    }
    for (const [stageId, column] of existing) if (!wantedStages.has(stageId)) column.remove();
    reconcileMobileStageSwitcher(board, columns);
  }
  function renderWorkBoardSummary(selected, boardsByUsage){
      const summary = $('#vWorkBoardSummary', panelEl);
      if (summary && !workBoardSummaryOffered()) {
        // One board and at most one department: nothing to choose, so no picker.
        summary.__closeBoardMenu?.();
        summary.classList.remove('visible');
        if (summary.__boardSignature) { summary.innerHTML = ''; summary.__boardSignature = ''; headerFullWidth = 0; syncHeaderFit(); }
        return;
      }
      if (summary) {
        summary.classList.add('visible');
        const offerBoards = workBoardPickerOffered();
        const summarySignature = JSON.stringify([viewMode, offerBoards, activeWorkBoardId, workDepartmentId, workDepartmentContext, selected?.title || '', selected?.color || '', boardsByUsage.map((item) => [item.id, item.title, item.color, workBoardProjectCount(item)])]);
        if (summary.__boardSignature !== summarySignature) {
          summary.innerHTML = !offerBoards ? '' : `<button type="button" class="v-board-trigger" id="vWorkBoardTrigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="vWorkBoardMenu"><span class="v-board-trigger-label">${String(escapeHtml(activeWorkBoardId === 'all' ? (globalThis.PlatformLanguage?.text('projects','m_b66bef8d909043',"All boards") ?? "All boards") : (selected?.title || (globalThis.PlatformLanguage?.text("projects","m_48afb49c6f40c4","Board") ?? "Board"))))}</span><span class="v-board-trigger-icon" aria-hidden="true"><i class="fas fa-chevron-down"></i></span></button><div class="v-board-menu" id="vWorkBoardMenu" role="dialog" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_3588ddc91fd436","Switch work board") ?? "Switch work board")}" hidden>${String(workBoardMenuHtml(boardsByUsage, activeWorkBoardId))}</div>`;
          summary.__boardSignature = summarySignature;
          if (workDepartmentPickerOffered()) {
            // GP-495: its own style, as wide as the department it shows, never the board button's full width.
            const select = document.createElement('select'); select.className = 'v-dept-picker'; select.setAttribute('aria-label', workDepartmentContext.department_label || 'Department');
            for (const department of [{ id:'', label:'All available ' + (workDepartmentContext.departments_label || 'departments') }, ...(workDepartmentContext.departments || [])]) {
              const option = document.createElement('option'); option.value = department.id; option.textContent = department.label; option.selected = department.id === workDepartmentId; select.appendChild(option);
            }
            select.addEventListener('change', () => { workDepartmentId = select.value; loadWorkBoards({refresh:true}); });
            summary.prepend(select);
          }
          const trigger = $('#vWorkBoardTrigger', panelEl);
          const menu = $('#vWorkBoardMenu', panelEl);
          const unusedToggle = $('#vUnusedBoardsToggle', panelEl);
          const unusedList = $('#vUnusedBoardsList', panelEl);
          const visibleOptions = () => Array.from(menu?.querySelectorAll('.v-board-option') || []).filter((option) => !option.closest('[hidden]'));
          const closeMenu = () => { if (!menu) return; menu.hidden = true; trigger?.setAttribute('aria-expanded', 'false'); };
          const openMenu = () => { if (!menu) return; menu.hidden = false; trigger?.setAttribute('aria-expanded', 'true'); };
          trigger?.addEventListener('click', () => menu?.hidden ? openMenu() : closeMenu());
          trigger?.addEventListener('keydown', (event) => {
            if (!["ArrowDown", "Enter", ' '].includes(event.key)) return;
            event.preventDefault();
            openMenu();
            (visibleOptions().find((option) => option.classList.contains('active')) || visibleOptions()[0] || unusedToggle)?.focus();
          });
          unusedToggle?.addEventListener('click', () => {
            const expanded = unusedToggle.getAttribute('aria-expanded') !== 'true';
            unusedToggle.setAttribute('aria-expanded', String(expanded));
            if (unusedList) unusedList.hidden = !expanded;
          });
          menu?.querySelectorAll('.v-board-option').forEach((option) => option.addEventListener('click', () => {
            closeMenu();
            selectWorkBoard(option.dataset.boardId, { history:'push' });
          }));
          summary.__closeBoardMenu = closeMenu;
          summary.onkeydown = (event) => {
            if (event.key === "Escape") { closeMenu(); trigger?.focus(); return; }
            if (!["ArrowDown", "ArrowUp"].includes(event.key) || menu?.hidden) return;
            const options = visibleOptions();
            if (!options.length) return;
            const current = options.indexOf(document.activeElement);
            const next = event.key === "ArrowDown" ? (current + 1) % options.length : (current <= 0 ? options.length - 1 : current - 1);
            event.preventDefault();
            options[next]?.focus();
          };
          if (!summary.__boardOutsideHandler) {
            summary.__boardOutsideHandler = (event) => { if (!summary.contains(event.target)) summary.__closeBoardMenu?.(); };
            document.addEventListener('click', summary.__boardOutsideHandler, { passive:true });
          }
          // New names in the pickers: the header fits again or not (GP-495).
          headerFullWidth = 0;
          syncHeaderFit();
        }
      }
  }
  function selectedBoardColumns(selected){
      const visibleIds = new Set(filteredProjects.map(project => String(project.id)));
      return (Array.isArray(selected?.columns) ? selected.columns : []).map((column) => {
        const items = (Array.isArray(column.cards) ? column.cards : []).map((card) => {
          const project = lastProjectsById.get(String(card.project_id || '')) || {};
          return { ...card, ...project, board_field_values:card.board_field_values, board_field_errors:card.board_field_errors, id: card.project_id || project.id, plan_id:card.plan_id, stage_id:column.id, manual_stage_override:card.manual_stage_override === true, title: project.title || card.title, address: project.address || card.address };
        }).filter((project) => project.id && visibleIds.has(String(project.id)));
        return { id:column.id, title:column.title || (globalThis.PlatformLanguage?.text("projects","m_43f2c4d59757a1","Stage") ?? "Stage"), color:column.color || selected?.color || '#667085', items };
      });
  }
  function renderStagesView(){
    const results = $('#vResults', panelEl);
    if (!results) return;
    if (!results.querySelector('#vStagesBoard')) results.innerHTML = renderStagesShell();
    const board = $('#vStagesBoard', panelEl);
    if (!board) return;
    if (!workBoardsLoaded) {
      if (!board.children.length) board.innerHTML = `<div class="v-stage-empty"><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_69a7d7da023752","Loading boards") ?? "Loading boards")}</div>`;
      loadWorkBoards().catch(() => null);
      return;
    }
    board.querySelector(':scope > .v-stage-empty')?.remove();
    if (projectBoards().length) {
      const boardsByUsage = orderedWorkBoards();
      const selected = projectBoards().find((item) => String(item.id) === activeWorkBoardId) || boardsByUsage[0];
      activeWorkBoardId = String(selected?.id || '');
      renderWorkBoardSummary(selected, boardsByUsage);
      const columns = selectedBoardColumns(selected);
      reconcileStageColumns(board, columns, selected);
      updateCount();
      return;
    }
    reconcileStageColumns(board, stageColumnsForProjects(filteredProjects));
  }
  function getActiveSort(){
    if (viewMode === 'list' || viewMode === 'map') return { key:listSortKey, dir:listSortDir };
    if (viewMode === 'stages') return { key:stageSortKey, dir:stageSortDir };
    return { key:tileSortKey, dir:tileSortDir };
  }
  function setActiveSort(key, dirMaybe){
    if (viewMode === 'list' || viewMode === 'map'){
      if (listSortKey === key) listSortDir = dirMaybe || (listSortDir === 'asc' ? 'desc' : 'asc');
      else { listSortKey = key; listSortDir = dirMaybe || (key === 'created_at' ? 'desc' : 'asc'); }
    } else if (viewMode === 'stages') {
      if (stageSortKey === key) stageSortDir = dirMaybe || (stageSortDir === 'asc' ? 'desc' : 'asc');
      else { stageSortKey = key; stageSortDir = dirMaybe || (key === 'created_at' ? 'desc' : 'asc'); }
    } else {
      if (tileSortKey === key) tileSortDir = dirMaybe || (tileSortDir === 'asc' ? 'desc' : 'asc');
      else { tileSortKey = key; tileSortDir = dirMaybe || (key === 'created_at' ? 'desc' : 'asc'); }
    }
    syncSortDropdown();
    applyQueryFilterSort();
  }
  function sortableValue(p, key){
    if (key === 'created_at'){ const v = p.created_at || ''; const t = Date.parse(v); return isNaN(t) ? String(v) : t; }
    if (key === 'address') return normalizeStr(p.address || displayAddressPlain(p));
    if (key === 'resident') return normalizeStr(resolveResidentFields(p).name || '');
    if (key === 'status') return normalizeStr(statusLabel(p));
    const column = availableProjectColumns().find(column => column.key === key);
    if (column) {
      const value = projectColumnValue(p, key);
      if (value == null || value === '') return '';
      if (typeof value === 'number') return value;
      if (['date','datetime'].includes(column.type)) { const timestamp = Date.parse(value); if (Number.isFinite(timestamp)) return timestamp; }
      return normalizeStr(columnValueText(value));
    }
    return normalizeStr(p[key] || '');
  }
  function compareProjects(a,b,key,dir){
    const va=sortableValue(a,key), vb=sortableValue(b,key);
    const cmp=typeof va === 'number' && typeof vb === 'number' ? va-vb : String(va).localeCompare(String(vb));
    return dir === 'asc' ? cmp : -cmp;
  }
  function tileStageOptions(){
    const stages=new Map();
    for (const board of projectBoards()) for (const column of board.columns || []) {
      const id=String(column.id || '');
      if (id && !stages.has(id)) stages.set(id, String(column.title || (globalThis.PlatformLanguage?.text("projects","m_43f2c4d59757a1","Stage") ?? "Stage")));
    }
    if (!stages.size) for (const column of stageColumnsForProjects(allProjects)) stages.set(String(column.id), column.title);
    return stages;
  }
  function tileStageProjectIds(stageId){
    const ids=new Set();
    for (const board of projectBoards()) for (const column of board.columns || []) {
      if (String(column.id) !== stageId) continue;
      for (const card of column.cards || []) ids.add(String(card.project_id || card.project?.id || ''));
    }
    if (!workBoards.length) for (const column of stageColumnsForProjects(allProjects)) {
      if (String(column.id) === stageId) for (const project of column.items) ids.add(String(project.id));
    }
    return ids;
  }
  let projectSharing;
  let sharingClientPagination = false;
  const projectSharingView = () => projectSharing ||= window.FirstMateSharedList?.create('project');
  function sharedProjectRecords(){
    return (projectSharingView()?.incoming || []).map(item => ({id:projectSharing.id(item),address:item.data?.address || item.data?.title || (globalThis.PlatformLanguage?.text("projects","m_db7bc4ec19e30d","Shared project") ?? "Shared project"),title:item.data?.title || '',created_at:item.data?.created_at || '',_shared:item}));
  }
  function applyQueryFilterSort(){
    let arr = allProjects.slice();
    const sharing = projectSharingView();
    if (viewMode !== 'stages') arr.push(...sharedProjectRecords().filter(p => !reportSearchQuery.trim() || `${p.address} ${p.title}`.toLowerCase().includes(reportSearchQuery.trim().toLowerCase())));
    if (sharing) arr = arr.filter(p => sharing.matches(p));
    if (hideDrafts) arr = arr.filter((project) => project._shared || !isDraftProject(project));
    if (viewMode === 'tiles' && tileStageFilter !== 'all') {
      const ids=tileStageProjectIds(tileStageFilter);
      arr=arr.filter((project) => ids.has(String(project.id)));
    }
    const s = getActiveSort();
    arr.sort((a,b)=>compareProjects(a,b,s.key,s.dir));
    filteredProjects = arr;
    updateViewControls();
    if (sharingClientPagination && viewMode === 'tiles') {
      totalCount = arr.length; totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
      currentPage = Math.min(currentPage, totalPages);
    }
    renderResults();
    updateCount();
  }
  function visibleProjectPool(projects){
    const arr = Array.isArray(projects) ? projects.slice() : [];
    return hideDrafts ? arr.filter((project) => !isDraftProject(project)) : arr;
  }
  function sortedProjectIds(projects){
    const s = getActiveSort();
    return visibleProjectPool(projects).sort((a,b)=>compareProjects(a,b,s.key,s.dir)).map(projectStableKey);
  }
  function sameProjectOrder(a, b){
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function mergeProjectForRefresh(existing, incoming){
    if (!existing) return incoming;
    const merged = { ...existing, ...incoming };
    if (
      merged._linkedFullProject
      && hasCustomerVisibleReport(incoming)
      && !hasCustomerVisibleReport(merged._linkedFullProject)
    ) {
      delete merged._linkedFullProject;
    }
    const sameMeasurementRevision = incoming._measurementRevision && incoming._measurementRevision === existing._measurementRevision;
    if (incoming._measurementRevision && !sameMeasurementRevision) {
      merged._detailHydrated = false;
      delete merged._linkedFullProject;
    }
    if (existing._detailHydrated && sameMeasurementRevision) {
      merged._detailHydrated = true;
      const keepIfIncomingBlank = (key) => {
        if (incoming?.[key] == null || String(incoming[key]).trim() === '') merged[key] = existing[key];
      };
      ['resident', 'resident_email', 'resident_phone', 'issuer', 'issuer_email', 'summary_url', 'xml_url', 'report_url', 'pdf_url'].forEach(keepIfIncomingBlank);
      if ((!Array.isArray(incoming?.pins) || !incoming.pins.length) && Array.isArray(existing.pins)) merged.pins = existing.pins;
      if ((!Array.isArray(incoming?.cc_emails) || !incoming.cc_emails.length) && Array.isArray(existing.cc_emails)) merged.cc_emails = existing.cc_emails;
      if ((!Array.isArray(incoming?.thumbnail_candidates) || !incoming.thumbnail_candidates.length) && Array.isArray(existing.thumbnail_candidates)) {
        merged.thumbnail_candidates = existing.thumbnail_candidates;
        merged.thumbnail = existing.thumbnail || merged.thumbnail || null;
      }
    }
    return normalizeProjectRecord(merged);
  }
  function pruneOptimisticProjectUpdates(){
    const now = Date.now();
    for (const [id, entry] of _optimisticProjectUpdates.entries()) {
      if (!entry || Number(entry.expiresAt || 0) <= now) _optimisticProjectUpdates.delete(id);
    }
  }
  function rememberOptimisticProjectUpdate(project){
    const normalized = normalizeProjectRecord(project);
    if (!normalized?.id) return null;
    const measurement = normalized.measurement_project || normalized.measurement || {};
    if (!String(normalized.created_at || '').trim()) {
      normalized.created_at = String(measurement.submitted_at || normalized.updated_at || new Date().toISOString()).trim();
    }
    if (!String(normalized.submitted_at || '').trim()) {
      normalized.submitted_at = String(measurement.submitted_at || normalized.created_at || new Date().toISOString()).trim();
    }
    const id = String(normalized.id);
    _optimisticProjectUpdates.set(id, {
      project: normalized,
      expiresAt: Date.now() + OPTIMISTIC_PROJECT_UPDATE_TTL_MS
    });
    return normalized;
  }
  function applyOptimisticProjectUpdates(projects){
    pruneOptimisticProjectUpdates();
    if (!_optimisticProjectUpdates.size) return projects;
    const seen = new Set();
    const merged = (Array.isArray(projects) ? projects : []).map((project) => {
      const id = String(project?.id || '');
      const entry = id ? _optimisticProjectUpdates.get(id) : null;
      if (!entry) return project;
      seen.add(id);
      return mergeProjectForRefresh(project, entry.project);
    });
    for (const [id, entry] of _optimisticProjectUpdates.entries()) {
      if (!seen.has(id)) merged.unshift(entry.project);
    }
    return dedupeProjects(merged);
  }
  function updateCount(){
    const el = $('#vCount', panelEl);
    if (!el) return;
    if (projectBoardsEnabled() && (viewMode === 'stages' || ((viewMode === 'list' || viewMode === 'map') && projectBoards().length && !filteredProjects.some(p=>p._shared) && projectSharingView()?.mode !== 'received'))) {
      const selected = projectBoards().find((board) => String(board?.id || '') === activeWorkBoardId);
      const visibleIds = new Set(filteredProjects.map((project) => String(project.id)));
      const selectedCount = activeWorkBoardId === 'all' ? filteredProjects.length : selected ? new Set(selectedBoardColumns(selected).flatMap((column) => column.items).map((project) => String(project.id)).filter((id) => visibleIds.has(id))).size : 0;
      const total = totalUnfilteredCount || totalCount || filteredProjects.length || allProjects.length;
      el.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("projects","m_083f86b59b7e4c",`${v0} / ${v1} projects`,{v0,v1}) ?? `${v0} / ${v1} projects`)(selectedCount,total);
      return;
    }
    if (totalCount > 0 && totalPages > 1){
      const start = (currentPage - 1) * PAGE_SIZE + 1;
      const end = Math.min(currentPage * PAGE_SIZE, totalCount);
      el.textContent = ((v0,v1,v2) => globalThis.PlatformLanguage?.text("projects","m_43e3b1a1d65dbe",`${v0}–${v1} of ${v2}`,{v0,v1,v2}) ?? `${v0}–${v1} of ${v2}`)(start,end,totalCount);
    } else {
      const a = allProjects.length + (viewMode==='stages' ? 0 : sharedProjectRecords().length);
      const f = filteredProjects.length;
      el.textContent = (a === f) ? `${a} project${a===1?'':'s'}` : `${f} of ${a}`;
    }
  }
  function renderPagination(){
    const el = $('#vPagination', panelEl);
    if (!el) return;
    if (viewMode === 'map' || (projectBoardsEnabled() && (viewMode === 'stages' || viewMode === 'list' || tileStageFilter !== 'all'))){ el.innerHTML = ''; return; }
    if (totalPages <= 1){ el.innerHTML = ''; return; }
    const btns = [];
    btns.push(`<div class="v-pgbtn${currentPage <= 1 ? ' disabled':''}" data-pg="prev"><i class="fas fa-chevron-left"></i></div>`);
    const maxVisible = 7;
    let pages = [];
    if (totalPages <= maxVisible){ for (let i = 1; i <= totalPages; i++) pages.push(i); }
    else {
      pages.push(1);
      let start = Math.max(2, currentPage - 2);
      let end = Math.min(totalPages - 1, currentPage + 2);
      if (currentPage <= 3) end = Math.min(totalPages - 1, 5);
      if (currentPage >= totalPages - 2) start = Math.max(2, totalPages - 4);
      if (start > 2) pages.push('\u2026');
      for (let i = start; i <= end; i++) pages.push(i);
      if (end < totalPages - 1) pages.push('\u2026');
      pages.push(totalPages);
    }
    for (const pg of pages){
      if (pg === '\u2026') btns.push(`<span class="v-pginfo">\u2026</span>`);
      else btns.push(`<div class="v-pgbtn${pg === currentPage ? ' active':''}" data-pg="${pg}">${pg}</div>`);
    }
    btns.push(`<div class="v-pgbtn${currentPage >= totalPages ? ' disabled':''}" data-pg="next"><i class="fas fa-chevron-right"></i></div>`);
    el.innerHTML = btns.join('');
    el.querySelectorAll('.v-pgbtn').forEach(btn => {
      btn.addEventListener('click', ()=>{
        const v = btn.getAttribute('data-pg');
        if (!v) return;
        let newPage = currentPage;
        if (v === 'prev') newPage = currentPage - 1;
        else if (v === 'next') newPage = currentPage + 1;
        else newPage = parseInt(v, 10);
        if (isNaN(newPage) || newPage < 1 || newPage > totalPages || newPage === currentPage) return;
        currentPage = newPage;
        fetchProjects(true);
      });
    });
  }
  function updateOpenModalFromLatest(projects){
    if (!modalOpen || !panelEl || !currentModalId) return;
    const p = lastProjectsById.get(String(currentModalId));
    if (!p) return;
    const g = projectStatusGroup(p);
    if (g !== currentModalGroup){ openModal(p); return; }
    const statusEl = $('#vmStatus', panelEl);
      if (statusEl){
        if (g === 'ready'){ statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_c465169ea6d99b","READY") ?? "READY"); statusEl.style.color = '#34a853'; }
        else if (g === 'queued'){ statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_1bcd4e4b834c5f","PROCESSING") ?? "PROCESSING"); statusEl.style.color = '#fbbc04'; }
        else if (g === 'rejected'){ statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_dbcc5bc92eb962","REJECTED") ?? "REJECTED"); statusEl.style.color = '#d93025'; }
        else if (g === 'cancelled'){ statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_2fdae33d099b84","CANCELLED") ?? "CANCELLED"); statusEl.style.color = '#5f6368'; }
        else if (g === 'draft'){ statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_c5801d3bbab0ce","DRAFT") ?? "DRAFT"); statusEl.style.color = '#667085'; }
        else if (g === 'project'){ statusEl.textContent = ''; statusEl.style.color = '#5f6368'; }
        else { statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_1bcd4e4b834c5f","PROCESSING") ?? "PROCESSING"); statusEl.style.color = '#fbbc04'; }
      }
  }
  function requestedViewMode(route){
    try {
      const mode = (route || window.Portal?.navigation?.read?.())?.[PROJECT_VIEW_QUERY_KEY] || new URLSearchParams(window.location.search || '').get(PROJECT_VIEW_QUERY_KEY);
      return VIEW_MODES.has(mode) && !pinnedOutViewModes().has(mode) ? mode : '';
    } catch (error) { return ''; }
  }
  function viewStorageKey(){
    return `${PROJECT_VIEW_STORAGE_PREFIX}:${String(window.__APP?.userOrgId || 'default')}:${String(window.__APP?.userId || window.Portal?.currentUser?.id || 'me')}`;
  }
  function rememberedViewMode(){
    try { const mode = String(localStorage.getItem(viewStorageKey()) || ''); return VIEW_MODES.has(mode) && !pinnedOutViewModes().has(mode) ? mode : ''; }
    catch (error) { return ''; }
  }
  function rememberViewMode(mode){
    if (!VIEW_MODES.has(mode) || standaloneViewMode()) return;
    try { localStorage.setItem(viewStorageKey(), mode); } catch (error) {}
  }
  // My Projects' "Open on the map" app option (map_first, App experience) puts the map first and opens on it.
  function appOption(key){
    const entitlements = window.Portal?.currentUser?.appEntitlements;
    const app = Array.isArray(entitlements) ? entitlements.find((entry) => entry?.id === 'portal.viewer') : null;
    return app?.option_values?.[key] === true;
  }
  function mapFirst(){ return appOption('map_first') && mapViewEnabled(); }
  function defaultViewMode(){
    const alone = standaloneViewMode();
    if (alone && viewAvailable(alone)) return alone;
    const out = pinnedOutViewModes();
    const preferred = mapFirst() ? 'map' : (stagesViewEnabled() ? 'stages' : 'tiles');
    return out.has(preferred) ? (VIEW_FALLBACK_ORDER.find((mode) => viewAvailable(mode) && !out.has(mode)) || preferred) : preferred;
  }
  // The title names the pinned view while it stands alone.
  function syncViewTitle(){
    const title = $('.v-title', panelEl);
    const heading = title?.querySelector('h1');
    if (!heading) return;
    const alone = standaloneViewMode();
    const subview = alone ? window.FirstMateLeftColumnPins?.subviewByKey?.(`${VIEWER_APP_ID}:${alone}`) : null;
    const text = subview?.label || (globalThis.PlatformLanguage?.text("projects","m_1a8d3340c06415","My Projects") ?? "My Projects");
    const icon = `fas ${subview?.icon || 'fa-folder-open'}`;
    if (heading.textContent !== text) heading.textContent = text;
    const iconEl = title.querySelector(':scope > i');
    if (iconEl && iconEl.className !== icon) iconEl.className = icon;
  }
  // The pins changed, or the route opened or left a pinned view.
  function applyPinnedViews(){
    if (!panelEl) return;
    syncViewTitle();
    // The route's view stays (a view unpinned while on screen); a pinned-out one gives way.
    const next = standaloneViewMode() || requestedViewMode() || normalizeViewMode(viewModeChosen ? (chosenViewMode || viewMode) : defaultViewMode());
    if (next !== viewMode) setView(next, { followDefault:true, history:'replace' });
    else updateViewControls();
  }
  const VIEW_BUTTON_ORDER = ['vViewStages', 'vViewList', 'vViewTiles', 'vViewMap'];
  const MAP_FIRST_BUTTON_ORDER = ['vViewMap', 'vViewStages', 'vViewTiles', 'vViewList'];
  // The switch's order: the person's own (dragged in More apps, GP-474), else Map first with map_first.
  function viewButtonOrder(){
    const base = mapFirst() ? MAP_FIRST_BUTTON_ORDER : VIEW_BUTTON_ORDER;
    const pins = window.FirstMateLeftColumnPins;
    return pins?.orderSubviews ? pins.orderSubviews(VIEWER_APP_ID, base, (id) => Object.keys(VIEW_OPTION_BUTTON_IDS).find((key) => VIEW_OPTION_BUTTON_IDS[key] === id)) : base;
  }
  function orderViewButtons(){
    const group = $('.v-view-switch', panelEl);
    if (!group) return;
    for (const id of viewButtonOrder()) {
      const button = group.querySelector('#' + id);
      if (button) group.appendChild(button);
    }
  }
  function syncViewModeToUrl(options = {}){
    window.Portal?.routeState?.set?.({ [PROJECT_VIEW_QUERY_KEY]: viewMode }, {
      history:options.history || 'replace',
      source:options.source || 'projects-view'
    });
  }
  function enforceDraftsHidden(){
    hideDrafts = true;
  }
  // GP-398 GP-403: the poll and fm:* events call this; the same content is not drawn again, so an open phone dropdown
  // (.v-dd-list) and the focused control survive. docs/architecture/incremental-refresh.md
  function renderManageViewPanel(){
    const panel=$('#vManageViewPanel',panelEl);
    if (!panel) return;
    const html = manageViewPanelHtml();
    const phone = isPhoneViewport();
    const signature = `${phone}|${html}`;
    if (panel.__manageSignature === signature) return;
    if (!html) panel.hidden = true;
    panel.innerHTML = html;
    if (html && phone) enhanceManageViewSheet(panel);
    panel.__manageSignature = signature;
  }
  // On a phone Manage view is a bottom sheet: a close button, and each choice is our own
  // dropdown (a button that opens its options in the sheet) in place of a native select.
  // The select stays in the sheet, hidden, and a choice sets it and sends its change event,
  // so the sheet's existing change handling does the work.
  function enhanceManageViewSheet(panel){
    const closeLabel = (globalThis.PlatformLanguage?.htmlText("projects","projects_manage_view_close","Close") ?? "Close");
    panel.querySelector('.v-manage-title')?.insertAdjacentHTML('beforeend', `<button type="button" class="v-manage-close" data-v-manage-close aria-label="${closeLabel}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`);
    panel.querySelectorAll('select').forEach((select, index) => {
      if (select.dataset.vDropdown) return;
      select.dataset.vDropdown = 'native';
      select.classList.add('v-dd-native');
      select.tabIndex = -1;
      select.setAttribute('aria-hidden', 'true');
      const listId = `vManageDropdown${index}`;
      const label = select.getAttribute('aria-label') || select.closest('label')?.firstChild?.textContent?.trim() || '';
      const options = Array.from(select.options);
      const current = options.find((option) => option.selected) || options[0];
      const wrap = document.createElement('div');
      wrap.className = 'v-dd';
      wrap.innerHTML = `<button type="button" class="v-dd-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="${listId}"${label ? ` aria-label="${escapeHtml(label)}: ${escapeHtml(current?.textContent || '')}"` : ''}><span class="v-dd-value">${escapeHtml(current?.textContent || '')}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button><div class="v-dd-list" id="${listId}" role="listbox"${label ? ` aria-label="${escapeHtml(label)}"` : ''} hidden>${options.map((option) => `<button type="button" class="v-dd-option" role="option" data-value="${escapeHtml(option.value)}" aria-selected="${option === current}"><span>${escapeHtml(option.textContent || '')}</span><i class="fas fa-check" aria-hidden="true"></i></button>`).join('')}</div>`;
      select.insertAdjacentElement('afterend', wrap);
      const trigger = wrap.querySelector('.v-dd-trigger');
      const list = wrap.querySelector('.v-dd-list');
      const setOpen = (open) => {
        list.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        if (open) (list.querySelector('[aria-selected="true"]') || list.querySelector('.v-dd-option'))?.focus();
      };
      trigger.addEventListener('click', (event) => {
        event.stopPropagation();
        // One open at a time.
        panel.querySelectorAll('.v-dd-trigger[aria-expanded="true"]').forEach((other) => { if (other !== trigger) { other.setAttribute('aria-expanded', 'false'); other.nextElementSibling.hidden = true; } });
        setOpen(list.hidden);
      });
      list.addEventListener('click', (event) => {
        const option = event.target.closest('.v-dd-option');
        if (!option) return;
        // The change re-renders the sheet; the click must not reach the outside-click close.
        event.stopPropagation();
        setOpen(false);
        if (select.value === option.dataset.value) { trigger.focus(); return; }
        select.value = option.dataset.value;
        select.dispatchEvent(new Event('change', { bubbles:true }));
        panel.querySelector(`.v-dd-trigger[aria-controls="${listId}"]`)?.focus();
      });
      list.addEventListener('keydown', (event) => {
        const items = Array.from(list.querySelectorAll('.v-dd-option'));
        const at = items.indexOf(document.activeElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        } else if (event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
          trigger.focus();
        }
      });
    });
  }
  function manageViewPanelHtml(){
    if (!projectBoardsEnabled()) return '';
    syncProjectColumnChoices();
    const sharingFields = projectSharingView()?.fields() || '';
    if (viewMode === 'list') {
      return `<div class="v-manage-title">${(globalThis.PlatformLanguage?.htmlText("projects","m_f7db06bcf62c85","List columns") ?? "List columns")}</div><div class="v-manage-columns">${availableProjectColumns().map((column) => `<label><input type="checkbox" data-list-column="${escapeHtml(column.key)}" ${listVisibleColumns.has(column.key) ? 'checked' : ''}><span>${escapeHtml(column.label)}</span></label>`).join('')}</div><div class="v-manage-note">${(globalThis.PlatformLanguage?.htmlText("projects","m_0989a5be2bc0a3","Click a column heading to sort the list.") ?? "Click a column heading to sort the list.")}</div>${sharingFields}`;
    }
    if (viewMode === 'map') {
      const mapSort=getActiveSort();
      return `<div class="v-manage-title">${(globalThis.PlatformLanguage?.htmlText("projects","m_c5b289c72361c1","Map view") ?? "Map view")}<i class="fas fa-circle-info v-manage-info" tabindex="0" role="img" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_05a97c3490fbb9","Pins are coloured by stage, or by board when all boards are shown. Use the chips above the map's list to show only some stages.") ?? "Pins are coloured by stage, or by board when all boards are shown. Use the chips above the map's list to show only some stages.")}" data-fm-tooltip="${(globalThis.PlatformLanguage?.htmlText("projects","m_05a97c3490fbb9","Pins are coloured by stage, or by board when all boards are shown. Use the chips above the map's list to show only some stages.") ?? "Pins are coloured by stage, or by board when all boards are shown. Use the chips above the map's list to show only some stages.")}"></i></div><label class="v-manage-field">${(globalThis.PlatformLanguage?.htmlText("projects","m_63261a6895811f","List order") ?? "List order")}<select id="vManageSortKey">${[{key:'created_at',label:(globalThis.PlatformLanguage?.htmlText("projects","m_db1fe336bd1deb","Project created date") ?? "Project created date")}, ...LIST_COLUMNS].map(column => `<option value="${escapeHtml(column.key)}" ${mapSort.key===column.key?'selected':''}>${escapeHtml(column.label)}</option>`).join('')}</select></label><button type="button" class="v-btn" id="vManageSortDirection" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_82049078ca088b","Switch sort direction") ?? "Switch sort direction")}"><i class="fas fa-arrow-${mapSort.dir==='asc'?'up':'down'}"></i><span>${mapSort.dir==='asc'?(globalThis.PlatformLanguage?.htmlText('projects','m_2a925f101cbd18',"Ascending") ?? "Ascending"):(globalThis.PlatformLanguage?.htmlText('projects','m_760cf1fac61b3d',"Descending") ?? "Descending")}</span></button>${sharingFields}`;
    }
    const sort=getActiveSort();
    const sortColumns = viewMode === 'stages' ? availableProjectColumns() : [{key:'created_at',get label(){ return (globalThis.PlatformLanguage?.text("projects","m_db1fe336bd1deb","Project created date") ?? "Project created date"); }}, ...LIST_COLUMNS];
    const sorting=`<label class="v-manage-field">${(globalThis.PlatformLanguage?.htmlText("projects","m_a4101be3c706f6","Order by") ?? "Order by")}<select id="vManageSortKey">${sortColumns.map(column => `<option value="${escapeHtml(column.key)}" ${sort.key===column.key?'selected':''}>${escapeHtml(column.label)}</option>`).join('')}</select></label><button type="button" class="v-btn" id="vManageSortDirection" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_82049078ca088b","Switch sort direction") ?? "Switch sort direction")}"><i class="fas fa-arrow-${sort.dir==='asc'?'up':'down'}"></i><span>${sort.dir==='asc'?(globalThis.PlatformLanguage?.htmlText('projects','m_2a925f101cbd18',"Ascending") ?? "Ascending"):(globalThis.PlatformLanguage?.htmlText('projects','m_760cf1fac61b3d',"Descending") ?? "Descending")}</span></button>`;
    const stages=tileStageOptions();
    const filtering=viewMode==='tiles' ? `<label class="v-manage-field">${(globalThis.PlatformLanguage?.htmlText("projects","m_43f2c4d59757a1","Stage") ?? "Stage")}<select id="vManageStageFilter"><option value="all">${(globalThis.PlatformLanguage?.htmlText("projects","m_529b6356416c11","All stages") ?? "All stages")}</option>${Array.from(stages,([id,title])=>`<option value="${escapeHtml(id)}" ${tileStageFilter===id?'selected':''}>${escapeHtml(title)}</option>`).join('')}</select></label>` : '';
    return `<div class="v-manage-title">${((v0) => globalThis.PlatformLanguage?.htmlText("projects","m_da6a380b934274",`${v0} view`,{v0}) ?? `${v0} view`)(viewMode==='stages'?(globalThis.PlatformLanguage?.htmlText('projects','m_aac16f05678935',"Stages") ?? "Stages"):(globalThis.PlatformLanguage?.htmlText('projects','m_3221d12ca792a6',"Tiles") ?? "Tiles"))}</div>${filtering}${sorting}${sharingFields}${viewMode==='stages' && projectSharingView()?.incoming.length?`<div class="v-manage-note">${(globalThis.PlatformLanguage?.htmlText("projects","m_ea9c70855946ea","Stages show our workflow. To browse received projects, select only Projects shared with us.") ?? "Stages show our workflow. To browse received projects, select only Projects shared with us.")}</div>`:''}`;
  }
  // The header slot's context: its items' conditions read these (Stages and Map follow their features, Manage view
  // follows project boards), and the view switch's handler state is the view shown.
  function headerSlotContext(){
    return { projects:{ stages_view:stagesViewEnabled(), map_view:mapViewEnabled(), boards:projectBoardsEnabled(), view:viewMode } };
  }
  const VIEW_OPTION_BUTTON_IDS = { stages:'vViewStages', list:'vViewList', tiles:'vViewTiles', map:'vViewMap' };
  // Handlers of the slot's items (declared in public/v1/platform/slots/handlers.ts). attributes() keeps today's ids,
  // which the viewer's CSS and tests use; the Manage view panel lives in the button's wrap, as before.
  function registerHeaderSlotHandlers(){
    const slots = window.AppSlots;
    if (!slots || registerHeaderSlotHandlers.done === slots) return;
    registerHeaderSlotHandlers.done = slots;
    slots.handler('projects.set_view', {
      run:(ctx, item, event, option)=>{ if (option) setView(option.id, { history:'push', source:'projects-view', remember:true }); },
      state:()=>({ value:viewMode, order:viewButtonOrder().map((id) => Object.keys(VIEW_OPTION_BUTTON_IDS).find((key) => VIEW_OPTION_BUTTON_IDS[key] === id)) }),
      attributes:(ctx, item, option)=>(option ? { id:VIEW_OPTION_BUTTON_IDS[option.id] || null } : {})
    });
    slots.handler('projects.manage_view', {
      run:()=>manageToggle?.(),
      attributes:()=>{
        const panel = $('#vManageViewPanel', panelEl);
        return { id:'vManageView', 'aria-expanded':panel && !panel.hidden ? 'true' : 'false', 'aria-controls':'vManageViewPanel' };
      },
      mounted:(wrap)=>{ const panel = panelEl?.querySelector('#vManageViewPanel') || managePanelParked; if (panel && panel.parentElement !== wrap) wrap.appendChild(panel); }
    });
  }
  // The Manage view panel while its button is not drawn (project boards off): kept, with its listeners, for when it is.
  let managePanelParked = null;
  // Puts the header slot where the hand-drawn buttons are, once AppSlots has the slot's data; the markup it draws is
  // the same (legacy classes and ids), so nothing on screen changes. Without AppSlots (a stub page) the buttons stay.
  function mountHeaderSlot(){
    const legacy = $('.v-head > .v-actions', panelEl);
    if (!legacy || legacy.tagName === 'APP-SLOT' || !window.AppSlots?.has?.('projects.header.end')) return false;
    registerHeaderSlotHandlers();
    const slot = document.createElement('app-slot');
    managePanelParked = $('#vManageViewPanel', panelEl);
    managePanelParked?.remove();
    legacy.replaceWith(slot);
    headerSlot?.destroy();
    headerSlot = window.AppSlots.mount(slot, 'projects.header.end', { context:headerSlotContext() });
    return true;
  }
  function updateLegacyViewControls(){
    const bT = $('#vViewTiles', panelEl); const bL = $('#vViewList', panelEl); const bS = $('#vViewStages', panelEl); const bM = $('#vViewMap', panelEl);
    orderViewButtons();
    if (bT) { bT.hidden = false; bT.disabled = false; bT.classList.toggle('active', viewMode === 'tiles'); }
    if (bM) { bM.hidden = !mapViewEnabled(); bM.classList.toggle('active', viewMode === 'map'); }
    if (bL) { bL.hidden = false; bL.disabled = false; bL.classList.toggle('active', viewMode === 'list'); }
    if (bS) {
      bS.hidden = !stagesViewEnabled();
      bS.classList.toggle('active', viewMode === 'stages');
    }
    const out = pinnedOutViewModes();
    Object.entries(VIEW_OPTION_BUTTON_IDS).forEach(([mode, id]) => { const button = $('#' + id, panelEl); if (button && out.has(mode)) button.hidden = true; });
    const viewSwitch = $('.v-view-switch', panelEl);
    if (viewSwitch) viewSwitch.hidden = !!standaloneViewMode();
    const manageWrap = $('#vManageViewWrap', panelEl);
    if (manageWrap) manageWrap.hidden = !projectBoardsEnabled();
  }
  function updateViewControls(){
    syncViewTitle();
    if (headerSlot) headerSlot.update(headerSlotContext());
    else updateLegacyViewControls();
    const boardSummary = $('#vWorkBoardSummary', panelEl);
    if (boardSummary) boardSummary.classList.toggle('visible', projectBoardsEnabled() && (viewMode === 'stages' || viewMode === 'list' || viewMode === 'map') && workBoardsLoaded && workBoardSummaryOffered());
    syncMapBleed();
    renderManageViewPanel();
  }
  // The Map is the background of the whole content area (desktop and phone); the
  // header floats over it. --pm-top tells the map how much of its top the header covers.
  let chromeObserver = null;
  function syncMapBleed(){
    if (!panelEl) return;
    const map = viewMode === 'map';
    panelEl.classList.toggle('v-map-bleed', map);
    const wrap = $('.v-wrap', panelEl);
    const chrome = $('.v-chrome', panelEl);
    if (!wrap || !chrome) return;
    wrap.classList.toggle('is-map', map);
    const measure = () => {
      syncHeaderFit();
      if (!wrap.classList.contains('is-map')) { wrap.style.removeProperty('--pm-top'); return; }
      wrap.style.setProperty('--pm-top', `${Math.round(chrome.offsetTop + chrome.offsetHeight)}px`);
    };
    measure();
    if (!chromeObserver && typeof ResizeObserver === 'function') {
      chromeObserver = new ResizeObserver(measure);
      chromeObserver.observe(chrome);
    }
    syncCompactTooltips();
  }
  // GP-495: the desktop Map header is one row. When its controls are wider than the row (long board and department
  // names), the view buttons and Manage view become icons (v-chrome-tight); they get their names back once the row is
  // as wide as the controls needed with names. Reads layout, then writes only a change.
  let headerFullWidth = 0;
  function syncHeaderFit(){
    const wrap = panelEl && $('.v-wrap', panelEl);
    const chrome = wrap && $('.v-chrome', wrap);
    if (!chrome) return;
    const tight = wrap.classList.contains('v-chrome-tight');
    if (!wrap.classList.contains('is-map')) {
      headerFullWidth = 0;
      if (tight) { wrap.classList.remove('v-chrome-tight'); syncCompactTooltips(); }
      return;
    }
    const room = chrome.clientWidth;
    if (!tight) {
      const need = chrome.scrollWidth;
      if (need <= room + 1) return;
      headerFullWidth = need;
      wrap.classList.add('v-chrome-tight');
      syncCompactTooltips();
    } else if (!headerFullWidth || room >= headerFullWidth) {
      wrap.classList.remove('v-chrome-tight');
      syncCompactTooltips();
      syncHeaderFit();
    }
  }
  // When the view buttons and Manage view are icons (a phone, or an app with too little room),
  // their names become tooltips.
  function syncCompactTooltips(){
    panelEl?.querySelectorAll('.v-view-switch .v-btn, #vManageView').forEach((button) => {
      const label = button.querySelector('.btn-label');
      const compact = !!label && getComputedStyle(label).display === 'none';
      if (compact) button.setAttribute('data-fm-tooltip', button.getAttribute('aria-label') || '');
      else button.removeAttribute('data-fm-tooltip');
    });
  }
  // The app's width changes with the window, a docked window beside it or the sidebar.
  let layoutObserver = null;
  function observeAppLayout(){
    layoutObserver?.disconnect(); layoutObserver = null;
    const host = panelEl?.querySelector('.v-app');
    if (!host || typeof ResizeObserver !== 'function') return;
    let phone = null;
    layoutObserver = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect?.width || 0;
      if (!width) return;
      syncCompactTooltips();
      const next = width <= PHONE_LAYOUT_MAX;
      if (phone === null) { phone = next; return; }
      if (next === phone) return;
      phone = next;
      // List and Tiles are rendered for the phone or the desktop layout; crossing the breakpoint redraws them.
      if (viewMode === 'list' || viewMode === 'tiles') renderResults();
      else if (viewMode === 'stages') $('#vMobileStageSwitcher', panelEl)?.__carousel?.paint();
    });
    layoutObserver.observe(host);
  }
  function setView(mode, options = {}){
    const previousMode = viewMode;
    if (!options.followDefault) { viewModeChosen = true; if (VIEW_MODES.has(mode)) chosenViewMode = mode; }
    if (options.remember) rememberViewMode(mode);
    if (!projectBoardsEnabled()) tileStageFilter = 'all';
    viewMode = normalizeViewMode(mode);
    if (viewMode === 'stages' && activeWorkBoardId === 'all') {
      activeWorkBoardId = String(orderedWorkBoards()[0]?.id || '');
      listGrouping = 'stage';
    }
    loadWorkBoards().catch(() => null);
    if (options.syncUrl !== false && !window.Portal?.navigation?.applying) syncViewModeToUrl(options);
    updateViewControls();
    syncSortDropdown();
    if (previousMode !== viewMode && (((previousMode === 'tiles') !== (viewMode === 'tiles')) || loadsEveryProject(previousMode) !== loadsEveryProject(viewMode))) {
      currentPage = 1;
      fetchProjects(true);
      return;
    }
    applyQueryFilterSort();
  }
  // Stages, the list (with boards) and the map show every project instead of a page.
  function loadsEveryProject(mode){
    return sharingClientPagination || mode === 'map' || (projectBoardsEnabled() && (mode === 'stages' || mode === 'list' || (mode === 'tiles' && tileStageFilter !== 'all')));
  }
  function applyStagesViewFlag(){
    if (projectBoardsEnabled()) loadWorkBoards({ refresh:true }).catch(() => null);
    else { workBoards = []; workBoardsLoaded = false; tileStageFilter = 'all'; }
    const nextMode = viewModeChosen ? normalizeViewMode(chosenViewMode || viewMode) : defaultViewMode();
    if (nextMode !== viewMode) {
      setView(nextMode, viewModeChosen ? {} : { followDefault:true, syncUrl:false });
      return;
    }
    updateViewControls();
    if (viewMode === 'stages' || viewMode === 'list' || viewMode === 'map') {
      const results = $('#vResults', panelEl);
      if (results) results.innerHTML = '';
      renderResults();
    }
  }
  function syncSortDropdown(){
    const s=getActiveSort();
    const key=$('#vManageSortKey',panelEl);
    if (key) key.value=s.key;
    const direction=$('#vManageSortDirection',panelEl);
    if (direction) direction.innerHTML=`<i class="fas fa-arrow-${s.dir==='asc'?'up':'down'}"></i><span>${s.dir==='asc'?(globalThis.PlatformLanguage?.htmlText('projects','m_2a925f101cbd18',"Ascending") ?? "Ascending"):(globalThis.PlatformLanguage?.htmlText('projects','m_760cf1fac61b3d',"Descending") ?? "Descending")}</span>`;
  }
  function injectSidebarLogout(){
    const footer = document.querySelector('.sidebar-footer');
    if (!footer) return;
    if (document.getElementById('accountSwitcherButton')) return;
    if (document.getElementById('sidebarLogoutLow')) return;
    injectCSS('viewer_logout_fix', `.sidebar-footer{ display:flex; flex-direction:column; align-items:center; gap:6px; } .sidebar-footer .sb-logout-low{ display:inline-flex; align-items:center; justify-content:center; gap:8px; font-weight:900; font-size:12px; color:#888; text-decoration:none; padding:6px 0 2px; cursor:pointer; user-select:none; } .sidebar-footer .sb-logout-low:hover{ color: var(--primary,#d93025); }`);
    const a = document.createElement('a');
    a.id = 'sidebarLogoutLow'; a.className = 'sb-logout-low'; a.href = 'logout.php';
    a.innerHTML = `<i class="fas fa-right-from-bracket"></i><span>${(globalThis.PlatformLanguage?.htmlText("projects","m_332a081300e1ca","Log out") ?? "Log out")}</span>`;
    footer.insertBefore(a, footer.firstChild);
  }
  function displayAddressLine1(p){
    if (p.components && p.components.city){
      const street = p.components.street_number ? `${p.components.street_number} ${p.components.route || ''}`.trim() : (p.components.route || '');
      return street || String(p.address || '').split(',')[0] || '\u2014';
    }
    return String(p.address || '\u2014').split(',')[0] || '\u2014';
  }
  function displayAddressLine2(p){
    if (p.components && p.components.city) return `${p.components.city || ''}, ${p.components.state_short || ''} ${p.components.zip || ''}`.trim();
    const parts = String(p.address || '').split(',');
    return (parts.length >= 3) ? `${(parts[1]||'').trim()}, ${(parts[2]||'').trim()}` : (parts[1]||'').trim();
  }
  function displayAddressPlain(p){ const l1 = displayAddressLine1(p); const l2 = displayAddressLine2(p); return (l2 ? `${l1}, ${l2}` : l1).trim(); }
  function displayAddress(p){
    const l1 = displayAddressLine1(p); const l2 = displayAddressLine2(p);
    if (l2) return `<div>${escapeHtml(l1)}</div><div class="l2">${escapeHtml(l2)}</div>`;
    return `<div>${escapeHtml(l1 || p.address || '\u2014')}</div>`;
  }
  function statusToFilterValue(p){ return projectStatusGroup(p); }
  function sortIcon(k){
    const s = getActiveSort();
    if (s.key !== k) return `<i class="fas fa-sort"></i>`;
    return s.dir === 'asc' ? `<i class="fas fa-sort-up"></i>` : `<i class="fas fa-sort-down"></i>`;
  }
  function renderListShell(){
    syncProjectColumnChoices();
    const columns=availableProjectColumns().filter((column)=>listVisibleColumns.has(column.key));
    const layout=columns.map((column)=>column.width).join(' ');
    const head=columns.map((column)=>`<div class="v-lcell sortable" data-k="${escapeHtml(column.key)}">${escapeHtml(column.label)}<span class="sicon">${sortIcon(column.key)}</span></div>`).join('');
    return `<div class="v-list${firstMeasureList() ? ' v-list-firstmeasure' : ''}" style="--v-list-columns:${layout}"><div class="v-lhead" id="vListHead">${head}</div><div class="v-lscroll" id="vListScroll"></div></div>`;
  }
  function wireListHeaderSort(){
    const head = $('#vListHead', panelEl);
    if (!head) return;
    head.querySelectorAll('.sortable').forEach(el=>{
      el.addEventListener('click', ()=>{
        const k = el.getAttribute('data-k'); if (!k) return;
        const prevMode = viewMode; viewMode = 'list'; setActiveSort(k); viewMode = prevMode;
      });
    });
  }
  function sharedProjectElement(p, list){
    const element = document.createElement('div');
    element.className = list ? 'v-lrow' : 'v-tile'; element.dataset.id=p.id;
    element.tabIndex=0; element.setAttribute('role','button');
    const name=escapeHtml(p.address), badge=projectSharingView().badge(p);
    element.setAttribute('aria-label', ((v0,v1) => globalThis.PlatformLanguage?.text("projects","m_9b0cf483ee4377",`Open ${v0}, shared by ${v1}`,{v0,v1}) ?? `Open ${v0}, shared by ${v1}`)(p.address,p._shared.owner?.name || (globalThis.PlatformLanguage?.text("projects","audit_b06d7c41ed06c8","partner organization") ?? "partner organization")));
    element.innerHTML = list ? availableProjectColumns().filter(c=>listVisibleColumns.has(c.key)).map(c=>`<div class="v-lcell" data-col="${escapeHtml(c.key)}">${c.key==='address'?`<div class="v-laddr"><div class="v-laddr1">${name}</div>${badge}</div>`:'—'}</div>`).join('') : `<div class="v-thumb fm-shared-project-thumb"><i class="fas fa-building" aria-hidden="true"></i></div><div class="v-body"><div class="v-addr">${name}</div>${badge}<div class="v-foot"><span>${(globalThis.PlatformLanguage?.htmlText("projects","m_db7bc4ec19e30d","Shared project") ?? "Shared project")}</span><span class="cta">${(globalThis.PlatformLanguage?.htmlText("projects","m_589c6431619da0","View ") ?? "View ")}<i class="fas fa-chevron-right"></i></span></div></div>`;
    const open=()=>window.FirstMateSharedList.open(p._shared);
    element.onclick=open; element.onkeydown=e=>{if(e.key==="Enter"||e.key===' '){e.preventDefault();open();}};
    return element;
  }
  function createTile(p){
    if (p._shared) return sharedProjectElement(p, false);
    p = normalizeProjectRecord(p);
    const id = String(p.id);
    const div = document.createElement('div'); div.className = 'v-tile'; div.dataset.id = id;
    const s = statusBadgeClasses(p);
    const isProcessing = projectStatusGroup(p) === 'processing';
    const thumbnailCandidates = Array.isArray(p.thumbnail_candidates) ? p.thumbnail_candidates : preferredThumbnailUrls(p);
    const shouldProbeThumbnail = isProcessing && !p._summaryHydrated && !p._detailHydrated && thumbnailCandidates.length === 0;
    const hasThumbnail = thumbnailCandidates.length > 0 && !shouldProbeThumbnail;
    const placeholderThumb = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const thumbSrc = hasThumbnail ? thumbnailCandidates[0] : placeholderThumb;
    const tm = getTypeMeta(p);
    const deliveryBadge = instantDeliveryBadgeHtml(p);
    const typeBadge = (tm !== PROJECT_TYPE_META.residential) ? `<div class="v-type-badge ${tm.cls}${deliveryBadge ? '' : ' no-delivery'}"><i class="fas ${tm.icon}"></i> ${escapeHtml(tm.short)}</div>` : '';
    const statusBadge = s ? `<div class="v-badge ${s.cls}">${statusBadgeContent(s)}</div>` : '';
    const contact = resolveResidentFields(p);
    // A phone: a project with no picture is a compact card (its badges in a row, no empty image area),
    // and the card is named like every other view: the project's name, its address beneath.
    const phone = isPhoneLayout();
    if (phone && !thumbnailCandidates.length) div.classList.add('v-tile-compact');
    const named = phone ? projectNameLines(p) : null;
    const contactName = contact.displayName || contact.name || '';
    const addressHtml = named ? `<div>${escapeHtml(named.title || '—')}</div>${named.address ? `<div class="l2">${escapeHtml(named.address)}</div>` : ''}` : displayAddress(p);
    const contactHtml = named && contactName && contactName === named.title ? '' : `<div class="v-meta"><i class="fas fa-user"></i> ${String(escapeHtml(contactName || (globalThis.PlatformLanguage?.text('projects','fm_contact_unavailable','Not provided') ?? 'Not provided')))}</div>`;
    div.innerHTML = `<div class="v-thumb${String((!hasThumbnail && isProcessing) ? ' loading' : '')}${hasThumbnail ? '' : ' v-thumb-empty'}"><img src="${String(escapeHtml(thumbSrc))}"${STATIC_MAP_URL.test(thumbSrc) ? ' crossorigin="anonymous"' : ''} loading="lazy" alt="">${String(typeBadge)}${String(deliveryBadge)}${String(reportKindThumbBadgeHtml(p))}${String(statusBadge)}</div><div class="v-body"><div class="v-addr">${String(addressHtml)}</div>${contactHtml}<div class="v-foot"><span>${String(escapeHtml(formatDate(p.created_at)))}</span><span class="v-card-end">${cameraButtonHtml(id)}<span class="cta">${(globalThis.PlatformLanguage?.htmlText("projects","m_589c6431619da0","View ") ?? "View ")}<i class="fas fa-chevron-right"></i></span></span></div></div>`;
    div.querySelector('.v-body')?.insertAdjacentHTML('beforeend', projectSharingView()?.badge(p) || '');
    div.addEventListener('click', ()=>openModal(lastProjectsById.get(id) || p));

    const img = div.querySelector('.v-thumb img');
    const thumb = div.querySelector('.v-thumb');
    // A phone card whose picture candidates all fail becomes compact; a picture that loads later opens it again.
    // A static map of a place Google has no imagery for is no picture: it is dropped like one that failed.
    let pictureFailed = null;
    if (img) img.addEventListener('load', () => {
      if (String(img.currentSrc || img.src || '').startsWith('data:')) return;
      if (staticMapHasNoImagery(img)) { pictureFailed?.(); return; }
      thumb?.classList.remove('v-thumb-empty');
      if (phone) div.classList.remove('v-tile-compact');
    });

    /* Thumbnail polling: check availability without downloading image bodies. */
    if (img && thumb) {
      let retryTimer = null;
      let activeCandidateIndex = 0;

      const startPolling = () => {
        if (!thumbnailCandidates.length) return;
        // Only a report still processing shows a spinner; any other tile keeps its empty image while it checks.
        if (isProcessing) thumb.classList.add('loading');
        const tryOnce = async () => {
          for (let i = 0; i < thumbnailCandidates.length; i++) {
            const candidateUrl = thumbnailCandidates[i];
            if (await softFileExists(candidateUrl)) {
              activeCandidateIndex = i;
              thumb.classList.remove('loading');
              if (img.src !== candidateUrl) setThumbImageSrc(img, candidateUrl);
              img.style.display = '';
              p.thumbnail = candidateUrl;
              p.thumbnail_candidates = thumbnailCandidates;
              retryTimer = null;
              return;
            }
          }
          retryTimer = setTimeout(tryOnce, 60000);
        };
        retryTimer = setTimeout(tryOnce, shouldProbeThumbnail ? 60000 : 0);
      };

      pictureFailed = () => {
        // A static map with no imagery stays no imagery: it is not tried again.
        if (staticMapHasNoImagery(img)) {
          thumbnailCandidates.splice(activeCandidateIndex, 1);
          activeCandidateIndex -= 1;
        }
        activeCandidateIndex += 1;
        if (thumbnailCandidates[activeCandidateIndex]) {
          setThumbImageSrc(img, thumbnailCandidates[activeCandidateIndex]);
          return;
        }
        img.src = placeholderThumb;
        thumb.classList.add('v-thumb-empty');
        if (phone) div.classList.add('v-tile-compact');
        startPolling();
      };

      if (shouldProbeThumbnail || (!hasThumbnail && isProcessing)) {
        /* No thumbnail URL at all — start polling right away */
        startPolling();
      } else if (hasThumbnail) {
        /* Has URL but image might 404 — poll on error */
        img.addEventListener('error', pictureFailed);
      }
    }

    return div;
  }
  function createListRow(p, allowDrag = false, groupedByStage = false){
    if (p._shared) return sharedProjectElement(p, true);
    p = normalizeProjectRecord(p);
    const resident = resolveResidentFields(p);
    const id = String(p.id);
    const row = document.createElement('div'); row.className = 'v-lrow'; row.dataset.id = id;
    const a1 = displayAddressLine1(p); const a2 = displayAddressLine2(p);
    const expediteTag = projectIsExpedited(p) ? `<span class="v-meta-tag v-meta-tag-expedite"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_54ba2332f79022"," Expedited") ?? " Expedited")}</span>` : '';
    const rowTags = `${groupedByStage ? '' : stageChipsHtml(p)}${instantMetaTagHtml(p)}${expediteTag}${reportKindRowTagHtml(p)}`;
    const reportStatus = statusBadgeClasses(p);
    // A phone names the row as every other view does: the project's name, its address beneath.
    // The desktop table keeps its Address and Primary contact columns.
    const named = isPhoneLayout() ? projectNameLines(p) : null;
    const nameLine = named ? named.title : a1, addressLine = named ? named.address : a2;
    const residentShown = !!resident.name && !(named && resident.name === named.title);
    const cells={
      status:`<div class="v-lcell" data-col="status"${reportStatus ? '' : ' data-empty'}>${reportStatus ? `<span class="v-statuspill ${reportStatus.pill}">${statusBadgeContent(reportStatus, true)}</span>` : '&mdash;'}</div>`,
      address:`<div class="v-lcell" data-col="address" style="min-width:0;"><div class="v-laddr"><div class="v-laddr1">${escapeHtml(nameLine)}</div><div class="v-laddr2">${escapeHtml(addressLine)}</div>${rowTags ? `<div class="v-meta-tags">${rowTags}</div>` : ''}</div></div>`,
      resident:`<div class="v-lcell" data-col="resident" style="min-width:0;"${residentShown ? '' : ' data-empty'}><div style="font-weight:1000; font-size:13px; line-height:1.2;">${escapeHtml(resident.name || '\u2014')}</div></div>`
    };
    row.innerHTML=availableProjectColumns().filter((column)=>listVisibleColumns.has(column.key)).map((column)=>{
      if (cells[column.key]) return cells[column.key];
      if (p.board_field_errors?.[column.key]) return `<div class="v-lcell" data-col="${escapeHtml(column.key)}">${(globalThis.PlatformLanguage?.htmlText("projects","m_ce86fe78082565","Unavailable") ?? "Unavailable")}</div>`;
      const value = projectColumnValue(p, column.key);
      const text = value != null && ['date','datetime'].includes(column.type) ? formatStageDate(value) : columnValueText(value);
      return `<div class="v-lcell" data-col="${escapeHtml(column.key)}"${text === '\u2014' ? ' data-empty' : ''}>${escapeHtml(text)}</div>`;
    }).join('') + cameraButtonHtml(id);
    row.querySelector('.v-laddr')?.insertAdjacentHTML('beforeend', projectSharingView()?.badge(p) || '');
    const movable = allowDrag && manualStageMovementEnabled() && canManageProjectStages() && !!p.plan_id && !!p.stage_id;
    row.draggable = movable;
    row.addEventListener('click', ()=>{
      if (row.__suppressClick) { row.__suppressClick = false; return; }
      openModal(lastProjectsById.get(id) || p);
    });
    if (movable) {
      row.addEventListener('dragstart', (event) => {
        if (manualStageMoveInFlight) { event.preventDefault(); return; }
        manualStageDragPayload = { projectId:id, planId:String(p.plan_id), fromStageId:String(p.stage_id) };
        row.classList.add('is-dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', JSON.stringify(manualStageDragPayload));
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('is-dragging');
        row.__suppressClick = true;
        manualStageDragPayload = null;
        panelEl?.querySelectorAll('.is-drop-target').forEach((group) => group.classList.remove('is-drop-target'));
      });
    }
    return row;
  }
  function appendListGroup(scroll, groupData, order){
    const { id, title, color, items, kind, dropStageId } = groupData;
    const group = document.createElement('section');
    group.className = 'v-list-group';
    group.dataset[kind] = String(id);
    group.style.setProperty('--stage-color', color || '#667085');
    const visibleItems = items.filter((project) => order.has(String(project.id)))
      .sort((left, right) => compareProjects(left, right, listSortKey, listSortDir));
    const collapsed = kind === 'stage' ? collapsedListStages : collapsedListBoards;
    const key = String(id);
    const expanded = !collapsed.has(key);
    const rowsId = `vListGroup${scroll.children.length}`;
    group.innerHTML = `<button type="button" class="v-list-group-header" aria-expanded="${expanded}" aria-controls="${rowsId}"><i class="fas fa-chevron-down" aria-hidden="true"></i><span>${escapeHtml(title)}</span><span class="v-list-group-count">${visibleItems.length}</span></button><div class="v-list-group-rows" id="${rowsId}" ${expanded ? '' : 'hidden'}></div>`;
    const header = group.querySelector('.v-list-group-header');
    const rows = group.querySelector('.v-list-group-rows');
    header.addEventListener('click', () => {
      const nextExpanded = header.getAttribute('aria-expanded') !== 'true';
      header.setAttribute('aria-expanded', String(nextExpanded));
      rows.hidden = !nextExpanded;
      if (nextExpanded) collapsed.delete(key);
      else collapsed.add(key);
    });
    for (const project of visibleItems) rows.appendChild(createListRow(project, !!dropStageId, kind === 'stage'));
    if (dropStageId && !String(dropStageId).startsWith('__no_')) bindStageColumnDrop(group, dropStageId);
    if (!visibleItems.length) group.dataset.empty = '';
    scroll.appendChild(group);
  }
  // A phone lists the stages (or boards) that have projects first; the empty ones fold
  // into one line at the end that opens to show them.
  function foldEmptyListGroups(scroll, kind){
    if (!isPhoneLayout()) return;
    const groups = Array.from(scroll.querySelectorAll(':scope > .v-list-group'));
    const empty = groups.filter((group) => group.hasAttribute('data-empty'));
    if (!empty.length || empty.length === groups.length) return;
    const fold = document.createElement('section');
    fold.className = 'v-list-empty-groups';
    const label = kind === 'board'
      ? (globalThis.PlatformLanguage?.text("projects","projects_list_empty_boards","Empty boards") ?? "Empty boards")
      : (globalThis.PlatformLanguage?.text("projects","projects_list_empty_stages","Empty stages") ?? "Empty stages");
    const names = empty.map((group) => group.querySelector('.v-list-group-header > span')?.textContent || '').filter(Boolean).join(' · ');
    fold.innerHTML = `<button type="button" class="v-list-empty-toggle" aria-expanded="${listEmptyGroupsOpen}" aria-controls="vListEmptyGroups"><i class="fas fa-chevron-down" aria-hidden="true"></i><span class="v-list-empty-label">${escapeHtml(label)}</span><span class="v-list-empty-names">${escapeHtml(names)}</span><span class="v-list-group-count">${empty.length}</span></button><div class="v-list-empty-body" id="vListEmptyGroups" ${listEmptyGroupsOpen ? '' : 'hidden'}></div>`;
    const body = fold.querySelector('.v-list-empty-body');
    empty.forEach((group) => body.appendChild(group));
    const toggle = fold.querySelector('.v-list-empty-toggle');
    toggle.addEventListener('click', () => {
      listEmptyGroupsOpen = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(listEmptyGroupsOpen));
      body.hidden = !listEmptyGroupsOpen;
    });
    scroll.appendChild(fold);
  }
  function renderGroupedList(scroll = $('#vListScroll', panelEl)){
    if (!scroll) return;
    if (!projectBoardsEnabled() || filteredProjects.some(p => p._shared) || projectSharingView()?.mode === 'received') {
      for (const project of filteredProjects) scroll.appendChild(createListRow(project));
      const summary = $('#vWorkBoardSummary', panelEl); if (summary) summary.classList.remove('visible');
      return;
    }
    if (!workBoardsLoaded) { loadWorkBoards().catch(() => null); return; }
    if (!projectBoards().length) {
      for (const project of filteredProjects) scroll.appendChild(createListRow(project));
      return;
    }
    const boardsByUsage = orderedWorkBoards();
    const allBoards = activeWorkBoardId === 'all' && workBoardPickerOffered();
    const selected = allBoards ? null : projectBoards().find((board) => String(board.id) === activeWorkBoardId) || boardsByUsage[0];
    activeWorkBoardId = allBoards ? 'all' : String(selected?.id || '');
    if (allBoards) listGrouping = 'board';
    else if (!workBoardPickerOffered()) listGrouping = 'stage';
    renderWorkBoardSummary(selected, boardsByUsage);
    updateViewControls();
    const order = new Map(filteredProjects.map((project, index) => [String(project.id), index]));
    if (allBoards || listGrouping === 'board') {
      const assigned = new Set();
      for (const board of allBoards ? boardsByUsage : [selected]) {
        const seen = new Set();
        const items = selectedBoardColumns(board).flatMap((column) => column.items).filter((project) => {
          const id = String(project.id);
          if (seen.has(id)) return false;
          seen.add(id);
          assigned.add(id);
          return true;
        });
        appendListGroup(scroll, { id:board.id, title:board.title || (globalThis.PlatformLanguage?.text("projects","m_48afb49c6f40c4","Board") ?? "Board"), color:board.color, items, kind:'board' }, order);
      }
      if (allBoards) {
        const unassigned = filteredProjects.filter((project) => !assigned.has(String(project.id)));
        if (unassigned.length) appendListGroup(scroll, { id:'unassigned', title:(globalThis.PlatformLanguage?.text("projects","m_0c8087b7a76bdd","No board") ?? "No board"), color:'#667085', items:unassigned, kind:'board' }, order);
      }
      foldEmptyListGroups(scroll, 'board');
      return;
    }
    for (const column of selectedBoardColumns(selected)) {
      appendListGroup(scroll, { ...column, kind:'stage', dropStageId:column.id }, order);
    }
    foldEmptyListGroups(scroll, 'stage');
  }
  // A project in a catch-all column (No board, No stage) keeps the colour of a stage it
  // is in when one can be found: its work instance's stage, or a board stage with its
  // stage id. With neither it stays grey, as the List and Stages show it.
  function projectOwnStageColor(p){
    const instance = primaryProjectInstance(p);
    const instanceColor = instance ? firstNonEmptyString(instance.stage_color, instance.color) : '';
    if (instanceColor) return instanceColor;
    const stageId = String(p?.stage_id || p?.stage || '').trim();
    if (!stageId || stageId.startsWith('__')) return '';
    for (const board of projectBoards()) for (const column of board.columns || []) {
      if (String(column.id) === stageId && column.color) return column.color;
    }
    return '';
  }
  // The map draws the same projects the list would: the selected board's stages
  // (coloured by stage), every board (coloured by board), or derived stages when
  // boards are off. Opening a project uses the same path as a tile or list row.
  function mapViewModel(){
    const order = new Map(filteredProjects.map((project, index) => [String(project.id), index]));
    const groups = [];
    const placed = new Map();
    const place = (group, items) => {
      groups.push({ id:String(group.id), title:group.title, color:group.color || '#667085' });
      for (const project of items) {
        const id = String(project.id);
        if (!order.has(id) || placed.has(id)) continue;
        placed.set(id, { project, group });
      }
    };
    let groupLabel = 'stage';
    let scopeKey = 'derived';
    const boardsReady = projectBoardsEnabled() && workBoardsLoaded && projectBoards().length && !filteredProjects.some(p => p._shared) && projectSharingView()?.mode !== 'received';
    if (projectBoardsEnabled() && !workBoardsLoaded) loadWorkBoards().catch(() => null);
    if (boardsReady) {
      const boardsByUsage = orderedWorkBoards();
      const allBoards = activeWorkBoardId === 'all' && workBoardPickerOffered();
      const selected = allBoards ? null : projectBoards().find((board) => String(board.id) === activeWorkBoardId) || boardsByUsage[0];
      activeWorkBoardId = allBoards ? 'all' : String(selected?.id || '');
      renderWorkBoardSummary(selected, boardsByUsage);
      scopeKey = `board:${activeWorkBoardId}`;
      if (allBoards) {
        groupLabel = 'board';
        for (const board of boardsByUsage) place({ id:board.id, title:board.title || (globalThis.PlatformLanguage?.text("projects","m_48afb49c6f40c4","Board") ?? "Board"), color:board.color }, selectedBoardColumns(board).flatMap((column) => column.items));
      } else {
        for (const column of selectedBoardColumns(selected)) place(column, column.items);
      }
    } else {
      for (const column of stageColumnsForProjects(filteredProjects)) place(column, column.items);
    }
    const items = filteredProjects.filter((project) => placed.has(String(project.id))).map((project) => {
      const entry = placed.get(String(project.id));
      const p = normalizeProjectRecord(lastProjectsById.get(String(project.id)) || entry.project);
      const resident = resolveResidentFields(p);
      const line1 = displayAddressLine1(p) === '—' ? '' : displayAddressLine1(p);
      return {
        id:String(p.id),
        title:resident.name || p.customer_name || p.primary_contact_name || p.title || line1,
        line1,
        line2:displayAddressLine2(p),
        address:String(p.address || '').trim(),
        point:projectThumbnailPoint(p) || projectThumbnailPoint(entry.project),
        groupId:String(entry.group.id),
        groupTitle:entry.group.title || '',
        color:(String(entry.group.id || '').startsWith('__no_') && projectOwnStageColor(p)) || entry.group.color || '#667085',
        cover:chosenCoverUrl(p),
        project:p
      };
    });
    const used = new Set(items.map((item) => item.groupId));
    const uniqueGroups = groups.filter((group, index) => used.has(group.id) && groups.findIndex((other) => other.id === group.id) === index);
    return { items, groups:uniqueGroups, groupLabel, scopeKey, open:(project) => openModal(lastProjectsById.get(String(project?.id || '')) || project) };
  }
  // Starting a project here is the normal new-project window; whoever cannot
  // use the New button cannot start one here either.
  function canStartProject(){
    return typeof window.Portal?.modules?.request?.open === 'function'
      && window.Portal?.util?.hasPerm?.('order_reports') === true
      && document.documentElement.dataset.fmAssignedOnly !== 'true';
  }
  function startNewProject(address = ''){
    const text = String(address || '').trim();
    window.Portal?.modules?.request?.open?.(null, { workflow:'project', ...(text ? { address:text } : {}) });
  }
  // A search that finds no project offers to start one at what was typed.
  function renderSearchCreate(){
    const row = $('#vSearchCreate', panelEl);
    if (!row) return;
    const text = reportSearchQuery.trim();
    const typed = String($('#vReportSearch', panelEl)?.value || '').trim();
    const show = !!text && text === typed && !filteredProjects.length && canStartProject();
    row.hidden = !show;
    if (!show) return;
    row.dataset.address = text;
    const label = row.querySelector('span');
    if (label) label.textContent = (globalThis.PlatformLanguage?.text("projects","projects_search_create_for","Create a new project for {address}",{address:text}) ?? `Create a new project for ${text}`);
  }
  // With nothing to show the map still draws (at its default view) and its tray
  // says why: no projects yet, or none that match the filters.
  function renderMapView(results, empty = ''){
    if (!window.FirstMateProjectsMap) { results.innerHTML = ''; return; }
    window.FirstMateProjectsMap.update(results, { ...mapViewModel(), empty, ...(empty === 'none' && canStartProject() ? { create:() => startNewProject() } : {}), ...(cameraAvailable() ? { camera:(project) => openProjectCamera(project?.id) } : {}) });
  }
  // ---- Checking several projects, and actions on a stage (docs/architecture/list-actions.md) --------------------------
  // selection.js owns the checkboxes, what is checked and the dock; this app tells it what it drew and which projects
  // a filter or a stage holds. What an action is and does is the list actions library's.
  function checkableProject(p){
    const id = String(p?.id || '');
    return !!id && !p._shared && !id.startsWith('__optimistic_');
  }
  // A subject of a list action: the project with its primary contact, when it has one.
  function projectActionSubject(p){
    const manifest = (p?.manifest && typeof p.manifest === 'object' && !Array.isArray(p.manifest)) ? p.manifest : {};
    const contacts = Array.isArray(p?.contacts) ? p.contacts : (Array.isArray(manifest.contacts) ? manifest.contacts : []);
    const primary = contacts.find((contact) => contact?.primary === true) || contacts[0] || {};
    const contactId = firstNonEmptyString(p?.primary_contact_id, p?.contact_id, manifest.primary_contact_id, manifest.contact_id, primary.contact_id, primary.id);
    return contactId ? { type:'project', project_id:String(p.id), contact_id:contactId } : { type:'project', project_id:String(p.id) };
  }
  // Every project the current search and filters match: what is drawn when the view holds them all, else read whole
  // (Tiles and a list without boards draw one page).
  async function allCheckableProjects(){
    if (loadsEveryProject(viewMode) || totalPages <= 1) return filteredProjects.filter(checkableProject);
    const payload = { page:1, limit:0, status_filter:'all', include_instant_only:'1', view:'card', hide_drafts: hideDrafts ? '1' : '0' };
    if (reportSearchQuery.trim()) payload.search = reportSearchQuery.trim();
    const { data } = await postAction('list_projects', payload);
    let projects = Array.isArray(data?.projects) ? data.projects.map(normalizeProjectRecord) : [];
    const sharing = projectSharingView();
    if (sharing) projects = projects.filter((project) => sharing.matches(project));
    if (hideDrafts) projects = projects.filter((project) => !isDraftProject(project));
    return projects.filter(checkableProject);
  }
  // The view and its filters: when any of them changes, nothing stays checked. Sorting and paging keep the checks.
  function selectionFilterSignature(){
    const sharing = projectSharingView();
    return JSON.stringify([viewMode, reportSearchQuery.trim(), !!hideDrafts, viewMode === 'tiles' ? tileStageFilter : '', viewMode === 'list' ? activeWorkBoardId : '', workDepartmentId || '', String(sharing?.mode || ''), !!sharing?.filtered]);
  }
  function projectSelectionController(){
    if (projectSelection || !window.FirstMateProjectsSelection?.create) return projectSelection;
    projectSelection = window.FirstMateProjectsSelection.create({
      panel:()=>panelEl,
      mode:()=>viewMode,
      project:(id)=>{ const project = lastProjectsById.get(String(id)); return project && checkableProject(project) ? project : null; },
      subject:projectActionSubject,
      name:(project)=>displayAddressPlain(project || {}),
      allMatching:allCheckableProjects,
      blocked:()=>modalOpen,
      // An action ran: the rows and the boards are read again and patched in place (a background refresh).
      actionDone:()=>{ fetchProjects(false); if (projectBoardsEnabled()) loadWorkBoards({ refresh:true }).catch(() => null); },
      injectCSS
    });
    return projectSelection;
  }
  // A stage column's scope for list actions: the pipeline (scope template) and the stage. A catch-all column (no
  // stage, a lifecycle bucket) is not a stage and gets no button; a board's New leads column is (its id is the stage).
  function stageActionInfo(column, board){
    const stageId = String(column?.id || '');
    if (!stageId || (stageId.startsWith('__') && stageId !== NEW_LEADS_COLUMN_ID)) return null;
    let scope = null;
    if (board?.id && !String(board.id).startsWith('__')) scope = { kind:'stage', template_id:String(board.id), stage_id:stageId };
    else {
      const derived = /^(pipeline|production):(.+)$/.exec(stageId);
      const instance = derived ? primaryProjectInstance(column.items?.[0] || {}) : null;
      const templateId = firstNonEmptyString(instance?.template_id, instance?.scope_template_id);
      if (derived && instance?.stage_id && templateId) scope = { kind:'stage', template_id:templateId, stage_id:String(instance.stage_id) };
    }
    if (!scope) return null;
    const items = (column.items || []).filter(checkableProject);
    return { scope, count:items.length, subjects:() => items.map(projectActionSubject) };
  }
  function renderResults(){
    drawResults();
    projectSelectionController()?.sync(selectionFilterSignature());
  }
  function drawResults(){
    const results = $('#vResults', panelEl); if (!results) return;
    renderSearchCreate();
    if (viewMode === 'map' && window.FirstMateProjectsMap && !filteredProjects.length) {
      // Unfinished drafts do not turn a new organization's welcome into a failed-filter message.
      const none = !visibleProjectPool(allProjects).length && !sharedProjectRecords().length
        && !reportSearchQuery.trim() && !projectSharingView()?.filtered;
      renderMapView(results, none ? 'none' : 'filtered');
      return;
    }
    // Stages keep their columns with nothing in them; each empty column says so.
    if (viewMode === 'stages' && !filteredProjects.length && projectBoardsEnabled() && workBoards.length){ renderStagesView(); return; }
    if (!allProjects.length && !sharedProjectRecords().length){
      if (hideDrafts && totalUnfilteredCount > 0) {
        results.innerHTML = `<div style="text-align:center; color:#bbb; padding:44px 0;"><div style="font-weight:1000; font-size:14px;">${(globalThis.PlatformLanguage?.htmlText("projects","m_d430072e91bf61","No visible projects.") ?? "No visible projects.")}</div><div style="margin-top:8px; color:#999; font-weight:850;">${(globalThis.PlatformLanguage?.htmlText("projects","m_abe4b3a1ae323e","No non-draft projects match this view.") ?? "No non-draft projects match this view.")}</div></div>`;
        return;
      }
      results.innerHTML = `<div style="text-align:center; color:#bbb; padding:44px 0;"><div style="font-weight:1000; font-size:14px;">${(globalThis.PlatformLanguage?.htmlText("projects","m_15231f2e986455","No projects yet.") ?? "No projects yet.")}</div><div style="margin-top:8px; color:#999; font-weight:850;">${(globalThis.PlatformLanguage?.htmlText("projects","m_14cd6d654d6fa8","Click \"New Project\" to get started.") ?? "Click \"New Project\" to get started.")}</div></div>`;
      return;
    }
    if (!filteredProjects.length){ results.innerHTML = `<div style="text-align:center; color:#bbb; padding:44px 0;"><div style="font-weight:1000; font-size:14px;">${(globalThis.PlatformLanguage?.htmlText("projects","m_6f8bc477c58867","No matches.") ?? "No matches.")}</div><div style="margin-top:8px; color:#999; font-weight:850;">${(globalThis.PlatformLanguage?.htmlText("projects","m_d87926e9f2e245","Try clearing filters or searching a different term.") ?? "Try clearing filters or searching a different term.")}</div></div>`; return; }
    if (viewMode === 'stages'){ renderStagesView(); return; }
    if (viewMode === 'list'){
      if (backgroundRender && patchListInPlace(results)) return;
      results.innerHTML = renderListShell(); renderGroupedList(); wireListHeaderSort(); stampRefreshSignatures(results); return;
    }
    if (viewMode === 'map'){ renderMapView(results); return; }
    const page = sharingClientPagination ? filteredProjects.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE) : filteredProjects;
    const liveGrid = results.childElementCount === 1 ? results.querySelector(':scope > #vGrid') : null;
    if (backgroundRender && liveGrid) {
      const fresh = document.createElement('div');
      for (const p of page) fresh.appendChild(createTile(p));
      stampRefreshSignatures(fresh);
      reconcileBuiltChildren(liveGrid, fresh);
      return;
    }
    results.innerHTML = `<div class="v-grid" id="vGrid"></div>`;
    const grid = $('#vGrid', panelEl);
    for (const p of page) grid.appendChild(createTile(p));
    stampRefreshSignatures(grid);
  }
  // GP-398 GP-403: a background redraw of the list or the tiles builds the new rows off the page and keeps every row
  // whose markup is unchanged (same node: scroll, focus, hover and a drag survive); only new or changed rows are put
  // in, and groups keep their own node and listeners. Like the Stages' __stageSignature (mountStageItems).
  // docs/architecture/incremental-refresh.md
  function withBackgroundRender(background, fn){
    const was = backgroundRender;
    backgroundRender = was || !!background;
    try { return fn(); } finally { backgroundRender = was; }
  }
  // Signed thumbnail URLs change on every read without meaning anything, so they are compared without their query.
  function refreshSignature(node){ return node.outerHTML.replace(/\b(src|href)="([^"?]*)\?[^"]*"/g, '$1="$2"'); }
  function stampRefreshSignatures(root){ root?.querySelectorAll?.('[data-id]').forEach((node) => { node.__refreshSignature = refreshSignature(node); }); }
  function refreshNodeKey(node){
    if (node.nodeType !== 1) return null;
    const data = node.dataset;
    if (data.id != null) return `id:${data.id}`;
    if (data.stage != null) return `stage:${data.stage}`;
    if (data.board != null) return `board:${data.board}`;
    return null;
  }
  function reconcileBuiltNode(live, fresh){
    if (!live || live.nodeType !== fresh.nodeType || live.nodeName !== fresh.nodeName) return fresh;
    if (live.nodeType !== 1) { if (live.nodeValue !== fresh.nodeValue) live.nodeValue = fresh.nodeValue; return live; }
    // A row or tile is drawn whole by its renderer, with its own listeners: kept when unchanged, else swapped.
    if (fresh.dataset.id != null) return live.__refreshSignature && live.__refreshSignature === fresh.__refreshSignature ? live : fresh;
    if (live.isEqualNode(fresh)) return live;
    for (const { name, value } of [...fresh.attributes]) if (live.getAttribute(name) !== value) live.setAttribute(name, value);
    for (const { name } of [...live.attributes]) if (!fresh.hasAttribute(name)) live.removeAttribute(name);
    reconcileBuiltChildren(live, fresh);
    return live;
  }
  function reconcileBuiltChildren(live, fresh){
    const keyed = new Map(), unkeyed = [];
    for (const node of [...live.childNodes]) {
      const key = refreshNodeKey(node);
      if (key == null) unkeyed.push(node);
      else if (!keyed.has(key)) keyed.set(key, node);
    }
    const next = [...fresh.childNodes].map((node) => {
      const key = refreshNodeKey(node);
      let match = null;
      if (key != null) { match = keyed.get(key) || null; keyed.delete(key); }
      else {
        const index = unkeyed.findIndex((candidate) => candidate.nodeName === node.nodeName);
        if (index >= 0) match = unkeyed.splice(index, 1)[0];
      }
      return reconcileBuiltNode(match, node);
    });
    const kept = new Set(next);
    for (const node of [...live.childNodes]) if (!kept.has(node)) node.remove();
    next.forEach((node, index) => { if (live.childNodes[index] !== node) live.insertBefore(node, live.childNodes[index] || null); });
  }
  function patchListInPlace(results){
    const liveList = results.childElementCount === 1 ? results.querySelector(':scope > .v-list') : null;
    const liveScroll = liveList?.querySelector(':scope > #vListScroll');
    if (!liveScroll || manualStageDragPayload) return false;
    const holder = document.createElement('div');
    holder.innerHTML = renderListShell();
    const freshList = holder.firstElementChild;
    // Other columns or another sort are not a background change: those redraw.
    if (!freshList?.querySelector(':scope > #vListHead')?.isEqualNode(liveList.querySelector(':scope > #vListHead'))) return false;
    if (freshList.className !== liveList.className || freshList.getAttribute('style') !== liveList.getAttribute('style')) return false;
    const freshScroll = freshList.querySelector(':scope > #vListScroll');
    renderGroupedList(freshScroll);
    stampRefreshSignatures(freshScroll);
    reconcileBuiltChildren(liveScroll, freshScroll);
    return true;
  }
  function upsertProjectForViewer(project, { redraw = true } = {}){
    if (!project) return null;
    const normalized = rememberOptimisticProjectUpdate(project);
    if (!normalized?.id) return null;
    const id = String(normalized.id);
    const existing = lastProjectsById.get(id) || allProjects.find(item => String(item?.id || '') === id) || null;
    const merged = mergeProjectForRefresh(existing, normalized);
    const existingIndex = allProjects.findIndex(item => String(item?.id || '') === id);
    if (existingIndex >= 0) allProjects[existingIndex] = merged;
    else allProjects.unshift(merged);
    allProjects = dedupeProjects(allProjects);
    lastProjectsById = indexProjectLookups(allProjects);
    if (redraw) {
      applyQueryFilterSort();
      renderPagination();
    } else {
      filteredProjects = filteredProjects.map(item => String(item?.id || '') === id ? merged : item);
      patchBadges([merged]);
      updateCount();
    }
    if (modalOpen && String(currentModalId || '') === id) updateOpenModalFromLatest([merged]);
    return merged;
  }
  function patchBadges(projects){
    if (!projects?.length || !panelEl) return;
    if (viewMode === 'stages' || viewMode === 'map') {
      renderResults();
      return;
    }
    for (const p of projects){
      const project = normalizeProjectRecord(p);
      const id = String(project.id); lastProjectsById.set(id, project);
      const tile = panelEl.querySelector(`.v-tile[data-id="${CSS.escape(id)}"]`);
      if (hideDrafts && isDraftProject(project)) {
        tile?.remove();
        panelEl.querySelector(`.v-lrow[data-id="${CSS.escape(id)}"]`)?.remove();
        continue;
      }
      if (tile){
        const badge = tile.querySelector('.v-badge');
        const s = statusBadgeClasses(project);
        if (badge && s){
          const want = `v-badge ${s.cls}`;
          const html = statusBadgeContent(s);
          if (badge.className !== want) badge.className = want;
          if (badge.innerHTML !== html) badge.innerHTML = html;
        } else if (badge && !s) {
          badge.remove();
        } else if (!badge && s) {
          tile.querySelector('.v-thumb')?.insertAdjacentHTML('beforeend', `<div class="v-badge ${s.cls}">${statusBadgeContent(s)}</div>`);
        }
        const thumb = tile.querySelector('.v-thumb');
        if (thumb){
          const addon = thumb.querySelector('[data-role="kind-badge"]'), nextKind = reportKindThumbBadgeHtml(project);
          if (addon) addon.remove();
          if (nextKind) thumb.insertAdjacentHTML('beforeend', nextKind);
          const delivery = thumb.querySelector('[data-role="delivery-badge"]');
          const nextDelivery = instantDeliveryBadgeHtml(project);
          if (nextDelivery) {
            if (delivery) delivery.outerHTML = nextDelivery;
            else thumb.insertAdjacentHTML('beforeend', nextDelivery);
          } else if (delivery) {
            delivery.remove();
          }
        }
        const bodyMeta = tile.querySelector('.v-body [data-role="gutter-meta"]');
        if (bodyMeta) bodyMeta.remove();
        const tileResident = tile.querySelector('.v-body .v-meta');
        const tileContact = resolveResidentFields(project);
        if (tileResident) tileResident.innerHTML = `<i class="fas fa-user"></i> ${escapeHtml(tileContact.displayName || tileContact.name || (globalThis.PlatformLanguage?.text('projects','fm_contact_unavailable','Not provided') ?? 'Not provided'))}`;
      }
      const row = panelEl.querySelector(`.v-lrow[data-id="${CSS.escape(id)}"]`);
      if (row){
        const resident = resolveResidentFields(project);
        const pill = row.querySelector('.v-statuspill');
        const s = statusBadgeClasses(project);
        if (pill && s){
          const want = `v-statuspill ${s.pill}`;
          const html = statusBadgeContent(s, true);
          if (pill.className !== want) pill.className = want;
          if (pill.innerHTML !== html) pill.innerHTML = html;
        } else if (pill && !s) {
          const statusCell = row.querySelector('[data-col="status"]');
          if (statusCell) { statusCell.textContent = String.fromCharCode(8212); statusCell.setAttribute('data-empty', ''); } else pill.remove();
        } else if (!pill && s) {
          const target = row.querySelector('[data-col="status"]') || row.querySelector('.v-lcell');
          if (target?.dataset.col === 'status') { target.innerHTML = `<span class="v-statuspill ${s.pill}">${statusBadgeContent(s, true)}</span>`; target.removeAttribute('data-empty'); }
          else target?.insertAdjacentHTML('afterbegin', `<span class="v-statuspill ${s.pill}">${statusBadgeContent(s, true)}</span>`);
        }
        const d = row.querySelector('[data-col="created_at"]');
        if (d) d.textContent = formatDate(project.created_at);
        const residentCols = row.querySelector('[data-col="resident"]')?.querySelectorAll('div');
        if (residentCols?.[0]) residentCols[0].textContent = resident.name || '\u2014';
        row.querySelector('[data-col="resident"]')?.toggleAttribute('data-empty', !(resident.displayName || resident.name));
        if (residentCols?.[1]) residentCols[1].textContent = (resident.displayDetail || '').toString();
        const addr = row.querySelector('.v-laddr');
        if (addr){
          const tags = [];
          const instantMeta = instantMetaTagHtml(project);
          if (instantMeta) tags.push(instantMeta);
          if (projectIsExpedited(project)) tags.push(`<span class="v-meta-tag v-meta-tag-expedite"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_54ba2332f79022"," Expedited") ?? " Expedited")}</span>`);
          const kindTag = reportKindRowTagHtml(project);
          if (kindTag) tags.push(kindTag);
          const existingTags = addr.querySelector('.v-meta-tags');
          if (existingTags) existingTags.outerHTML = tags.length ? `<div class="v-meta-tags">${tags.join('')}</div>` : '';
        }
      }
    }
  }
  function normalizeComponents(raw){
    if (!raw || typeof raw !== 'object') return {};
    if (typeof raw.city === 'string' || typeof raw.state_short === 'string') return raw;
    return {
      street_number: raw.street_number?.short || raw.street_number?.long || '',
      route: raw.route?.short || raw.route?.long || '',
      city: raw.locality?.long || raw.city?.long || raw.city || '',
      state: raw.administrative_area_level_1?.long || raw.state?.long || raw.state || '',
      state_short: raw.administrative_area_level_1?.short || raw.state?.short || raw.state_short || '',
      zip: raw.postal_code?.long || raw.zip || '',
      country: raw.country?.long || raw.country || ''
    };
  }
  async function hydrateProjectDetails(p, summaryOnly = false){
    const measurementId = firstMeasureProjectId(p);
    if (!measurementId || p._detailHydrated || (summaryOnly && p._summaryHydrated) || !fmJson) return p;
    try{
      const data = await fmJson(`projects/${encodeURIComponent(measurementId)}${summaryOnly ? "?view=portal-card" : ""}`);
      const project = data?.project || {};
      const manifest = project?.manifest || {};
      const files = Array.isArray(project?.files) ? project.files : [];
      const names = new Set(files.map(f => String(f?.name || '')));
      if (project.summary_only) {
        if (project.artifact_flags?.has_report_pdf) names.add('Report.pdf');
        if (project.artifact_flags?.has_summary_pdf) names.add('Summary.pdf');
        if (project.artifact_flags?.has_model_data) names.add('model_data.xml');
      }
      const releaseHeld = projectReleaseHoldIsActive(manifest, project, p);
      // The order's own status decides; the list's copy can be older (a report sent back after it was listed).
      const isComplete = !releaseHeld && isFirstMeasureCompleteStatus(project.status || manifest.status || p.status);
      // The editor writes the report's files when a technician submits it, before QA approves it: they are the
      // customer's only once the report is returned (completed, or changes asked of a delivered one), FM-625.
      const reportReturned = isComplete || (!releaseHeld && isCustomerReworkStatus(project.status || manifest.status, manifest.customer_rework_in_qa));
      const hasReportPdf = reportReturned && (names.has('Report.pdf') || names.has('report.pdf'));
      const hasSummaryPdf = reportReturned && names.has('Summary.pdf');
      const merged = {
        ...p,
        ...manifest,
        components: normalizeComponents(manifest.components || p.components || {}),
        resident: firstNonEmptyString(
          typeof p?.resident === 'string' ? p.resident : '',
          p?.resident_name,
          manifest?.resident?.name
        ),
        resident_email: firstNonEmptyString(
          p?.resident_email,
          p?.residentEmail,
          manifest?.resident?.email
        ),
        resident_phone: firstNonEmptyString(
          p?.resident_phone,
          p?.residentPhone,
          manifest?.resident?.phone
        ),
        issuer: manifest?.issuer?.name || p.issuer || p.owner || '',
        issuer_email: manifest?.issuer?.email || p.issuer_email || p.owner_email || '',
        cc_emails: Array.isArray(manifest.cc_emails) ? manifest.cc_emails : (Array.isArray(p.cc_emails) ? p.cc_emails : []),
        pins: Array.isArray(manifest.pins) ? manifest.pins : (Array.isArray(p.pins) ? p.pins : []),
        include_gutter_measurements: projectIncludesGutters(manifest) || projectIncludesGutters(p),
        tech_notes: manifest.tech_notes ?? p.tech_notes ?? '',
        has_report: reportReturned && !!(p.has_report || manifest.has_report || hasReportPdf || isComplete),
        id: p.platform_project_id || (isPlatformProjectId(p.id) ? p.id : '') || p.id || measurementId,
        platform_project_id: p.platform_project_id || (isPlatformProjectId(p.id) ? p.id : ''),
        report_url: !reportReturned ? null : (p.report_url || p.pdf_url || manifest.report_url || manifest.pdf_url || (hasReportPdf ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/Report.pdf`) : null)),
        summary_url: !reportReturned ? null : (p.summary_url || manifest.summary_url || (hasSummaryPdf ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/Summary.pdf`) : null)),
        xml_url: !reportReturned ? null : (p.xml_url || (names.has('model_data.xml') ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/model_data.xml`) : null)),
        _summaryHydrated: project.summary_only === true,
        _detailHydrated: project.summary_only !== true
      };
      merged.thumbnail_candidates = preferredThumbnailUrls(merged, names);
      merged.thumbnail = merged.thumbnail_candidates[0] || null;
      const normalized = normalizeProjectRecord(merged);
      lastProjectsById.set(String(normalized.id), normalized);
      allProjects = allProjects.map(item => String(item.id) === String(normalized.id) ? normalized : item);
      filteredProjects = filteredProjects.map(item => String(item.id) === String(normalized.id) ? normalized : item);
      if (panelEl) patchBadges([normalized]);
      return normalized;
    }catch(e){
      return p;
    }
  }
  function hydrateProjectsForDisplay(projects){
    if (!Array.isArray(projects) || !projects.length || !fmJson) return;
    for (const project of projects){
      if (!needsDisplayHydration(project)) continue;
      const id = String(project.id);
      if (!id || detailHydrationInFlight.has(id)) continue;
      detailHydrationInFlight.add(id);
      hydrateProjectDetails(project, true)
        .then((normalized) => {
          if (normalized && normalized !== project) scheduleHydratedDisplayRefresh();
        })
        .finally(() => {
          detailHydrationInFlight.delete(id);
        });
    }
  }
  function projectDownloads(p){
    const measurementId = firstMeasureProjectId(p);
    const base = measurementId && fmUrl ? fmUrl(`projects/${encodeURIComponent(measurementId)}/artifacts/`) : null;
    const isRejected = projectStatusGroup(p) === 'rejected';
    const hasReportFlag = hasCustomerVisibleReport(p) && !isRejected;
    const reportUrl = hasReportFlag ? (p.report_url || p.pdf_url || (base ? (base + 'Report.pdf') : null)) : null;
    const summaryUrl = hasReportFlag ? (p.summary_url || (base ? (base + 'Summary.pdf') : null)) : null;
    const xmlUrl = p.xml_url || (base ? (base + 'model_data.xml') : null);
    const artifactUrl = (value) => window.PlatformAPI?.projectMedia?.artifactUrl
      ? window.PlatformAPI.projectMedia.artifactUrl(value, { firstMeasureUrlBuilder: fmUrl })
      : value;
    return { base, reportUrl: artifactUrl(reportUrl), summaryUrl: artifactUrl(summaryUrl), xmlUrl: artifactUrl(xmlUrl), hasReportFlag, isRejected };
  }
  function xmlDownloadName(project){
    return `model_${String(project?.id || '').slice(0,12) || 'data'}.xml`;
  }
  function xmlDownloadPanelHtml(){
    return `
      <div style="display:flex; flex-direction:column; gap:12px; padding-top:14px;">
        <h4 style="margin:0; display:flex; align-items:center; gap:10px; padding-right:30px;"><i class="fas fa-code" style="color:var(--primary-readable,var(--primary,#d93025));"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_6ee3b17fb03572"," XML Model") ?? " XML Model")}</h4>
        <a href="#" class="v-dlbtn" id="vmXmlPanelDownload"><i class="fas fa-code"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_53b61658976f5f"," Download XML Model") ?? " Download XML Model")}</a>
      </div>`;
  }
  function pdfPreviewDisabledPanelHtml(url, label){
    const safeUrl = escapeHtml(url || '#');
    const safeLabel = escapeHtml(label || 'PDF');
    return `
      <div class="v-pdf-debug-card">
        <i class="fas fa-file-pdf"></i>
        <h4>${((v0) => globalThis.PlatformLanguage?.htmlText("projects","m_73bc2143138bc4",`${v0} preview disabled`,{v0}) ?? `${v0} preview disabled`)(safeLabel)}</h4>
        <p>${(globalThis.PlatformLanguage?.htmlText("projects","m_2e4271049dbb8a","The embedded PDF viewer is disabled by the current debug flag so Chrome mobile tools can stay open.") ?? "The embedded PDF viewer is disabled by the current debug flag so Chrome mobile tools can stay open.")}</p>
        ${String(url ? `<a href="${safeUrl}" target="_blank" rel="noopener" class="v-dlbtn"><i class="fas fa-up-right-from-square"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_39f4f4e9015b56"," Open PDF") ?? " Open PDF")}</a>` : '')}
      </div>`;
  }
  function hidePdfPreviewDisabledPanel(pending){
    if (!pending) return;
    pending.classList.remove('pdf-preview-disabled');
  }
  function showPdfPreviewDisabledPanel({ pending, frame, mapEl, instantPane, url, label }){
    if (!pending) return;
    if (frame) {
      frame.style.display = 'none';
      frame.src = '';
    }
    if (mapEl) mapEl.style.display = 'none';
    if (instantPane) instantPane.classList.remove('active');
    pending.classList.remove('processing','rejected','cancelled','pdf-preview-disabled');
    pending.classList.add('pdf-preview-disabled');
    pending.innerHTML = pdfPreviewDisabledPanelHtml(url, label);
    pending.style.display = 'flex';
  }
  function wireXmlPanelDownload(url, project){
    const btn = document.getElementById('vmXmlPanelDownload');
    if (!btn || !url) return;
    btn.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      try {
        await forceDownloadFile(url, xmlDownloadName(project));
      } catch (error) {
        window.PlatformUI?.alert?.((globalThis.PlatformLanguage?.text("projects","m_8226b65f65880f","Could not download XML file.") ?? "Could not download XML file.")) || alert((globalThis.PlatformLanguage?.text("projects","m_8226b65f65880f","Could not download XML file.") ?? "Could not download XML file."));
        console.error(error);
      }
    });
  }
  function portalBrandingAssetUrl(url){
    const raw = String(url || '').trim();
    if (!raw) return '';
    if (/^(https?:|blob:|data:)/i.test(raw)) return raw;
    if (raw.startsWith('/')) {
      try{
        const configured = String(window.__APP?.platformApiBase || '').trim().replace(/\/+$/, '');
        const host = String(location.hostname || '').toLowerCase();
        const base = raw.startsWith('/v1/')
          ? (configured || (host === '127.0.0.1' || host === 'localhost'
            ? ''
            : `${location.origin}/v1/platform`))
          : location.origin;
        if (!base) return '';
        return new URL(raw, base).href;
      }catch(e){ return raw; }
    }
    if (raw.startsWith('organizations/')) {
      const configured = String(window.__APP?.platformApiBase || '').trim().replace(/\/+$/, '');
      const host = String(location.hostname || '').toLowerCase();
      const base = configured || (host === '127.0.0.1' || host === 'localhost'
        ? ''
        : `${location.origin}/v1/platform`);
      if (!base) return '';
      return `${base}/${raw}`;
    }
    return raw;
  }
  function readCachedOrgBranding(){
    try{
      const raw = localStorage.getItem('fm_org_theme_v1');
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== 'object') return null;
      // Another account signed in on this browser may have written the cache.
      if (String(parsed.orgId || '') !== String(window.__APP?.userOrgId || window.__APP?.orgId || '').trim()) return null;
      return {
        logo_url: portalBrandingAssetUrl(parsed.logo || ''),
        primary_color: typeof parsed.primary === 'string' ? parsed.primary.trim() : '',
        secondary_color: typeof parsed.secondary === 'string' ? parsed.secondary.trim() : ''
      };
    }catch(e){
      return null;
    }
  }
  async function getOrganizationBrandingSnapshot(){
    let logoUrl = '';
    let primary = '';
    let secondary = '';
    try{
      const orgId = String(window.__APP?.userOrgId || '').trim();
      let org = null;
      if (orgId && window.PlatformAPI?.orgs?.portalState) {
        const state = await window.PlatformAPI.orgs.portalState(orgId);
        org = {
          branding: state?.branding || state?.branch?.data?.branding || {}
        };
      } else {
        const result = await postAction('org_get_my');
        org = result?.data?.success ? result?.data?.org : null;
      }
      if (org && typeof org === 'object'){
        logoUrl = portalBrandingAssetUrl(org?.branding?.logo || '');
        primary = String(org?.branding?.colors?.primary || org?.branding?.colors?.accent || '').trim();
        secondary = String(org?.branding?.colors?.secondary || '').trim();
      }
    }catch(e){}
    if (!logoUrl || !primary || !secondary){
      const cached = readCachedOrgBranding();
      if (cached){
        logoUrl = logoUrl || cached.logo_url || '';
        primary = primary || cached.primary_color || '';
        secondary = secondary || cached.secondary_color || '';
      }
    }
    if (!primary){
      primary = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    }
    if (!secondary){
      secondary = getComputedStyle(document.documentElement).getPropertyValue('--secondary').trim();
    }
    return {
      ...(logoUrl ? { logo_url: logoUrl } : {}),
      ...(primary ? { primary_color: primary } : {}),
      ...(secondary ? { secondary_color: secondary } : {})
    };
  }
  function buildInstantPdfFileName(project, variant){
    const fileAddress = displayAddressPlain(project).replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 48) || String(project?.id || 'instant');
    return variant === 'customer'
      ? `${fileAddress}_customer_facing_instant.pdf`
      : `${fileAddress}_standard_instant.pdf`;
  }
  function customerInfoEls(){
    return {
      name: document.getElementById('vmCustomerName'),
      email: document.getElementById('vmCustomerEmail'),
      phone: document.getElementById('vmCustomerPhone'),
      save: document.getElementById('vmCustomerSave')
    };
  }
  function readCustomerInfoDraft(){
    const els = customerInfoEls();
    return {
      name: String(els.name?.value || '').trim(),
      email: String(els.email?.value || '').trim(),
      phone: String(els.phone?.value || '').trim()
    };
  }
  function setCustomerInfoMeta(text, tone){
    void text;
    void tone;
  }
  function buildPreparedForPayload(draft){
    const name = String(draft?.name || '').trim();
    const email = String(draft?.email || '').trim();
    const phone = String(draft?.phone || '').trim();
    const payload = {
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {})
    };
    return Object.keys(payload).length ? payload : null;
  }
  async function flashCustomerSaveButton(button, text, durationMs){
    if (!button) return;
    button.textContent = text || (globalThis.PlatformLanguage?.text('projects','m_4bb4688766e904',"Saved") ?? "Saved");
    await new Promise((resolve) => setTimeout(resolve, Number(durationMs) || 650));
    button.textContent = (globalThis.PlatformLanguage?.text("projects","m_5bab3e72de1ebf","Save") ?? "Save");
  }
  function validateCustomerInfoDraft(draft, options){
    const hasAny = !!(draft?.name || draft?.email || draft?.phone);
    if (!hasAny) return;
  }
  function syncProjectRecord(project){
    const normalized = normalizeProjectRecord(project);
    const id = String(normalized?.id || '');
    if (!id) return normalized;
    lastProjectsById.set(id, normalized);
    allProjects = allProjects.map(item => String(item?.id || '') === id ? normalized : item);
    filteredProjects = filteredProjects.map(item => String(item?.id || '') === id ? normalized : item);
    if (panelEl) patchBadges([normalized]);
    return normalized;
  }
  function applyResidentFieldsToProject(project, draft){
    if (!project || typeof project !== 'object') return project;
    const resident = {
      ...(draft?.name ? { name: draft.name } : { name: '' }),
      ...(draft?.email ? { email: draft.email } : { email: '' }),
      ...(draft?.phone ? { phone: draft.phone } : { phone: '' })
    };
    project.resident = draft?.name || '';
    project.resident_name = draft?.name || '';
    project.resident_email = draft?.email || '';
    project.resident_phone = draft?.phone || '';
    project.residentEmail = draft?.email || '';
    project.residentPhone = draft?.phone || '';
    project.manifest = (project.manifest && typeof project.manifest === 'object') ? project.manifest : {};
    project.manifest.resident = resident;
    project.resident = draft?.name || '';
    return syncProjectRecord(project);
  }
  async function saveProjectCustomerInfo(project, options){
    const draft = options?.draft || readCustomerInfoDraft();
    validateCustomerInfoDraft(draft, options);
    const actor = currentActor ? currentActor() : {};
    const payload = {
      resident: {
        name: draft.name || null,
        email: draft.email || null,
        phone: draft.phone || null
      },
      ...(actor && Object.keys(actor).length ? { actor } : {})
    };
    const projectId = firstMeasureProjectId(project);
    if (!projectId) throw new Error((globalThis.PlatformLanguage?.text('projects','m_b415d005adf878',"FirstMeasure project id is unavailable.") ?? "FirstMeasure project id is unavailable."));
    await fmJson(`projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: {
        "Accept": 'application/json',
        "Content-Type": 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const normalized = applyResidentFieldsToProject(project, draft);
    if (!options?.silentSuccess) {
      setCustomerInfoMeta(draft.name || draft.email || draft.phone ? (globalThis.PlatformLanguage?.text('projects','m_82ea55e5099898',"Contact info saved.") ?? "Contact info saved.") : (globalThis.PlatformLanguage?.text('projects','m_41d4335f00b051',"Contact info cleared.") ?? "Contact info cleared."), 'ok');
    }
    return { draft, project: normalized };
  }
  function setDlButton(aEl, url, label, iconClass, enabled){
    if (!aEl) return;
    aEl.innerHTML = `<i class="${iconClass}"></i> ${escapeHtml(label)}`;
    if (enabled && url){ aEl.classList.remove('disabled'); aEl.removeAttribute('aria-disabled'); aEl.href = url; aEl.style.display = 'flex'; }
    else { aEl.classList.add('disabled'); aEl.setAttribute('aria-disabled','true'); aEl.href = '#'; aEl.style.display = enabled === false ? 'none' : 'flex'; }
  }
  async function softFileExists(url){
    if (!url) return false;
    const now = Date.now();
    const cached = __fileExistsCache.get(url);
    if (cached && (now - cached.t) < 60000) return !!cached.ok;
    let ok = false;
    try{ const r = await fetch(url, { method:'HEAD', cache:'no-store' }); if (r && r.ok){ __fileExistsCache.set(url, { ok:true, t: now }); return true; } if (r && (r.status === 404 || r.status === 410)){ __fileExistsCache.set(url, { ok:false, t: now }); return false; } }catch(e){}
    try{ const r = await fetch(url, { method: 'GET', cache: 'no-store', headers: { "Range": 'bytes=0-0' } }); if (r && (r.status === 206 || r.status === 200)) ok = true; else if (r && (r.status === 404 || r.status === 410)) ok = false; else ok = !!(r && r.ok); try{ if (r && r.body && r.body.cancel) r.body.cancel(); }catch(e){} }catch(e){ ok = false; }
    __fileExistsCache.set(url, { ok, t: now });
    return ok;
  }
  async function forceDownloadFile(url, filename){
    if (!url) return;
    const res = await fetch(url, { method:'GET', cache:'no-store', credentials:'same-origin' });
    if (!res.ok) throw new Error(((v0) => globalThis.PlatformLanguage?.text("projects","m_ee772ac651c745",`Download failed (${v0})`,{v0}) ?? `Download failed (${v0})`)(res.status));
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = objUrl; a.download = filename || 'download'; a.style.display = 'none'; document.body.appendChild(a); a.click();
    setTimeout(()=>{ try{ URL.revokeObjectURL(objUrl); }catch(e){} try{ a.remove(); }catch(e){} }, 1500);
  }
  async function forceDownloadPostedFile(path, payload, filename){
    const paths = Array.isArray(path) ? path.filter(Boolean) : [path].filter(Boolean);
    let lastError = null;
    let blob = null;
    for (let index = 0; index < paths.length; index += 1) {
      const res = await fetch(fmUrl(paths[index]), {
        method: 'POST',
        headers: {
          "Accept": 'application/pdf',
          "Content-Type": 'application/json'
        },
        body: JSON.stringify(payload || {}),
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (res.ok) {
        blob = await res.blob();
        break;
      }
      let message = ((v0) => globalThis.PlatformLanguage?.text("projects","m_ee772ac651c745",`Download failed (${v0})`,{v0}) ?? `Download failed (${v0})`)(res.status);
      try{
        const data = await res.json();
        message = String(data?.message || data?.error || message);
      }catch(e){}
      lastError = new Error(message);
      if (res.status !== 404 || index === paths.length - 1) {
        throw lastError;
      }
    }
    if (!blob) {
      throw lastError || new Error((globalThis.PlatformLanguage?.text('projects','m_13fa388b0577c8',"Download failed.") ?? "Download failed."));
    }
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename || 'download.pdf';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(()=>{ try{ URL.revokeObjectURL(objUrl); }catch(e){} try{ a.remove(); }catch(e){} }, 1500);
  }
  function hideDlButton(aEl){
    if (!aEl) return;
    aEl.style.display = 'none'; aEl.classList.add('disabled'); aEl.setAttribute('aria-disabled','true'); aEl.href = '#'; aEl.removeAttribute('download'); aEl.onclick = null; aEl.onmousedown = null;
  }
  function showDlButton(aEl, url, label, iconClass, opts){
    if (!aEl) return;
    const o = opts || {};
    aEl.innerHTML = `<i class="${iconClass}"></i> ${escapeHtml(label)}`;
    aEl.classList.remove('disabled'); aEl.removeAttribute('aria-disabled'); aEl.style.display = 'flex';
    aEl.onclick = null; aEl.onmousedown = null; aEl.removeAttribute('download');
    if (o.forceDownload){
      aEl.href = '#'; aEl.removeAttribute('target');
      aEl.onclick = async (e)=>{ e.preventDefault(); e.stopPropagation(); try{ await forceDownloadFile(url, o.downloadName || 'model_data.xml'); }catch(err){ window.PlatformUI?.alert?.((globalThis.PlatformLanguage?.text("projects","m_5de7e268ab9335","Could not download file.") ?? "Could not download file.")) || alert((globalThis.PlatformLanguage?.text("projects","m_5de7e268ab9335","Could not download file.") ?? "Could not download file.")); console.error(err); } };
      return;
    }
    aEl.href = url;
    if (o.downloadName){ aEl.setAttribute('download', o.downloadName); aEl.removeAttribute('target'); }
  }

  async function openModal(p){
    if (!p?._forceLegacyViewer && window.Portal?.modules?.request?.openProject) {
      closeModal();
      window.Portal.modules.request.openProject(normalizeProjectRecord(p));
      return;
    }
    const requestedProject = normalizeProjectRecord(p);
    const preferInstantOpen = !!requestedProject?._preferInstantOpen;
    modalOpen = true;
    const myNonce = ++__modalNonce;
    currentModalId = String(requestedProject?.id || '');
    currentModalGroup = projectStatusGroup(requestedProject);
    currentModalProject = requestedProject;
    currentModalCustomerSave = null;

    cancelInstantWork();
    resetInstantCanvasSurface();
    hideInstantPane();
    hideFullReportUpgradeDialog();
    renderModalTabs({ showMap: false, showMeasurements: false, activeMainTab: '' });
    renderMeasurementTabs({ show: false });
    renderModalFooter({ show: false });
    renderSidebarActions({});
    clearExtraMarkers();
    const pendingShell = document.getElementById('vmPending');
    if (pendingShell) {
      pendingShell.classList.remove('processing','rejected','cancelled');
      pendingShell.style.display = 'none';
      pendingShell.innerHTML = '';
    }
    const customerEls = customerInfoEls();
    const applyCustomerDraftToInputs = (projectRecord) => {
      const resident = resolveResidentFields(projectRecord);
      if (customerEls.name) customerEls.name.value = resident.name || '';
      if (customerEls.email) customerEls.email.value = resident.email || '';
      if (customerEls.phone) customerEls.phone.value = resident.phone || '';
    };
    applyCustomerDraftToInputs(requestedProject);
    setCustomerInfoMeta((globalThis.PlatformLanguage?.text('projects','m_f32282581cf29c',"Saved per project.") ?? "Saved per project."));
    $('#vmAddress', panelEl).textContent = requestedProject?.address || displayAddressPlain(requestedProject) || '\u2014';
    $('#vmIssuer', panelEl).textContent = requestedProject?.issuer || '-';
    $('#vmIssuerEmail', panelEl).textContent = requestedProject?.issuer_email || '-';
    $('#vmDate', panelEl).textContent = formatDate(requestedProject?.created_at);
    $('#vOverlay', panelEl).classList.add('active');

    p = normalizeProjectRecord(await hydrateProjectDetails(requestedProject));
    if (!modalOpen || myNonce !== __modalNonce) return;
    if (p?.refund_pending && (p?.instant_only || p?.instant_enabled || String(p?.report_mode || '').trim().toLowerCase() === 'instant')) {
      await ensureInstantRejectionRefund(p);
      if (!modalOpen || myNonce !== __modalNonce) return;
    }
    currentModalId = String(p.id);
    currentModalGroup = projectStatusGroup(p);
    currentModalProject = p;
    window.dispatchEvent(new CustomEvent('fm:modal:open', { detail:{ open:true, id:String(p.id) } }));

    $('#vmAddress', panelEl).textContent = p.address || displayAddressPlain(p) || '\u2014';
    applyCustomerDraftToInputs(p);
    $('#vmIssuer', panelEl).textContent = p.issuer || '-';
    $('#vmIssuerEmail', panelEl).textContent = p.issuer_email || '-';
    $('#vmDate', panelEl).textContent = formatDate(p.created_at);

    const wireCustomerInfo = () => {
      const resident = resolveResidentFields(p);
      const baseline = {
        name: resident.name || '',
        email: resident.email || '',
        phone: resident.phone || ''
      };
      applyCustomerDraftToInputs(p);
      setCustomerInfoMeta(baseline.name || baseline.email || baseline.phone ? (globalThis.PlatformLanguage?.text('projects','m_26c6cc9deaa942',"Loaded from this project.") ?? "Loaded from this project.") : (globalThis.PlatformLanguage?.text('projects','m_f32282581cf29c',"Saved per project.") ?? "Saved per project."));
      const markDirty = () => setCustomerInfoMeta((globalThis.PlatformLanguage?.text('projects','m_6ab3fe9280d969',"Unsaved changes.") ?? "Unsaved changes."));
      [customerEls.name, customerEls.email, customerEls.phone].forEach((input) => {
        if (!input) return;
        input.oninput = markDirty;
      });
      if (customerEls.save) {
        customerEls.save.onclick = async () => {
          try {
            customerEls.save.disabled = true;
            customerEls.save.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Saving';
            const result = await saveProjectCustomerInfo(p);
            p = result.project || p;
            currentModalProject = p;
            await flashCustomerSaveButton(customerEls.save, (globalThis.PlatformLanguage?.text('projects','m_4bb4688766e904',"Saved") ?? "Saved"), 650);
          } catch (error) {
            setCustomerInfoMeta(error?.message || (globalThis.PlatformLanguage?.text('projects','m_71c5dfdf68e84f',"Could not save contact info.") ?? "Could not save contact info."), 'error');
            window.Portal?.ui?.showToast?.((globalThis.PlatformLanguage?.text("projects","m_f9a48356b663a0","Contact info") ?? "Contact info"), error?.message || (globalThis.PlatformLanguage?.text('projects','m_71c5dfdf68e84f',"Could not save contact info.") ?? "Could not save contact info."), false);
          } finally {
            customerEls.save.disabled = false;
            customerEls.save.textContent = (globalThis.PlatformLanguage?.text("projects","m_5bab3e72de1ebf","Save") ?? "Save");
          }
        };
      }
      currentModalCustomerSave = async (options = {}) => {
        try {
          if (customerEls.save) {
            customerEls.save.disabled = true;
            customerEls.save.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Saving';
          }
          const result = await saveProjectCustomerInfo(p, options);
          p = result.project || p;
          currentModalProject = p;
          if (!options.silentSuccess) {
            setCustomerInfoMeta((globalThis.PlatformLanguage?.text('projects','m_82ea55e5099898',"Contact info saved.") ?? "Contact info saved."), 'ok');
          }
          return result;
        } catch (error) {
          setCustomerInfoMeta(error?.message || (globalThis.PlatformLanguage?.text('projects','m_71c5dfdf68e84f',"Could not save contact info.") ?? "Could not save contact info."), 'error');
          throw error;
        } finally {
          if (customerEls.save) {
            customerEls.save.disabled = false;
            customerEls.save.textContent = (globalThis.PlatformLanguage?.text("projects","m_5bab3e72de1ebf","Save") ?? "Save");
          }
        }
      };
    };
    wireCustomerInfo();

    // Project type
    const tm = getTypeMeta(p);
    const vmTypeItem = $('#vmTypeItem', panelEl);
    const vmType = $('#vmType', panelEl);
    if (vmTypeItem && vmType){
      vmTypeItem.style.display = '';
      vmType.innerHTML = `<span class="v-type-pill" style="background:${tm.color};"><i class="fas ${tm.icon}"></i> ${escapeHtml(tm.label)}</span>`;
    }
    const vmScopeItem = $('#vmScopeItem', panelEl);
    const vmScope = $('#vmScope', panelEl);
    if (vmScopeItem && vmScope){
      vmScopeItem.style.display = '';
      vmScope.textContent = projectScopeLabel(p);
    }

    // CC emails
    const ccArr = Array.isArray(p.cc_emails) ? p.cc_emails : [];
    const vmCcItem = $('#vmCcItem', panelEl);
    const vmCcEmails = $('#vmCcEmails', panelEl);
    if (vmCcItem && vmCcEmails){
      if (ccArr.length){ vmCcItem.style.display = ''; vmCcEmails.innerHTML = ccArr.map(e => `<span class="v-cc-chip">${escapeHtml(e)}</span>`).join(''); }
      else { vmCcItem.style.display = 'none'; }
    }

    // Tech notes
    const techNotes = p.tech_notes || '';
    const vmTechNotesItem = $('#vmTechNotesItem', panelEl);
    const vmTechNotes = $('#vmTechNotes', panelEl);
    if (vmTechNotesItem && vmTechNotes){
      if (techNotes){ vmTechNotesItem.style.display = ''; vmTechNotes.textContent = techNotes; }
      else { vmTechNotesItem.style.display = 'none'; }
    }

    const statusEl = $('#vmStatus', panelEl);
    const frame = $('#vmFrame', panelEl);
    const mapEl = document.getElementById('vmMapCanvas');
    const instantPane = document.getElementById('vmInstantPane');
    const pending = document.getElementById('vmPending');
    const dlReport = $('#vmDlReport', panelEl);
    const dlSummary = $('#vmDlSummary', panelEl);
    const dlXml = $('#vmDlXml', panelEl);

    pending.classList.remove('processing','rejected','cancelled','pdf-preview-disabled');
    pending.style.display = 'none'; pending.innerHTML = '';
    hideDlButton(dlReport); hideDlButton(dlSummary); hideDlButton(dlXml);

    const st = String(p.status || '');
    const isRejected = st.toLowerCase() === 'rejected_no_coverage' || st.toLowerCase() === 'rejected';
    const isCancelled = st.toLowerCase() === 'cancelled';
    const linkedFullProject = p?._linkedFullProject ? normalizeProjectRecord(p._linkedFullProject) : null;
    const parentDls = projectDownloads(p);
    const linkedDls = linkedFullProject ? projectDownloads(linkedFullProject) : null;
    const parentFullReady = !isRejected && !isCancelled && !!parentDls.hasReportFlag;
    const linkedFullReady = !isRejected && !isCancelled && !!linkedDls?.hasReportFlag;
    const fullProject = linkedFullReady ? linkedFullProject : (parentFullReady ? p : (linkedFullProject || p));
    const dls = linkedFullReady ? linkedDls : (parentFullReady ? parentDls : (linkedDls || parentDls));
    const hasFullReady = !isRejected && !isCancelled && !!dls.hasReportFlag;
    const fullReworkMeta = completedCustomerReworkMeta(fullProject);
    const fullReportIsCorrected = fullReworkMeta.completed;
    const fullReworkPending = activeCustomerReworkMeta(fullProject).active;
    const hasInstant = !isRejected && !isCancelled && projectSupportsInstant(p);
    const wantsFullTab = hasInstant && (projectReportMode(p) === 'both' || !!linkedFullProject || hasFullReady);
    let xmlDownloadReady = !!(dls.xmlUrl && (p?.xml_url || fullProject?.xml_url || linkedFullProject?.xml_url));
    let activeMainTab = (hasInstant || hasFullReady) ? 'measurements' : 'map';
    let activeMeasurementTab = (preferInstantOpen && hasInstant) ? 'instant' : (hasFullReady ? 'standard' : 'instant');

    if (hasInstant) {
      const sidebarOrderLabel = () => `<i class="fas fa-file-lines"></i> ${globalThis.PlatformLanguage?.htmlText('projects','order_full_report_amount','Order Full Report - '+window.PlatformCommerce.credit(fullReportBasePrice(p)),{amount:window.PlatformCommerce.credit(fullReportBasePrice(p))}) ?? ('Order Full Report - '+window.PlatformCommerce.credit(fullReportBasePrice(p)))}`;
      const measurementTabs = () => {
        const tabs = [];
        if (hasInstant) {
          tabs.push({
            id: 'instant',
            get label(){ return (globalThis.PlatformLanguage?.text("projects","m_b347d50e8516d3","Instant") ?? "Instant"); },
            icon: 'fa-bolt',
            active: activeMeasurementTab === 'instant'
          });
        }
        if (wantsFullTab) {
          tabs.push({
            id: 'standard',
            label: fullReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_7a7059bde880f7',"Corrected") ?? "Corrected") : (globalThis.PlatformLanguage?.text('projects','m_00f3e8b60aebc9',"Standard") ?? "Standard"),
            icon: hasFullReady ? 'fa-file-pdf' : 'fa-circle-notch fa-spin',
            active: activeMeasurementTab === 'standard',
            disabled: !hasFullReady,
            pending: !hasFullReady
          });
          tabs.push({
            id: 'customer',
            label: fullReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_9e098701abaa2c',"Customer Copy") ?? "Customer Copy") : (globalThis.PlatformLanguage?.text('projects','m_ae8e4953e07d70',"Customer") ?? "Customer"),
            icon: hasFullReady ? 'fa-file-lines' : 'fa-circle-notch fa-spin',
            active: activeMeasurementTab === 'customer',
            disabled: !hasFullReady,
            pending: !hasFullReady
          });
          if (xmlDownloadReady) {
            tabs.push({
              id: 'xml',
              get label(){ return (globalThis.PlatformLanguage?.text("projects","m_8efb983a491620","XML") ?? "XML"); },
              icon: hasFullReady ? 'fa-code' : 'fa-circle-notch fa-spin',
              active: activeMeasurementTab === 'xml',
              disabled: !hasFullReady,
              pending: !hasFullReady
            });
          }
          if (fullReworkPending) {
            tabs.push({
              id: 'changes',
              get label(){ return (globalThis.PlatformLanguage?.text("projects","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending"); },
              icon: 'fa-clock-rotate-left',
              active: activeMeasurementTab === 'changes'
            });
          }
        }
        return tabs;
      };
      const renderCurrentTabs = () => {
        renderModalTabs({
          showInfo: true,
          showMap: true,
          showMeasurements: true,
          activeMainTab
        });
        renderMeasurementTabs({
          show: activeMainTab === 'measurements',
          tabs: activeMainTab === 'measurements' ? measurementTabs() : []
        });
      };
      const renderInstantSidebar = (popHtml = '') => {
        let actionsHtml = '';
        if (projectReportMode(p) === 'instant' && !linkedFullProject) {
          actionsHtml = `<button type="button" id="vmOrderFull" class="v-dlbtn">${sidebarOrderLabel()}</button>`;
        } else if (!hasFullReady && wantsFullTab) {
          actionsHtml = `<div class="v-side-chip pending"><i class="fas fa-circle-notch"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_058d2a2e01bd08"," Full report is still processing") ?? " Full report is still processing")}</div>`;
        }
        actionsHtml += pendingCustomerReworkNoticeHtml(fullProject);
        renderSidebarActions({
          actionsHtml,
          popActive: !!popHtml,
          popHtml
        });
      };
      const wireOrderUpgradeButton = () => {
        const orderFullBtn = document.getElementById('vmOrderFull');
        if (!orderFullBtn) return;
        orderFullBtn.addEventListener('click', () => showFullReportUpgradeDialog(p));
      };
      const ensureFullDownloadsLoaded = async () => {
        if (!hasFullReady) return;
        const [hasReport, hasSummary, hasXml] = await Promise.all([softFileExists(dls.reportUrl), softFileExists(dls.summaryUrl), softFileExists(dls.xmlUrl)]);
        if (!modalOpen || __modalNonce !== myNonce) return;
        if (hasReport) showDlButton(dlReport, dls.reportUrl, fullReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_74b044783b2a3e',"Download Corrected Report PDF") ?? "Download Corrected Report PDF") : (globalThis.PlatformLanguage?.text('projects','m_7d54357160f795',"Download Report PDF") ?? "Download Report PDF"), 'fas fa-file-pdf'); else hideDlButton(dlReport);
        if (hasSummary) showDlButton(dlSummary, dls.summaryUrl, fullReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_9222c2e07a3df0',"Download Corrected Customer PDF") ?? "Download Corrected Customer PDF") : (globalThis.PlatformLanguage?.text('projects','m_09128dde31d325',"Download Customer PDF") ?? "Download Customer PDF"), 'fas fa-file-lines'); else hideDlButton(dlSummary);
        if (hasXml){
          showDlButton(dlXml, dls.xmlUrl, (globalThis.PlatformLanguage?.text('projects','m_175a65008ef30d',"Download XML Model") ?? "Download XML Model"), 'fas fa-code', { forceDownload: true, downloadName: xmlDownloadName(fullProject) });
          if (!xmlDownloadReady) {
            xmlDownloadReady = true;
            renderCurrentTabs();
            wireTabHandlers();
          }
        } else {
          hideDlButton(dlXml);
        }
      };
      const showChangesPendingView = async () => {
        if (!fullReworkPending) return;
        activeMainTab = 'measurements';
        activeMeasurementTab = 'changes';
        setModalTabState('measurements');
        renderCurrentTabs();
        wireTabHandlers();
        frame.style.display = 'none';
        frame.src = '';
        mapEl.style.display = 'none';
        if (instantPane) instantPane.classList.remove('active');
        pending.classList.remove('processing','rejected','cancelled','pdf-preview-disabled');
        pending.innerHTML = pendingCustomerReworkPanelHtml(fullProject);
        pending.style.display = 'block';
        renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
        renderModalFooter({ show: false });
        await ensureFullDownloadsLoaded();
      };
      const wireTabHandlers = () => {
        document.getElementById('vmTabInfo')?.addEventListener('click', () => {
          if (activeMainTab === 'info') return;
          showInfoView();
        });
        document.getElementById('vmTabMap')?.addEventListener('click', () => {
          if (activeMainTab === 'map' && mapEl?.style.display === 'block') return;
          showMapView();
        });
        document.getElementById('vmTabMeasurements')?.addEventListener('click', () => {
          if (activeMainTab === 'measurements') return;
          if (activeMeasurementTab === 'changes' && fullReworkPending) {
            void showChangesPendingView();
          } else if (activeMeasurementTab === 'xml' && hasFullReady && xmlDownloadReady) {
            void showXmlView();
          } else if (activeMeasurementTab === 'customer' && hasFullReady) {
            void showCustomerView();
          } else if (hasFullReady) {
            void showStandardView();
          } else {
            showInstantView();
          }
        });
        document.getElementById('vmSubTabInstant')?.addEventListener('click', () => {
          if (activeMainTab === 'measurements' && activeMeasurementTab === 'instant' && instantPane?.classList.contains('active')) return;
          showInstantView();
        });
        document.getElementById('vmSubTabStandard')?.addEventListener('click', () => {
          if (!hasFullReady || (activeMainTab === 'measurements' && activeMeasurementTab === 'standard')) return;
          void showStandardView();
        });
        document.getElementById('vmSubTabCustomer')?.addEventListener('click', () => {
          if (!hasFullReady || (activeMainTab === 'measurements' && activeMeasurementTab === 'customer')) return;
          void showCustomerView();
        });
        document.getElementById('vmSubTabXml')?.addEventListener('click', () => {
          if (!hasFullReady || !xmlDownloadReady || (activeMainTab === 'measurements' && activeMeasurementTab === 'xml')) return;
          void showXmlView();
        });
        document.getElementById('vmSubTabChanges')?.addEventListener('click', () => {
          if (!fullReworkPending || (activeMainTab === 'measurements' && activeMeasurementTab === 'changes')) return;
          void showChangesPendingView();
        });
      };
      statusEl.textContent = fullReworkPending ? (globalThis.PlatformLanguage?.text("projects","audit_5dbc6dff430e8d","CHANGES PENDING") ?? "CHANGES PENDING") : (hasFullReady ? (fullReportIsCorrected ? (globalThis.PlatformLanguage?.text("projects","audit_1c4b7f4ada5422","CORRECTED REPORT READY") ?? "CORRECTED REPORT READY") : (globalThis.PlatformLanguage?.text("projects","audit_843f745c483e81","INSTANT + FULL") ?? "INSTANT + FULL")) : (wantsFullTab ? (globalThis.PlatformLanguage?.text("projects","audit_325cb33dd4a5d6","FULL REPORT PROCESSING") ?? "FULL REPORT PROCESSING") : (globalThis.PlatformLanguage?.text("projects","audit_e0507c184559a7","INSTANT REPORT") ?? "INSTANT REPORT")));
      statusEl.style.color = '#8ab4f8';
      renderCurrentTabs();

      const showInfoView = () => {
        activeMainTab = 'info';
        setModalTabState('info');
        renderCurrentTabs();
        wireTabHandlers();
        frame.style.display = 'none';
        frame.src = '';
        mapEl.style.display = 'none';
        if (instantPane) instantPane.classList.remove('active');
        hidePdfPreviewDisabledPanel(pending);
        pending.style.display = 'none';
        renderModalFooter({ show: false });
      };

      const showMapView = () => {
        activeMainTab = 'map';
        setModalTabState('map');
        renderCurrentTabs();
        wireTabHandlers();
        frame.style.display = 'none';
        frame.src = '';
        mapEl.style.display = 'block';
        if (instantPane) instantPane.classList.remove('active');
        hidePdfPreviewDisabledPanel(pending);
        pending.style.display = 'none';
        renderProjectMap(p);
        renderInstantSidebar();
        wireOrderUpgradeButton();
        renderModalFooter({
          show: false,
          leftHtml: '',
          rightHtml: '',
          popActive: false,
          popHtml: ''
        });
      };

      const showInstantView = () => {
        activeMainTab = 'measurements';
        activeMeasurementTab = 'instant';
        setModalTabState('measurements');
        renderCurrentTabs();
        wireTabHandlers();
        frame.style.display = 'none';
        frame.src = '';
        mapEl.style.display = 'none';
        if (instantPane) instantPane.classList.add('active');
        hidePdfPreviewDisabledPanel(pending);
        pending.style.display = 'none';

        renderInstantSidebar();
        wireOrderUpgradeButton();
        renderModalFooter({
          show: false,
          leftHtml: '',
          rightHtml: '',
          popActive: false,
          popHtml: ''
        });
        if (hasFullReady) void ensureFullDownloadsLoaded();
        void loadInstantForProject(p, myNonce);
      };

      const showStandardView = async () => {
        if (!hasFullReady) return;
        activeMainTab = 'measurements';
        activeMeasurementTab = 'standard';
        setModalTabState('measurements');
        renderCurrentTabs();
        wireTabHandlers();
        if (pdfPreviewDisabled) {
          showPdfPreviewDisabledPanel({ pending, frame, mapEl, instantPane, url: dls.reportUrl, label: fullReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_9da3458d21c94e',"Corrected report") ?? "Corrected report") : (globalThis.PlatformLanguage?.text('projects','m_c47c2ce6bb05c0',"Report") ?? "Report") });
        } else {
          hidePdfPreviewDisabledPanel(pending);
          frame.style.display = 'block';
          frame.src = dls.reportUrl ? (dls.reportUrl + '#view=FitH') : '';
          pending.style.display = 'none';
        }
        mapEl.style.display = 'none';
        if (instantPane) instantPane.classList.remove('active');
        renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
        renderModalFooter({ show: false });
        await ensureFullDownloadsLoaded();
      };

      const showCustomerView = async () => {
        if (!hasFullReady) return;
        activeMainTab = 'measurements';
        activeMeasurementTab = 'customer';
        setModalTabState('measurements');
        renderCurrentTabs();
        wireTabHandlers();
        if (pdfPreviewDisabled) {
          showPdfPreviewDisabledPanel({ pending, frame, mapEl, instantPane, url: dls.summaryUrl, label: fullReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_690327a7486605',"Corrected customer copy") ?? "Corrected customer copy") : (globalThis.PlatformLanguage?.text('projects','m_d2b7446d4a96f1',"Customer copy") ?? "Customer copy") });
        } else {
          hidePdfPreviewDisabledPanel(pending);
          frame.style.display = 'block';
          frame.src = dls.summaryUrl ? (dls.summaryUrl + '#view=FitH') : '';
          pending.style.display = 'none';
        }
        mapEl.style.display = 'none';
        if (instantPane) instantPane.classList.remove('active');
        renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
        renderModalFooter({ show: false });
        await ensureFullDownloadsLoaded();
      };
      const showXmlView = async () => {
        if (!hasFullReady || !xmlDownloadReady || !dls.xmlUrl) return;
        activeMainTab = 'measurements';
        activeMeasurementTab = 'xml';
        setModalTabState('measurements');
        renderCurrentTabs();
        wireTabHandlers();
        frame.style.display = 'none';
        frame.src = '';
        mapEl.style.display = 'none';
        if (instantPane) instantPane.classList.remove('active');
        pending.classList.remove('processing','rejected','cancelled','pdf-preview-disabled');
        pending.innerHTML = xmlDownloadPanelHtml();
        pending.style.display = 'block';
        wireXmlPanelDownload(dls.xmlUrl, fullProject);
        renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
        renderModalFooter({ show: false });
        await ensureFullDownloadsLoaded();
      };

      $('#vOverlay', panelEl).classList.add('active');
      wireTabHandlers();
      if (hasFullReady && !preferInstantOpen) {
        void showStandardView();
      } else {
        showInstantView();
      }
      return;
    }

    const standaloneFullReady = !isRejected && !isCancelled && !!dls.hasReportFlag;
    const standaloneReworkMeta = completedCustomerReworkMeta(fullProject);
    const standaloneReportIsCorrected = standaloneReworkMeta.completed;
    const standaloneReworkPending = activeCustomerReworkMeta(fullProject).active;
    let standaloneXmlDownloadReady = !!(dls.xmlUrl && (p?.xml_url || fullProject?.xml_url));
    let standaloneMainTab = standaloneFullReady ? 'measurements' : 'map';
    let standaloneMeasurementTab = 'standard';
    const standaloneMeasurementTabs = () => {
      if (!standaloneFullReady) return [];
      const tabs = [
        { id: 'standard', label: standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_7a7059bde880f7',"Corrected") ?? "Corrected") : (globalThis.PlatformLanguage?.text('projects','m_00f3e8b60aebc9',"Standard") ?? "Standard"), icon: 'fa-file-pdf', active: standaloneMeasurementTab === 'standard' },
        { id: 'customer', label: standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_9e098701abaa2c',"Customer Copy") ?? "Customer Copy") : (globalThis.PlatformLanguage?.text('projects','m_ae8e4953e07d70',"Customer") ?? "Customer"), icon: 'fa-file-lines', active: standaloneMeasurementTab === 'customer' }
      ];
      if (standaloneXmlDownloadReady) {
        tabs.push({ id: 'xml', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_8efb983a491620","XML") ?? "XML"); }, icon: 'fa-code', active: standaloneMeasurementTab === 'xml' });
      }
      if (standaloneReworkPending) {
        tabs.push({ id: 'changes', get label(){ return (globalThis.PlatformLanguage?.text("projects","m_070d836d7b27e3","Changes Pending") ?? "Changes Pending"); }, icon: 'fa-clock-rotate-left', active: standaloneMeasurementTab === 'changes' });
      }
      return tabs;
    };
    const renderStandaloneTabs = () => {
      renderModalTabs({
        showInfo: true,
        showMap: true,
        showMeasurements: standaloneFullReady,
        activeMainTab: standaloneMainTab
      });
      renderMeasurementTabs({
        show: standaloneMainTab === 'measurements',
        tabs: standaloneMainTab === 'measurements' ? standaloneMeasurementTabs() : []
      });
    };
    const showStandaloneInfoView = () => {
      standaloneMainTab = 'info';
      setModalTabState('info');
      renderStandaloneTabs();
      wireStandaloneTabHandlers();
      frame.style.display = 'none';
      frame.src = '';
      mapEl.style.display = 'none';
      if (instantPane) instantPane.classList.remove('active');
      hidePdfPreviewDisabledPanel(pending);
      pending.style.display = 'none';
      renderModalFooter({ show: false });
    };
    const showStandaloneMapView = () => {
      standaloneMainTab = 'map';
      setModalTabState('map');
      renderStandaloneTabs();
      wireStandaloneTabHandlers();
      frame.style.display = 'none';
      frame.src = '';
      mapEl.style.display = 'block';
      if (instantPane) instantPane.classList.remove('active');
      hidePdfPreviewDisabledPanel(pending);
      pending.style.display = 'none';
      renderProjectMap(p);
      renderSidebarActions({ actionsHtml: pendingCustomerReworkNoticeHtml(fullProject) });
      renderModalFooter({ show: false });
    };
    const ensureStandaloneDownloadsLoaded = async () => {
      if (!standaloneFullReady) return;
      const [hasReport, hasSummary, hasXml] = await Promise.all([softFileExists(dls.reportUrl), softFileExists(dls.summaryUrl), softFileExists(dls.xmlUrl)]);
      if (!modalOpen || __modalNonce !== myNonce) return;
      if (hasReport) showDlButton(dlReport, dls.reportUrl, standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_74b044783b2a3e',"Download Corrected Report PDF") ?? "Download Corrected Report PDF") : (globalThis.PlatformLanguage?.text('projects','m_7d54357160f795',"Download Report PDF") ?? "Download Report PDF"), 'fas fa-file-pdf'); else hideDlButton(dlReport);
      if (hasSummary) showDlButton(dlSummary, dls.summaryUrl, standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_9222c2e07a3df0',"Download Corrected Customer PDF") ?? "Download Corrected Customer PDF") : (globalThis.PlatformLanguage?.text('projects','m_09128dde31d325',"Download Customer PDF") ?? "Download Customer PDF"), 'fas fa-file-lines'); else hideDlButton(dlSummary);
      if (hasXml){
        showDlButton(dlXml, dls.xmlUrl, (globalThis.PlatformLanguage?.text('projects','m_175a65008ef30d',"Download XML Model") ?? "Download XML Model"), 'fas fa-code', { forceDownload: true, downloadName: xmlDownloadName(p) });
        if (!standaloneXmlDownloadReady) {
          standaloneXmlDownloadReady = true;
          renderStandaloneTabs();
          wireStandaloneTabHandlers();
        }
      } else {
        hideDlButton(dlXml);
      }
    };
    const showStandaloneStandardView = async () => {
      if (!standaloneFullReady) return;
      standaloneMainTab = 'measurements';
      standaloneMeasurementTab = 'standard';
      setModalTabState('measurements');
      renderStandaloneTabs();
      wireStandaloneTabHandlers();
      if (pdfPreviewDisabled) {
        showPdfPreviewDisabledPanel({ pending, frame, mapEl, instantPane, url: dls.reportUrl, label: standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_9da3458d21c94e',"Corrected report") ?? "Corrected report") : (globalThis.PlatformLanguage?.text('projects','m_c47c2ce6bb05c0',"Report") ?? "Report") });
      } else {
        hidePdfPreviewDisabledPanel(pending);
        frame.style.display = 'block';
        frame.src = dls.reportUrl ? (dls.reportUrl + '#view=FitH') : '';
        pending.style.display = 'none';
      }
      mapEl.style.display = 'none';
      if (instantPane) instantPane.classList.remove('active');
      renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
      renderModalFooter({ show: false });
      await ensureStandaloneDownloadsLoaded();
    };
    const showStandaloneCustomerView = async () => {
      if (!standaloneFullReady) return;
      standaloneMainTab = 'measurements';
      standaloneMeasurementTab = 'customer';
      setModalTabState('measurements');
      renderStandaloneTabs();
      wireStandaloneTabHandlers();
      if (pdfPreviewDisabled) {
        showPdfPreviewDisabledPanel({ pending, frame, mapEl, instantPane, url: dls.summaryUrl, label: standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text('projects','m_690327a7486605',"Corrected customer copy") ?? "Corrected customer copy") : (globalThis.PlatformLanguage?.text('projects','m_d2b7446d4a96f1',"Customer copy") ?? "Customer copy") });
      } else {
        hidePdfPreviewDisabledPanel(pending);
        frame.style.display = 'block';
        frame.src = dls.summaryUrl ? (dls.summaryUrl + '#view=FitH') : '';
        pending.style.display = 'none';
      }
      mapEl.style.display = 'none';
      if (instantPane) instantPane.classList.remove('active');
      renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
      renderModalFooter({ show: false });
      await ensureStandaloneDownloadsLoaded();
    };
    const showStandaloneXmlView = async () => {
      if (!standaloneFullReady || !standaloneXmlDownloadReady || !dls.xmlUrl) return;
      standaloneMainTab = 'measurements';
      standaloneMeasurementTab = 'xml';
      setModalTabState('measurements');
      renderStandaloneTabs();
      wireStandaloneTabHandlers();
      frame.style.display = 'none';
      frame.src = '';
      mapEl.style.display = 'none';
      if (instantPane) instantPane.classList.remove('active');
      pending.classList.remove('processing','rejected','cancelled','pdf-preview-disabled');
      pending.innerHTML = xmlDownloadPanelHtml();
      pending.style.display = 'block';
      wireXmlPanelDownload(dls.xmlUrl, p);
      renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
      renderModalFooter({ show: false });
      await ensureStandaloneDownloadsLoaded();
    };
    const showStandaloneChangesPendingView = async () => {
      if (!standaloneReworkPending) return;
      standaloneMainTab = 'measurements';
      standaloneMeasurementTab = 'changes';
      setModalTabState('measurements');
      renderStandaloneTabs();
      wireStandaloneTabHandlers();
      frame.style.display = 'none';
      frame.src = '';
      mapEl.style.display = 'none';
      if (instantPane) instantPane.classList.remove('active');
      pending.classList.remove('processing','rejected','cancelled','pdf-preview-disabled');
      pending.innerHTML = pendingCustomerReworkPanelHtml(fullProject);
      pending.style.display = 'block';
      renderSidebarActions({ actionsHtml: correctedReportNoticeHtml(fullProject) + pendingCustomerReworkNoticeHtml(fullProject) });
      renderModalFooter({ show: false });
      await ensureStandaloneDownloadsLoaded();
    };
    const wireStandaloneTabHandlers = () => {
      document.getElementById('vmTabInfo')?.addEventListener('click', () => {
        if (standaloneMainTab === 'info') return;
        showStandaloneInfoView();
      });
      document.getElementById('vmTabMap')?.addEventListener('click', () => {
        if (standaloneMainTab === 'map' && mapEl?.style.display === 'block') return;
        showStandaloneMapView();
      });
      document.getElementById('vmTabMeasurements')?.addEventListener('click', () => {
        if (!standaloneFullReady || standaloneMainTab === 'measurements') return;
        if (standaloneMeasurementTab === 'changes' && standaloneReworkPending) {
          void showStandaloneChangesPendingView();
        } else if (standaloneMeasurementTab === 'xml' && standaloneXmlDownloadReady) {
          void showStandaloneXmlView();
        } else if (standaloneMeasurementTab === 'customer') {
          void showStandaloneCustomerView();
        } else {
          void showStandaloneStandardView();
        }
      });
      document.getElementById('vmSubTabStandard')?.addEventListener('click', () => {
        if (!standaloneFullReady || (standaloneMainTab === 'measurements' && standaloneMeasurementTab === 'standard')) return;
        void showStandaloneStandardView();
      });
      document.getElementById('vmSubTabCustomer')?.addEventListener('click', () => {
        if (!standaloneFullReady || (standaloneMainTab === 'measurements' && standaloneMeasurementTab === 'customer')) return;
        void showStandaloneCustomerView();
      });
      document.getElementById('vmSubTabXml')?.addEventListener('click', () => {
        if (!standaloneFullReady || !standaloneXmlDownloadReady || (standaloneMainTab === 'measurements' && standaloneMeasurementTab === 'xml')) return;
        void showStandaloneXmlView();
      });
      document.getElementById('vmSubTabChanges')?.addEventListener('click', () => {
        if (!standaloneReworkPending || (standaloneMainTab === 'measurements' && standaloneMeasurementTab === 'changes')) return;
        void showStandaloneChangesPendingView();
      });
    };
    renderStandaloneTabs();

    if (isRejected){
      currentModalGroup = 'rejected'; statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_dbcc5bc92eb962","REJECTED") ?? "REJECTED"); statusEl.style.color = '#d93025';
      pending.classList.add('rejected');
      const instantMiss = String(p?.instant_rejection_reason || '').trim().toLowerCase() === 'no_structure_at_pin';
      const showOrderFullFromReject = instantMiss && projectReportMode(p) === 'instant';
      pending.innerHTML = `<h4 style="margin:14px 0 14px; display:flex; align-items:center; gap:10px; padding-right:30px;"><i class="fas fa-circle-exclamation" style="color:#d93025;"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_d017ee19e185ba"," Unable to generate report") ?? " Unable to generate report")}</h4><div style="font-size:12px; color:#7a1b18; line-height:1.35; padding:10px 12px; border:1px solid #f4b4ae; background:#fce8e6; border-radius:12px;">${String(buildCoverageRejectionDisclaimer(p))}</div>${String(rejectedReorderButtonHtml(p))}${String(showOrderFullFromReject ? `<div style="margin-top:14px;"><button type="button" id="vmRejectedOrderFull" class="v-dlbtn"><i class="fas fa-file-lines"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("projects","m_d091a3a21d5851",` Order Full Report - $${v0}`,{v0}) ?? ` Order Full Report - $${v0}`)(fmtMoney(fullReportBasePrice(p)))}</button></div>` : '')}`;
      pending.style.display = 'block';
      document.getElementById('vmRejectedReorder')?.addEventListener('click', () => openRejectedReorder(p));
      if (showOrderFullFromReject) {
        document.getElementById('vmRejectedOrderFull')?.addEventListener('click', () => showFullReportUpgradeDialog(p));
      }
    } else if (isCancelled) {
      currentModalGroup = 'cancelled'; statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_2fdae33d099b84","CANCELLED") ?? "CANCELLED"); statusEl.style.color = '#5f6368';
      pending.classList.add('cancelled');
      pending.innerHTML = `<h4 style="margin:14px 0 14px; display:flex; align-items:center; gap:10px; padding-right:30px;"><i class="fas fa-ban" style="color:#5f6368;"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_3b89c261062af6"," Project cancelled") ?? " Project cancelled")}</h4><div style="font-size:12px; color:#3c4043; line-height:1.35; padding:10px 12px; border:1px solid #dadce0; background:#f1f3f4; border-radius:12px;">${String(buildCancellationDisclaimer(p))}</div>`;
      pending.style.display = 'block';
    } else if (standaloneFullReady) {
      currentModalGroup = 'ready';
      statusEl.textContent = standaloneReworkPending ? (globalThis.PlatformLanguage?.text("projects","audit_5dbc6dff430e8d","CHANGES PENDING") ?? "CHANGES PENDING") : (standaloneReportIsCorrected ? (globalThis.PlatformLanguage?.text("projects","audit_1c4b7f4ada5422","CORRECTED REPORT READY") ?? "CORRECTED REPORT READY") : (globalThis.PlatformLanguage?.text("projects","audit_76bf93df451d48","REPORT READY") ?? "REPORT READY"));
      statusEl.style.color = standaloneReworkPending ? '#fbbc04' : '#34a853';
    } else if (projectStatusGroup(p) === 'draft') {
      currentModalGroup = 'draft'; statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_c5801d3bbab0ce","DRAFT") ?? "DRAFT"); statusEl.style.color = '#667085';
    } else if (projectStatusGroup(p) === 'project') {
      currentModalGroup = 'project'; statusEl.textContent = ''; statusEl.style.color = '#5f6368';
    } else {
      currentModalGroup = 'processing'; statusEl.textContent = (globalThis.PlatformLanguage?.text("projects","m_1bcd4e4b834c5f","PROCESSING") ?? "PROCESSING"); statusEl.style.color = '#fbbc04';
      pending.classList.add('processing');
      pending.innerHTML = `<h4 style="margin:14px 0 14px;"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_d2aae37cb0f341"," Report Processing") ?? " Report Processing")}</h4><p style="margin:0; font-size:12px; color:#555;">${(globalThis.PlatformLanguage?.htmlText("projects","m_85313f431379c3","We are currently generating the report for this location.") ?? "We are currently generating the report for this location.")}</p>`;
      pending.style.display = 'block';
    }
    $('#vOverlay', panelEl).classList.add('active');
    wireStandaloneTabHandlers();
    if (standaloneFullReady) {
      void showStandaloneStandardView();
    } else {
      showStandaloneMapView();
    }
  }

  function closeModal(){
    const overlay = $('#vOverlay', panelEl); overlay.classList.remove('active');
    const frame = $('#vmFrame', panelEl); frame.src = '';
    clearExtraMarkers();
    cancelInstantWork();
    resetInstantCanvasSurface();
    hideInstantPane();
    renderModalTabs({ showMap: false, showMeasurements: false, activeMainTab: '' });
    renderMeasurementTabs({ show: false });
    renderModalFooter({ show: false });
    setModalTabState('');
    renderSidebarActions({});
    hideFullReportUpgradeDialog();
    modalOpen = false; __modalNonce++;
    currentModalId = null; currentModalGroup = null; currentModalProject = null; currentModalCustomerSave = null;
    window.dispatchEvent(new CustomEvent('fm:modal:open', { detail:{ open:false } }));
  }

  function openProject(project, options = {}){
    if (!project) return;
    const normalized = normalizeProjectRecord(project);
    if (options?.preferInstant) normalized._preferInstantOpen = true;
    if (normalized?.id) {
      lastProjectsById.set(String(normalized.id), normalized);
    }
    if (!options?.forceLegacy && window.Portal?.modules?.request?.openProject) {
      closeModal();
      window.Portal.modules.request.openProject(normalized);
      return;
    }
    try{ window.Portal.tabs?.activateTab?.('viewer'); }catch(e){}
    const target = normalized?.id ? (lastProjectsById.get(String(normalized.id)) || normalized) : normalized;
    if (options?.preferInstant) target._preferInstantOpen = true;
    if (!panelEl) {
      setTimeout(() => { if (panelEl) openModal(target); }, 0);
      return;
    }
    openModal(target);
  }

  function openProjectById(id){
    const p = lastProjectsById.get(String(id));
    if (!p) return;
    if (window.Portal?.modules?.request?.openProject) {
      closeModal();
      window.Portal.modules.request.openProject(p);
      return;
    }
    openModal(p);
  }

  function instantReportMarkup(){
    return `
      <div id="vmInstantPane" class="v-instant-pane active">
        <div class="v-instant-scene">
          <div class="v-instant-controls">
            <button type="button" id="vmInstantAuto" class="v-instant-ctrl active">${(globalThis.PlatformLanguage?.htmlText("projects","m_c19fecd059fb49","Auto Spin") ?? "Auto Spin")}</button>
            <button type="button" id="vmInstantReset" class="v-instant-ctrl"><i class="fas fa-compass"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_f915937425dda7"," Reset") ?? " Reset")}</button>
            <div class="v-instant-zoom"><i class="fas fa-magnifying-glass"></i><input id="vmInstantZoom" type="range" min="0" max="100" step="1" value="50" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_1ef0acc5ffb80c","Zoom instant model") ?? "Zoom instant model")}"></div>
            ${String(INSTANT_PITCH_UI_ENABLED ? `<button type="button" id="vmInstantPitches" class="v-instant-ctrl active"><i class="fas fa-ruler-combined"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_7c4f8058d549a7"," Pitches On") ?? " Pitches On")}</button>` : '')}
          </div>
          <canvas id="vmInstantCanvas" class="v-instant-canvas"></canvas>
          <div id="vmInstantLabels" class="v-instant-labels"></div>
          <div id="vmInstantLoading" class="v-instant-loading"><div class="v-instant-loadingIcon"><i class="fas fa-circle-notch fa-spin"></i></div><div class="v-instant-loadingTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_0ca6847627b5d8","Instant Report Generating") ?? "Instant Report Generating")}</div></div>
        </div>
        <div id="vmInstantStats" class="v-instant-stats"></div>
      </div>
    `;
  }

  function mountInstantReport(root, project, options = {}){
    if (!root || !project) return;
    cancelInstantWork();
    instantStandaloneOpen = true;
    instantStandaloneNonce += 1;
    instantStandaloneCustomerSave = typeof options.saveCustomer === 'function' ? options.saveCustomer : null;
    instantDomScope = root;
    root.classList.add('v-instant-embed');
    root.style.position = root.style.position || 'relative';
    root.style.height = root.style.height || '100%';
    root.innerHTML = instantReportMarkup();
    const normalized = normalizeProjectRecord(project);
    showInstantPane(normalized);
    void loadInstantForProject(normalized, instantStandaloneNonce, 0);
  }

  function disposeInstantReport(root){
    if (root && instantDomScope && root !== instantDomScope) return;
    cancelInstantWork();
    hideInstantPane();
    if (instantDomScope) instantDomScope.innerHTML = '';
    instantDomScope = null;
    instantStandaloneOpen = false;
    instantStandaloneNonce += 1;
    instantStandaloneCustomerSave = null;
  }

  async function fetchProjects(redraw){
    if (window.Portal.projectContentOnly || !panelEl) return;
    const results = $('#vResults', panelEl); if (!results) return;
    const requestSeq = ++fetchProjectsSeq;
    try{
      if (redraw && !_optimisticProjects.length && !allProjects.length){ results.innerHTML = `<div class="v-grid" id="vGrid"><div style="grid-column:1/-1; text-align:center; color:#999; padding:40px 0; font-weight:900;"><i class="fas fa-spinner fa-spin" style="font-size:22px; margin-bottom:10px;"></i><br>${(globalThis.PlatformLanguage?.htmlText("projects","m_63e5f4717baad3","Loading projects…") ?? "Loading projects…")}</div></div>`; }
      const previousVisibleIds = sortedProjectIds(allProjects);
      await projectSharingView()?.load();
      if (requestSeq !== fetchProjectsSeq) return;
      sharingClientPagination = !!projectSharing?.incoming.length || !!projectSharing?.filtered;
      const stagesMode = loadsEveryProject(viewMode);
      const payload = { page: stagesMode ? 1 : currentPage, limit: stagesMode ? 0 : PAGE_SIZE, status_filter:'all', include_instant_only: '1', view: 'card', hide_drafts: hideDrafts ? '1' : '0' };
      if (reportSearchQuery.trim()) payload.search = reportSearchQuery.trim();
      // A first load of every project draws its first page at once; a refresh of a list already drawn takes the
      // whole list in one step, so the rows never shrink to a page and grow back.
      const firstPageOnly = stagesMode && !allProjects.length;
      const { data } = await postAction('list_projects', firstPageOnly ? { ...payload, progressive:'1' } : payload);
      if (requestSeq !== fetchProjectsSeq) return;
      const nextProjectPage = firstPageOnly ? String(data?.pagination?.next || '') : '';
      projectListIsLarge = stagesMode && Number(data?.pagination?.total_count || 0) > PROJECT_LIST_FIRST_PAGE;
      if (nextProjectPage) setTimeout(() => loadRestOfProjects(payload, nextProjectPage, requestSeq), 0);
      if (data && data.error === (globalThis.PlatformLanguage?.text("projects","m_003f8544876608","Not logged in") ?? "Not logged in")){ window.location.href = 'login.php'; return; }
      let projects = Array.isArray(data?.projects) ? data.projects.map(normalizeProjectRecord) : [];
      projects = applyOptimisticProjectUpdates(projects);
      totalUnfilteredCount = Number(data?.unfiltered_count ?? data?.platform_total_count ?? projects.length) || projects.length;
      const pg = data?.pagination;
      if (pg){ totalPages = pg.total_pages || 1; totalCount = pg.total_count || projects.length; if (!sharingClientPagination && currentPage > totalPages) currentPage = totalPages; }
      else { totalPages = 1; totalCount = projects.length; }

      /* Merge optimistic stubs: keep any that the server doesn't have yet */
      const serverAddrs = new Set(projects.map(p => normalizeStr(p.address || displayAddressPlain(p))));
      const serverKeys = new Set(projects.flatMap(projectIdentityKeys));
      const now = Date.now();
      const hadOptimistic = _optimisticProjects.length > 0;
      _optimisticProjects = _optimisticProjects.filter(op => {
        /* Expire after 90 seconds regardless */
        if (now - op._optimistic_ts > 90000) return false;
        /* Remove once server has it (match by address or id) */
        if (serverAddrs.has(normalizeStr(op.address || displayAddressPlain(op)))) return false;
        if (projectIdentityKeys(op).some((key) => serverKeys.has(key))) return false;
        return true;
      });
      /* If optimistic stubs were just consumed by real data, force a full
       * redraw so the old __optimistic tiles get replaced with real tiles
       * that have proper thumbnail polling. */
      const optimisticConsumed = hadOptimistic && _optimisticProjects.length === 0;

      /* Prepend surviving optimistic stubs so they show at the top */
      const existingByKey = new Map(allProjects.map(p => [projectStableKey(p), p]));
      const mergedProjects = dedupeProjects(projects.map(p => mergeProjectForRefresh(existingByKey.get(projectStableKey(p)), p)));
      allProjects = dedupeProjects([..._optimisticProjects, ...mergedProjects]);

      lastProjectsById = indexProjectLookups(allProjects);
      const visibleProjectsChanged = !sameProjectOrder(previousVisibleIds, sortedProjectIds(allProjects));

      /* Keep credit balance in sync — rejections reimburse credits,
         other windows may spend credits, etc. */
      try { window.Portal.credits.refreshCredits(); } catch(e){}

      if (!sharingClientPagination && !redraw && !optimisticConsumed && !_optimisticProjects.length && !visibleProjectsChanged){
        patchBadges(mergedProjects);
        updateOpenModalFromLatest(mergedProjects);
        renderPagination();
        updateCount();
        hydrateProjectsForDisplay(mergedProjects);
        return;
      }
      // GP-403: a poll or burst (not redraw) reconciles the rows in place.
      withBackgroundRender(!redraw && !optimisticConsumed, () => { applyQueryFilterSort(); renderPagination(); });
      hydrateProjectsForDisplay(allProjects);
    }catch(e){ if (redraw && !allProjects.length){ results.innerHTML = `<div style="text-align:center; color:var(--primary-readable, var(--primary,#d93025)); font-weight:1000; padding:40px 0;">${(globalThis.PlatformLanguage?.htmlText("projects","m_63d938b49a4ff4","Error loading projects.") ?? "Error loading projects.")}</div>`; } }
  }

  // The pages after the first, each added to the rows already drawn.
  async function loadRestOfProjects(payload, next, requestSeq){
    try {
      while (next && requestSeq === fetchProjectsSeq && panelEl) {
        const { data } = await postAction('list_projects', { ...payload, after: next });
        if (requestSeq !== fetchProjectsSeq) return;
        next = String(data?.pagination?.next || '');
        const more = applyOptimisticProjectUpdates((Array.isArray(data?.projects) ? data.projects : []).map(normalizeProjectRecord));
        if (!more.length) continue;
        allProjects = dedupeProjects([...allProjects, ...more]);
        lastProjectsById = indexProjectLookups(allProjects);
        withBackgroundRender(true, () => { applyQueryFilterSort(); renderPagination(); });
        hydrateProjectsForDisplay(more);
      }
    } catch (error) { console.warn('[Projects] The rest of the project list could not be read', error); }
  }
  // The server says which projects changed (at most once a second). A list that fits in one page reads itself
  // again; a longer one reads only those projects and puts them in, or takes out the ones it no longer has.
  function noteProjectsChanged(payload = {}){
    if (payload.all || !Array.isArray(payload.ids)) changedProjectsAll = true;
    else payload.ids.forEach((id) => changedProjectIds.add(String(id)));
    if (changedProjectsTimer) return;
    changedProjectsTimer = setTimeout(() => { changedProjectsTimer = null; applyChangedProjects(); }, 1500);
  }
  async function applyChangedProjects(){
    if (window.Portal.projectContentOnly || !panelEl) return;
    if (!changedProjectsAll && !changedProjectIds.size) return;
    // Unseen, it waits: the next tick of the poll (which runs only while this document is seen) applies it.
    if (document.hidden) return;
    const ids = [...changedProjectIds], all = changedProjectsAll;
    changedProjectIds = new Set(); changedProjectsAll = false;
    if (all || ids.length > 100 || !(loadsEveryProject(viewMode) && projectListIsLarge) || sharingClientPagination) { fetchProjects(false); return; }
    const requestSeq = fetchProjectsSeq;
    try {
      const payload = { page:1, limit:0, status_filter:'all', include_instant_only:'1', view:'card', hide_drafts: hideDrafts ? '1' : '0', ids };
      if (reportSearchQuery.trim()) payload.search = reportSearchQuery.trim();
      const { data } = await postAction('list_projects', payload);
      // A whole read started meanwhile: it has these changes too.
      if (requestSeq !== fetchProjectsSeq || !Array.isArray(data?.projects)) return;
      const fresh = applyOptimisticProjectUpdates(data.projects.map(normalizeProjectRecord));
      const idsOf = (project) => [String(project?.platform_project_id || ''), String(project?.id || '')].filter(Boolean);
      const freshIds = new Set(fresh.flatMap(idsOf));
      const gone = new Set(ids.filter((id) => !freshIds.has(id)));
      const existingByKey = new Map(allProjects.map((project) => [projectStableKey(project), project]));
      const merged = fresh.map((project) => mergeProjectForRefresh(existingByKey.get(projectStableKey(project)), project));
      const mergedKeys = new Set(merged.map(projectStableKey));
      const before = allProjects.length;
      allProjects = dedupeProjects([...merged, ...allProjects.filter((project) => !mergedKeys.has(projectStableKey(project)) && !idsOf(project).some((id) => gone.has(id)))]);
      totalCount = Math.max(0, totalCount + allProjects.length - before);
      totalUnfilteredCount = Math.max(0, totalUnfilteredCount + allProjects.length - before);
      lastProjectsById = indexProjectLookups(allProjects);
      withBackgroundRender(true, () => { applyQueryFilterSort(); renderPagination(); });
      updateOpenModalFromLatest(merged);
      hydrateProjectsForDisplay(merged);
    } catch (error) {
      console.warn('[Projects] Changed projects could not be read', error);
      ids.forEach((id) => changedProjectIds.add(id));
    }
  }

  function mount(panel){
    panelEl = panel;
    chromeObserver?.disconnect(); chromeObserver = null;
    listColumnsBoardKey = '';
    injectCSS('viewer', ViewerCSS);
    injectSidebarLogout();
    // The route's view, else the one this person last picked, else the default (the Map with map_first); a view opened
    // from its own left-column pin always (GP-474).
    viewMode = requestedViewMode() || rememberedViewMode();
    viewModeChosen = !!viewMode;
    chosenViewMode = viewMode;
    if (standaloneViewMode()) viewMode = standaloneViewMode();
    else if (!viewModeChosen) viewMode = defaultViewMode();
    activeWorkBoardId = requestedWorkBoardId() || rememberedWorkBoardId();
    enforceDraftsHidden();

    panelEl.innerHTML = `
      <div class="v-app"><div class="v-wrap">
        <div class="v-chrome">
        <div class="v-head" data-app-header>
          <div class="v-title"><i class="fas fa-folder-open" aria-hidden="true"></i><h1>${(globalThis.PlatformLanguage?.htmlText("projects","m_1a8d3340c06415","My Projects") ?? "My Projects")}</h1></div>
          <div class="v-actions">
            <div class="v-view-switch" role="group" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_200131262770e4","Project view") ?? "Project view")}">
            <button class="v-btn v-pill" id="vViewStages" aria-label="${String((globalThis.PlatformLanguage?.htmlText("projects","m_1fae2f2aa8a59c"," Stages") ?? " Stages")).trim()}" data-app-subview="portal.viewer:stages" hidden><i class="fas fa-table-columns"></i><span class="btn-label">${(globalThis.PlatformLanguage?.htmlText("projects","m_1fae2f2aa8a59c"," Stages") ?? " Stages")}</span></button>
            <button class="v-btn v-pill" id="vViewList" aria-label="${String((globalThis.PlatformLanguage?.htmlText("projects","m_d9f8d11bfbd0a9"," List") ?? " List")).trim()}" data-app-subview="portal.viewer:list"><i class="fas fa-list"></i><span class="btn-label">${(globalThis.PlatformLanguage?.htmlText("projects","m_d9f8d11bfbd0a9"," List") ?? " List")}</span></button>
            <button class="v-btn v-pill" id="vViewTiles" aria-label="${String((globalThis.PlatformLanguage?.htmlText("projects","m_073de0eb54464f"," Tiles") ?? " Tiles")).trim()}" data-app-subview="portal.viewer:tiles"><i class="fas fa-grip"></i><span class="btn-label">${(globalThis.PlatformLanguage?.htmlText("projects","m_073de0eb54464f"," Tiles") ?? " Tiles")}</span></button>
            <button class="v-btn v-pill" id="vViewMap" aria-label="${String((globalThis.PlatformLanguage?.htmlText("projects","m_9afd0eccc8e530","Map") ?? "Map")).trim()}" data-app-subview="portal.viewer:map" hidden><i class="fas fa-map-location-dot"></i><span class="btn-label">${(globalThis.PlatformLanguage?.htmlText("projects","m_9afd0eccc8e530","Map") ?? "Map")}</span></button>
            </div>
            <div class="v-manage-wrap" id="vManageViewWrap"><button type="button" class="v-btn v-pill" id="vManageView" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_f8e16243e0f91c","Manage view") ?? "Manage view")}" aria-expanded="false" aria-controls="vManageViewPanel"><i class="fas fa-sliders" aria-hidden="true"></i><span class="btn-label">${(globalThis.PlatformLanguage?.htmlText("projects","m_f8e16243e0f91c","Manage view") ?? "Manage view")}</span></button><div class="v-manage-panel" id="vManageViewPanel" hidden></div></div>
          </div>
        </div>
        ${String((window.Portal?.appFlags || window.PlatformAPI?.appFlags)?.value?.('platform', 'expanded_access', false) !== true ? `<div class="v-search"><input id="vReportSearch" class="v-report-search" type="search" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_97f68e5486c2f8","Search address, contact…") ?? "Search address, contact…")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_af80d9cead6991","Search projects") ?? "Search projects")}" autocomplete="off"><button type="button" class="v-search-create" id="vSearchCreate" hidden><i class="fas fa-plus" aria-hidden="true"></i><span></span></button></div>` : '')}
        <div class="v-bar">
          <div class="v-leftbar">
            <div class="v-stages-summary" id="vWorkBoardSummary" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_b87462801059df","Active work board") ?? "Active work board")}"></div>
          </div>

        </div>
        </div>
        <div id="vResults"><div class="v-grid" id="vGrid"><div style="grid-column:1/-1; text-align:center; color:#999; padding:40px 0; font-weight:900;"><i class="fas fa-spinner fa-spin" style="font-size:22px; margin-bottom:10px;"></i><br>${(globalThis.PlatformLanguage?.htmlText("projects","m_63e5f4717baad3","Loading projects…") ?? "Loading projects…")}</div></div></div>
        <div id="vPagination" class="v-pagination"></div>
      </div></div>
      <div class="v-overlay" id="vOverlay">
        <div class="v-modal" role="dialog" aria-modal="true">
          <div class="v-m-side">
            <div class="v-m-head"><div class="v-m-title" id="vmAddress">—</div><div class="v-m-status" id="vmStatus">—</div></div>
            <div class="v-m-body">
              <div class="v-item"><div class="v-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_3d68d8d4229251","Requested By") ?? "Requested By")}</div><div class="v-v" id="vmIssuer">—</div><div class="v-v" id="vmIssuerEmail" style="font-size:12px; color:#666;"></div></div>
              <div class="v-item"><div class="v-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_e2b803de55a93e","Submitted") ?? "Submitted")}</div><div class="v-v" id="vmDate">—</div></div>
              <div class="v-item" id="vmTypeItem" style="display:none;"><div class="v-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_29f3cc51016963","Project Type") ?? "Project Type")}</div><div class="v-v" id="vmType">—</div></div>
              <div class="v-item" id="vmScopeItem" style="display:none;"><div class="v-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_b16c8007140424","Report Scope") ?? "Report Scope")}</div><div class="v-v" id="vmScope">—</div></div>
              <div class="v-item" id="vmCcItem" style="display:none;"><div class="v-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_77a7e4ecd53cce","CC Recipients") ?? "CC Recipients")}</div><div class="v-v" id="vmCcEmails">—</div></div>
              <div class="v-item" id="vmTechNotesItem" style="display:none;"><div class="v-k">${(globalThis.PlatformLanguage?.htmlText("projects","m_0f0032d7c26618","Notes for Technician") ?? "Notes for Technician")}</div><div class="v-v" id="vmTechNotes" style="white-space:pre-wrap; font-size:12px; line-height:1.45; color:#333; background:#f8f9fa; padding:10px 12px; border-radius:10px; border:1px solid rgba(0,0,0,0.06);">—</div></div>
              <div class="v-item"><label class="v-k" for="vmCustomerName">${(globalThis.PlatformLanguage?.htmlText("projects","m_d7bdddf7cb1464","Contact Name") ?? "Contact Name")}</label><input id="vmCustomerName" class="v-customerInput" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_f022fa62257ce9","Jane Smith") ?? "Jane Smith")}"></div>
              <div class="v-item"><label class="v-k" for="vmCustomerEmail">${(globalThis.PlatformLanguage?.htmlText("projects","m_3bafbfce9a3a60","Contact Email") ?? "Contact Email")}</label><input id="vmCustomerEmail" class="v-customerInput" type="email" placeholder="${(globalThis.PlatformLanguage?.htmlText("projects","m_564fe2da7605fa","jane@example.com") ?? "jane@example.com")}"></div>
              <div class="v-item"><label class="v-k" for="vmCustomerPhone">${(globalThis.PlatformLanguage?.htmlText("projects","m_5a562a8569b7f1","Contact Phone") ?? "Contact Phone")}</label><input id="vmCustomerPhone" class="v-customerInput" type="text" placeholder="(555) 555-5555"></div>
              <div class="v-item v-customerRow"><button type="button" id="vmCustomerSave" class="v-customerSave">${(globalThis.PlatformLanguage?.htmlText("projects","m_5bab3e72de1ebf","Save") ?? "Save")}</button></div>
            </div>
            <div class="v-m-foot">
              <div id="vmSideActions" class="v-side-actions"></div>
              <div id="vmSidePop" class="v-side-pop"></div>
              <div class="v-dlwrap">
                <a href="#" target="_blank" class="v-dlbtn" id="vmDlReport" style="display:none;"><i class="fas fa-file-pdf"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_58307d78206477"," Download Report (PDF)") ?? " Download Report (PDF)")}</a>
                <a href="#" target="_blank" class="v-dlbtn secondary" id="vmDlSummary" style="display:none;"><i class="fas fa-file-lines"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_9008bd9c1cda46"," Download Customer PDF") ?? " Download Customer PDF")}</a>
                <a href="#" target="_blank" class="v-dlbtn secondary" id="vmDlXml" style="display:none;"><i class="fas fa-code"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_53b61658976f5f"," Download XML Model") ?? " Download XML Model")}</a>
              </div>
            </div>
          </div>
          <div class="modal-close-x" id="vmX" data-fm-tooltip="Close"><i class="fas fa-times"></i></div>
          <div class="v-m-frame">
            <div id="vmTabs" class="v-report-tabs"></div>
            <div id="vmFrameStage" class="v-frame-stage">
              <div id="vmMeasureTabs" class="v-measure-tabs"></div>
              <iframe id="vmFrame" src=""></iframe>
              <div id="vmMapCanvas"></div>
              <div id="vmInstantPane" class="v-instant-pane">
                <div class="v-instant-scene">
                  <div class="v-instant-controls">
                    <button type="button" id="vmInstantAuto" class="v-instant-ctrl active">${(globalThis.PlatformLanguage?.htmlText("projects","m_c19fecd059fb49","Auto Spin") ?? "Auto Spin")}</button>
                    <button type="button" id="vmInstantReset" class="v-instant-ctrl"><i class="fas fa-compass"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_f915937425dda7"," Reset") ?? " Reset")}</button>
                    <div class="v-instant-zoom"><i class="fas fa-magnifying-glass"></i><input id="vmInstantZoom" type="range" min="0" max="100" step="1" value="50" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_1ef0acc5ffb80c","Zoom instant model") ?? "Zoom instant model")}"></div>
                    ${String(INSTANT_PITCH_UI_ENABLED ? `<button type="button" id="vmInstantPitches" class="v-instant-ctrl active"><i class="fas fa-ruler-combined"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_7c4f8058d549a7"," Pitches On") ?? " Pitches On")}</button>` : '')}
                  </div>
                  <canvas id="vmInstantCanvas" class="v-instant-canvas"></canvas>
                  <div id="vmInstantLabels" class="v-instant-labels"></div>
                  <div id="vmInstantLoading" class="v-instant-loading"><div class="v-instant-loadingIcon"><i class="fas fa-circle-notch fa-spin"></i></div><div class="v-instant-loadingTitle">${(globalThis.PlatformLanguage?.htmlText("projects","m_2aeb07b38d6894","Generating") ?? "Generating")}</div></div>
                </div>
                <div id="vmInstantStats" class="v-instant-stats"></div>
              </div>
              <div id="vmPending" class="pending-overlay"></div>
            </div>
            <div id="vmFrameFooter" class="v-frame-footer" style="display:none;">
              <div id="vmFooterLeft" class="v-frame-footerLeft"></div>
              <div id="vmFooterRight" class="v-frame-footerRight"></div>
              <div id="vmFooterPop" class="v-footer-pop"></div>
            </div>
            <div id="vmUpgradeOverlay" class="v-upgrade-overlay">
              <div id="vmUpgradeDialog" class="v-upgrade-dialog" role="dialog" aria-modal="true" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_7247f8e5fa0e91","Order standard report") ?? "Order standard report")}"></div>
            </div>
          </div>
        </div>
      </div>
    `;
    observeAppLayout();

    if (!panelEl.__vCameraBound) { panelEl.__vCameraBound = true; bindProjectCamera(panelEl); }
    const reportSearch = $('#vReportSearch', panelEl);
    if (reportSearch) {
      reportSearch.value = reportSearchQuery;
      reportSearch.addEventListener('input', () => {
        reportSearchQuery = reportSearch.value;
        if (!reportSearchQuery.trim()) renderSearchCreate();
        currentPage = 1;
        clearTimeout(reportSearchTimer);
        reportSearchTimer = setTimeout(() => fetchProjects(true), 250);
      });
    }
    $('#vSearchCreate', panelEl)?.addEventListener('click', (event) => startNewProject(event.currentTarget.dataset.address || reportSearchQuery));
    $('#vViewTiles', panelEl)?.addEventListener('click', ()=>setView('tiles', { history:'push', source:'projects-view', remember:true }));
    $('#vViewList', panelEl)?.addEventListener('click', ()=>setView('list', { history:'push', source:'projects-view', remember:true }));
    $('#vViewStages', panelEl)?.addEventListener('click', ()=>setView('stages', { history:'push', source:'projects-view', remember:true }));
    $('#vViewMap', panelEl)?.addEventListener('click', ()=>setView('map', { history:'push', source:'projects-view', remember:true }));
    const managePanel=$('#vManageViewPanel',panelEl);
    // The button and its wrap may be redrawn by the header slot: look them up when used.
    const manageButtonEl=()=>$('#vManageView',panelEl);
    // On a phone the panel is a bottom sheet in the top layer (a popover), above the
    // portal's bars, with a dimmed backdrop; a tap on the backdrop closes it.
    const sheetOpen=()=>{ try { return managePanel.matches(':popover-open'); } catch(error) { return false; } };
    const closeManage=()=>{
      if (sheetOpen()) { try { managePanel.hidePopover(); } catch(error) {} }
      managePanel.removeAttribute('popover');
      managePanel.hidden=true;
      manageButtonEl()?.setAttribute('aria-expanded','false');
    };
    manageToggle=()=>{
      const opening=managePanel.hidden;
      if (!opening) { closeManage(); return; }
      managePanel.hidden=false;
      manageButtonEl()?.setAttribute('aria-expanded','true');
      renderManageViewPanel();
      if (isPhoneViewport() && typeof managePanel.showPopover === 'function') {
        managePanel.setAttribute('popover','manual');
        try { managePanel.showPopover(); } catch(error) { managePanel.removeAttribute('popover'); }
        managePanel.querySelector('.v-dd-trigger, button, select, input')?.focus({ preventScroll:true });
      }
    };
    manageButtonEl()?.addEventListener('click',()=>manageToggle());
    managePanel.addEventListener('click',(event)=>{
      if (event.target.closest('[data-v-manage-close]')) { closeManage(); manageButtonEl()?.focus({ preventScroll:true }); }
    });
    // A popover's backdrop lets taps through, so a tap outside the sheet closes it and
    // its click is swallowed before it reaches the card, row or map underneath.
    manageSheet = { open:sheetOpen, panel:managePanel, close:closeManage };
    if (!manageSheetDismissBound) {
      manageSheetDismissBound = true;
      let swallowClick = false;
      document.addEventListener('pointerdown',(event)=>{
        if (!manageSheet?.open() || manageSheet.panel.contains(event.target)) return;
        manageSheet.close();
        swallowClick = true;
        setTimeout(()=>{ swallowClick = false; }, 450);
      }, true);
      document.addEventListener('click',(event)=>{
        if (!swallowClick) return;
        swallowClick = false;
        event.preventDefault();
        event.stopPropagation();
      }, true);
    }
    document.addEventListener('click',(event)=>{ if (!$('#vManageViewWrap',panelEl)?.contains(event.target)) closeManage(); });
    managePanel.addEventListener('keydown',(event)=>{ if (event.key==="Escape"){ closeManage(); manageButtonEl()?.focus(); } });
    managePanel.addEventListener('change',(event)=>{
      if (projectSharingView()?.change(event)) {
        currentPage=1;
        if (viewMode==='stages' && projectSharing.mode==='received') setView('list');
        fetchProjects(true);
        renderManageViewPanel();
        return;
      }
      const column=event.target.dataset.listColumn;
      if (column){
        if (event.target.checked) listVisibleColumns.add(column);
        else if (availableProjectColumns().filter(item => listVisibleColumns.has(item.key)).length>1) listVisibleColumns.delete(column);
        else event.target.checked=true;
        listColumnPreferences.set(listColumnsStorageKey(), [...listVisibleColumns]);
        try { localStorage.setItem(listColumnsStorageKey(),JSON.stringify([...listVisibleColumns])); } catch(error) {}
        renderResults();
        return;
      }
      if (event.target.id==='vManageStageFilter'){
        tileStageFilter=event.target.value || 'all';
        currentPage=1;
        fetchProjects(true);
        return;
      }
      if (event.target.id==='vManageSortKey') setActiveSort(event.target.value, getActiveSort().dir);
    });
    managePanel.addEventListener('click',(event)=>{
      if (event.target.closest('#vManageSortDirection')) setActiveSort(getActiveSort().key,getActiveSort().dir==='asc'?'desc':'asc');
    });
    window.addEventListener('fm:app-flags:updated', applyStagesViewFlag);
    window.addEventListener('fm:platform-session:updated', applyStagesViewFlag);
    window.addEventListener('fm:app-flags:failed', applyStagesViewFlag);
    const overlay = $('#vOverlay', panelEl);
    $('#vmX', panelEl).addEventListener('click', closeModal);
    enableSafeBackdropClose(overlay, closeModal);
    document.getElementById('vmUpgradeOverlay')?.addEventListener('click', (event) => {
      if (event.target?.id === 'vmUpgradeOverlay') hideFullReportUpgradeDialog();
    });
    document.getElementById('vmUpgradeDialog')?.addEventListener('click', (event) => event.stopPropagation());
    // The header slot replaces the hand-drawn buttons before the first paint when its data is here, else as soon as it arrives.
    if (!mountHeaderSlot() && window.AppSlots?.ready) {
      const mountedPanel = panelEl;
      window.AppSlots.ready.then(() => { if (panelEl === mountedPanel && mountHeaderSlot()) updateViewControls(); });
    }
    setView(viewMode, { syncUrl:false, followDefault:!viewModeChosen }); syncSortDropdown();
    fetchProjects(true);
    const pollProjects = ()=>{
      if (document.hidden) return;
      // A list longer than one page is kept current by the server's change events, not by reading it whole.
      if (loadsEveryProject(viewMode) && projectListIsLarge && !sharingClientPagination) applyChangedProjects();
      else fetchProjects(false);
      if (viewMode === 'stages' || viewMode === 'list' || viewMode === 'map') loadWorkBoards({ refresh:true }).catch(() => null);
    };
    try { projectChangesStop?.(); } catch (error) {}
    projectChangesStop = null;
    const changesOrgId = String(window.__APP?.userOrgId || '').trim();
    if (changesOrgId && window.PlatformRealtime?.subscribe) {
      projectChangesStop = window.PlatformRealtime.subscribe(changesOrgId, 'projects.changed', (event) => noteProjectsChanged(event?.payload || {}), {
        // Events were missed: everything may have changed.
        onResync: () => noteProjectsChanged({ all:true })
      });
    }
    // Paused while nobody sees this document (the portal under a project window, GP-441); seen again, it catches up.
    if (pollTimer?.stop) pollTimer.stop(); else clearInterval(pollTimer);
    pollTimer = window.PlatformAttention ? window.PlatformAttention.every(120000, pollProjects) : setInterval(pollProjects, 120000);
  }

  window.Portal.instantReports = {
    mount: mountInstantReport,
    dispose: disposeInstantReport
  };
  window.Portal.modules = window.Portal.modules || {};
  window.Portal.modules.viewer = { refresh: (redraw=true)=>fetchProjects(!!redraw), openProjectById, openProject };
  window.Portal?.navigation?.registerSchema?.(PROJECT_VIEW_QUERY_KEY, { default:'stages', values:['stages','list','tiles','map'], history:'push' });
  window.Portal?.navigation?.registerSchema?.(PROJECT_BOARD_QUERY_KEY, { history:'push' });
  window.Portal?.navigation?.registerHandler?.('projects-view', {
    priority:400,
    apply:(route) => {
      if (route.tab !== 'viewer' || !panelEl) return;
      syncViewTitle();
      const alone = standaloneViewMode(route);
      const routed = alone || requestedViewMode(route);
      const remembered = routed ? '' : rememberedViewMode();
      const next = routed || remembered || defaultViewMode();
      if (next !== viewMode) setView(next, { syncUrl:false, followDefault:!!alone || (!routed && !remembered) });
      const nextBoardId = String(route[PROJECT_BOARD_QUERY_KEY] || '').trim();
      if (nextBoardId && nextBoardId !== activeWorkBoardId) selectWorkBoard(nextBoardId, { syncUrl:false });
    }
  });

  /* After a submit/refresh event, do a burst of fast re-polls so the
   * user sees the new project appear and its status update quickly. */
  let _burstTimers = [];
  function scheduleBurstPolls(){
    if (window.Portal.projectContentOnly) return;
    _burstTimers.forEach(t => clearTimeout(t));
    _burstTimers = [];
    const delays = [4000, 8000, 15000, 25000, 40000];
    for (const d of delays){
      _burstTimers.push(setTimeout(() => fetchProjects(false), d));
    }
  }

  window.addEventListener('fm:app-subviews:updated', applyPinnedViews);
  window.addEventListener('fm:projects:refresh', (e)=>{
    const redraw = e?.detail?.redraw ?? false;
    fetchProjects(!!redraw && !allProjects.length);
    scheduleBurstPolls();
  });

  window.addEventListener('fm:work:updated', () => {
    workBoardsLoaded = false;
    loadWorkBoards({ refresh:true }).catch(() => null);
  });

  window.addEventListener('fm:work-configuration:updated', () => {
    workBoardsLoaded = false;
    workBoardsPromise = null;
    loadWorkBoards({ refresh:true }).catch(() => null);
  });

  window.addEventListener('fm:scope-templates:updated', () => {
    workBoardsLoaded = false;
    workBoardsPromise = null;
    loadWorkBoards({ refresh:true }).catch(() => null);
  });

  window.addEventListener('fm:projects:open', (e)=>{
    const project = e?.detail?.project;
    if (!project) return;
    openProject(project, { preferInstant: !!e?.detail?.preferInstant });
  });

  window.addEventListener('fm:projects:optimistic-update', (e)=>{
    const project = e?.detail?.project;
    if (!project) return;
    upsertProjectForViewer(project, { redraw: e?.detail?.redraw !== false });
  });

  /* Optimistic add: request.js fires this with form data so the tile
   * appears instantly, before the server round-trip completes. */
  window.addEventListener('fm:projects:optimistic-add', (e)=>{
    const d = e?.detail;
    if (!d || !d.address) return;

    const comps = (() => { try { return JSON.parse(d.address_components || '{}'); } catch(e) { return {}; } })();
    const pins  = (() => { try { return JSON.parse(d.pins || '[]'); } catch(e) { return []; } })();
    const ccArr = (() => { try { return JSON.parse(d.cc_emails || '[]'); } catch(e) { return []; } })();

    const stub = {
      id: '__optimistic_' + Date.now(),
      address: d.address,
      components: comps,
      lat: d.lat || 0,
      lng: d.lng || 0,
      status: 'queued',
      workflow_state: 'measurement_ordered',
      has_report: false,
      thumbnail: null,
      project_type: d.project_type || 'residential',
      resident: d.residentName || '',
      resident_email: d.residentEmail || '',
      resident_phone: d.residentPhone || '',
      issuer: d.issuerName || '',
      issuer_email: d.issuerEmail || '',
      created_at: new Date().toISOString().replace('T',' ').slice(0,19),
      pins: pins,
      cc_emails: ccArr,
      include_gutter_measurements: d.include_gutter_measurements,
      tech_notes: d.tech_notes || '',
      _optimistic: true,
      _optimistic_ts: Date.now(),
    };

    _optimisticProjects.push(normalizeProjectRecord(stub));
    allProjects = [..._optimisticProjects, ...allProjects.filter(p => !p._optimistic)];
    lastProjectsById.set(String(stub.id), normalizeProjectRecord(stub));
    applyQueryFilterSort();
    renderPagination();
  });
  window.Portal.apps.registerPortalApp({ id: 'portal.viewer', tabId: 'viewer', title: (globalThis.PlatformLanguage?.text("projects","m_1a8d3340c06415","My Projects") ?? "My Projects"), icon: 'fa-folder-open', order: 10, mount, onShow: ()=>{ try{ injectSidebarLogout(); }catch(e){} } });
  try{ injectCSS('viewer', ViewerCSS); }catch(e){}
  try{ injectSidebarLogout(); }catch(e){}
})();

/* public/libraries/apps/billing/app.js
 * Factors in 'manage_billing' permission.
 */
window.PlatformCommerce.onReady(function(){
  if (!window.Portal) return;

  const cfg = window.Portal.cfg || {};
  const { $, injectCSS, postAction, hasPerm } = window.Portal.util;
  const { showToast } = window.Portal.ui;

  const ROOF_COST = window.PlatformCommerce.price('residential');
  const INSTANT_ADDON_RESIDENTIAL = window.PlatformCommerce.price('instant_residential');
  const INSTANT_ADDON_COMMERCIAL = window.PlatformCommerce.price('instant_commercial');
  const DEFAULT_CREDIT_AMOUNT = 250;
  const CREDIT_STEP = 10;
  const MIN_CREDIT_AMOUNT = 1;
  const MAX_CREDIT_AMOUNT = 700000;
  const AUTO_MIN_AMOUNT = 35;
  const AUTO_STEP = 10;
  const AUTO_DEFAULT_THRESHOLD = 50;
  const AUTO_DEFAULT_TOPUP = 100;
  const creditAmountHelpText = () => (globalThis.PlatformLanguage?.text("billing","credit_amount_help","You can adjust the amount of credit added to your account using the plus and minus buttons.") ?? "You can adjust the amount of credit added to your account using the plus and minus buttons.");
  const PENDING_ORDER_KEY = 'fm_pending_order_v1';
  const SUPPRESS_AUTO_SUBMIT_KEY = 'fm_billing_suppress_auto_submit_until';
  const STRIPE_CHECKOUT_PURCHASE_KEY = 'fm_stripe_checkout_purchase_v1';
  const STRIPE_CHECKOUT_PENDING_KEY = 'fm_stripe_checkout_pending_v1';
  const STRIPE_CHECKOUT_PENDING_MAX_AGE_MS = 30 * 60 * 1000;
  const STRIPE_RECONCILE_MAX_WAIT_MS = 8000;
  const STRIPE_RECONCILE_POLL_MS = 1000;
  const STRIPE_CHECKOUT_OVERLAY_ID = 'fmStripeCheckoutOverlay';
  const STRIPE_CHECKOUT_OVERLAY_CSS = `
    .fm-stripe-checkout-overlay{position:fixed;inset:0;z-index:2147483600;display:none;align-items:center;justify-content:center;padding:22px;background:rgba(15,23,42,.52);backdrop-filter:blur(4px)}
    .fm-stripe-checkout-overlay.active{display:flex}
    .fm-stripe-checkout-card{width:min(360px,calc(100vw - 44px));border-radius:18px;background:#fff;box-shadow:0 24px 80px rgba(15,23,42,.28);padding:24px;text-align:center;border:1px solid rgba(15,23,42,.1)}
    .fm-stripe-checkout-spinner{width:34px;height:34px;margin:0 auto 14px;border:3px solid #e5e7eb;border-top-color:#2f6fed;border-radius:999px;animation:fmStripeSpin .8s linear infinite}
    .fm-stripe-checkout-title{font-size:16px;font-weight:1000;color:#101828}
    .fm-stripe-checkout-message{margin-top:6px;font-size:13px;font-weight:750;line-height:1.4;color:#667085}
    @keyframes fmStripeSpin{to{transform:rotate(360deg)}}
  `;
  let inFlightAutoSubmit = false;
  let stripeReconcilePromise = null;
  let autoTopupState = null;
  let autoTopupBase = null;
  let autoTopupLoadSeq = 0;
  let billingModalHandle = null;
  let purchaseTopupContext = null;
  let billingOpenSeq = 0;
  let firstReportAccountLoadEligible = false;
  let firstReportEligibilitySeq = 0;

  function wait(ms){
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Fallback prices come from the organization's commercial profile, never
  // from US numbers; a pending order normally carries the server quote.
  function gutterReportAddon(){
    return window.PlatformCommerce.price('gutters');
  }

  function weatherReportAddon(){
    return window.PlatformCommerce.price('weather');
  }

  function profileBasePrice(projectType){
    return window.PlatformCommerce.price(projectType === 'commercial' || projectType === 'multifamily' ? projectType : 'residential');
  }

  function positiveQuote(value){
    const amount = Number(value);
    return String(value ?? '').trim() !== '' && Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
  }

  const fmtCredit = value => window.PlatformCommerce.credit(value);
  function fmtMoney(value){
    if (window.Portal?.pricing?.formatMoney) return window.Portal.pricing.formatMoney(value);
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    const amount = Math.round(n * 100) / 100;
    return amount % 1 === 0 ? String(amount.toFixed(0)) : amount.toFixed(2);
  }

  function pendingPinCount(fields){
    try{
      const pins = JSON.parse(fields?.pins || '[]');
      return Array.isArray(pins) ? pins.length : 0;
    }catch(e){
      return 0;
    }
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

  function pendingIncludesGutters(fields){
    return firstMeasureFlagEnabled('gutter_reports', false)
      && String(fields?.project_type || 'residential').trim().toLowerCase() === 'residential'
      && (fields?.include_gutter_measurements === true
        || fields?.include_gutter_measurements === '1'
        || String(fields?.include_gutter_measurements || '').trim().toLowerCase() === 'true');
  }

  function pendingIncludesWeather(fields){
    return firstMeasureFlagEnabled('weather_reports', false)
      && (fields?.include_weather_report === true
        || fields?.include_weather_report === '1'
        || String(fields?.include_weather_report || '').trim().toLowerCase() === 'true');
  }

  function pendingReportMode(fields){
    const mode = String(fields?.report_mode || 'full').trim().toLowerCase();
    return mode === 'instant' || mode === 'both' ? 'both' : 'full';
  }

  function pendingReportModeLabel(fields){
    if(fields?.measurement_scope === 'full_house') return ({exteriors_standard:'12 hours',exteriors_same_day:'Under 6 hours',exteriors_priority:'Under 3 hours'})[fields.report_expedite_option] || 'Full House';
    const mode = pendingReportMode(fields);
    if (mode === 'both') return 'Standard + Instant Preview';
    return (globalThis.PlatformLanguage?.text("billing","standard","Standard") ?? "Standard");
  }

  function normalizedStatusList(values){
    return values.flatMap((value) => String(value || '').split(/[,\s]+/))
      .map((value) => value.trim().toLowerCase().replace(/[\s-]+/g, '_'))
      .filter(Boolean);
  }

  function isCancelledStatus(...values){
    return normalizedStatusList(values).some((status) => status === 'cancelled' || status === 'canceled');
  }

  function isRejectedStatus(...values){
    return normalizedStatusList(values).some((status) => status === 'rejected' || status === 'rejected_no_coverage');
  }

  function isReturnedReportStatus(...values){
    return normalizedStatusList(values).some((status) => (
      status === 'completed'
      || status === 'complete'
      || status === 'delivered'
      || status === 'returned'
      || status === 'report_returned'
      || status === 'report_delivered'
    ));
  }

  function isUnfinishedReportStatus(...values){
    return normalizedStatusList(values).some((status) => (
      status === 'new'
      || status === 'new_lead'
      || status === 'submitted'
      || status === 'queued'
      || status === 'processing'
      || status === 'in_progress'
      || status === 'awaiting_review'
      || status === 'awaiting_manager_review'
      || status === 'pending_rejection'
      || status === 'measurement_ordered'
    ));
  }

  function parseDeliveryHoldDate(value){
    const text = String(value || '').trim();
    if (!text) return null;
    const hasExplicitZone = /[zZ]|[+-]\d\d:?\d\d$/.test(text);
    const isoish = text.includes('T') ? text : text.replace(' ', 'T');
    const parsed = Date.parse(hasExplicitZone ? isoish : `${isoish}Z`);
    return Number.isFinite(parsed) ? new Date(parsed) : null;
  }

  function deliveryReleaseHoldIsActive(...sources){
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
      const scheduled = parseDeliveryHoldDate(manifest.delivery_hold_scheduled_release_at || hold.scheduled_release_at || '');
      return !!scheduled && scheduled.getTime() > Date.now();
    });
  }

  function projectText(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  }

  function projectHasDeliveredReport(project = {}){
    const p = project || {};
    const measurement = (p.measurement_project && typeof p.measurement_project === 'object')
      ? p.measurement_project
      : ((p.measurement && typeof p.measurement === 'object') ? p.measurement : {});
    const raw = (measurement.raw && typeof measurement.raw === 'object') ? measurement.raw : {};
    const manifest = (p.manifest && typeof p.manifest === 'object' && !Array.isArray(p.manifest))
      ? p.manifest
      : ((raw.manifest && typeof raw.manifest === 'object' && !Array.isArray(raw.manifest)) ? raw.manifest : {});
    if (isCancelledStatus(p.status, p.workflow_state, measurement.status, raw.status, manifest.status)) return false;
    if (isRejectedStatus(p.status, measurement.status, raw.status, manifest.status)) return false;
    if (deliveryReleaseHoldIsActive(p, manifest, measurement, raw)) return false;

    const hasMeasurementSignal = [
      p.measurement_project_id,
      p.firstmeasure_project_id,
      p.firstmeasure_id,
      measurement.id,
      measurement.project_id,
      measurement.folder,
      measurement.measurement_project_id,
      raw.id,
      raw.project_id,
      raw.folder,
      raw.measurement_project_id,
      manifest.project_id,
      manifest.folder,
      manifest.measurement_project_id
    ].some((value) => !!projectText(value));
    const hasDeliveredStatus = isReturnedReportStatus(measurement.status, raw.status, manifest.status)
      || (hasMeasurementSignal && isReturnedReportStatus(p.status, p.workflow_state));
    if (hasDeliveredStatus) return true;

    const hasUnfinishedStatus = isUnfinishedReportStatus(p.status, p.workflow_state, measurement.status, raw.status, manifest.status);
    const hasDeliveredAsset = [
      p.report_url,
      p.summary_url,
      p.xml_url,
      p.artifacts?.report_url,
      p.artifacts?.summary_url,
      p.assets?.report_url,
      p.assets?.summary_url,
      measurement.report_url,
      measurement.pdf_url,
      measurement.summary_url,
      measurement.xml_url,
      raw.report_url,
      raw.pdf_url,
      raw.summary_url,
      raw.xml_url,
      manifest.report_url,
      manifest.pdf_url,
      manifest.summary_url,
      manifest.xml_url
    ].some((value) => !!projectText(value));
    return hasMeasurementSignal && hasDeliveredAsset && !hasUnfinishedStatus;
  }

  async function hasDeliveredReportInOrg(){
    try {
      for (let page = 1, totalPages = 1; page <= totalPages; page += 1) {
        const { data } = await postAction('list_projects', {
          filter: 'org',
          status_filter: 'all',
          include_instant_only: '1',
          hide_drafts: '0',
          view: 'card',
          limit: '100',
          page: String(page)
        });
        const projects = Array.isArray(data?.projects) ? data.projects : [];
        if (projects.some(projectHasDeliveredReport)) return true;
        totalPages = Number(data?.pagination?.total_pages || 1) || 1;
        if (page >= totalPages || projects.length < 100) break;
      }
    } catch (error) {
      console.warn('First report top-up eligibility check failed:', error);
    }
    return false;
  }

  function pendingInstantAddon(fields){
    const projectType = String(fields?.project_type || 'residential').trim().toLowerCase() || 'residential';
    if (window.Portal?.pricing?.instantReportAddon) return window.Portal.pricing.instantReportAddon(projectType);
    return projectType === 'commercial' || projectType === 'multifamily' ? INSTANT_ADDON_COMMERCIAL : INSTANT_ADDON_RESIDENTIAL;
  }

  function pendingReportExpediteOption(fields){
    const rawKey = String(fields?.report_expedite_option || '').trim().toLowerCase();
    const key = rawKey === 'rush_1_2' || rawKey === 'rush_1_1_5'
      ? 'rush_under_1'
      : (rawKey === 'rush_2_3' ? 'rush_1_3' : rawKey);
    const quotedUnit = Number(fields?.report_expedite_unit_price);
    const quotedDelta = Number(fields?.report_expedite_rush_delta);
    if (key && Number.isFinite(quotedUnit) && quotedUnit > 0) {
      return {
        key,
        residentialPrice: Math.round(quotedUnit * 100) / 100,
        rushDelta: Number.isFinite(quotedDelta) ? Math.max(0, Math.round(quotedDelta * 100) / 100) : Math.max(0, Math.round((quotedUnit - ROOF_COST) * 100) / 100)
      };
    }
    // Rush prices are only known from the server quote the order carries.
    return null;
  }

  function pendingUnitPrice(fields){
    const projectType = String(fields?.project_type || 'residential').trim().toLowerCase() || 'residential';
    const reportMode = pendingReportMode(fields);
    const expedite = pendingReportExpediteOption(fields);
    const standardBase = profileBasePrice(projectType);
    const base = expedite
      ? (projectType === 'commercial' || projectType === 'multifamily' ? standardBase + expedite.rushDelta : expedite.residentialPrice)
      : standardBase;
    if (reportMode === 'both') {
      return base + pendingInstantAddon(fields);
    }
    return base;
  }

  function pendingOrderAmount(fields){
    return pendingOrderQuote(fields).final_amount;
  }

  // The server quote the order screen showed: what the order will charge.
  function pendingOriginalOrderAmount(fields){
    return positiveQuote(fields?.order_original_amount)
      ?? positiveQuote(fields?.report_expedite_net_total_price)
      ?? pendingComputedOrderAmount(fields);
  }

  function pendingComputedOrderAmount(fields){
    const projectType = String(fields?.project_type || 'residential').trim().toLowerCase() || 'residential';
    const base = pendingUnitPrice(fields);
    const gross = projectType === 'commercial' || projectType === 'multifamily'
      ? base * Math.max(1, pendingPinCount(fields))
      : base + (pendingIncludesGutters(fields) ? gutterReportAddon() : 0);
    const withWeather = gross + (pendingIncludesWeather(fields) ? weatherReportAddon() * Math.max(1, pendingPinCount(fields)) : 0);
    const couponDiscount = Number(fields?.report_expedite_coupon_discount);
    return Math.max(0.01, Math.round((withWeather - (Number.isFinite(couponDiscount) ? Math.max(0, couponDiscount) : 0)) * 100) / 100);
  }

  function pendingDiscountableBase(fields){
    const mode = pendingReportMode(fields);
    if (mode === 'both') {
      return pendingOriginalOrderAmount(fields);
    }
    return window.Portal?.pricing?.standardBaseAmountForOrder?.(
      String(fields?.project_type || 'residential').trim().toLowerCase() || 'residential',
      pendingPinCount(fields),
      mode
    ) || 0;
  }

  function pendingOrderQuote(fields){
    const original = fields?.measurement_scope === 'full_house' ? Number(fields.exteriors_quoted_amount) : pendingOriginalOrderAmount(fields);
    if (fields?.measurement_scope === 'full_house') return {active:false,original_amount:original,final_amount:original,discount_amount:0,discountable_amount:0,discount_percent:0};
    const quotedFinal = positiveQuote(fields?.order_quoted_amount);
    if (quotedFinal !== null && positiveQuote(fields?.order_original_amount) !== null) {
      const discount = Math.max(0, Math.round((original - quotedFinal) * 100) / 100);
      return { active: discount > 0, original_amount: original, final_amount: quotedFinal, discount_amount: discount, discountable_amount: discount > 0 ? original : 0, discount_percent: discount > 0 && original > 0 ? Math.round((discount / original) * 10000) / 100 : 0 };
    }
    return window.Portal?.pricing?.referralDiscountPreview?.(original, pendingDiscountableBase(fields)) || {
      active: false,
      original_amount: original,
      final_amount: original,
      discount_amount: 0,
      discountable_amount: 0,
      discount_percent: 0,
    };
  }

  const css = `
    /* ... (CSS same as previous version) ... */
    .b-overlay{position:fixed; inset:0; z-index:2147483400; background:rgba(0,0,0,0.60); backdrop-filter:blur(3px); display:none; align-items:center; justify-content:center; opacity:0; transition:opacity .16s ease}
    .b-overlay.active{display:flex; opacity:1}
    .b-win{width:min(560px, 94vw); background:#fff; border-radius:18px; box-shadow:0 30px 90px rgba(0,0,0,0.50); overflow:hidden; animation:bUp .18s ease-out; display:flex; flex-direction:column; max-height:92vh}
    @keyframes bUp{from{transform:translateY(16px); opacity:0}to{transform:translateY(0); opacity:1}}
    .b-top{padding:16px 16px 12px; border-bottom:1px solid rgba(0,0,0,0.10); display:flex; align-items:center; justify-content:space-between; gap:10px; flex-shrink:0}
    .b-title{margin:0; font-size:16px; font-weight:1000; letter-spacing:-0.2px}
    .b-subtitle{margin:4px 0 0; font-size:12px; font-weight:850; color:#666; line-height:1.35}
    .buy-close{width:38px; height:38px; border-radius:12px; border:1px solid #eee; background:#fff; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; transition:.18s ease}
    .buy-close:hover{border-color:#ddd; transform:translateY(-1px)}
    .b-body{padding:14px 16px; overflow:auto}
    .b-row{display:flex; gap:10px; align-items:flex-end}
    .b-group{flex:1; min-width:0}
    .b-group label{display:block; font-size:11px; font-weight:1000; color:#777; letter-spacing:.4px; text-transform:uppercase; margin-bottom:6px}
    .b-inp{width:100%; box-sizing:border-box; padding:8px 10px; height:36px; border-radius:11px; border:1px solid rgba(0,0,0,0.16); outline:none; font-weight:900; transition:.16s ease}
    .b-inp:focus{border-color:rgba(var(--primary-rgb,217,48,37),0.75); box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),0.12)}
    .b-credit-grid{margin-top:12px; display:grid; grid-template-columns:minmax(0,1fr) minmax(150px,.75fr); gap:10px; align-items:stretch}
    .b-credit-panel{border:1px solid #eee; border-radius:14px; padding:10px; background:#fff; min-width:0}
    .b-amountrow{display:grid; grid-template-columns:32px minmax(0,1fr) 32px; align-items:end; gap:7px; min-width:0}
    .b-amountrow .b-group{min-width:0}
    .b-nudge{width:32px; height:36px; border-radius:11px; border:1px solid #eee; background:#fff; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; transition:.18s ease; font-weight:1000; padding:0; box-sizing:border-box}
    .b-nudge:hover{border-color:#ddd; transform:translateY(-1px)}
    .b-hint{margin-top:10px; font-size:13px; color:#666; font-weight:850; line-height:1.35}
    .b-price{height:100%; display:flex; flex-direction:column; justify-content:center; gap:8px; background:#fafafa}
    .b-price-label{font-weight:950; color:#555; font-size:11px; letter-spacing:.4px; text-transform:uppercase}
    .b-price .big{font-weight:1000; font-size:22px; letter-spacing:-.2px}
    .b-price .b-total-vat{display:block; margin-top:2px; font-size:12px; font-weight:800; color:#667085}
    .b-price .b-total-vat[hidden]{display:none}
    .b-price .big.is-insufficient{color:#d93025}
    .b-err{margin-top:10px; min-height:16px; font-size:12px; font-weight:1000; color:#d93025}
    .b-msg{margin-top:8px; font-size:12px; color:#777; font-weight:850}
    .b-msg:empty{display:none}
    .b-actions{padding:14px 16px 16px; border-top:1px solid rgba(0,0,0,0.10); display:flex; gap:10px; flex-shrink:0}
    .b-btn{flex:1; padding:12px 12px; border-radius:14px; border:1px solid rgba(0,0,0,0.12); background:#fff; font-weight:1000; cursor:pointer; transition:.16s ease}

    .b-btn.primary{background:var(--primary,#d93025); border-color:var(--primary,#d93025); color:var(--on-primary,#fff)}
    .b-btn.primary:hover{background:var(--primary-dark,#b0261e); border-color:var(--primary-dark,#b0261e)}

    .b-btn:disabled{opacity:.55; cursor:not-allowed}
    .b-auto{margin-top:12px; border:1px solid rgba(0,0,0,0.09); border-radius:16px; background:#fff; padding:10px; box-shadow:0 10px 25px rgba(0,0,0,0.04)}
    .b-auto-top{display:flex; align-items:center; justify-content:space-between; gap:12px}
    .b-auto-title{font-size:13px; font-weight:1000; color:#111; letter-spacing:0; display:flex; align-items:center; gap:7px}
    .b-auto-note{margin-top:4px; color:#666; font-size:12px; font-weight:850; line-height:1.35}
    .b-auto-note:empty{display:none}
    .b-auto-switch{min-width:104px; height:36px; border-radius:999px; border:1px solid rgba(0,0,0,0.12); background:#f5f5f5; cursor:pointer; font-weight:1000; display:inline-flex; align-items:center; justify-content:center; gap:7px; transition:.16s ease}
    .b-auto-switch .dot{width:10px; height:10px; border-radius:50%; background:#999}
    .b-auto-switch.on{background:rgba(30,126,52,0.10); border-color:rgba(30,126,52,0.28); color:#1e7e34}
    .b-auto-switch.on .dot{background:#1e7e34}
    .b-auto-grid{margin-top:10px; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:8px}
    .b-auto-field{min-width:0}
    .b-auto-field label{display:block; font-size:10px; font-weight:1000; color:#777; letter-spacing:.35px; text-transform:uppercase; margin-bottom:6px}
    .b-auto-moneyrow{display:grid; grid-template-columns:28px minmax(0,1fr) 28px; gap:5px; align-items:center; min-width:0}
    .b-auto-step{width:28px; height:34px; border-radius:10px; border:1px solid #eee; background:#fff; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; padding:0; box-sizing:border-box}
    .b-auto-step:disabled{opacity:.45; cursor:not-allowed}
    .b-auto-money{min-width:0; width:100%; box-sizing:border-box; height:34px; border-radius:10px; border:1px solid rgba(0,0,0,0.14); padding:6px 8px; font-weight:1000; outline:none}
    .b-auto-money:focus{border-color:rgba(var(--primary-rgb,217,48,37),0.70); box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),0.10)}
    .b-auto-summary{margin-top:10px; padding:10px; border-radius:12px; background:#fafafa; color:#555; font-size:12px; font-weight:850; line-height:1.35; display:none}
    .b-auto-status{margin-top:8px; min-height:15px; color:#777; font-size:12px; font-weight:850}
    .b-auto-disabled .b-auto-grid{opacity:.58}
    .b-hint:empty{display:none}
    .b-insufficient-message{display:none; margin-top:8px; color:#d93025; font-size:12px; font-weight:1000; line-height:1.35}
    @media (max-width:560px){
      .b-auto-top{align-items:flex-start; flex-direction:column}
      .b-auto-switch{width:100%}
      .b-auto-grid{grid-template-columns:1fr}
      .b-credit-grid{grid-template-columns:1fr}
    }
    @media (max-width:480px){
      .b-body{padding:12px}
      .b-auto-grid{grid-template-columns:1fr}
      .b-credit-panel{padding:9px}
    }
    .b-pending{margin-bottom:12px; border:1px solid rgba(0,0,0,0.08); border-radius:16px; padding:12px; background:#fff; box-shadow:0 10px 25px rgba(0,0,0,0.05); display:none}
    .b-pk{font-size:11px; font-weight:1000; color:#777; letter-spacing:.4px; text-transform:uppercase}
    .b-pa{margin-top:6px; font-weight:1000; font-size:13px; color:#111}
    .b-ps{margin-top:6px; font-weight:850; font-size:12px; color:#666; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
    .b-prow{margin-top:10px; display:flex; gap:10px}
    .b-plink{flex:1; padding:10px 10px; border-radius:14px; border:1px solid rgba(0,0,0,0.10); background:#fff; cursor:pointer; font-weight:1000; transition:.16s ease}
    .b-plink:hover{transform:translateY(-1px); border-color:rgba(var(--primary-rgb,217,48,37),0.45); color:var(--primary-readable,var(--primary,#d93025))}
    .b-first-report{display:none; margin-bottom:12px; border:1px solid rgba(22,101,52,0.18); border-radius:16px; padding:14px; background:linear-gradient(135deg, #f0fdf4 0%, #eff6ff 100%); box-shadow:0 12px 28px rgba(15,23,42,0.06)}
    .b-first-kicker{display:inline-flex; align-items:center; gap:7px; padding:5px 8px; border-radius:999px; background:rgba(255,255,255,0.78); color:#166534; font-size:11px; font-weight:1000; letter-spacing:.35px; text-transform:uppercase}
    .b-first-title{margin:10px 0 4px; color:#101828; font-size:18px; font-weight:1000; letter-spacing:0}
    .b-first-copy{margin:0; color:#475467; font-size:13px; font-weight:850; line-height:1.4}
    .b-first-address{margin-top:12px; padding:10px 11px; border-radius:12px; background:rgba(255,255,255,0.74); color:#101828; font-size:13px; font-weight:1000; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
    .b-first-numbers{margin-top:12px; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px}
    .b-first-number{border-radius:12px; background:rgba(255,255,255,0.72); padding:9px}
    .b-first-number span{display:block; color:#667085; font-size:10px; font-weight:1000; letter-spacing:.3px; text-transform:uppercase}
    .b-first-number strong{display:block; margin-top:4px; color:#101828; font-size:16px; font-weight:1000}
    .b-first-number.due{background:#fff; box-shadow:0 8px 18px rgba(22,101,52,0.10)}
    .b-first-number.due strong{color:#166534; font-size:20px}
    .first-report-checkout .b-credit-grid{margin-top:8px; opacity:.84}
    .first-report-checkout .b-credit-panel{background:#fff}
    .first-report-checkout .b-price-label::after{content:" for checkout"; text-transform:none; letter-spacing:0; color:#777; font-weight:850}
    .first-report-checkout .b-auto{opacity:.72; box-shadow:none; background:#fafafa}
    .first-report-checkout .b-auto-title{font-size:12px; color:#555}
    .report-credit-gate .b-top{justify-content:space-between}
    .report-credit-gate .b-top > div{display:block}
    .report-credit-gate .b-subtitle{display:none}
    .report-credit-gate .b-first-title{display:none}
    @media (max-width:480px){
      .b-first-numbers{grid-template-columns:1fr}
      .b-first-address{white-space:normal}
    }
  `;

  /* A pending order belongs to the organization and person who placed it; another account signed in on this
     browser never sees or submits it, and an order that does not say whose it is is ignored. */
  /* Storage is where the order lives (every frame and tab sees it placed or discarded). Only when storage refuses it
     (a full browser) is it kept in this page's memory, so it still goes to the checkout and is placed on the return
     (FM-381). */
  let pendingInMemory = null;
  function readPending(){
    try{
      const pending = pendingInMemory || JSON.parse(localStorage.getItem(PENDING_ORDER_KEY) || 'null');
      const app = window.__APP || {};
      const orgId = String(app.userOrgId || '').trim();
      const userId = String(app.userId || '').trim() || String(app.userEmail || '').trim().toLowerCase();
      if (!pending || !orgId || !userId) return null;
      return String(pending.organization_id || '') === orgId && String(pending.user_id || '') === userId ? pending : null;
    }catch(e){ return null; }
  }
  function savePending(order){
    if (!order?.fields?.address) return;
    const copy = JSON.parse(JSON.stringify(order));
    try{ localStorage.setItem(PENDING_ORDER_KEY, JSON.stringify(copy)); pendingInMemory = null; }
    catch(e){
      pendingInMemory = copy;
      // Never leave an older order in storage for a later page to place instead of this one.
      try{ localStorage.removeItem(PENDING_ORDER_KEY); }catch(_){}
    }
  }
  function clearPending(){ pendingInMemory = null; try{ localStorage.removeItem(PENDING_ORDER_KEY); }catch(e){} }
  // Back from Stripe without the order in this browser: take it from the checkout (once) and keep it here.
  async function stripePendingOrderFromCheckout(sessionId){
    const sid = String(sessionId || '').trim();
    if (!sid) return readPending();
    try {
      // Always taken, so a reloaded return page cannot place the same order twice.
      const order = (await postAction('stripe_pending_order', { session_id: sid }))?.data?.order;
      // The boot attempt may be placing this browser's copy right now: never restore an order it placed.
      for (let waited = 0; inFlightAutoSubmit && waited < 10000; waited += 250) await wait(250);
      if (readPending() || !order?.fields?.address || submittedOrders.has(JSON.stringify(order.fields))) return readPending();
      const app = window.__APP || {};
      const restored = { ...order, organization_id: String(app.userOrgId || '').trim(), user_id: String(app.userId || '').trim() || String(app.userEmail || '').trim().toLowerCase() };
      savePending(restored);
      return readPending();
    } catch (error) {
      console.warn('The order waiting on this checkout could not be read', error);
      return null;
    }
  }
  function pendingOrderProjectId(pending){
    const f = pending?.fields || {};
    return String(f.platform_project_id || f.base_project_id || '').trim();
  }
  // Orders this page placed (by their fields), so a checkout's copy of one is not placed again.
  const submittedOrders = new Set();
  /* A Stripe return lands on a page that has not read the ordered project. Read it before linking the
     report so the link is an edit of the stored project (a PATCH of what changed), never a create-only
     save, which the server refuses for a project that exists (project_exists) and which lost the link. */
  async function readOrderedProject(projectId){
    const api = window.PlatformAPI?.projects;
    const orgId = String(window.__APP?.userOrgId || '').trim();
    if (!projectId || !orgId || typeof api?.get !== 'function') return;
    try {
      const stored = (await api.get(orgId, projectId))?.document;
      if (!stored?.data) return;
      api.rebaseline?.(projectId, stored.data, stored.revision);
      window.Portal.ProjectStore?.cache?.({ ...stored.data, id: projectId });
    } catch (error) {
      console.warn('Ordered project could not be read before linking the report', error);
    }
  }
  // Back from Stripe: reopen the project window the order was placed from.
  async function reopenOrderProject(projectId){
    if (!projectId) return;
    // The project app loads after billing; a canceled checkout returns before it is ready.
    for (let waited = 0; !window.Portal.modules?.request?.openProject && waited < 20000; waited += 250) await wait(250);
    try { await window.Portal.modules?.request?.openProject?.({ id: projectId }); }
    catch (error) { console.warn('Ordered project could not be reopened', error); }
  }
  // The waiting order's agentic chat (GP-364): { flow, project_id, thread_id? } when it was ordered in the agentic order.
  function agenticPending(){
    const agentic = readPending()?.agentic;
    return agentic && typeof agentic === 'object' && String(agentic.flow || '').trim() && String(agentic.project_id || '').trim() ? agentic : null;
  }
  // The credit it waited for is in: the chat says so when it opens again (libraries/flows/agentic-order-widgets.js).
  function markAgenticToppedUp(){
    const pending = readPending();
    if (!pending?.agentic) return;
    savePending({ ...pending, agentic:{ ...pending.agentic, topped_up:Date.now() } });
  }
  async function reopenAgenticOrder(agentic){
    for (let waited = 0; !window.Portal.modules?.request?.openProject && waited < 20000; waited += 250) await wait(250);
    try {
      if (!window.FirstMateAgenticFlow?.open) await new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = '/libraries/flows/agentic.js?v=20261130-gp366g'; tag.onload = resolve; tag.onerror = reject; document.head.appendChild(tag); });
      window.FirstMateAgenticFlow.open(null, { orgId:String(window.__APP?.userOrgId || '').trim(), flowId:String(agentic.flow), subject:{ project_id:String(agentic.project_id) }, ...(String(agentic.thread_id || '').trim() ? { thread:String(agentic.thread_id).trim() } : {}) });
    } catch (error) {
      console.warn('The order chat could not be reopened', error);
      void reopenOrderProject(String(agentic.project_id));
    }
  }
  function hasPendingOrder(){
    const pending = readPending();
    return !!pending?.fields?.address;
  }
  function queryParamChoice(names, allowed){
    try {
      const params = new URLSearchParams(window.location.search || '');
      for (const name of names) {
        if (!params.has(name)) continue;
        const value = String(params.get(name) || '').trim().toLowerCase();
        if (allowed.includes(value)) return value;
      }
    } catch(e){}
    return '';
  }
  function reportCreditViewOverride(){
    const value = queryParamChoice(['fm_report_credit_view', 'fm_credit_gate_view'], ['initial', 'first', 'first_report', 'normal', 'existing']);
    if (value === 'first' || value === 'first_report') return 'initial';
    if (value === 'existing') return 'normal';
    return value;
  }
  function suppressAutoSubmitForPurchase(){
    try{ localStorage.setItem(SUPPRESS_AUTO_SUBMIT_KEY, String(Date.now() + 10 * 60 * 1000)); }catch(e){}
  }
  function clearAutoSubmitSuppression(){
    try{ localStorage.removeItem(SUPPRESS_AUTO_SUBMIT_KEY); }catch(e){}
  }
  function autoSubmitSuppressed(){
    try{
      const until = Number(localStorage.getItem(SUPPRESS_AUTO_SUBMIT_KEY) || 0);
      if (!Number.isFinite(until) || until <= 0) return false;
      if (Date.now() <= until) return true;
      localStorage.removeItem(SUPPRESS_AUTO_SUBMIT_KEY);
      return false;
    }catch(e){
      return false;
    }
  }

  function ensureUI(){
    if (document.getElementById('bOverlay')) return;
    injectCSS('billing', css);

    const el = document.createElement('div');
    el.className = 'b-overlay';
    el.id = 'bOverlay';
    el.innerHTML = `
      <div class="b-win">
        <div class="b-top">
          <div>
            <h3 class="b-title" id="bTitle">${(globalThis.PlatformLanguage?.htmlText("billing","m_1a12a0453685f9","Add Credit") ?? "Add Credit")}</h3>
            <div class="b-subtitle" id="bSubtitle"></div>
          </div>
          <button class="buy-close" id="bCloseX" data-fm-tooltip="Close"><i class="fas fa-times"></i></button>
        </div>
        <div class="b-body">
          <div class="b-first-report" id="bFirstReportCard">
            <div class="b-first-kicker"><i class="fas fa-gift"></i>${(globalThis.PlatformLanguage?.htmlText("billing","m_3e58777454c792"," First report checkout") ?? " First report checkout")}</div>
            <h4 class="b-first-title">${(globalThis.PlatformLanguage?.htmlText("billing","m_55d1ab4693f267","Thanks for trying FirstMeasure.") ?? "Thanks for trying FirstMeasure.")}</h4>
            <p class="b-first-copy">${(globalThis.PlatformLanguage?.htmlText("billing","m_822c0e40ff60e8","Add credit to your account to pay for this report.") ?? "Add credit to your account to pay for this report.")}</p>
            <div class="b-first-address" id="bFirstAddress">${(globalThis.PlatformLanguage?.htmlText("billing","m_b09a10270594d4","Your first roof report") ?? "Your first roof report")}</div>
            <div class="b-first-numbers">
              <div class="b-first-number"><span>${(globalThis.PlatformLanguage?.htmlText("billing","m_087b20ba6645bc","Needed for order") ?? "Needed for order")}</span><strong id="bFirstReportTotal">${window.PlatformCommerce.credit(0)}</strong></div>
              <div class="b-first-number"><span>${(globalThis.PlatformLanguage?.htmlText("billing","m_56ddeabdd68349","Your balance") ?? "Your balance")}</span><strong id="bFirstBalance">${window.PlatformCommerce.credit(0)}</strong></div>
              <div class="b-first-number due"><span>${(globalThis.PlatformLanguage?.htmlText("billing","m_a66599d9c29a1c","Difference") ?? "Difference")}</span><strong id="bFirstDue">${window.PlatformCommerce.credit(0)}</strong></div>
            </div>
            <div class="b-msg" id="bFirstAutoSubmit" style="margin-top:10px;"></div>
          </div>
          <div class="b-pending" id="bPendingCard">
            <div class="b-pk">${(globalThis.PlatformLanguage?.htmlText("billing","m_766a83e1f9a403","Pending order") ?? "Pending order")}</div>
            <div class="b-pa" id="bPendingAddr">—</div>
            <div class="b-ps" id="bPendingSub">—</div>
            <div class="b-prow">
              <button class="b-plink" id="bEditOrder"><i class="fas fa-pen"></i>${(globalThis.PlatformLanguage?.htmlText("billing","m_8148bb5b1cb98b"," Edit order") ?? " Edit order")}</button>
              <button class="b-plink" id="bDiscard"><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("billing","m_0fb22e465f80a9"," Discard") ?? " Discard")}</button>
            </div>
            <div class="b-msg" style="margin-top:10px;">${(globalThis.PlatformLanguage?.htmlText("billing","m_d2d68d1ba00317","After payment goes through, this report order will submit automatically. You do not need to place it again.") ?? "After payment goes through, this report order will submit automatically. You do not need to place it again.")}</div>
          </div>
          <div class="b-credit-grid" id="bCreditGrid">
            <div class="b-credit-panel">
              <div class="b-amountrow">
                <button class="b-nudge" id="bMinus" data-fm-tooltip="Decrease"><i class="fas fa-minus"></i></button>
                <div class="b-group">
                  <label id="bCreditLabel">${(globalThis.PlatformLanguage?.htmlText("billing","m_2876b1ad5e7aa6","Credit To Add") ?? "Credit To Add")}</label>
                  <input class="b-inp" id="bQty" type="number" min="${String(MIN_CREDIT_AMOUNT)}" max="${String(MAX_CREDIT_AMOUNT)}" value="${String(DEFAULT_CREDIT_AMOUNT)}">
                </div>
                <button class="b-nudge" id="bPlus" data-fm-tooltip="Increase"><i class="fas fa-plus"></i></button>
              </div>
            </div>
            <div class="b-credit-panel b-price">
              <div class="b-price-label">${(globalThis.PlatformLanguage?.htmlText("billing","m_9403c7637d4905","Total") ?? "Total")}</div>
              <div class="big" id="bTotal">${window.PlatformCommerce.cash(DEFAULT_CREDIT_AMOUNT)}</div>
              <small class="b-total-vat" id="bTotalVat" hidden></small>
            </div>
          </div>
          <div class="b-hint" id="bHint">${String(creditAmountHelpText())}</div>
          <div class="b-insufficient-message" id="bInsufficientMessage"></div>
          <div class="b-auto" id="bAutoTopupCard">
            <div class="b-auto-top">
              <div>
                <div class="b-auto-title"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("billing","m_898767400ea623"," Automatically top up your account next time?") ?? " Automatically top up your account next time?")}</div>
                <div class="b-auto-note" id="bAutoNote">${(globalThis.PlatformLanguage?.htmlText("billing","m_a9cd7fbc11013b","Loading auto top-up settings...") ?? "Loading auto top-up settings...")}</div>
              </div>
              <button class="b-auto-switch" id="bAutoToggle" type="button" disabled>
                <span class="dot"></span>
                <span id="bAutoToggleText">${(globalThis.PlatformLanguage?.htmlText("billing","m_284e580b5cc6ed","Loading") ?? "Loading")}</span>
              </button>
            </div>
            <div class="b-auto-grid">
              <div class="b-auto-field">
                <label>${(globalThis.PlatformLanguage?.htmlText("billing","m_826e89b7f000b4","Top up when below") ?? "Top up when below")}</label>
                <div class="b-auto-moneyrow">
                  <button class="b-auto-step" id="bAutoThMinus" type="button" disabled><i class="fas fa-minus"></i></button>
                  <input class="b-auto-money" id="bAutoThreshold" inputmode="numeric" disabled>
                  <button class="b-auto-step" id="bAutoThPlus" type="button" disabled><i class="fas fa-plus"></i></button>
                </div>
              </div>
              <div class="b-auto-field">
                <label>${(globalThis.PlatformLanguage?.htmlText("billing","m_bf9fa2c63394a7","Auto top-up amount") ?? "Auto top-up amount")}</label>
                <div class="b-auto-moneyrow">
                  <button class="b-auto-step" id="bAutoAmtMinus" type="button" disabled><i class="fas fa-minus"></i></button>
                  <input class="b-auto-money" id="bAutoTopup" inputmode="numeric" disabled>
                  <button class="b-auto-step" id="bAutoAmtPlus" type="button" disabled><i class="fas fa-plus"></i></button>
                </div>
              </div>
            </div>
            <div class="b-auto-summary" id="bAutoSummary"></div>
            <div class="b-auto-status" id="bAutoStatus"></div>
          </div>
          <div class="b-err" id="bErr"></div>
        </div>
        <div class="b-actions">
          <button class="b-btn" id="bCancel">${(globalThis.PlatformLanguage?.htmlText("billing","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
          <button class="b-btn primary" id="bGo">${(globalThis.PlatformLanguage?.htmlText("billing","m_30c6d0451d9309","Go to Checkout") ?? "Go to Checkout")}</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    const pendingHint = el.querySelector('#bPendingCard .b-msg');
    if (pendingHint) pendingHint.textContent = (globalThis.PlatformLanguage?.text("billing","m_d2d68d1ba00317","After payment goes through, this report order will submit automatically. You do not need to place it again.") ?? "After payment goes through, this report order will submit automatically. You do not need to place it again.");

    $('#bCloseX').addEventListener('click', close);
    $('#bCancel').addEventListener('click', close);

    el.addEventListener('mousedown', (e)=>{ el.__downBackdrop = (e.target === el); });
    el.addEventListener('mouseup', (e)=>{ if (el.__downBackdrop && e.target === el) close(); el.__downBackdrop = false; });

    $('#bPlus').addEventListener('click', (e)=>{ e.preventDefault(); nudge(CREDIT_STEP); });
    $('#bMinus').addEventListener('click', (e)=>{ e.preventDefault(); nudge(-CREDIT_STEP); });
    $('#bQty').addEventListener('input', updateTotal);

    $('#bQty').addEventListener('blur', normalizeAmountInput);
    $('#bGo').addEventListener('click', startCheckout);
    wireAutoTopupControls();

    $('#bEditOrder').addEventListener('click', async ()=>{
      const fields=readPending()?.fields;
      close();
      if(fields?.measurement_scope==='full_house' && fields.platform_project_id){
        await window.Portal.modules.request?.openProject?.({id:fields.platform_project_id,address:fields.address,project_type:fields.project_type,workflow_intent:'report'});
        window.Portal.ExteriorOrder?.restore?.(fields);
      }else window.Portal.modules.request?.open?.();
    });
    $('#bDiscard').addEventListener('click', ()=>{
      clearPending();
      renderPendingSafe();
      renderFundingContext();
      showToast((globalThis.PlatformLanguage?.text("billing","m_c17bd73fb19177","Order discarded") ?? "Order discarded"), (globalThis.PlatformLanguage?.text("billing","m_ec537d4bdb8a5c","No pending order will be submitted.") ?? "No pending order will be submitted."), false);
    });
  }

  function clampInt(v, mn, mx, def){
    let n = parseInt(String(v || ''), 10);
    if (isNaN(n)) n = def;
    return Math.max(mn, Math.min(mx, n));
  }
  function hasOwn(obj, key){
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function safeMoney(value, fallback = AUTO_MIN_AMOUNT){
    const raw = String(value ?? '').replace(/[^\d]/g, '');
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? Math.max(AUTO_MIN_AMOUNT, n) : fallback;
  }
  function moneyFromSetting(obj, key, fallback){
    if (!hasOwn(obj, key)) return fallback;
    const n = parseInt(String(obj?.[key] ?? ''), 10);
    return Number.isFinite(n) ? Math.max(AUTO_MIN_AMOUNT, n) : fallback;
  }
  function normalizeAutoTopupOrg(org){
    const billing = (org?.billing && typeof org.billing === 'object') ? org.billing : {};
    const auto = (billing.auto_topup && typeof billing.auto_topup === 'object') ? billing.auto_topup : {};
    const stripe = (billing.stripe && typeof billing.stripe === 'object') ? billing.stripe : {};
    const enabled = auto.enabled === true;
    return {
      loaded: true,
      loading: false,
      error: '',
      orgId: org?.id || null,
      enabled,
      threshold_dollars: enabled ? moneyFromSetting(auto, 'threshold_dollars', AUTO_DEFAULT_THRESHOLD) : AUTO_DEFAULT_THRESHOLD,
      topup_dollars: enabled ? moneyFromSetting(auto, 'topup_dollars', AUTO_DEFAULT_TOPUP) : AUTO_DEFAULT_TOPUP,
      stripe: {
        has_payment_method: !!stripe.has_payment_method,
        brand: stripe.brand || '',
        last4: stripe.last4 || '',
        exp_month: stripe.exp_month || '',
        exp_year: stripe.exp_year || '',
      }
    };
  }
  function currentAutoValues(){
    return {
      enabled: !!autoTopupState?.enabled,
      threshold_dollars: safeMoney($('#bAutoThreshold')?.value, autoTopupState?.threshold_dollars || AUTO_DEFAULT_THRESHOLD),
      topup_dollars: safeMoney($('#bAutoTopup')?.value, autoTopupState?.topup_dollars || AUTO_DEFAULT_TOPUP),
    };
  }
  function setAutoBaseFromState(){
    autoTopupBase = autoTopupState ? {
      orgId: autoTopupState.orgId,
      enabled: !!autoTopupState.enabled,
      threshold_dollars: safeMoney(autoTopupState.threshold_dollars, AUTO_DEFAULT_THRESHOLD),
      topup_dollars: safeMoney(autoTopupState.topup_dollars, AUTO_DEFAULT_TOPUP),
    } : null;
  }
  function autoTopupDirty(){
    if (!autoTopupBase || !autoTopupState?.loaded) return false;
    const v = currentAutoValues();
    return !!v.enabled !== !!autoTopupBase.enabled
      || v.threshold_dollars !== autoTopupBase.threshold_dollars
      || v.topup_dollars !== autoTopupBase.topup_dollars;
  }
  function autoTopupAvailableInCurrentFlow(){
    if (reportCreditGateActive()) return !reportCreditGateInitial();
    return !firstReportTopupActive();
  }
  function renderAutoTopup(){
    const card = $('#bAutoTopupCard');
    if (!card) return;
    const available = autoTopupAvailableInCurrentFlow();
    card.style.display = available ? '' : 'none';
    if (!available) return;
    const toggle = $('#bAutoToggle');
    const toggleText = $('#bAutoToggleText');
    const note = $('#bAutoNote');
    const th = $('#bAutoThreshold');
    const amt = $('#bAutoTopup');
    const summary = $('#bAutoSummary');
    const status = $('#bAutoStatus');
    const controls = ['#bAutoThMinus','#bAutoThPlus','#bAutoAmtMinus','#bAutoAmtPlus'].map(id => $(id));
    const isLoaded = !!autoTopupState?.loaded && !autoTopupState?.error;
    const enabled = !!autoTopupState?.enabled;
    const thVal = safeMoney(autoTopupState?.threshold_dollars, AUTO_DEFAULT_THRESHOLD);
    const amtVal = safeMoney(autoTopupState?.topup_dollars, AUTO_DEFAULT_TOPUP);

    card.classList.toggle('b-auto-disabled', !enabled);
    if (toggle) {
      toggle.disabled = !isLoaded;
      toggle.classList.toggle('on', enabled);
    }
    if (toggleText) toggleText.textContent = autoTopupState?.loading ? (globalThis.PlatformLanguage?.text("billing","loading","Loading") ?? "Loading") : (enabled ? (globalThis.PlatformLanguage?.text("billing","yes","Yes") ?? "Yes") : (globalThis.PlatformLanguage?.text("billing","no","No") ?? "No"));
    if (note) {
      if (autoTopupState?.loading) note.textContent = (globalThis.PlatformLanguage?.text("billing","m_a9cd7fbc11013b","Loading auto top-up settings...") ?? "Loading auto top-up settings...");
      else if (autoTopupState?.error) note.textContent = autoTopupState.error;
      else note.textContent = '';
    }
    if (th) {
      if (document.activeElement !== th) th.value = String(thVal);
      th.disabled = !isLoaded || !enabled;
    }
    if (amt) {
      if (document.activeElement !== amt) amt.value = String(amtVal);
      amt.disabled = !isLoaded || !enabled;
    }
    controls.forEach(btn => {
      if (!btn) return;
      btn.disabled = !isLoaded || !enabled;
    });
    const thMinus = $('#bAutoThMinus');
    const amtMinus = $('#bAutoAmtMinus');
    if (thMinus) thMinus.disabled = !isLoaded || !enabled || thVal <= AUTO_MIN_AMOUNT;
    if (amtMinus) amtMinus.disabled = !isLoaded || !enabled || amtVal <= AUTO_MIN_AMOUNT;
    if (summary) summary.textContent = enabled ? (globalThis.PlatformLanguage?.text("billing","auto_top_up_summary","Add {credit} when your balance falls below {threshold}. Each top-up charges {charge}. {estimate}",{credit:window.PlatformCommerce.credit(amtVal),threshold:window.PlatformCommerce.credit(thVal),charge:window.PlatformCommerce.cash(amtVal),estimate:window.PlatformCommerce.estimate(amtVal)}) ?? `Add ${window.PlatformCommerce.credit(amtVal)} when your balance falls below ${window.PlatformCommerce.credit(thVal)}. Each top-up charges ${window.PlatformCommerce.cash(amtVal)}. ${window.PlatformCommerce.estimate(amtVal)}`) : '';
    if (status && !autoTopupState?.loading && !autoTopupState?.error) status.textContent = '';
  }
  async function loadAutoTopupSettings(){
    const seq = ++autoTopupLoadSeq;
    autoTopupState = {
      loaded: false,
      loading: true,
      error: '',
      enabled: false,
      threshold_dollars: AUTO_DEFAULT_THRESHOLD,
      topup_dollars: AUTO_DEFAULT_TOPUP,
      stripe: { has_payment_method:false }
    };
    renderAutoTopup();
    try{
      const orgId = String(window.__APP?.userOrgId || '').trim();
      let data = null;
      if (orgId && window.PlatformAPI?.orgs?.portalState) {
        const state = await window.PlatformAPI.orgs.portalState(orgId);
        data = {
          success: true,
          org: {
            id: state?.organization?.id || orgId,
            billing: state?.billing || state?.global?.data?.billing || {}
          }
        };
      } else {
        const legacy = await postAction('org_get_my');
        data = legacy?.data || null;
      }
      if (seq !== autoTopupLoadSeq) return;
      if (!data || !data.success || !data.org) throw new Error(data?.error || 'Could not load auto top-up settings.');
      autoTopupState = normalizeAutoTopupOrg(data.org);
      setAutoBaseFromState();
    }catch(e){
      if (seq !== autoTopupLoadSeq) return;
      autoTopupState = {
        loaded: false,
        loading: false,
        error: 'Could not load auto top-up settings.',
        enabled: false,
        threshold_dollars: AUTO_DEFAULT_THRESHOLD,
        topup_dollars: AUTO_DEFAULT_TOPUP,
        stripe: { has_payment_method:false }
      };
      autoTopupBase = null;
    }
    renderAutoTopup();
  }
  async function saveAutoTopupSettings(){
    if (!autoTopupState?.loaded) return false;
    const status = $('#bAutoStatus');
    const v = currentAutoValues();
    autoTopupState.enabled = v.enabled;
    autoTopupState.threshold_dollars = v.threshold_dollars;
    autoTopupState.topup_dollars = v.topup_dollars;
    if (status) status.textContent = (globalThis.PlatformLanguage?.text("billing","m_1f9da956561ed1","Saving auto top-up settings...") ?? "Saving auto top-up settings...");
    try{
      const { data } = await postAction('org_update_my_billing', {
        billing_json: JSON.stringify({
          auto_topup: {
            enabled: !!v.enabled,
            threshold_dollars: v.threshold_dollars,
            topup_dollars: v.topup_dollars
          }
        })
      });
      if (!data || !data.success) {
        showToast((globalThis.PlatformLanguage?.text("billing","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), data?.error || 'Could not save auto top-up settings.', false);
        if (status) status.textContent = '';
        return false;
      }
      setAutoBaseFromState();
      if (status) status.textContent = '';
      renderAutoTopup();
      return true;
    }catch(e){
      showToast((globalThis.PlatformLanguage?.text("billing","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), (globalThis.PlatformLanguage?.text("billing","m_9e84c7aed4d069","Connection error.") ?? "Connection error."), false);
      if (status) status.textContent = '';
      return false;
    }finally{
      renderAutoTopup();
    }
  }
  function syncAutoMoneyInput(inputEl, path){
    if (!inputEl || !autoTopupState) return;
    inputEl.value = String(inputEl.value || '').replace(/[^\d]/g,'').slice(0, 6);
    const v = safeMoney(inputEl.value, path === 'threshold' ? AUTO_DEFAULT_THRESHOLD : AUTO_DEFAULT_TOPUP);
    if (path === 'threshold') autoTopupState.threshold_dollars = v;
    if (path === 'topup') autoTopupState.topup_dollars = v;
    renderAutoTopup();
  }
  function stepAutoMoney(inputEl, path, delta){
    if (!inputEl || !autoTopupState) return;
    const current = safeMoney(inputEl.value, path === 'threshold' ? AUTO_DEFAULT_THRESHOLD : AUTO_DEFAULT_TOPUP);
    const next = Math.max(AUTO_MIN_AMOUNT, current + delta);
    inputEl.value = String(next);
    if (path === 'threshold') autoTopupState.threshold_dollars = next;
    if (path === 'topup') autoTopupState.topup_dollars = next;
    renderAutoTopup();
  }
  function wireAutoTopupControls(){
    const toggle = $('#bAutoToggle');
    const th = $('#bAutoThreshold');
    const amt = $('#bAutoTopup');
    if (toggle && !toggle.__wired){
      toggle.__wired = true;
      toggle.addEventListener('click', ()=>{
        if (!autoTopupState?.loaded) return;
        autoTopupState.enabled = !autoTopupState.enabled;
        renderAutoTopup();
      });
    }
    if (th && !th.__wired){
      th.__wired = true;
      th.addEventListener('input', ()=>syncAutoMoneyInput(th, 'threshold'));
      th.addEventListener('blur', ()=>{ th.value = String(safeMoney(th.value, AUTO_DEFAULT_THRESHOLD)); syncAutoMoneyInput(th, 'threshold'); });
    }
    if (amt && !amt.__wired){
      amt.__wired = true;
      amt.addEventListener('input', ()=>syncAutoMoneyInput(amt, 'topup'));
      amt.addEventListener('blur', ()=>{ amt.value = String(safeMoney(amt.value, AUTO_DEFAULT_TOPUP)); syncAutoMoneyInput(amt, 'topup'); });
    }
    const thMinus = $('#bAutoThMinus');
    const thPlus = $('#bAutoThPlus');
    const amtMinus = $('#bAutoAmtMinus');
    const amtPlus = $('#bAutoAmtPlus');
    if (thMinus && !thMinus.__wired){ thMinus.__wired = true; thMinus.addEventListener('click', ()=>stepAutoMoney(th, 'threshold', -AUTO_STEP)); }
    if (thPlus && !thPlus.__wired){ thPlus.__wired = true; thPlus.addEventListener('click', ()=>stepAutoMoney(th, 'threshold', AUTO_STEP)); }
    if (amtMinus && !amtMinus.__wired){ amtMinus.__wired = true; amtMinus.addEventListener('click', ()=>stepAutoMoney(amt, 'topup', -AUTO_STEP)); }
    if (amtPlus && !amtPlus.__wired){ amtPlus.__wired = true; amtPlus.addEventListener('click', ()=>stepAutoMoney(amt, 'topup', AUTO_STEP)); }
  }
  function readAmountInput(){
    const raw = String($('#bQty')?.value || '').trim();
    if (!raw) return null;
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return null;
    return Math.max(MIN_CREDIT_AMOUNT, Math.min(MAX_CREDIT_AMOUNT, parsed));
  }
  function firstReportNeededAmount(){
    if (!purchaseTopupContext || (!purchaseTopupContext.firstReportCheckout && !hasPendingOrder())) return null;
    const needed = Number(purchaseTopupContext.needed);
    const required = Number(purchaseTopupContext.required);
    const fallback = Number.isFinite(required) && required > 0 ? Math.ceil(required) : MIN_CREDIT_AMOUNT;
    return Math.max(MIN_CREDIT_AMOUNT, Number.isFinite(needed) && needed > 0 ? Math.ceil(needed) : fallback);
  }
  function firstReportTopupActive(){
    return !!purchaseTopupContext?.firstReportCheckout || !!firstReportAccountLoadEligible;
  }
  function firstReportTopupIsPurchase(){
    return !!purchaseTopupContext?.firstReportCheckout;
  }
  function reportCreditGateActive(){
    return !!purchaseTopupContext && hasPendingOrder();
  }
  function insufficientForFirstReport(balance = currentBalance()){
    const required = purchaseTopupContext
      ? Number(purchaseTopupContext.required || 0)
      : ROOF_COST;
    if (!Number.isFinite(required) || required <= 0) return false;
    if (!Number.isFinite(Number(balance))) {
      return purchaseTopupContext ? Number(purchaseTopupContext.needed || 0) > 0 : false;
    }
    return Number(balance) < required;
  }
  async function refreshFirstReportTopupEligibility(){
    const seq = firstReportEligibilitySeq;
    const balance = currentBalance() ?? purchaseTopupContext?.balance ?? null;
    const alreadyActive = firstReportTopupActive();
    if (purchaseTopupContext) {
      firstReportAccountLoadEligible = false;
      renderPendingSafe();
      renderFundingContext();
      return;
    }
    const eligible = insufficientForFirstReport(balance) && !(await hasDeliveredReportInOrg());
    if (seq !== firstReportEligibilitySeq) return;
    if (!$('#bOverlay')?.classList?.contains('active')) return;
    firstReportAccountLoadEligible = !!eligible;
    if (!alreadyActive && firstReportTopupActive()) {
      $('#bQty').value = String(defaultCreditAmountForContext());
      updateTotal();
    }
    renderPendingSafe();
    renderFundingContext();
  }
  function updateFirstReportInsufficientState(amount){
    const total = $('#bTotal');
    const message = $('#bInsufficientMessage');
    const needed = firstReportNeededAmount();
    const active = needed !== null;
    const numericAmount = Number.isFinite(Number(amount)) ? Number(amount) : 0;
    const insufficient = active && numericAmount < needed;
    total?.classList?.toggle('is-insufficient', insufficient);
    if (message) {
      message.textContent = insufficient
        ? (globalThis.PlatformLanguage?.text("billing","insufficient_credit_amount","This credit would not be sufficient to order the report. You need to add at least {amount} to cover this report.",{amount:fmtCredit(needed)}) ?? `This credit would not be sufficient to order the report. You need to add at least ${fmtCredit(needed)} to cover this report.`)
        : '';
      message.style.display = insufficient ? 'block' : 'none';
    }
  }
  // Credit is charged with VAT included outside the US and Canada. The checkout total says so on a smaller line
  // beneath the amount; the "Needed for order" amount above it is the report price and stays plain (1M8-241).
  function renderCheckoutTotalVat(){
    const total = $('#bTotal');
    if (!total) return;
    let vat = document.getElementById('bTotalVat');
    if (!vat) { vat = document.createElement('small'); vat.id = 'bTotalVat'; vat.className = 'b-total-vat'; }
    if (vat.previousElementSibling !== total) total.after(vat);
    let included = false;
    try { included = !!window.PlatformCommerce.current().vat_included; } catch (_) {}
    vat.textContent = included ? (globalThis.PlatformLanguage?.text("billing","checkout_vat_included","VAT included") ?? "VAT included") : '';
    vat.hidden = !included;
  }
  function updateTotal(){
    const q = readAmountInput();
    $('#bTotal').textContent = window.PlatformCommerce.cash(q ?? 0);
    renderCheckoutTotalVat();
    let fx=document.getElementById('bFxEstimate');if(!fx){fx=document.createElement('small');fx.id='bFxEstimate';$('#bTotal').after(fx);}fx.textContent=window.PlatformCommerce.estimate(q ?? 0);
    updateFirstReportInsufficientState(q ?? 0);
    if (firstReportAccountLoadEligible && !purchaseTopupContext) {
      const due = $('#bFirstDue');
      if (due) due.textContent = `${fmtCredit(q ?? 0)}`;
    }
  }
  function normalizeAmountInput(fallback = defaultCreditAmountForContext()){
    const q = clampInt($('#bQty').value, MIN_CREDIT_AMOUNT, MAX_CREDIT_AMOUNT, fallback);
    $('#bQty').value = String(q);
    updateTotal();
    return q;
  }
  function nudge(delta){
    const q = clampInt($('#bQty').value, MIN_CREDIT_AMOUNT, MAX_CREDIT_AMOUNT, defaultCreditAmountForContext());
    $('#bQty').value = String(Math.max(MIN_CREDIT_AMOUNT, Math.min(MAX_CREDIT_AMOUNT, q + delta)));
    updateTotal();
  }
  function currentBalance(){
    const n = Number(window.Portal?.credits?.lastCredits);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }
  function readCookie(name){
    try {
      const match = document.cookie.split('; ').find((item) => item.startsWith(`${name}=`));
      return match ? decodeURIComponent(match.split('=').slice(1).join('=')) : '';
    } catch(e){
      return '';
    }
  }
  function metaAttributionPayload(){
    return {
      fbp: readCookie('_fbp'),
      fbc: readCookie('_fbc')
    };
  }
  function rememberStripeCheckoutPurchase(sessionId, amount){
    try {
      const id = String(sessionId || '').trim();
      if (!id) return;
      sessionStorage.setItem(STRIPE_CHECKOUT_PURCHASE_KEY, JSON.stringify({
        session_id: id,
        amount: Number(amount) || 0,
        saved_at: Date.now()
      }));
      } catch(e){}
  }
  function rememberStripeCheckoutPending(details = {}){
    try {
      const id = String(details.session_id || details.sessionId || '').trim();
      if (!id) return;
      sessionStorage.setItem(STRIPE_CHECKOUT_PENDING_KEY, JSON.stringify({
        session_id: id,
        source: String(details.source || 'billing'),
        amount: Number(details.amount) || 0,
        offer_id: String(details.offer_id || ''),
        offer_instance_id: String(details.offer_instance_id || ''),
        saved_at: Date.now()
      }));
      window.__FM_STRIPE_CHECKOUT_PENDING = true;
    } catch(e){}
  }
  function readStripeCheckoutPending(sessionId){
    try {
      const raw = sessionStorage.getItem(STRIPE_CHECKOUT_PENDING_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      const savedAt = Number(data?.saved_at || 0);
      if (!savedAt || Date.now() - savedAt > STRIPE_CHECKOUT_PENDING_MAX_AGE_MS) {
        clearStripeCheckoutPending();
        return null;
      }
      if (sessionId && data.session_id && String(data.session_id) !== String(sessionId)) return null;
      return data;
    } catch(e){
      return null;
    }
  }
  function clearStripeCheckoutPending(){
    try { sessionStorage.removeItem(STRIPE_CHECKOUT_PENDING_KEY); } catch(e){}
    window.__FM_STRIPE_CHECKOUT_PENDING = false;
  }
  function checkoutSessionIdFromResponse(data){
    return String(data?.session?.id || data?.session_id || '').trim();
  }
  function ensureStripeCheckoutOverlay(){
    injectCSS('stripe_checkout_overlay', STRIPE_CHECKOUT_OVERLAY_CSS);
    let overlay = document.getElementById(STRIPE_CHECKOUT_OVERLAY_ID);
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = STRIPE_CHECKOUT_OVERLAY_ID;
    overlay.className = 'fm-stripe-checkout-overlay';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.innerHTML = `
      <div class="fm-stripe-checkout-card">
        <div class="fm-stripe-checkout-spinner" aria-hidden="true"></div>
        <div class="fm-stripe-checkout-title">${(globalThis.PlatformLanguage?.htmlText("billing","m_c59c75f49dfbac","Secure checkout") ?? "Secure checkout")}</div>
        <div class="fm-stripe-checkout-message" data-stripe-checkout-overlay-message>${(globalThis.PlatformLanguage?.htmlText("billing","m_aa5df8cffe43ce","Opening Stripe...") ?? "Opening Stripe...")}</div>
      </div>
    `;
    document.body.appendChild(overlay);
    return overlay;
  }
  function showStripeCheckoutOverlay(message = (globalThis.PlatformLanguage?.text("billing","opening_stripe","Opening Stripe...") ?? "Opening Stripe...")){
    const overlay = ensureStripeCheckoutOverlay();
    const text = overlay.querySelector('[data-stripe-checkout-overlay-message]');
    if (text) text.textContent = message;
    overlay.classList.add('active');
  }
  function hideStripeCheckoutOverlay(){
    document.getElementById(STRIPE_CHECKOUT_OVERLAY_ID)?.classList?.remove('active');
  }
  function readStripeCheckoutPurchase(sessionId){
    try {
      const raw = sessionStorage.getItem(STRIPE_CHECKOUT_PURCHASE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (sessionId && data.session_id && String(data.session_id) !== String(sessionId)) return null;
      return data;
    } catch(e){
      return null;
    }
  }
  function clearStripeCheckoutPurchase(){
    try { sessionStorage.removeItem(STRIPE_CHECKOUT_PURCHASE_KEY); } catch(e){}
  }
  function trackMetaPurchase(sessionId, amount){
    const id = String(sessionId || '').trim();
    const value = Number(amount);
    if (!id || !Number.isFinite(value) || value <= 0 || !window.fbq) return;
    try {
      window.fbq('track', 'Purchase', {
        value: Math.round(value * 100) / 100,
        currency: window.PlatformCommerce.current().currency,
        content_name: 'FirstMate account credit',
        content_type: 'product'
      }, { eventID: `stripe_purchase:${id}` });
    } catch(e){}
  }
  function normalizePurchaseTopupContext(context){
    const purchase = (context && typeof context === 'object') ? context.purchase : null;
    if (!purchase || typeof purchase !== 'object') return null;
    const required = Number(purchase.required ?? purchase.amount ?? 0);
    const balance = Number(purchase.balance);
    const needed = Number(purchase.needed);
    return {
      label: String(purchase.label || (globalThis.PlatformLanguage?.text("billing","this_purchase","this purchase") ?? "this purchase")),
      required: Number.isFinite(required) ? Math.max(0, Math.round(required * 100) / 100) : 0,
      balance: Number.isFinite(balance) ? Math.round(balance * 100) / 100 : null,
      needed: Number.isFinite(needed) ? Math.max(MIN_CREDIT_AMOUNT, Math.ceil(needed)) : null,
      firstReportCheckout: !!context.firstReportCheckout,
      reportCreditView: String(context.reportCreditView || '').trim().toLowerCase()
    };
  }
  function reportCreditGateMode(){
    if (!reportCreditGateActive()) return '';
    const override = reportCreditViewOverride();
    if (override) return override;
    if (purchaseTopupContext?.reportCreditView === 'initial' || purchaseTopupContext?.reportCreditView === 'normal') {
      return purchaseTopupContext.reportCreditView;
    }
    return purchaseTopupContext?.firstReportCheckout ? 'initial' : 'normal';
  }
  function reportCreditGateInitial(){
    return reportCreditGateMode() === 'initial';
  }
  function defaultCreditAmountForContext(){
    if (reportCreditGateActive()) {
      if (!reportCreditGateInitial()) return DEFAULT_CREDIT_AMOUNT;
      const needed = Number(purchaseTopupContext.needed);
      const required = Number(purchaseTopupContext.required);
      const fallback = Number.isFinite(required) && required > 0 ? Math.ceil(required) : MIN_CREDIT_AMOUNT;
      return Math.max(MIN_CREDIT_AMOUNT, Math.min(MAX_CREDIT_AMOUNT, Number.isFinite(needed) && needed > 0 ? Math.ceil(needed) : fallback));
    }
    if (purchaseTopupContext && firstReportTopupIsPurchase()) {
      const needed = Number(purchaseTopupContext.needed);
      const required = Number(purchaseTopupContext.required);
      const fallback = Number.isFinite(required) && required > 0 ? Math.ceil(required) : MIN_CREDIT_AMOUNT;
      return Math.max(MIN_CREDIT_AMOUNT, Math.min(MAX_CREDIT_AMOUNT, Number.isFinite(needed) && needed > 0 ? Math.ceil(needed) : fallback));
    }
    return DEFAULT_CREDIT_AMOUNT;
  }
  function renderFirstReportCheckout(){
    const card = $('#bFirstReportCard');
    const overlay = $('#bOverlay');
    const creditGrid = $('#bCreditGrid');
    const hint = $('#bHint');
    const label = $('#bCreditLabel');
    if (!card) return;
    const reportGateActive = reportCreditGateActive();
    const active = firstReportTopupActive() || reportGateActive;
    const purchaseActive = firstReportTopupIsPurchase();
    card.style.display = active ? 'block' : 'none';
    overlay?.classList?.toggle('report-credit-gate', reportGateActive);
    overlay?.classList?.toggle('first-report-checkout', purchaseActive || reportGateActive);
    overlay?.classList?.toggle('first-report-account-load', active && !purchaseActive && !reportGateActive);
    creditGrid?.classList?.toggle('b-subtle-topup', purchaseActive || reportGateActive);
    if (label) label.textContent = active ? (globalThis.PlatformLanguage?.text("billing","credit_today","Credit to add today") ?? "Credit to add today") : (globalThis.PlatformLanguage?.text("billing","credit_to_add","Credit To Add") ?? "Credit To Add");
    if (hint) {
      hint.textContent = creditAmountHelpText();
    }
    updateFirstReportInsufficientState(readAmountInput() ?? 0);
    if (!active) return;
    const pending = readPending();
    const autoSubmit = $('#bFirstAutoSubmit');
    const balance = currentBalance() ?? purchaseTopupContext?.balance ?? 0;
    const required = (purchaseActive || reportGateActive) ? (Number(purchaseTopupContext.required) || pendingOrderAmount(pending?.fields || {}) || 0) : ROOF_COST;
    const needed = (purchaseActive || reportGateActive)
      // The live balance, once read, wins over the one the opener passed (which may be stale).
      ? Math.max(MIN_CREDIT_AMOUNT, Math.ceil(Number(currentBalance() !== null ? (required - balance) : (purchaseTopupContext.needed ?? (required - balance))) || required || MIN_CREDIT_AMOUNT))
      : (readAmountInput() ?? defaultCreditAmountForContext());
    const kicker = $('#bFirstReportCard .b-first-kicker');
    const copy = $('#bFirstReportCard .b-first-copy');
    const address = $('#bFirstAddress');
    if (kicker) {
      if (reportGateActive) kicker.innerHTML = `<i class="fas fa-file-invoice-dollar"></i> ${(globalThis.PlatformLanguage?.htmlText("billing","report_checkout","Report checkout") ?? "Report checkout")}`;
      else if (purchaseActive) kicker.innerHTML = `<i class="fas fa-gift"></i> ${(globalThis.PlatformLanguage?.htmlText("billing","first_report_checkout","First report checkout") ?? "First report checkout")}`;
      else kicker.innerHTML = `<i class="fas fa-gift"></i> ${(globalThis.PlatformLanguage?.htmlText("billing","first_account_load","First account load") ?? "First account load")}`;
      kicker.style.display = reportGateActive ? 'none' : '';
    }
    $('#bFirstReportCard .b-first-title').textContent = reportGateActive
      ? (globalThis.PlatformLanguage?.text("billing","more_credit_needed","More credit needed") ?? "More credit needed")
      : (purchaseActive ? (globalThis.PlatformLanguage?.text("billing","first_report_thanks","Thanks for trying FirstMeasure.") ?? "Thanks for trying FirstMeasure.")
      : (globalThis.PlatformLanguage?.text("billing","first_report_load","Load your account for your first report.") ?? "Load your account for your first report."));
    if (copy) {
      copy.textContent = (purchaseActive || reportGateActive)
      ? (globalThis.PlatformLanguage?.text("billing","pay_report","Add credit to your account to pay for this report.") ?? "Add credit to your account to pay for this report.")
      : (globalThis.PlatformLanguage?.text("billing","first_report_ready","You have not received a completed report yet. Add credit now so your first order is ready when you need it.") ?? "You have not received a completed report yet. Add credit now so your first order is ready when you need it.");
      copy.style.display = reportGateActive ? 'none' : '';
    }
    if (address) {
      address.textContent = (purchaseActive || reportGateActive) ? (pending?.fields?.address || (globalThis.PlatformLanguage?.text("billing","your_roof_report","Your roof report") ?? "Your roof report")) : (globalThis.PlatformLanguage?.text("billing","no_completed_reports","No completed reports yet") ?? "No completed reports yet");
      address.style.display = reportGateActive ? 'none' : '';
    }
    $('#bFirstReportCard .b-first-number:first-child span').textContent = (purchaseActive || reportGateActive) ? (globalThis.PlatformLanguage?.text("billing","needed_for_order","Needed for order") ?? "Needed for order") : (globalThis.PlatformLanguage?.text("billing","first_report_from","First report from") ?? "First report from");
    $('#bFirstReportCard .b-first-number.due span').textContent = (purchaseActive || reportGateActive) ? (globalThis.PlatformLanguage?.text("billing","difference","Difference") ?? "Difference") : (globalThis.PlatformLanguage?.text("billing","credit_to_add_lower","Credit to add") ?? "Credit to add");
    $('#bFirstReportTotal').textContent = fmtCredit(required);
    $('#bFirstBalance').textContent = `${fmtCredit(balance)}`;
    $('#bFirstDue').textContent = `${fmtCredit(needed)}`;
    if (autoSubmit) {
      autoSubmit.textContent = reportGateActive
        ? ''
        : (purchaseActive && pending?.fields?.address)
        ? (globalThis.PlatformLanguage?.text("billing","automatic_order","After payment goes through, this report order will submit automatically. You do not need to place it again.") ?? "After payment goes through, this report order will submit automatically. You do not need to place it again.")
        : (globalThis.PlatformLanguage?.text("billing","first_report_credit_available","This credit will be available for your first report order.") ?? "This credit will be available for your first report order.");
    }
  }
  function renderFundingContext(){
    const title = $('#bTitle');
    const subtitle = $('#bSubtitle');
    if (!title || !subtitle) return;
    renderFirstReportCheckout();
    renderAutoTopup();
    const balance = currentBalance();
    const purchase = purchaseTopupContext;
    const po = readPending();
    if (purchase && po?.fields?.address) {
      title.textContent = (globalThis.PlatformLanguage?.text("billing","m_3264eb825aaa46","More credit needed") ?? "More credit needed");
      subtitle.textContent = '';
      return;
    }
    if (firstReportAccountLoadEligible) {
      title.textContent = (globalThis.PlatformLanguage?.text("billing","m_3460e2ac6317dc","Load your account") ?? "Load your account");
      subtitle.textContent = balance === null
        ? (globalThis.PlatformLanguage?.text("billing","credit_before_first_report","Add credit before ordering your first report.") ?? "Add credit before ordering your first report.")
        : (globalThis.PlatformLanguage?.text("billing","balance_first_report","Your balance is {balance}. Add credit before ordering your first report.",{balance:fmtCredit(balance)}) ?? `Your balance is ${fmtCredit(balance)}. Add credit before ordering your first report.`);
      return;
    }
    if (po?.fields?.address) {
      title.textContent = (globalThis.PlatformLanguage?.text("billing","m_3264eb825aaa46","More credit needed") ?? "More credit needed");
      subtitle.textContent = balance === null
        ? (globalThis.PlatformLanguage?.text("billing","checking_balance_order","Checking your balance. More credit is needed to fulfill this order.") ?? "Checking your balance. More credit is needed to fulfill this order.")
        : (globalThis.PlatformLanguage?.text("billing","balance_credit_needed","Your balance is {balance}. More credit is needed to fulfill this order.",{balance:fmtCredit(balance)}) ?? `Your balance is ${fmtCredit(balance)}. More credit is needed to fulfill this order.`);
      return;
    }
    if (purchase) {
      const current = balance ?? purchase.balance;
      title.textContent = (globalThis.PlatformLanguage?.text("billing","m_3264eb825aaa46","More credit needed") ?? "More credit needed");
      subtitle.textContent = current === null
        ? (globalThis.PlatformLanguage?.text("billing","top_up_purchase","Please top up your account to complete {purchase}.",{purchase:purchase.label}) ?? `Please top up your account to complete ${purchase.label}.`)
        : (globalThis.PlatformLanguage?.text("billing","balance_top_up_purchase","Your balance is {balance}. Please top up your account to complete {purchase}.",{balance:fmtCredit(current),purchase:purchase.label}) ?? `Your balance is ${fmtCredit(current)}. Please top up your account to complete ${purchase.label}.`);
      return;
    }
    title.textContent = (globalThis.PlatformLanguage?.text("billing","m_a3144fad58241a","Add credit") ?? "Add credit");
    subtitle.textContent = balance === null ? (globalThis.PlatformLanguage?.text("billing","checking_balance","Checking your balance.") ?? "Checking your balance.") : (globalThis.PlatformLanguage?.text("billing","your_balance","Your balance is {balance}.",{balance:fmtCredit(balance)}) ?? `Your balance is ${fmtCredit(balance)}.`);
  }

  function renderPendingSafe(){
    const po = readPending();
    const card = $('#bPendingCard');
    if (!card) {
      renderFundingContext();
      return;
    }
    if (!po?.fields?.address){
      card.style.display = 'none';
      renderFundingContext();
      return;
    }
    card.style.display = 'block';
    // An order from the agentic order's chat (GP-364) is placed there, once the person says so.
    const hint = card.querySelector('.b-msg');
    if (hint) hint.textContent = po.agentic
      ? (globalThis.PlatformLanguage?.text("billing","agentic_order_after_payment","After payment you come back to the chat, which asks before placing this order.") ?? "After payment you come back to the chat, which asks before placing this order.")
      : (globalThis.PlatformLanguage?.text("billing","m_d2d68d1ba00317","After payment goes through, this report order will submit automatically. You do not need to place it again.") ?? "After payment goes through, this report order will submit automatically. You do not need to place it again.");
    $('#bPendingAddr').textContent = po.fields.address || '-';
    const rn = po.fields.residentName || '';
    const em = po.fields.residentEmail || '';
    const ph = po.fields.residentPhone || '';
    const projectType = String(po.fields.project_type || 'residential').trim().toLowerCase() || 'residential';
    const typeLabel = projectType === 'commercial'
      ? (globalThis.PlatformLanguage?.text("billing","commercial","Commercial") ?? "Commercial")
      : (projectType === 'multifamily' ? (globalThis.PlatformLanguage?.text("billing","multifamily","Multi-Family") ?? "Multi-Family") : (globalThis.PlatformLanguage?.text("billing","residential","Residential") ?? "Residential"));
    const scopeLabel = po.fields.measurement_scope === 'full_house' ? (globalThis.PlatformLanguage?.text("billing","full_exterior","Full Exterior") ?? "Full Exterior") : pendingIncludesGutters(po.fields) ? (globalThis.PlatformLanguage?.text("billing","roof_gutters","Roof & Gutters") ?? "Roof & Gutters") : (globalThis.PlatformLanguage?.text("billing","roof_only","Roof Only") ?? "Roof Only");
    const packageLabel = `${pendingReportModeLabel(po.fields)} - ${scopeLabel}`;
    const quote = pendingOrderQuote(po.fields);
    const priceLabel = quote.active
      ? (globalThis.PlatformLanguage?.text("billing","discount_price","{price} (save {saving})",{price:fmtCredit(quote.final_amount),saving:fmtCredit(quote.discount_amount)}) ?? `${fmtCredit(quote.final_amount)} (save ${fmtCredit(quote.discount_amount)})`)
      : `${fmtCredit(quote.final_amount)}`;
    $('#bPendingSub').textContent = [typeLabel, packageLabel, window.PlatformCommerce.withVat(priceLabel), rn, em, ph].filter(Boolean).join(' - ') || '-';
    renderFundingContext();
  }

  function renderPending(){
    const po = readPending();
    const card = $('#bPendingCard');
    if (!card) return;
    if (!po?.fields?.address){
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    // An order from the agentic order's chat (GP-364) is placed there, once the person says so.
    const hint = card.querySelector('.b-msg');
    if (hint) hint.textContent = po.agentic
      ? (globalThis.PlatformLanguage?.text("billing","agentic_order_after_payment","After payment you come back to the chat, which asks before placing this order.") ?? "After payment you come back to the chat, which asks before placing this order.")
      : (globalThis.PlatformLanguage?.text("billing","m_d2d68d1ba00317","After payment goes through, this report order will submit automatically. You do not need to place it again.") ?? "After payment goes through, this report order will submit automatically. You do not need to place it again.");
    $('#bPendingAddr').textContent = po.fields.address || '—';
    const rn = po.fields.residentName || '';
    const em = po.fields.residentEmail || '';
    const ph = po.fields.residentPhone || '';
    const projectType = String(po.fields.project_type || 'residential').trim().toLowerCase() || 'residential';
    const typeLabel = projectType === 'commercial'
      ? (globalThis.PlatformLanguage?.text("billing","commercial","Commercial") ?? "Commercial")
      : (projectType === 'multifamily' ? (globalThis.PlatformLanguage?.text("billing","multifamily","Multi-Family") ?? "Multi-Family") : (globalThis.PlatformLanguage?.text("billing","residential","Residential") ?? "Residential"));
    const scopeLabel = po.fields.measurement_scope === 'full_house' ? (globalThis.PlatformLanguage?.text("billing","full_exterior","Full Exterior") ?? "Full Exterior") : pendingIncludesGutters(po.fields) ? (globalThis.PlatformLanguage?.text("billing","roof_gutters","Roof & Gutters") ?? "Roof & Gutters") : (globalThis.PlatformLanguage?.text("billing","roof_only","Roof Only") ?? "Roof Only");
    const packageLabel = `${pendingReportModeLabel(po.fields)} · ${scopeLabel}`;
    const quote = pendingOrderQuote(po.fields);
    const priceLabel = quote.active
      ? (globalThis.PlatformLanguage?.text("billing","discount_price","{price} (save {saving})",{price:fmtCredit(quote.final_amount),saving:fmtCredit(quote.discount_amount)}) ?? `${fmtCredit(quote.final_amount)} (save ${fmtCredit(quote.discount_amount)})`)
      : `${fmtCredit(quote.final_amount)}`;
    $('#bPendingSub').textContent = [typeLabel, packageLabel, window.PlatformCommerce.withVat(priceLabel), rn, em, ph].filter(Boolean).join(' • ') || '—';
  }

  async function startCheckout(e){
    e?.preventDefault?.();
    const errEl = $('#bErr');
    const btn = $('#bGo');
    errEl.textContent = '';
    btn.disabled = true;

    const old = btn.innerHTML;
    btn.innerHTML = `<i class="fas fa-circle-notch fa-spin"></i> ${(globalThis.PlatformLanguage?.htmlText("billing","redirecting","Redirecting") ?? "Redirecting")}`;

    try{
      const rawQty = String($('#bQty').value || '').trim();
      if (!rawQty){
        errEl.textContent = (globalThis.PlatformLanguage?.text("billing","m_88805c828bf9b0","Enter an amount to continue.") ?? "Enter an amount to continue.");
        btn.disabled = false;
        btn.innerHTML = old;
        return;
      }

      const qty = normalizeAmountInput();
      const firstReportNeeded = firstReportNeededAmount();
      if (firstReportNeeded !== null && qty < firstReportNeeded) {
        updateFirstReportInsufficientState(qty);
        btn.disabled = false;
        btn.innerHTML = old;
        return;
      }
      if (purchaseTopupContext && !hasPendingOrder()) suppressAutoSubmitForPurchase();
      else clearAutoSubmitSuppression();
      if (autoTopupAvailableInCurrentFlow() && autoTopupDirty()) {
        btn.innerHTML = `<i class="fas fa-circle-notch fa-spin"></i> ${(globalThis.PlatformLanguage?.htmlText("billing","saving","Saving") ?? "Saving")}`;
        const saved = await saveAutoTopupSettings();
        if (!saved) {
          errEl.textContent = (globalThis.PlatformLanguage?.text("billing","m_73c8541443181f","Could not save auto top-up settings.") ?? "Could not save auto top-up settings.");
          btn.disabled = false;
          btn.innerHTML = old;
          return;
        }
        btn.innerHTML = `<i class="fas fa-circle-notch fa-spin"></i> ${(globalThis.PlatformLanguage?.htmlText("billing","redirecting","Redirecting") ?? "Redirecting")}`;
      }
      // The server keeps the waiting report order with the checkout, so the return can place it even when this
      // browser no longer has it (stripePendingOrderFromCheckout).
      const pendingOrder = readPending();
      const { data } = await postAction('stripe_create_checkout', { qty, ...metaAttributionPayload(), ...(pendingOrder?.fields?.address ? { pending_order: JSON.stringify(pendingOrder) } : {}) });

      if (!data || !data.success || !data.url){
        errEl.textContent = data?.error || (globalThis.PlatformLanguage?.text("billing","checkout_failed","Failed to start checkout.") ?? "Failed to start checkout.");
        btn.disabled = false;
        btn.innerHTML = old;
        return;
      }

      const checkoutSessionId = checkoutSessionIdFromResponse(data);
      rememberStripeCheckoutPurchase(checkoutSessionId, qty);
      rememberStripeCheckoutPending({
        session_id: checkoutSessionId,
        source: 'billing',
        amount: qty
      });
      showStripeCheckoutOverlay('Taking you to secure checkout...');
      window.location.href = data.url;
    }catch(err){
      errEl.textContent = (globalThis.PlatformLanguage?.text("billing","m_9e84c7aed4d069","Connection error.") ?? "Connection error.");
      btn.disabled = false;
      btn.innerHTML = old;
    }
  }

  async function tryAutoSubmitPending(reason){
    if (inFlightAutoSubmit) return false;
    if (autoSubmitSuppressed()) return false;
    inFlightAutoSubmit = true;

    try{
      const po = readPending();
      if (!po?.fields?.address) return false;
      // An order from the agentic order's chat (GP-364) is placed only when the person says so there (or presses Order
      // with the credit it needs): never by a page load or the checkout's return.
      if (po.agentic && reason !== 'agentic' && reason !== 'credit_gate') return false;

      await window.Portal.credits.refreshCredits().catch(()=>null);
      const bal = window.Portal.credits.lastCredits ?? 0;
      const requiredAmount = pendingOrderAmount(po.fields);
      const f = po.fields;
      const needsCredit = (balance) => {
        if (reason && reason !== 'boot') {
          showToast((globalThis.PlatformLanguage?.text("billing","order_not_submitted","Order not submitted yet") ?? "Order not submitted yet"), (globalThis.PlatformLanguage?.text("billing","order_needs_credit","This order needs {required}; your balance is {balance}. Add the difference to submit it.",{required:fmtCredit(requiredAmount),balance:fmtCredit(balance)}) ?? `This order needs ${fmtCredit(requiredAmount)}; your balance is ${fmtCredit(balance)}. Add the difference to submit it.`), false);
        }
        return false;
      };
      // An order with an id may already be placed (by another page or tab, which spent the balance): only
      // the server can say, so it is asked before anyone is told they are short.
      if (bal < requiredAmount && !f.client_order_id) return needsCredit(bal);

      if (bal >= requiredAmount) showToast((globalThis.PlatformLanguage?.text("billing","m_6dd3d30653a1b5","Submitting order…") ?? "Submitting order…"), po.fields.address, true);

      const { data } = await postAction('queue', {
        client_order_id: f.client_order_id || '',
        address: f.address || '',
        residentName: f.residentName || '',
        residentEmail: f.residentEmail || '',
        residentPhone: f.residentPhone || '',
        contacts: f.contacts || '',
        project_title: f.project_title || '',
        project_notes: f.projectNotes || f.project_notes || '',
        lat: f.lat || '',
        lng: f.lng || '',
        custom_coords: f.custom_coords || '0',
        address_components: f.address_components || '{}',
        issuerName: f.issuerName || '',
        issuerEmail: f.issuerEmail || '',
        project_type: f.project_type || 'residential',
        wants_roof_report: f.wants_roof_report || '1',
        gutter_addon: f.gutter_addon || (pendingIncludesGutters(f) ? '1' : '0'),
        weather_addon: f.weather_addon || (pendingIncludesWeather(f) ? '1' : '0'),
        report_mode: pendingReportMode(f),
        report_expedite_option: f.report_expedite_option || '',
        report_expedite_label: f.report_expedite_label || '',
        report_due_window_start: f.report_due_window_start || '',
        report_due_window_end: f.report_due_window_end || '',
        report_due_window_label: f.report_due_window_label || '',
        report_expedite_unit_price: f.report_expedite_unit_price || '',
        report_expedite_total_price: f.report_expedite_total_price || '',
        report_expedite_net_total_price: f.report_expedite_net_total_price || '',
        report_expedite_rush_delta: f.report_expedite_rush_delta || '',
        report_pricing_revision: f.report_pricing_revision ?? '',
        report_market_revision: f.report_market_revision ?? '',
        report_expedite_coupon_available: f.report_expedite_coupon_available || '',
        report_expedite_coupon_discount: f.report_expedite_coupon_discount || '',
        is_expedited: f.is_expedited === true || f.is_expedited === '1' || String(f.is_expedited || '').trim().toLowerCase() === 'true',
        include_gutter_measurements: f.include_gutter_measurements === true || f.include_gutter_measurements === '1' || String(f.include_gutter_measurements || '').trim().toLowerCase() === 'true',
        include_weather_report: f.include_weather_report === true || f.include_weather_report === '1' || String(f.include_weather_report || '').trim().toLowerCase() === 'true',
        include_holiday_lights: f.include_holiday_lights === true || f.include_holiday_lights === '1',
        report_options: f.report_options || '',
        pins: f.pins || '[]',
        cc_emails: f.cc_emails || '[]',
        tech_notes: f.tech_notes || '',
        platform_project_id: f.platform_project_id || '',
        base_project_id: f.base_project_id || '',
        reorder_project_id: f.reorder_project_id || '',
        source_project_id: f.source_project_id || '',
        ...(f.measurement_scope === 'full_house' ? {measurement_scope:f.measurement_scope,exterior_references:f.exterior_references} : {}),
        client_note: `auto_submit_after_${reason || 'credit'}`
      });

      if (data?.error === 'insufficient_credits') {
        await window.Portal.credits.refreshCredits().catch(()=>null);
        return needsCredit(Number(data.balance ?? window.Portal.credits.lastCredits ?? 0));
      }
      if (!data || !data.success){
        showToast((globalThis.PlatformLanguage?.text("billing","m_cb54e163f7df44","Couldn’t submit order") ?? "Couldn’t submit order"), data?.message || data?.error || 'Order submission failed.', false);
        return false;
      }
      if (data.already_placed) {
        // Placed and charged earlier from another copy of this order: nothing more to do here.
        submittedOrders.add(JSON.stringify(f));
        clearPending();
        renderPendingSafe();
        window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail:{ redraw:true } }));
        return true;
      }

      // The charge and order already succeeded. Never repeat them if saving
      // the platform link fails; keep the successful result in the project cache.
      submittedOrders.add(JSON.stringify(f));
      clearPending();
      const linkedProjectId = pendingOrderProjectId(po);
      await readOrderedProject(linkedProjectId);
      const orderedProject = window.Portal.ProjectStore?.fromQueue?.({
        ...f, project_notes: f.projectNotes || f.project_notes || ''
      }, data, { persist:false });
      if (orderedProject) {
        try { await window.Portal.ProjectStore.saveRemote(orderedProject); }
        catch (error) { console.warn('Ordered report project link could not be saved', error); }
        window.dispatchEvent(new CustomEvent('fm:projects:optimistic-update', {
          detail: { project: orderedProject, redraw:true }
        }));
      }
      renderPendingSafe();
      close();

      // An order placed from a project goes back to that project's window (reopenOrderProject).
      if (pendingReportMode(f) === 'both' && !linkedProjectId) {
        window.dispatchEvent(new CustomEvent('fm:projects:open', {
          detail: {
            project: data?.project || data?.manifest || { id: data?.project?.id || data?.folder || null },
            preferInstant: true
          }
        }));
      }

      await window.Portal.credits.refreshCredits().catch(()=>null);
      window.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail:{ redraw:true } }));
      showToast((globalThis.PlatformLanguage?.text("billing","m_cc62e55e54a2f4","Order submitted") ?? "Order submitted"), (globalThis.PlatformLanguage?.text("billing","m_ed0b887f68e96e","Report is now processing.") ?? "Report is now processing."), true);
      return true;
    }catch(err){
      if (err?.code === 'AUTH_REQUIRED') return false;
      showToast((globalThis.PlatformLanguage?.text("billing","m_cb54e163f7df44","Couldn’t submit order") ?? "Couldn’t submit order"), (globalThis.PlatformLanguage?.text("billing","m_9e84c7aed4d069","Connection error.") ?? "Connection error."), false);
      return false;
    }finally{
      inFlightAutoSubmit = false;
    }
  }

  function setStripeReconcileActive(active, detail = {}){
    window.__FM_STRIPE_CHECKOUT_RECONCILING = !!active;
    window.dispatchEvent(new CustomEvent(active ? 'fm:stripe:checkout-reconciling' : 'fm:stripe:checkout-reconciled', {
      detail: { active: !!active, ...detail }
    }));
  }

  async function fulfillStripeCheckoutWithPolling(sessionId, reason){
    const sid = String(sessionId || '').trim();
    if (!sid) return { data: null, attempts: 0 };
    const startedAt = Date.now();
    let attempts = 0;
    let lastData = null;
    while (Date.now() - startedAt <= STRIPE_RECONCILE_MAX_WAIT_MS) {
      attempts += 1;
      try {
        lastData = (await postAction('stripe_fulfill_session', { session_id: sid }))?.data || null;
      } catch(e){
        lastData = null;
      }
      if (lastData?.success === true || lastData?.needs_review === true) return { data: lastData, attempts };
      showStripeCheckoutOverlay(attempts === 1
        ? 'Confirming your payment...'
        : 'Still confirming your payment...');
      await wait(STRIPE_RECONCILE_POLL_MS);
    }
    return { data: lastData, attempts };
  }

  async function reconcileStripeCheckout({ paid = '1', sessionId = '', reason = 'stripe_return', clearReturnUrl = false } = {}){
    const sid = String(sessionId || '').trim();
    if (paid !== '1' && paid !== '0') return false;
    if (stripeReconcilePromise) return await stripeReconcilePromise;
    const initialPending = readStripeCheckoutPending(sid);
    // Read before any await: the boot auto-submit may clear the pending order first.
    let orderProjectId = reason === 'stripe_return' ? pendingOrderProjectId(readPending()) : '';
    stripeReconcilePromise = (async () => {
      const checkoutOrder = sid ? await stripePendingOrderFromCheckout(sid) : null;
      if (reason === 'stripe_return' && !orderProjectId) orderProjectId = pendingOrderProjectId(checkoutOrder);
      let reconciled = false;
      let fulfillData = null;
      let attempts = 0;
      setStripeReconcileActive(true, {
        paid,
        session_id: sid || initialPending?.session_id || '',
        reason,
        source: initialPending?.source || ''
      });
      try {
        if (paid !== '1'){
          showToast((globalThis.PlatformLanguage?.text("billing","m_c6eccac84fbaaf","Payment canceled") ?? "Payment canceled"), (globalThis.PlatformLanguage?.text("billing","m_b92d4e19575bde","No charges were made.") ?? "No charges were made."), false);
          clearStripeCheckoutPending();
          clearStripeCheckoutPurchase();
          return false;
        }

        const rememberedPending = initialPending || readStripeCheckoutPending(sid);
        const sessionToFulfill = sid || rememberedPending?.session_id || '';
        showStripeCheckoutOverlay(reason === 'bfcache_restore' ? 'Confirming your payment...' : 'Finishing your payment...');
        showToast(reason === 'bfcache_restore' ? 'Checking payment status' : 'Payment received', (globalThis.PlatformLanguage?.text("billing","m_6bdbfe8fea2f29","Updating credits...") ?? "Updating credits..."));
        if (sessionToFulfill){
          const fulfilled = await fulfillStripeCheckoutWithPolling(sessionToFulfill, reason);
          fulfillData = fulfilled.data;
          attempts = fulfilled.attempts;
        }
        const paidByReturnUrl = reason !== 'bfcache_restore';
        if (fulfillData?.needs_review === true) {
          showToast((globalThis.PlatformLanguage?.text("billing","payment_under_review","Payment received, under review") ?? "Payment received, under review"), String(fulfillData.customer_message || (globalThis.PlatformLanguage?.text("billing","payment_under_review_detail","We received your payment but could not add the credit automatically. Our team has been alerted and will add it shortly. Your order is saved.") ?? "We received your payment but could not add the credit automatically. Our team has been alerted and will add it shortly. Your order is saved.")), false);
          return false;
        }
        if (!sessionToFulfill || fulfillData?.success !== true) {
          showToast((globalThis.PlatformLanguage?.text("billing","m_0b51da47b5df80","Payment not complete") ?? "Payment not complete"), (globalThis.PlatformLanguage?.text("billing","m_5a3dca8919c4c0","No charge has been confirmed yet.") ?? "No charge has been confirmed yet."), false);
          return false;
        }
        const remembered = readStripeCheckoutPurchase(sessionToFulfill) || rememberedPending;
        const purchaseAmount = Number(fulfillData?.paid_dollars || remembered?.amount || 0);
        trackMetaPurchase(sessionToFulfill, purchaseAmount);
        clearStripeCheckoutPending();
        clearStripeCheckoutPurchase();
        await window.Portal.credits.refreshCredits().catch(()=>null);
        const pendingOrder = hasPendingOrder();
        if (pendingOrder) clearAutoSubmitSuppression();
        const suppressAutoSubmit = !pendingOrder && autoSubmitSuppressed();
        showToast((globalThis.PlatformLanguage?.text("billing","m_c5e73b482b12dd","Credits updated") ?? "Credits updated"), pendingOrder ? 'Submitting your report order now.' : (suppressAutoSubmit ? 'You can continue with the add-on purchase.' : 'You can submit orders now.'));
        close();
        // The boot attempt may still be running (it found no order before the checkout's order was restored).
        for (let waited = 0; inFlightAutoSubmit && waited < 10000; waited += 250) await wait(250);
        // Ordered from the agentic order's chat (GP-364): the chat opens again where it was and asks before placing it.
        const agentic = agenticPending();
        if (agentic) { markAgenticToppedUp(); orderProjectId = ''; void reopenAgenticOrder(agentic); }
        else if (!suppressAutoSubmit) await tryAutoSubmitPending(reason || 'stripe_return');
        reconciled = true;
        return true;
      } finally {
        if (clearReturnUrl) {
          window.Portal?.navigation?.replace?.({ paid:null, session_id:null }, { source:'billing-stripe-return' });
        }
        // Paid, canceled or unconfirmed, the person returns to the project they ordered from.
        if (orderProjectId) void reopenOrderProject(orderProjectId);
        setStripeReconcileActive(false, {
          paid,
          session_id: sid || initialPending?.session_id || '',
          reason,
          reconciled,
          source: initialPending?.source || '',
          attempts,
          fulfill: fulfillData || null
        });
        hideStripeCheckoutOverlay();
      }
    })().finally(() => {
      stripeReconcilePromise = null;
    });
    return await stripeReconcilePromise;
  }

  async function handleStripeReturn(){
    const paid = cfg.stripePaidFlag;
    if (paid !== '1' && paid !== '0') return;

    const url = new URL(window.location.href);
    const sid = url.searchParams.get('session_id');
    await reconcileStripeCheckout({ paid, sessionId: sid, reason: 'stripe_return', clearReturnUrl: true });
  }

  async function handleStripeRestore(event){
    const restored = event?.persisted === true
      || performance.getEntriesByType?.('navigation')?.[0]?.type === 'back_forward';
    if (!restored) return;
    const pending = readStripeCheckoutPending();
    if (!pending?.session_id) return;
    await reconcileStripeCheckout({
      paid: '1',
      sessionId: pending.session_id,
      reason: 'bfcache_restore',
      clearReturnUrl: false
    });
  }

  async function open(context){
    const openSeq = ++billingOpenSeq;
    // Load before permission feedback or modal DOM; close/reopen invalidates stale opens.
    try { await window.PlatformLanguage?.ensure?.(['billing']); }
    catch (_) {
      if (openSeq === billingOpenSeq) showToast((globalThis.PlatformLanguage?.text("billing","catalog_load_failed","Could not load billing. Please try again.") ?? "Could not load billing. Please try again."), '', false);
      return;
    }
    if (openSeq !== billingOpenSeq) return;
    // PERMISSION CHECK
    if (!hasPerm('manage_billing')) {
      showToast((globalThis.PlatformLanguage?.text("billing","m_60fa00527e725c","Access denied") ?? "Access denied"), (globalThis.PlatformLanguage?.text("billing","m_ef03abbb9958f0","You do not have permission to manage billing.") ?? "You do not have permission to manage billing."), false);
      return;
    }

    ensureUI();
    purchaseTopupContext = normalizePurchaseTopupContext(context);
    firstReportAccountLoadEligible = false;
    firstReportEligibilitySeq += 1;
    $('#bErr').textContent = '';
    const overlay = $('#bOverlay');
    overlay.classList.add('active');
    billingModalHandle?.unregister?.();
    billingModalHandle = window.Portal?.modals?.register?.(overlay, {
      id: 'billing',
      closeOnEscape: true,
      closeOnBackdrop: true,
      onClose: () => close()
    }) || null;
    $('#bQty').value = String(defaultCreditAmountForContext());
    updateTotal();
    renderPendingSafe();
    renderFundingContext();
    Promise.resolve(window.Portal?.credits?.refreshCredits?.())
      .then(async ()=>{
        // Opened for an order on a balance the page had not refreshed: if the live balance already covers
        // it, place the order rather than ask for credit that is not needed.
        const live = currentBalance();
        const required = Number(purchaseTopupContext?.required);
        if (openSeq === billingOpenSeq && purchaseTopupContext && hasPendingOrder() && Number.isFinite(live) && required > 0 && live >= required) {
          close();
          await tryAutoSubmitPending('credit_gate');
          return;
        }
        return refreshFirstReportTopupEligibility();
      })
      .catch(()=>refreshFirstReportTopupEligibility())
      .catch(()=>null);
    loadAutoTopupSettings().catch(()=>null);

    window.dispatchEvent(new CustomEvent('fm:modal:open', { detail:{ open:true, id:'billing', context } }));
  }

  function close(){
    billingOpenSeq += 1;
    firstReportEligibilitySeq += 1;
    billingModalHandle?.unregister?.();
    billingModalHandle = null;
    const ov = $('#bOverlay');
    if (ov) ov.classList.remove('active');
    window.dispatchEvent(new CustomEvent('fm:modal:open', { detail:{ open:false, id:'billing' } }));
  }

  function updateButtonVisibility() {
    document.querySelectorAll('#btnBuyCredits,[data-buy-credits]').forEach((btn) => {
      btn.style.display = hasPerm('manage_billing') ? '' : 'none';
    });
  }

  const onDocumentReady = callback => document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', callback, {once:true}) : queueMicrotask(callback);
  onDocumentReady( ()=>{
    const btn = document.getElementById('btnBuyCredits');
    if (btn) btn.addEventListener('click', ()=>open('manual'));
    document.addEventListener('click', (event) => {
      const trigger = event.target?.closest?.('[data-buy-credits]');
      if (!trigger) return;
      event.preventDefault();
      open(trigger.dataset.buyCredits || 'manual');
    });
    handleStripeReturn().catch(()=>null);
    window.Portal.credits.refreshCredits().then(()=>tryAutoSubmitPending('boot')).catch(()=>null);
    updateButtonVisibility();
  });
  window.addEventListener('pageshow', (event) => {
    handleStripeRestore(event).catch(()=>null);
  });

  // Re-check visibility if permissions reload
  window.addEventListener('fm:perms:updated', updateButtonVisibility);

  // A report order that needs credit comes with its order, so the checkout carries it whatever the storage did.
  window.addEventListener('fm:billing:open', (e)=>{ if (e?.detail?.pendingOrder) savePending(e.detail.pendingOrder); open(e?.detail || e?.detail?.context || ''); });
  // The order window placed the order itself: nothing is waiting any more, here either.
  window.addEventListener('fm:billing:pending-order-placed', clearPending);

  window.Portal.modules = window.Portal.modules || {};
  window.Portal.modules.billing = { open, close, tryAutoSubmitPending, reconcileStripeCheckout };
  window.Portal.stripeCheckout = {
    ...(window.Portal.stripeCheckout || {}),
    showOverlay: showStripeCheckoutOverlay,
    hideOverlay: hideStripeCheckoutOverlay,
    reconcile: reconcileStripeCheckout
  };
});
